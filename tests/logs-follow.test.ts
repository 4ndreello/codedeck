import { mockFollowProcess, followSession, followCompletedEvent, type SignalListener } from "./helpers/follow-process.js";
import { Command } from "commander";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { Session } from "../src/core/session.js";

const request = vi.fn();
const subscribe = vi.fn();

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = vi.fn(async () => {});
    request = request;
    subscribe = subscribe;
  },
}));

const { registerLogsCommand } = await import("../src/cli/commands/logs.js");

const SESSION_ID = "abcd1234567890ef";

let exits: number[];
let current: Session;
let onEvent: ((event: AgentEvent) => void) | undefined;
let onDone: (() => void) | undefined;
let configDir: string;
let signalListeners: SignalListener[];
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

function sessionRow(overrides: Partial<Session> = {}): Session {
  return followSession(SESSION_ID, "opencode", overrides);
}

function usageLimitEvent(): AgentEvent {
  return {
    type: "session.failed",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    error: "You've hit your usage limit",
    failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true },
  } as AgentEvent;
}

function completedEvent(): AgentEvent {
  return followCompletedEvent(SESSION_ID);
}

function followLogs(...flags: string[]): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  registerLogsCommand(program);
  return program.parseAsync(["node", "codedeck", "logs", SESSION_ID, "--follow", ...flags]);
}

function failedEvent(blame: "task" | "harness" | "infra"): AgentEvent {
  return {
    type: "session.failed",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    error: "boom",
    failure: { code: "X", blame, retryable: blame === "harness" },
  } as AgentEvent;
}

beforeEach(() => {
  exits = [];
  current = sessionRow();
  signalListeners = [];
  configDir = mkdtempSync(path.join(tmpdir(), "codedeck-logs-follow-"));
  process.env.CODEDECK_CONFIG_DIR = configDir;
  mockFollowProcess(exits, signalListeners);

  request.mockReset();
  subscribe.mockReset();
  request.mockImplementation(async (method: string) => {
    if (method === "session.logs") return { session: sessionRow(), events: [usageLimitEvent()] };
    if (method === "session.get") return { session: current };
    throw new Error(`unexpected method ${method}`);
  });
  subscribe.mockImplementation((_id: string, handler: (event: AgentEvent) => void, done?: () => void) => {
    onEvent = handler;
    onDone = done;
    return () => {};
  });
});

afterEach(() => {
  for (const { event, listener } of signalListeners) process.removeListener(event, listener as any);
  vi.restoreAllMocks();
  onEvent = undefined;
  onDone = undefined;
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

// TIER-09: logs --follow listens on the same stream and must not end on the
// intermediate USAGE_LIMIT the daemon persists while it starts the next tier.
describe("codedeck logs --follow across a tier fallback", () => {
  it("keeps following until the row is terminal, then exits on that outcome", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onEvent).toBeDefined());

    onEvent?.(usageLimitEvent());
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "failed", failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true } });
    onEvent?.(usageLimitEvent());

    // USAGE_LIMIT with no tier left is infra: 3, like run and wait.
    await vi.waitFor(() => expect(exits).toEqual([3]));
    await run;
  });

  it("exits 0 on a completed session", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onEvent).toBeDefined());

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());

    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;
  });
});

// logs --follow shares run/wait's exit codes: 1 task, 2 harness, 3 infra.
describe("codedeck logs --follow exit code", () => {
  it.each([
    ["task", 1],
    ["harness", 2],
    ["infra", 3],
  ] as const)("exits %s failures with %i when the terminal frame arrives", async (blame, code) => {
    const run = followLogs();
    await vi.waitFor(() => expect(onEvent).toBeDefined());

    current = sessionRow({ status: "failed", failure: { code: "X", blame, retryable: false } });
    onEvent?.(failedEvent(blame));
    onDone?.();

    await vi.waitFor(() => expect(exits).toEqual([code]));
    await run;
  });

  it("does not exit 0 when the stream ends before the failed row is read", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    current = sessionRow({ status: "failed", failure: { code: "X", blame: "harness", retryable: true } });
    onDone?.();

    await vi.waitFor(() => expect(exits).toEqual([2]));
    await run;
  });

  it("treats an orphaned row as terminal", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    current = sessionRow({ status: "orphaned", failure: { code: "PROCESS_DIED", blame: "harness", retryable: true } });
    onDone?.();

    await vi.waitFor(() => expect(exits).toEqual([2]));
    await run;
  });

  it("keeps following when the stream ends while the row is still active", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    onDone?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;
  });
});

