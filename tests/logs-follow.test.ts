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
let configDir: string;
let signalListeners: Array<{ event: string; listener: (...args: unknown[]) => void }>;
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

function sessionRow(overrides: Partial<Session> = {}): Session {
  const now = new Date();
  return {
    id: SESSION_ID,
    agent: "opencode",
    status: "working",
    cwd: "/tmp",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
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
  return {
    type: "session.completed",
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    reason: "completed",
  } as AgentEvent;
}

function followLogs(): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  registerLogsCommand(program);
  return program.parseAsync(["node", "codedeck", "logs", SESSION_ID, "--follow"]);
}

beforeEach(() => {
  exits = [];
  current = sessionRow();
  signalListeners = [];
  configDir = mkdtempSync(path.join(tmpdir(), "codedeck-logs-follow-"));
  process.env.CODEDECK_CONFIG_DIR = configDir;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exits.push(code ?? 0);
  }) as never);
  const originalOn = process.on.bind(process);
  vi.spyOn(process, "on").mockImplementation(((event: string, listener: (...args: unknown[]) => void) => {
    signalListeners.push({ event, listener });
    return originalOn(event, listener as (...args: any[]) => void);
  }) as typeof process.on);

  request.mockReset();
  subscribe.mockReset();
  request.mockImplementation(async (method: string) => {
    if (method === "session.logs") return { session: sessionRow(), events: [usageLimitEvent()] };
    if (method === "session.get") return { session: current };
    throw new Error(`unexpected method ${method}`);
  });
  subscribe.mockImplementation((_id: string, handler: (event: AgentEvent) => void) => {
    onEvent = handler;
    return () => {};
  });
});

afterEach(() => {
  for (const { event, listener } of signalListeners) process.removeListener(event, listener as any);
  vi.restoreAllMocks();
  onEvent = undefined;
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

    await vi.waitFor(() => expect(exits).toEqual([1]));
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
