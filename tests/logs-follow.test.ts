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
// must end as infra (3) instead of polling a dead socket forever. A restart
// does the same for a moment, then reattaches the session: no exit then.
describe("codedeck logs --follow when the daemon goes away", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function daemonSwitch() {
    const state = { up: true };
    request.mockImplementation(async (method: string) => {
      if (method === "session.logs") return { session: sessionRow(), events: [] };
      if (!state.up) throw new Error("connect ECONNREFUSED");
      return { session: current };
    });
    return state;
  }

  it("does not exit on the first failed read after the stream ends", async () => {
    const daemon = daemonSwitch();
    daemon.up = false;
    void followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    onDone?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([]);
    // Past MAX_POLL_FAILURES but inside the restart grace: still following.
    await vi.advanceTimersByTimeAsync(2000 * 4);
    expect(exits).toEqual([]);
  });

  it("exits 3 once failed reads span the grace after the stream ends", async () => {
    const daemon = daemonSwitch();
    daemon.up = false;
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    onDone?.();
    await vi.advanceTimersByTimeAsync(9000);
    expect(exits).toEqual([]);
    // The first failure lands between poll ticks: the tick after 10 s ends it.
    await vi.advanceTimersByTimeAsync(4000);
    expect(exits).toEqual([3]);
    await run;
    const stderr = vi.mocked(console.error).mock.calls.map((args) => args.join(" "));
    expect(stderr.some((line) => line.includes("daemon"))).toBe(true);
  });

  it("exits 3 when polls keep failing after the stream ended on a live row", async () => {
    const daemon = daemonSwitch();
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    onDone?.(); // row still working: keep polling
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([]);

    daemon.up = false;
    await vi.advanceTimersByTimeAsync(2000 * 5);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(exits).toEqual([3]);
    await run;
  });

  it("ignores poll failures from before the stream ended", async () => {
    const daemon = daemonSwitch();
    void followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());

    daemon.up = false;
    await vi.advanceTimersByTimeAsync(2000 * 6); // stream still open
    expect(exits).toEqual([]);

    onDone?.();
    await vi.advanceTimersByTimeAsync(2000 * 4);
    expect(exits).toEqual([]);
  });

  it("resubscribes when the daemon comes back and exits on the real outcome", async () => {
    const daemon = daemonSwitch();
    daemon.up = false;
    const run = followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());
    expect(subscribe).toHaveBeenCalledTimes(1);

    onDone?.(); // daemon restarting
    await vi.advanceTimersByTimeAsync(2000 * 3);
    expect(exits).toEqual([]);

    daemon.up = true; // reattached, still working
    await vi.advanceTimersByTimeAsync(2000);
    expect(exits).toEqual([]);
    expect(subscribe).toHaveBeenCalledTimes(2);

    current = sessionRow({ status: "failed", failure: { code: "X", blame: "harness", retryable: true } });
    onEvent?.(failedEvent("harness"));
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([2]);
    await run;
  });

  it("drops a late close from the stream it replaced", async () => {
    daemonSwitch();
    void followLogs();
    await vi.waitFor(() => expect(onDone).toBeDefined());
    const firstDone = onDone;

    firstDone?.(); // done frame on a live row
    await vi.advanceTimersByTimeAsync(2000); // poll: active, resubscribe
    expect(subscribe).toHaveBeenCalledTimes(2);

    firstDone?.(); // the old socket's close arrives late
    await vi.advanceTimersByTimeAsync(0);
    const stdout = vi.mocked(console.log).mock.calls.map((args) => args.join(" "));
    expect(stdout.filter((line) => line.includes("stream ended"))).toHaveLength(1);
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