describe("codedeck logs --follow --json", () => {
  it("writes only NDJSON to stdout and banners to stderr", async () => {
    const run = followLogs("--json");
    await vi.waitFor(() => expect(onEvent).toBeDefined());

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;

    const stdout = vi.mocked(console.log).mock.calls.map((args) => args.join(" "));
    expect(stdout.map((line) => JSON.parse(line).type)).toEqual(["session.failed", "session.completed"]);
    const stderr = vi.mocked(console.error).mock.calls.map((args) => args.join(" "));
    expect(stderr.some((line) => line.includes("following"))).toBe(true);
    expect(stderr.some((line) => line.includes("session completed"))).toBe(true);
  });
});

// A daemon crash closes the stream and takes session.get with it: the follow
// must end as infra (3) instead of polling a dead socket forever.
describe("codedeck logs --follow when the daemon goes away", () => {
  it("exits 3 when the stream ends and the session cannot be read", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "session.logs") return { session: sessionRow(), events: [] };
      throw new Error("connect ECONNREFUSED");
    });
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    onDone?.();

    await vi.waitFor(() => expect(exits).toEqual([3]));
    await run;
    const stderr = vi.mocked(console.error).mock.calls.map((args) => args.join(" "));
    expect(stderr.some((line) => line.includes("daemon"))).toBe(true);
  });

  it("exits 3 after repeated poll failures once the stream has ended", async () => {
    vi.useFakeTimers();
    try {
      let daemonUp = true;
      request.mockImplementation(async (method: string) => {
        if (method === "session.logs") return { session: sessionRow(), events: [] };
        if (!daemonUp) throw new Error("connect ECONNREFUSED");
        return { session: current };
      });
      const run = followLogs();
      await vi.waitFor(() => expect(onDone).toBeDefined());

      onDone?.(); // row still working: keep polling
      await vi.advanceTimersByTimeAsync(0);
      expect(exits).toEqual([]);

      daemonUp = false;
      await vi.advanceTimersByTimeAsync(2000 * 2);
      expect(exits).toEqual([]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(exits).toEqual([3]);
      await run;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("codedeck logs --follow on an already-ended session", () => {
  it("prints the terminal frame once and exits on the stored outcome without subscribing", async () => {
    const failed = failedEvent("harness");
    request.mockImplementation(async (method: string) => {
      if (method === "session.logs") {
        return {
          session: sessionRow({ status: "failed", failure: { code: "X", blame: "harness", retryable: true } }),
          events: [failed],
        };
      }
      throw new Error(`unexpected method ${method}`);
    });

    await followLogs("--json");

    expect(exits).toEqual([2]);
    expect(subscribe).not.toHaveBeenCalled();
    const stdout = vi.mocked(console.log).mock.calls.map((args) => args.join(" "));
    expect(stdout.map((line) => JSON.parse(line).type)).toEqual(["session.failed"]);
  });
});

describe("codedeck logs --follow stream end", () => {
  it("prints the stream-ended banner once when done is reported twice", async () => {
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    onDone?.(); // done frame
    onDone?.(); // socket close

    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;
    const stdout = vi.mocked(console.log).mock.calls.map((args) => args.join(" "));
    expect(stdout.filter((line) => line.includes("stream ended"))).toHaveLength(1);
  });
});
