import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import { processStartTime, startTimeSupported } from "../src/utils/process.js";
import { makeTempDir, removeTempDir, seam, seed, fakeSocket } from "./helpers/daemon-seam.js";
let dir: string;

beforeEach(() => {
  dir = makeTempDir("release-int-");
  process.env.CODEDECK_DIR = dir;
});

afterEach(() => {
  delete process.env.CODEDECK_DIR;
  removeTempDir(dir);
});

interface ReleaseOutcome {
  result?: { session?: { id: string; status: string } };
  error?: { code?: string; message?: string };
}

async function release(daemon: Daemon, params: unknown): Promise<ReleaseOutcome> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "r1", method: "session.release", params }, socket);
  return JSON.parse(writes[0]) as ReleaseOutcome;
}

describe("session.release archival", () => {
  it("finalizes interrupted as completed", async () => {
    const daemon = new Daemon();
    seed(daemon, "s-int", "interrupted", { origin: "run" });
    const body = await release(daemon, { id: "s-int" });
    expect(body.result?.session?.status).toBe("completed");
    expect(seam(daemon).sessions.get("s-int")?.status).toBe("completed");
    const types = seam(daemon).events.list("s-int", 10).map((e) => e.type);
    expect(types).toContain("session.completed");
  });

  it("finalizes interrupted as failed when asked", async () => {
    const daemon = new Daemon();
    seed(daemon, "s-int", "interrupted", { origin: "run" });
    const body = await release(daemon, { id: "s-int", status: "failed", error: "gave up" });
    expect(body.result?.session?.status).toBe("failed");
    expect(seam(daemon).sessions.get("s-int")?.lastEvent).toBe("gave up");
  });

  it("clears a queued message while archiving", async () => {
    const daemon = new Daemon();
    seed(daemon, "s-q", "interrupted", {
      origin: "run",
      pendingMessage: "stale",
      pendingAt: new Date().toISOString(),
    });
    await release(daemon, { id: "s-q" });
    const stored = seam(daemon).sessions.get("s-q")!;
    expect(stored.status).toBe("completed");
    expect(stored.pendingMessage).toBeUndefined();
  });

  // Needs a readable start time to tell the live process from a stranger.
  it.skipIf(!startTimeSupported())("keeps stop-first for interrupted rows with a live process", async () => {
    const daemon = new Daemon();
    seed(daemon, "s-live", "interrupted", {
      origin: "run",
      pid: process.pid,
      pidStartTime: processStartTime(process.pid),
    });
    const body = await release(daemon, { id: "s-live" });
    expect(body.error?.code).toBe("SESSION_BUSY");
    expect(seam(daemon).sessions.get("s-live")?.status).toBe("interrupted");
  });

  it("leaves other terminal rows untouched", async () => {
    const daemon = new Daemon();
    seed(daemon, "s-done", "completed", { origin: "run" });
    const body = await release(daemon, { id: "s-done" });
    expect(body.result?.session?.status).toBe("completed");
  });

  it("reports unknown sessions", async () => {
    const daemon = new Daemon();
    const body = await release(daemon, { id: "nope" });
    expect(body.error?.code).toBe("SESSION_NOT_FOUND");
  });
});
