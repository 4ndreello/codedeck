import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Windows as recover() sees it: no start times, and a daemon that is killed
// at logoff or shutdown without being asked, so no drain ever ran.
vi.mock("../src/utils/process.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/process.js")>();
  return {
    ...actual,
    processStartTime: () => undefined,
    startTimeSupported: () => false,
    shutdownIsSignaled: vi.fn(() => false),
    pidIdentity: (
      pid: number | null | undefined,
      recorded: string | null | undefined,
      deps: import("../src/utils/process.js").PidIdentityDeps = {},
    ) => actual.pidIdentity(pid, recorded, { ...deps, platform: "win32" }),
    killTree: vi.fn(async () => {}),
  };
});

import { Daemon, livePidIdentity } from "../src/daemon/daemon.js";
import { synthesizeTerminalEvent } from "../src/drivers/terminal.js";
import { killTree, predatesBoot, shutdownIsSignaled } from "../src/utils/process.js";
import { cleanupDaemon, makeTempDir, removeTempDir, seam, seed } from "./helpers/daemon-seam.js";

const DEAD_PID = 999_999_999;
const BEFORE_BOOT = new Date(0);
let dir: string;
let daemon: Daemon;

beforeEach(() => {
  dir = makeTempDir("windows-shutdown-");
  process.env.CODEDECK_DIR = dir;
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  daemon = new Daemon();
});

afterEach(() => {
  cleanupDaemon(daemon);
  delete process.env.CODEDECK_DIR;
  removeTempDir(dir);
});

function writeLog(id: string, ...frames: object[]): void {
  fs.writeFileSync(path.join(dir, "logs", `${id}.ndjson`), frames.map((f) => JSON.stringify(f) + "\n").join(""));
}

const init = { type: "system", subtype: "init", session_id: "11111111-2222-4333-8444-555555555555" };
const status = (id: string) => seam(daemon).sessions.get(id)?.status;

describe("recovery after a shutdown nobody signaled", () => {
  it("marks a run that died with the daemon interrupted, ready to resume", async () => {
    seed(daemon, "s-lost", "working", { pid: DEAD_PID });
    writeLog("s-lost", init);

    await seam(daemon).recover();
    await vi.waitFor(() => expect(status("s-lost")).toBe("interrupted"), 5000);

    const row = seam(daemon).sessions.get("s-lost");
    expect(row?.failure).toMatchObject({ code: "SHUTDOWN", blame: "infra", retryable: true });
    expect(row?.nativeSessionId).toBe(init.session_id);
    expect(seam(daemon).events.last("s-lost")).toMatchObject({ type: "session.failed", failure: { code: "SHUTDOWN" } });
  });

  it("keeps the outcome the harness managed to write", async () => {
    seed(daemon, "s-finished", "working", { pid: DEAD_PID });
    writeLog("s-finished", init, { type: "result", subtype: "success", is_error: false, result: "ok", session_id: init.session_id });

    await seam(daemon).recover();
    await vi.waitFor(() => expect(status("s-finished")).toBe("completed"), 5000);
  });

  it("does not watch or signal a stranger that got the PID after a reboot", async () => {
    seed(daemon, "s-reused", "working", { pid: process.pid, updatedAt: BEFORE_BOOT });
    writeLog("s-reused", init);

    await seam(daemon).recover();
    await vi.waitFor(() => expect(status("s-reused")).toBe("interrupted"), 5000);

    expect(killTree).not.toHaveBeenCalled();
  });

  it("closes an open session from before the reboot instead of keeping it working forever", async () => {
    seed(daemon, "s-open", "working", { origin: "open", pid: process.pid, updatedAt: BEFORE_BOOT });
    seed(daemon, "s-open-now", "working", { origin: "open", pid: process.pid });

    await seam(daemon).recover();

    expect(status("s-open")).toBe("completed");
    expect(status("s-open-now")).toBe("working");
  });

  it("still blames the harness where a shutdown is signaled", async () => {
    vi.mocked(shutdownIsSignaled).mockReturnValueOnce(true);
    seed(daemon, "s-crash", "working", { pid: DEAD_PID });
    writeLog("s-crash", init);

    await seam(daemon).recover();
    await vi.waitFor(() => expect(status("s-crash")).toBe("failed"), 5000);
  });

  it("stops trusting an orphaned row's live PID once the machine rebooted", () => {
    const row = { id: "s", agent: "claude", status: "orphaned", cwd: "/tmp", createdAt: BEFORE_BOOT, pid: process.pid } as const;

    expect(livePidIdentity({ ...row, updatedAt: BEFORE_BOOT } as never)).toBe(false);
    expect(livePidIdentity({ ...row, updatedAt: new Date() } as never)).toBe(true);
  });
});

describe("predatesBoot", () => {
  it("compares against the uptime, with slack for clock corrections", () => {
    const now = 1_000_000_000;
    expect(predatesBoot(new Date(now - 61_000), now, 60)).toBe(false);
    expect(predatesBoot(new Date(now - 63_000), now, 60)).toBe(true);
    expect(predatesBoot(new Date(now), now, 60)).toBe(false);
  });
});

describe("synthesizeTerminalEvent for a lost process", () => {
  const lost = { sessionId: "s", harness: "claude", exitCode: null, hasTerminal: false, hasMessage: true, lostToShutdown: true };

  it("reports SHUTDOWN only when stderr explains nothing", () => {
    expect(synthesizeTerminalEvent({ ...lost, stderr: "" })).toMatchObject({ failure: { code: "SHUTDOWN" } });
    expect(synthesizeTerminalEvent({ ...lost, stderr: "Segmentation fault" })).toMatchObject({
      failure: { code: "HARNESS_CRASH", reason: "segfault" },
    });
  });
});
