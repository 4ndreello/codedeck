import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentDriver, DriverSession } from "../src/core/driver.js";
import type { AgentEvent } from "../src/core/events.js";
import { fakeSocket, makeTempDir, removeTempDir, seam, seed } from "./helpers/daemon-seam.js";

let dir: string;

beforeEach(() => {
  dir = makeTempDir("daemon-dismiss-");
  process.env.CODEDECK_DIR = dir;
});

afterEach(() => {
  delete process.env.CODEDECK_DIR;
  removeTempDir(dir);
});

interface Outcome {
  result?: { ok?: boolean; queued?: boolean };
  error?: { code?: string; message?: string };
}

async function call(daemon: Daemon, method: string, params: unknown): Promise<Outcome> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "r1", method, params }, socket);
  return JSON.parse(writes[0]) as Outcome;
}

function installDriver(daemon: Daemon, sent: string[]): AgentDriver {
  const driver = {
    id: "claude",
    capabilities: () => ({ streaming: true, resume: true }),
    send: async (_session: unknown, message: string) => { sent.push(message); },
    getHandle: () => undefined,
    events: async function* (): AsyncGenerator<AgentEvent> {
      yield { type: "session.completed", sessionId: "x", timestamp: new Date().toISOString(), reason: "done" } as AgentEvent;
    },
  };
  seam(daemon).registry.register(driver);
  return driver as unknown as AgentDriver;
}

async function flushWhile(more: () => boolean, budget = 500): Promise<void> {
  for (let i = 0; i < budget && more(); i++) await Promise.resolve();
}

describe("session.dismiss", () => {
  it("answers ok and stores an ISO time on the session", async () => {
    const daemon = new Daemon();
    seed(daemon, "s1", "failed", { origin: "run" });
    const before = Date.now();
    expect(await call(daemon, "session.dismiss", { id: "s1" })).toEqual({ id: "r1", result: { ok: true } });
    const stored = seam(daemon).sessions.get("s1")!;
    expect(stored.dismissedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(stored.dismissedAt!)).toBeGreaterThanOrEqual(before);
    expect(stored.status).toBe("failed");
  });

  it("does not move the session's updatedAt", async () => {
    const daemon = new Daemon();
    const at = new Date("2026-12-19T08:00:00.000Z");
    seed(daemon, "s1", "failed", { origin: "run", createdAt: at, updatedAt: at });
    await call(daemon, "session.dismiss", { id: "s1" });
    expect(seam(daemon).sessions.get("s1")!.updatedAt.toISOString()).toBe("2026-12-19T08:00:00.000Z");
  });

  it("answers SESSION_NOT_FOUND for an unknown id", async () => {
    const daemon = new Daemon();
    expect((await call(daemon, "session.dismiss", { id: "nope" })).error?.code).toBe("SESSION_NOT_FOUND");
  });

  it("answers ok both times when called twice", async () => {
    const daemon = new Daemon();
    seed(daemon, "s1", "completed", { origin: "run" });
    expect((await call(daemon, "session.dismiss", { id: "s1" })).result).toEqual({ ok: true });
    expect((await call(daemon, "session.dismiss", { id: "s1" })).result).toEqual({ ok: true });
    expect(seam(daemon).sessions.get("s1")!.dismissedAt).toBeTruthy();
  });

  it("is cleared when session.send starts a turn", async () => {
    const daemon = new Daemon();
    const sent: string[] = [];
    installDriver(daemon, sent);
    seed(daemon, "s1", "completed", { origin: "run", nativeSessionId: "n-1" });
    await call(daemon, "session.dismiss", { id: "s1" });
    expect(seam(daemon).sessions.get("s1")!.dismissedAt).toBeTruthy();

    expect((await call(daemon, "session.send", { id: "s1", message: "go on" })).result).toEqual({ ok: true, queued: false });
    expect(sent).toEqual(["go on"]);
    expect(seam(daemon).sessions.get("s1")!.dismissedAt).toBeUndefined();
  });

  it("is cleared when a queued message is dispatched", async () => {
    const daemon = new Daemon();
    const sent: string[] = [];
    const driver = installDriver(daemon, sent);
    seed(daemon, "s1", "working", {
      origin: "run",
      nativeSessionId: "n-1",
      pendingMessage: "queued hello",
      pendingAt: new Date().toISOString(),
      dismissedAt: "2026-12-19T09:00:00.000Z",
    });
    expect(seam(daemon).sessions.get("s1")!.dismissedAt).toBe("2026-12-19T09:00:00.000Z");
    const tail = seam(daemon) as unknown as { attachDriverEvents(id: string, d: AgentDriver, s: DriverSession): Promise<void> };
    await tail.attachDriverEvents("s1", driver, { id: "s1", nativeSessionId: "n-1", cwd: "/tmp" });
    await flushWhile(() => sent.length === 0);
    expect(sent).toEqual(["queued hello"]);
    expect(seam(daemon).sessions.get("s1")!.dismissedAt).toBeUndefined();
  });
});
