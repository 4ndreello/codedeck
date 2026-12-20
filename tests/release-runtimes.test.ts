import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentEvent } from "../src/core/events.js";
import type { StartOptions } from "../src/core/driver.js";
import { createRuntimeHooks, ReleasedRuntime, SessionDriver } from "../src/drivers/session-driver.js";
import { SessionRuntime } from "../src/drivers/session-runtime.js";
import { sleep } from "../src/utils/process.js";
import { restoreEnv, seam, seed } from "./helpers/daemon-seam.js";

// A long-lived daemon must not keep every event (with its raw payload) of
// every turn it ever ran: the runtime drops events as they are consumed, and
// the daemon swaps a finished, persisted runtime for a ReleasedRuntime.

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-runtimes-"));
const previousCodedeckDir = process.env.CODEDECK_DIR;
const previousNoScope = process.env.CODEDECK_NO_SCOPE;
process.env.CODEDECK_DIR = logDir;
process.env.CODEDECK_NO_SCOPE = "1";

let daemon: Daemon | undefined;

afterEach(() => {
  try { if (daemon) seam(daemon).db.close(); } catch {}
  daemon = undefined;
});

afterAll(() => {
  restoreEnv("CODEDECK_DIR", previousCodedeckDir);
  restoreEnv("CODEDECK_NO_SCOPE", previousNoScope);
  fs.rmSync(logDir, { recursive: true, force: true });
});

const hooks = createRuntimeHooks({
  parse: (line, sessionId) => [
    { type: "message", sessionId, timestamp: new Date().toISOString(), role: "assistant", content: line, raw: line } as AgentEvent,
  ],
  nativeKeys: ["nativeSessionId"],
  harness: "stub",
});

class LineDriver extends SessionDriver {
  readonly id = "claude" as const;
  protected readonly hooks = hooks;
  protected readonly resumeError = "no native session";

  protected buildArgs(options: StartOptions): string[] {
    return ["-e", `process.stdout.write(${JSON.stringify(options.prompt)});`];
  }

  protected override getCommand(): string {
    return process.execPath;
  }

  capabilities() {
    return {
      streaming: true,
      resume: true,
      fork: false,
      approvals: false,
      usage: false,
      cost: false,
      modelSelection: false,
      nativeDiff: false,
      interrupt: false,
    };
  }

  async detect() {
    return { installed: true };
  }
}

function queueLength(runtime: SessionRuntime): number {
  const internal = runtime as unknown as { queue: unknown[]; queueHead: number };
  return internal.queue.length - internal.queueHead;
}

function lines(count: number, prefix: string): string {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i}\n`).join("");
}

describe("SessionRuntime event queue", () => {
  it("yields every event once, in order, and holds none after the stream ends", async () => {
    const runtime = SessionRuntime.spawn({
      sessionId: "queue-order",
      cmd: process.execPath,
      args: ["-e", `process.stdout.write(${JSON.stringify(lines(3000, "line"))});`],
      cwd: logDir,
      hooks,
    });
    const contents: string[] = [];
    let terminal: AgentEvent | undefined;
    // A consumer that lags behind the tailer, so the queue grows past the
    // compaction threshold while events are still being yielded.
    for await (const event of runtime.events()) {
      if (event.type === "message") contents.push(event.content);
      else terminal = event;
      if (contents.length % 500 === 0) await sleep(5);
    }
    expect(contents).toEqual(Array.from({ length: 3000 }, (_, i) => `line-${i}`));
    expect(terminal?.type).toBe("session.completed");
    expect(runtime.eventCount).toBe(3001);
    expect(runtime.drained).toBe(true);
    expect(queueLength(runtime)).toBe(0);
    expect((runtime as unknown as { stderrBuf: string }).stderrBuf).toBe("");
  });
});

describe("SessionDriver.release", () => {
  it("swaps a drained runtime for a ReleasedRuntime that answers the same", async () => {
    const driver = new LineDriver();
    const session = await driver.start({ sessionId: "release-drained", prompt: "one\ntwo\n", cwd: logDir });
    const runtime = driver.getHandle("release-drained") as SessionRuntime;

    // Not drained yet: nothing is released.
    driver.release("release-drained");
    expect(driver.getHandle("release-drained")).toBe(runtime);

    const seen: AgentEvent[] = [];
    for await (const event of driver.events(session)) seen.push(event);
    expect(seen.filter((e) => e.type === "message").map((e) => (e as { content: string }).content)).toEqual(["one", "two"]);
    const offsets = runtime.offsets;

    driver.release("release-drained");
    const released = driver.getHandle("release-drained");
    expect(released).toBeInstanceOf(ReleasedRuntime);
    expect(released).toMatchObject({ done: true, drained: true, pid: runtime.pid, exitCode: runtime.exitCode });
    expect(driver.getOffsets("release-drained")).toEqual(offsets);

    // Every later caller still works against it.
    const again: AgentEvent[] = [];
    for await (const event of driver.events(session)) again.push(event);
    expect(again).toEqual([]);
    await expect(driver.stop(session)).resolves.toBeUndefined();
  });
});

describe("daemon releases a finished turn", () => {
  it("leaves only a ReleasedRuntime once the terminal event is persisted", async () => {
    daemon = new Daemon();
    seed(daemon, "release-daemon");
    const driver = new LineDriver();
    const releaseCalls: string[] = [];
    const release = driver.release.bind(driver);
    driver.release = (sessionId: string) => {
      // Released only after the terminal event is durable.
      const last = seam(daemon!).events.last(sessionId);
      releaseCalls.push(last?.type ?? "none");
      release(sessionId);
    };
    const drvSession = await driver.start({ sessionId: "release-daemon", prompt: "alpha\nbeta\n", cwd: logDir });

    await (daemon as any).attachDriverEvents("release-daemon", driver, drvSession);

    expect(releaseCalls).toEqual(["session.completed"]);
    expect(driver.getHandle("release-daemon")).toBeInstanceOf(ReleasedRuntime);
    const stored = seam(daemon).events.list("release-daemon").map((e) => e.type);
    expect(stored).toEqual(["message", "message", "session.completed"]);
  });
});
