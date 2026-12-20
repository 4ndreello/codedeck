import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentDriver } from "../src/core/driver.js";
import type { AgentEvent, SessionFailedEvent } from "../src/core/events.js";
import { exitCodeForOutcome } from "../src/core/errors.js";
import { fakeSocket, makeTempDir, removeTempDir, restoreEnv, seam, seed } from "./helpers/daemon-seam.js";

let dir: string;
let configDir: string;
let daemon: Daemon | undefined;
const originalCodedeckDir = process.env.CODEDECK_DIR;
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

beforeEach(() => {
  dir = makeTempDir("daemon-failure-contract-");
  configDir = makeTempDir("daemon-failure-contract-config-");
  process.env.CODEDECK_DIR = dir;
  process.env.CODEDECK_CONFIG_DIR = configDir;
});

afterEach(() => {
  if (daemon) {
    (daemon as unknown as { shuttingDown: boolean }).shuttingDown = true;
    try { seam(daemon).db.close(); } catch {}
    daemon = undefined;
  }
  restoreEnv("CODEDECK_DIR", originalCodedeckDir);
  restoreEnv("CODEDECK_CONFIG_DIR", originalConfigDir);
  removeTempDir(dir);
  removeTempDir(configDir);
});

interface Outcome {
  result?: { ok?: boolean; queued?: boolean; session?: { id: string } };
  error?: { code?: string; message?: string };
}

async function call(d: Daemon, method: string, params: unknown): Promise<Outcome> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: "r1", method, params }, socket);
  return JSON.parse(writes[0]!) as Outcome;
}

function errnoError(message: string, code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

function installDriver(d: Daemon, overrides: Partial<Record<"send" | "start" | "events", (...args: any[]) => unknown>>): void {
  const driver = {
    id: "claude",
    capabilities: () => ({ streaming: true, resume: true }),
    send: async () => {},
    start: async () => ({ id: "x" }),
    stop: async () => {},
    getHandle: () => undefined,
    events: async function* (): AsyncGenerator<AgentEvent> {
      yield { type: "session.completed", sessionId: "x", timestamp: new Date().toISOString(), reason: "done" } as AgentEvent;
    },
    ...overrides,
  };
  seam(d).registry.register(driver as unknown as AgentDriver);
}

async function waitFor(check: () => boolean, budgetMs = 2000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function failedEvents(d: Daemon, id: string): SessionFailedEvent[] {
  return seam(d).events.listByType(id, "session.failed") as SessionFailedEvent[];
}

describe("daemon failure contract", () => {
  it("clears a previous failure when a resumed turn completes", async () => {
    daemon = new Daemon();
    // Hold the turn open so the row can be read while it is working.
    const turnEnds = Promise.withResolvers<void>();
    installDriver(daemon, {
      events: async function* (): AsyncGenerator<AgentEvent> {
        await turnEnds.promise;
        yield { type: "session.completed", sessionId: "s1", timestamp: new Date().toISOString(), reason: "done" } as AgentEvent;
      },
    });
    seed(daemon, "s1", "failed", {
      origin: "run",
      nativeSessionId: "n-1",
      completedAt: new Date("2026-12-19T08:00:00.000Z"),
      failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, detail: "Account limit reached" },
    });

    expect((await call(daemon, "session.send", { id: "s1", message: "go on" })).result).toEqual({ ok: true, queued: false });
    const working = seam(daemon).sessions.get("s1")!;
    expect(working.status).toBe("working");
    expect(working.failure ?? null).toBeNull();
    expect(working.completedAt ?? null).toBeNull();

    turnEnds.resolve();
    const d = daemon;
    await waitFor(() => seam(d).sessions.get("s1")!.status === "completed");
    const done = seam(daemon).sessions.get("s1")!;
    expect(done.failure ?? null).toBeNull();
    expect(done.completedAt).toBeInstanceOf(Date);
  });

  it("records a classified, persisted failure when session.send cannot start the turn", async () => {
    daemon = new Daemon();
    installDriver(daemon, {
      send: async () => { throw errnoError("spawn claude ENOENT", "ENOENT"); },
    });
    seed(daemon, "s1", "completed", { origin: "run", nativeSessionId: "n-1" });

    const outcome = await call(daemon, "session.send", { id: "s1", message: "go on" });
    expect(outcome.error?.code).toBe("SEND_FAILED");

    const row = seam(daemon).sessions.get("s1")!;
    expect(row.status).toBe("failed");
    expect(row.failure).toMatchObject({ code: "SPAWN_FAILED", blame: "infra" });
    expect(exitCodeForOutcome(row)).toBe(3);

    const events = seam(daemon).events.listAll("s1").map((e) => e.type);
    expect(events).toEqual(["turn.started", "session.failed"]);
    expect(failedEvents(daemon, "s1")[0]).toMatchObject({
      error: "spawn claude ENOENT",
      failure: { code: "SPAWN_FAILED", blame: "infra" },
    });
  });

  it("persists session.failed when the driver fails to start on session.create", async () => {
    daemon = new Daemon();
    installDriver(daemon, {
      start: async () => { throw errnoError("spawn claude ENOENT", "ENOENT"); },
    });

    const outcome = await call(daemon, "session.create", {
      prompt: "task",
      agent: "claude",
      cwd: dir,
      noWorktree: true,
    });
    const id = outcome.result?.session?.id;
    expect(id).toBeTruthy();

    const d = daemon;
    await waitFor(() => seam(d).sessions.get(id!)!.status === "failed");
    expect(seam(daemon).sessions.get(id!)!.failure).toMatchObject({ code: "SPAWN_FAILED", blame: "infra" });
    expect(failedEvents(daemon, id!)).toHaveLength(1);
    expect(failedEvents(daemon, id!)[0]).toMatchObject({
      error: "spawn claude ENOENT",
      failure: { code: "SPAWN_FAILED", blame: "infra" },
    });
  });
});
