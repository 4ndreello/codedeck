import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCodexLine } from "../src/drivers/codex/parser.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("Codex error frames", () => {
  it.each([
    ["reconnect", "Reconnecting... 2/5 (stream disconnected before completion: failed to lookup address information: Try again)"],
    ["skill budget", "Skill descriptions were shortened because the context budget was exceeded."],
    ["websocket fallback", "Falling back from WebSockets to HTTPS transport..."],
  ])("emits a non-terminal error event for %s notices", (_name, message) => {
    const raw = { type: "error", message };
    const events = parseCodexLine(JSON.stringify(raw), "session-1");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      sessionId: "session-1",
      error: message,
      raw,
    });
    expect(events.some((event) => event.type === "session.failed")).toBe(false);
  });

  it.each([
    ["turn.failed", { message: "Codex turn failed" }],
    ["thread.failed", "Codex turn failed"],
  ])(
    "keeps %s as a terminal session failure",
    (type, error) => {
      const raw = { type, error };
      const events = parseCodexLine(JSON.stringify(raw), "session-1");

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "session.failed",
        sessionId: "session-1",
        error: "Codex turn failed",
        failure: {
          code: "UNKNOWN",
          blame: "harness",
          retryable: true,
        },
        raw,
      });
    },
  );

  it("populates structured failure on turn.completed with error or failed status", () => {
    const withError = parseCodexLine(
      JSON.stringify({
        type: "turn.completed",
        error: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro).",
      }),
      "session-1",
    );
    const failedFromError = withError.find((e) => e.type === "session.failed") as any;
    expect(failedFromError?.failure).toMatchObject({
      code: "USAGE_LIMIT",
      blame: "infra",
      retryable: true,
    });

    const withFailedStatus = parseCodexLine(
      JSON.stringify({
        type: "turn.completed",
        status: "failed",
      }),
      "session-1",
    );
    const failedFromStatus = withFailedStatus.find((e) => e.type === "session.failed") as any;
    expect(failedFromStatus?.failure).toMatchObject({
      code: "UNKNOWN",
      blame: "harness",
      retryable: true,
    });
  });

  it("classifies the real codex error-turn-failed fixture as one non-terminal error and one USAGE_LIMIT failure", () => {
    const raw = readFileSync(join(here, "fixtures", "codex", "error-turn-failed.jsonl"), "utf8");
    const events = raw
      .split("\n")
      .filter((line) => line.trim())
      .flatMap((line) => parseCodexLine(line, "session-1"));

    const nonTerminalErrors = events.filter((e) => e.type === "error");
    const failures = events.filter((e) => e.type === "session.failed") as any[];
    expect(nonTerminalErrors).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].failure).toMatchObject({
      code: "USAGE_LIMIT",
      blame: "infra",
      retryable: true,
    });
  });

  // TIER-01: the agent's own message can quote a limit notice (a doc it read,
  // a test fixture, the user's report). Only a failure frame may descend the
  // tier ladder, so an agent_message carrying that text stays a message.
  it("keeps an agent message that quotes a usage limit as plain output", () => {
    const raw = {
      type: "item.completed",
      item: {
        id: "item_1",
        type: "agent_message",
        text: "The upstream error was: You've hit your usage limit. Resets in 3h.",
      },
    };
    const events = parseCodexLine(JSON.stringify(raw), "session-1");

    expect(events.map((event) => event.type)).toEqual(["message", "text.delta"]);
    expect(events.some((event) => event.type === "session.failed")).toBe(false);
  });
});
