import { mockFollowProcess, followSession, followCompletedEvent, type SignalListener } from "./helpers/follow-process.js";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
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

const { registerRunCommand } = await import("../src/cli/commands/run.js");

const SESSION_ID = "abcd1234567890ef";
const USAGE_LIMIT: FailureInfo = {
  code: "USAGE_LIMIT",
  blame: "infra",
  retryable: true,
  detail: "You've hit your usage limit",
};

let exits: number[];
let current: Session;
let handlers: {
  onEvent?: (event: AgentEvent) => void;
  onDone?: () => void;
};
let unsubscribed: boolean;
let configDir: string;
let signalListeners: SignalListener[];
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

function sessionRow(overrides: Partial<Session> = {}): Session {
  return followSession(SESSION_ID, "claude", { model: "claude-opus-4", role: "general", ...overrides });
}

function usageLimitEvent(): AgentEvent {
  return {
    type: "session.failed",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    error: "You've hit your usage limit",
    failure: USAGE_LIMIT,
  } as AgentEvent;
}

function fallbackEvent(): AgentEvent {
  return {
    type: "session.fallback",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    from: { harness: "claude", model: "claude-opus-4" },
    to: { harness: "opencode", model: "deepseek-r1" },
    reason: "USAGE_LIMIT",
    tier: 1,
  } as AgentEvent;
}

function completedEvent(): AgentEvent {
  return followCompletedEvent(SESSION_ID);
}

function failedEvent(): AgentEvent {
  return {
    type: "session.failed",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    error: "OpenCode Go weekly usage limit reached",
    failure: USAGE_LIMIT,
  } as AgentEvent;
}

function startFollow(): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  registerRunCommand(program);
  return program.parseAsync(["node", "codedeck", "run", "task", "--role", "general", "--json", "--no-worktree"]);
}

async function waitForReplay(): Promise<void> {
  await vi.waitFor(() => {
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(handlers.onEvent).toBeDefined();
    expect(request).toHaveBeenCalledWith("session.logs", expect.anything());
  });
}

beforeEach(() => {
  exits = [];
  handlers = {};
  unsubscribed = false;
  signalListeners = [];
  configDir = mkdtempSync(path.join(tmpdir(), "codedeck-run-fallback-"));
  process.env.CODEDECK_CONFIG_DIR = configDir;
  writeFileSync(
    path.join(configDir, "config.json"),
    JSON.stringify({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    }),
    "utf-8",
  );
  mockFollowProcess(exits, signalListeners);

  request.mockReset();
  subscribe.mockReset();
  current = sessionRow();
  request.mockImplementation(async (method: string) => {
    if (method === "session.create") return { session: sessionRow({ status: "starting" }) };
    if (method === "session.logs") {
      // The catch-up replay carries the intermediate failure the daemon wrote
      // before it started tier 2; the row itself is still working.
      return { session: sessionRow({ status: "working" }), events: [usageLimitEvent(), fallbackEvent()] };
    }
    if (method === "session.get") return { session: current };
    throw new Error(`unexpected method ${method}`);
  });
  subscribe.mockImplementation((
    _id: string,
    onEvent: (event: AgentEvent) => void,
    onDone?: () => void,
  ) => {
    handlers = { onEvent, onDone };
    return () => {
      unsubscribed = true;
    };
  });
});

afterEach(() => {
  for (const { event, listener } of signalListeners) process.removeListener(event, listener as any);
  vi.restoreAllMocks();
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
  delete process.env.CODEDECK_RUN_ID;
  delete process.env.CODEDECK_SESSION_ID;
  rmSync(configDir, { recursive: true, force: true });
});

