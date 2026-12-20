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

function failedRow(blame: "task" | "harness" | "infra", status: Session["status"] = "failed"): Session {
  const code = status === "orphaned" ? "PROCESS_DIED" : "X";
  return sessionRow({ status, failure: { code, blame, retryable: blame === "harness" } });
}

// Starts a follow and waits until it has subscribed. Wrapped in an object so
// the caller gets the pending run back instead of awaiting it here.
async function startFollow(...flags: string[]): Promise<{ run: Promise<unknown> }> {
  const run = followLogs(...flags);
  await vi.waitFor(() => expect(onDone).toBeDefined());
  return { run };
}

async function expectExit(run: Promise<unknown>, code: number): Promise<void> {
  await vi.waitFor(() => expect(exits).toEqual([code]));
  await run;
}

function printed(stream: "log" | "error"): string[] {
  return vi.mocked(console[stream]).mock.calls.map((args) => args.join(" "));
}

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
    const { run } = await startFollow();

    onEvent?.(usageLimitEvent());
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "failed", failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true } });
    onEvent?.(usageLimitEvent());

    // USAGE_LIMIT with no tier left is infra: 3, like run and wait.
    await expectExit(run, 3);
  });

  it("exits 0 on a completed session", async () => {
    const { run } = await startFollow();

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());

    await expectExit(run, 0);
  });
});

// logs --follow shares run/wait's exit codes: 1 task, 2 harness, 3 infra.
describe("codedeck logs --follow exit code", () => {
  it.each([
    ["task", 1],
    ["harness", 2],
    ["infra", 3],
  ] as const)("exits %s failures with %i when the terminal frame arrives", async (blame, code) => {
    const { run } = await startFollow();

    current = failedRow(blame);
    onEvent?.(failedEvent(blame));
    onDone?.();

    await expectExit(run, code);
  });

  // A stream that ends before the failed row is read must not exit 0, and an
  // orphaned row is as terminal as a failed one.
  it.each(["failed", "orphaned"] as const)("reads a %s row when the stream ends first", async (status) => {
    const { run } = await startFollow();

    current = failedRow("harness", status);
    onDone?.();

    await expectExit(run, 2);
  });

  it("keeps following when the stream ends while the row is still active", async () => {
    const { run } = await startFollow();

    onDone?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    await expectExit(run, 0);
  });
});

describe("codedeck logs --follow --json", () => {
  it("writes only NDJSON to stdout and banners to stderr", async () => {
    const { run } = await startFollow("--json");

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    await expectExit(run, 0);

    expect(printed("log").map((line) => JSON.parse(line).type)).toEqual(["session.failed", "session.completed"]);
    const stderr = printed("error");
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

  function daemonSwitch(up: boolean) {
    const state = { up };
    request.mockImplementation(async (method: string) => {
      if (method === "session.logs") return { session: sessionRow(), events: [] };
      if (!state.up) throw new Error("connect ECONNREFUSED");
      return { session: current };
    });
    return state;
  }

  async function advance(ms: number, expected: number[] = []): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    expect(exits).toEqual(expected);
  }

  it("does not exit on the first failed read after the stream ends", async () => {
    daemonSwitch(false);
    await startFollow();

    onDone?.();
    await advance(0);
    // Past MAX_POLL_FAILURES but inside the restart grace: still following.
    await advance(2000 * 4);
  });

  it("exits 3 once failed reads span the grace after the stream ends", async () => {
    daemonSwitch(false);
    const { run } = await startFollow();

    onDone?.();
    await advance(9000);
    // The first failure lands between poll ticks: the tick after 10 s ends it.
    await advance(4000, [3]);
    await run;
    expect(printed("error").some((line) => line.includes("daemon"))).toBe(true);
  });

  it("exits 3 when polls keep failing after the stream ended on a live row", async () => {
    const daemon = daemonSwitch(true);
    const { run } = await startFollow();

    onDone?.(); // row still working: keep polling
    await advance(0);

    daemon.up = false;
    await advance(2000 * 5);
    await advance(2000, [3]);
    await run;
  });

  it("ignores poll failures from before the stream ended", async () => {
    const daemon = daemonSwitch(true);
    await startFollow();

    daemon.up = false;
    await advance(2000 * 6); // stream still open

    onDone?.();
    await advance(2000 * 4);
  });

  it("resubscribes when the daemon comes back and exits on the real outcome", async () => {
    const daemon = daemonSwitch(false);
    const { run } = await startFollow();
    expect(subscribe).toHaveBeenCalledTimes(1);

    onDone?.(); // daemon restarting
    await advance(2000 * 3);

    daemon.up = true; // reattached, still working
    await advance(2000);
    expect(subscribe).toHaveBeenCalledTimes(2);

    current = failedRow("harness");
    onEvent?.(failedEvent("harness"));
    await advance(0, [2]);
    await run;
  });

  it("drops a late close from the stream it replaced", async () => {
    daemonSwitch(true);
    await startFollow();
    const firstDone = onDone;

    firstDone?.(); // done frame on a live row
    await vi.advanceTimersByTimeAsync(2000); // poll: active, resubscribe
    expect(subscribe).toHaveBeenCalledTimes(2);

    firstDone?.(); // the old socket's close arrives late
    await vi.advanceTimersByTimeAsync(0);
    expect(printed("log").filter((line) => line.includes("stream ended"))).toHaveLength(1);
  });
});

describe("codedeck logs --follow on an already-ended session", () => {
  it("prints the terminal frame once and exits on the stored outcome without subscribing", async () => {
    const failed = failedEvent("harness");
    request.mockImplementation(async (method: string) => {
      if (method === "session.logs") return { session: failedRow("harness"), events: [failed] };
      throw new Error(`unexpected method ${method}`);
    });

    await followLogs("--json");

    expect(exits).toEqual([2]);
    expect(subscribe).not.toHaveBeenCalled();
    expect(printed("log").map((line) => JSON.parse(line).type)).toEqual(["session.failed"]);
  });
});

describe("codedeck logs --follow stream end", () => {
  it("prints the stream-ended banner once when done is reported twice", async () => {
    const { run } = await startFollow();

    current = sessionRow({ status: "completed" });
    onEvent?.(completedEvent());
    onDone?.(); // done frame
    onDone?.(); // socket close

    await expectExit(run, 0);
    expect(printed("log").filter((line) => line.includes("stream ended"))).toHaveLength(1);
  });
});
