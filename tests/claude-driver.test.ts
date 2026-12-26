import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent, SessionFailedEvent } from "../src/core/events.js";
import { ClaudeDriver } from "../src/drivers/claude/driver.js";
import { createClaudeParser } from "../src/drivers/claude/parser.js";
import { makeTempDir, removeTempDir, restoreEnv } from "./helpers/daemon-seam.js";

// Both fixtures are the stdout of claude 2.1.358 against a local API that
// answered 429, with and without the account-limit headers.
const fixture = (name: string): string[] =>
  fs.readFileSync(`tests/fixtures/claude/${name}`, "utf8").trim().split("\n");
const LIMIT = fixture("usage-limit.jsonl");
const TRANSIENT = fixture("rate-limit-transient.jsonl");
const RESETS_AT = new Date(1798269811 * 1000).toISOString();

type Parser = ReturnType<typeof createClaudeParser>;
const run = (parse: Parser, lines: string[], id = "s1"): AgentEvent[] => lines.flatMap((line) => parse(line, id));
const failureOf = (events: AgentEvent[]) =>
  events.find((event): event is SessionFailedEvent => event.type === "session.failed")?.failure;
const edit = (line: string, patch: Record<string, unknown>): string =>
  JSON.stringify({ ...JSON.parse(line), ...patch });

const EVENT = LIMIT.findIndex((line) => line.includes('"rate_limit_event"'));
const RESULT = LIMIT.length - 1;

describe("claude usage limit", () => {
  it("classifies the captured account limit with the reset of the rate_limit_event", () => {
    expect(failureOf(run(createClaudeParser(), LIMIT))).toEqual({
      code: "USAGE_LIMIT",
      blame: "infra",
      retryable: true,
      detail: "You've hit your 5-hour limit · resets 7:23am (UTC)",
      resetsAt: RESETS_AT,
    });
  });

  it("reaches the daemon dated, through the driver that reads the log", async () => {
    const dir = makeTempDir("claude-driver-");
    const saved = process.env.CODEDECK_DIR;
    process.env.CODEDECK_DIR = dir;
    try {
      fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
      fs.writeFileSync(path.join(dir, "logs", "s1.ndjson"), LIMIT.join("\n") + "\n");
      const driver = new ClaudeDriver();
      const pid = spawnSync(process.execPath, ["-e", ""]).pid!;
      await driver.attach({ sessionId: "s1", pid, pidStartTime: "1" });
      const events: AgentEvent[] = [];
      for await (const event of driver.events({ id: "s1", cwd: dir })) events.push(event);
      expect(failureOf(events)).toMatchObject({ code: "USAGE_LIMIT", resetsAt: RESETS_AT });
    } finally {
      restoreEnv("CODEDECK_DIR", saved);
      removeTempDir(dir);
    }
  });

  it("does not read a temporary 429 as the account limit", () => {
    const failure = failureOf(run(createClaudeParser(), TRANSIENT));
    expect(failure).toBeDefined();
    expect(failure?.code).not.toBe("USAGE_LIMIT");
    expect(failure?.resetsAt).toBeUndefined();
  });

  it("keeps USAGE_LIMIT without a reset when only the result line is seen", () => {
    const failure = failureOf(run(createClaudeParser(), [LIMIT[RESULT]]));
    expect(failure?.code).toBe("USAGE_LIMIT");
    expect(failure?.resetsAt).toBeUndefined();
  });

  it("falls back to the rejected event for versions without api_error", () => {
    const lines = [LIMIT[EVENT], edit(LIMIT[RESULT], { api_error: undefined })];
    expect(failureOf(run(createClaudeParser(), lines))).toMatchObject({ code: "USAGE_LIMIT", resetsAt: RESETS_AT });
  });

  it("does not blame the limit for another failure after a rejected event", () => {
    const maxTurns = edit(LIMIT[RESULT], { api_error: undefined, subtype: "error_max_turns", result: "max turns" });
    expect(failureOf(run(createClaudeParser(), [LIMIT[EVENT], maxTurns]))?.code).not.toBe("USAGE_LIMIT");
    const overloaded = edit(LIMIT[RESULT], { api_error: "overloaded", result: "overloaded" });
    expect(failureOf(run(createClaudeParser(), [LIMIT[EVENT], overloaded]))?.code).not.toBe("USAGE_LIMIT");
  });

  it.each([
    ["the window is allowed again", { status: "allowed", resetsAt: 1798269811 }],
    ["the account runs on overage", { status: "rejected", resetsAt: 1798269811, isUsingOverage: true }],
  ])("forgets the rejected reset when %s", (_name, info) => {
    const event = JSON.stringify({ type: "rate_limit_event", rate_limit_info: info });
    const lines = [LIMIT[EVENT], event, edit(LIMIT[RESULT], { api_error: undefined, result: "boom" })];
    expect(failureOf(run(createClaudeParser(), lines))?.code).not.toBe("USAGE_LIMIT");
  });

  it("does not carry the reset to the next turn or to another session", () => {
    const parse = createClaudeParser();
    const plainError = edit(LIMIT[RESULT], { api_error: undefined, result: "boom" });
    run(parse, LIMIT, "a");
    expect(failureOf(run(parse, [plainError], "a"))?.code).not.toBe("USAGE_LIMIT");
    run(parse, [LIMIT[EVENT]], "a");
    expect(failureOf(run(parse, [plainError], "b"))?.code).not.toBe("USAGE_LIMIT");
    // A new process starts with system.init, whatever the last one left.
    expect(failureOf(run(parse, [LIMIT[0], plainError], "a"))?.code).not.toBe("USAGE_LIMIT");
  });
});