// TIER-09: the session must stay in play while it descends, so the foreground
// run keeps following instead of returning on the intermediate USAGE_LIMIT.
describe("codedeck run foreground follow across a tier fallback", () => {
  it("keeps following past the replayed USAGE_LIMIT and exits 0 when tier 2 completes", async () => {
    const run = startFollow();
    await waitForReplay();

    // The replay only had the intermediate failure: no exit may happen yet.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "completed", agent: "opencode", model: "deepseek-r1" });
    handlers.onEvent?.(completedEvent());

    await vi.waitFor(() => expect(exits).toEqual([0]));
    expect(unsubscribed).toBe(true);
    await run;
  });

  it("exits 3 when the last tier ends failed with USAGE_LIMIT after the replay", async () => {
    const run = startFollow();
    await waitForReplay();

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "failed", agent: "opencode", model: "deepseek-r1", failure: USAGE_LIMIT });
    handlers.onEvent?.(failedEvent());

    await vi.waitFor(() => expect(exits).toEqual([3]));
    expect(unsubscribed).toBe(true);
    await run;
  });

  it("ignores a live session.failed while the row is still working and exits on the final outcome", async () => {
    const run = startFollow();
    await waitForReplay();

    // A second tier failing races the store update: the frame arrives first.
    handlers.onEvent?.(failedEvent());
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    current = sessionRow({ status: "failed", agent: "opencode", model: "deepseek-r1", failure: USAGE_LIMIT });
    handlers.onDone?.();

    await vi.waitFor(() => expect(exits).toEqual([3]));
    await run;
  });

  it("exits 3 when the replayed final failure matches a terminal row", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "session.create") return { session: sessionRow({ status: "starting" }) };
      if (method === "session.logs") {
        return { session: sessionRow({ status: "failed", failure: USAGE_LIMIT }), events: [usageLimitEvent()] };
      }
      if (method === "session.get") {
        return { session: sessionRow({ status: "failed", failure: USAGE_LIMIT }) };
      }
      throw new Error(`unexpected method ${method}`);
    });

    const run = startFollow();

    await vi.waitFor(() => expect(exits).toEqual([3]));
    await run;
  });
});

describe("codedeck run foreground follow across a usage limit wait (LIMIT-19)", () => {
  const until = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const waitingEvent = () => ({
    type: "session.waiting", sessionId: SESSION_ID, timestamp: new Date().toISOString(),
    reason: "USAGE_LIMIT", until, attempt: 1, since: new Date().toISOString(),
  }) as AgentEvent;

  async function loseDaemonWhileWaiting() {
    const run = startFollow();
    await waitForReplay();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = request.getMockImplementation()!;
    const down = async () => { throw new Error("connect ENOENT daemon.sock"); };
    current = sessionRow({ status: "idle", retryAt: until });
    handlers.onEvent?.(waitingEvent());
    request.mockImplementation(down);
    const lost = handlers;
    lost.onDone?.();
    lost.onDone?.();
    return { run, answer };
  }

  it("outlives a daemon restart: takes the stream back and exits on the real outcome", async () => {
    const { run, answer } = await loseDaemonWhileWaiting();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);

    request.mockImplementation(answer);
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2), { timeout: 4000 });
    current = sessionRow({ status: "completed" });
    handlers.onEvent?.(completedEvent());
    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;
  });

  it("exits 3, not 1, when the daemon stays gone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { run } = await loseDaemonWhileWaiting();
      await vi.waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(4), { timeout: 4000 });
      expect(exits).toEqual([]);
      vi.setSystemTime(Date.now() + 11_000);
      await vi.waitFor(() => expect(exits).toEqual([3]), { timeout: 4000 });
      await run;
    } finally {
      vi.useRealTimers();
    }
  }, 10_000);

  it("says when it goes on, keeps following, and exits 0 when the retry completes", async () => {
    const until = new Date(Date.now() + 60 * 60 * 1000);
    const waiting = {
      type: "session.waiting", sessionId: SESSION_ID, timestamp: new Date().toISOString(),
      reason: "USAGE_LIMIT", until: until.toISOString(), attempt: 1, since: new Date().toISOString(),
    } as AgentEvent;
    const program = new Command();
    program.exitOverride();
    registerRunCommand(program);
    const run = program.parseAsync(["node", "codedeck", "run", "task", "--role", "general", "--no-worktree"]);
    await waitForReplay();

    current = sessionRow({ status: "idle", retryAt: until.toISOString() });
    handlers.onEvent?.(waiting);
    // Even a stream that drops here must not end the run.
    handlers.onDone?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(exits).toEqual([]);
    const time = `${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}`;
    expect(vi.mocked(console.log).mock.calls.join("\n")).toContain(`hit its usage limit, retrying at ${time} (attempt 1)`);

    current = sessionRow({ status: "completed" });
    handlers.onEvent?.(completedEvent());
    await vi.waitFor(() => expect(exits).toEqual([0]));
    await run;
  });

  it("stops counting as a wait once the retried turn starts", async () => {
    const run = startFollow();
    await waitForReplay();
    handlers.onEvent?.(waitingEvent());
    handlers.onEvent?.({ type: "turn.started", sessionId: SESSION_ID, timestamp: new Date().toISOString() } as AgentEvent);
    request.mockImplementation(async () => { throw new Error("connect ENOENT daemon.sock"); });
    handlers.onDone?.();
    // Nothing to hold on for: the turn was running and its daemon is gone.
    await vi.waitFor(() => expect(exits).toHaveLength(1), { timeout: 1000 });
    await run;
  });
});
