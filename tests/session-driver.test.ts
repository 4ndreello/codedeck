import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { DriverSession, StartOptions } from "../src/core/driver.js";
import { createRuntimeHooks, SessionDriver } from "../src/drivers/session-driver.js";
import { rotateSessionLogs } from "../src/drivers/session-runtime.js";

// A turn resumed with `send` must keep the log generation of the tier it runs
// on. The daemon rotates the logs when it switches tiers, so the new tier
// writes at the same byte offsets an earlier tier used; with tier 0's
// unprefixed source keys the EventStore drops the event as a duplicate and the
// follow-up turn never completes (TIER-09). Real runtime, real spawn, real
// log files.

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-driver-send-"));
const previousCodedeckDir = process.env.CODEDECK_DIR;
const previousNoScope = process.env.CODEDECK_NO_SCOPE;
process.env.CODEDECK_DIR = logDir;
process.env.CODEDECK_NO_SCOPE = "1";

afterAll(() => {
  if (previousCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
  else process.env.CODEDECK_DIR = previousCodedeckDir;
  if (previousNoScope === undefined) delete process.env.CODEDECK_NO_SCOPE;
  else process.env.CODEDECK_NO_SCOPE = previousNoScope;
  fs.rmSync(logDir, { recursive: true, force: true });
});

class LineDriver extends SessionDriver {
  readonly id = "claude" as const;
  protected readonly hooks = createRuntimeHooks({
    parse: (line, sessionId) => [
      {
        type: "message",
        sessionId,
        timestamp: new Date().toISOString(),
        role: "assistant",
        content: line,
        raw: line,
      } as AgentEvent,
    ],
    nativeKeys: ["nativeSessionId"],
    harness: "stub",
  });
  protected readonly resumeError = "no native session";

  protected buildArgs(options: StartOptions): string[] {
    return ["-e", `process.stdout.write(${JSON.stringify(`${options.prompt}\n`)});`];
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

async function messages(driver: LineDriver, session: DriverSession): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of driver.events(session)) events.push(event);
  return events.filter((event) => event.type === "message");
}

describe("a resumed send turn keeps its log generation", () => {
  it("does not reuse source keys an earlier tier already wrote", async () => {
    const driver = new LineDriver();
    const sessionId = `send-${Math.random().toString(36).slice(2)}`;

    // Tier 0, generation 0: one line from the start turn, one from a send.
    const tier0 = await driver.start({ sessionId, prompt: "aaaa", cwd: os.tmpdir(), logGeneration: 0 });
    expect((await messages(driver, tier0)).map((event) => event.sourceKey)).toEqual(["log:5:0"]);
    tier0.nativeSessionId = "native-tier-0";
    await driver.send(tier0, "bbbb");
    const tier0SendKeys = (await messages(driver, tier0)).map((event) => event.sourceKey);
    expect(tier0SendKeys).toEqual(["log:10:0"]);

    // The daemon switched to tier 1: logs rotated, same session id, and the
    // starting turn carries the new generation.
    rotateSessionLogs(sessionId, 0);
    const tier1 = await driver.start({ sessionId, prompt: "cccc", cwd: os.tmpdir(), logGeneration: 1 });
    tier1.nativeSessionId = "native-tier-1";
    expect((await messages(driver, tier1)).map((event) => event.sourceKey)).toEqual(["t1:log:5:0"]);

    // The follow-up turn writes at the same byte offset tier 0's send used,
    // so it must carry tier 1's generation.
    await driver.send(tier1, "dddd");
    const sendKeys = (await messages(driver, tier1)).map((event) => event.sourceKey);

    expect(sendKeys).toEqual(["t1:log:10:0"]);
    for (const earlier of [...tier0SendKeys, "t1:log:5:0"]) {
      expect(sendKeys).not.toContain(earlier);
    }
  });
});
