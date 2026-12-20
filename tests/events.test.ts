import { describe, it, expect } from "vitest";
import { parseClaudeLine } from "../src/drivers/claude/parser.js";
import { parseCodexLine } from "../src/drivers/codex/parser.js";
import {
  createEvent,
  isTerminalEvent,
  type AgentEvent,
  type SessionFallbackEvent,
} from "../src/core/events.js";

describe("Claude parser", () => {
  it("parses system init to session.started", () => {
    const line = JSON.stringify({ type: "system", subtype: "init", session_id: "abc123", model: "claude-opus-5", cwd: "/tmp" });
    const evs = parseClaudeLine(line, "sess1");
    expect(evs.some(e => e.type === "session.started")).toBe(true);
    const s = evs.find(e => e.type === "session.started") as any;
    expect(s.nativeSessionId).toBe("abc123");
  });

  it("parses assistant message", () => {
    const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hello" }] }, session_id: "abc" });
    const evs = parseClaudeLine(line, "sess1");
    expect(evs.some(e => e.type === "message" && (e as any).content === "hello")).toBe(true);
  });

  it("parses result completed with usage", () => {
    const line = JSON.stringify({ type: "result", subtype: "success", result: "done", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01 });
    const evs = parseClaudeLine(line, "s1");
    expect(evs.some(e => e.type === "usage.updated")).toBe(true);
    expect(evs.some(e => e.type === "session.completed")).toBe(true);
  });

  it("sums cache_read_input_tokens and cache_creation_input_tokens into cachedTokens", () => {
    const line = JSON.stringify({
      type: "result",
      subtype: "success",
      result: "done",
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 200,
      },
      total_cost_usd: 0.05,
    });
    const evs = parseClaudeLine(line, "s1");
    const usageEv = evs.find((e) => e.type === "usage.updated") as any;
    expect(usageEv.usage.cachedTokens).toBe(500);
  });

  it("preserves raw", () => {
    const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } });
    const evs = parseClaudeLine(line, "s1");
    expect((evs[0] as any).raw).toBeDefined();
  });
});

describe("Codex parser", () => {
  it("parses thread.started", () => {
    const evs = parseCodexLine(JSON.stringify({ type: "thread.started", thread_id: "tid123" }), "s1");
    expect(evs[0].type).toBe("session.started");
    expect((evs[0] as any).nativeSessionId).toBe("tid123");
  });

  it("parses item.completed agent_message", () => {
    const evs = parseCodexLine(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "4" } }), "s1");
    expect(evs.some(e => e.type === "message" && (e as any).content === "4")).toBe(true);
  });

  it("parses turn.completed usage", () => {
    const evs = parseCodexLine(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 10 } }), "s1");
    expect(evs.some(e => e.type === "usage.updated")).toBe(true);
  });

  it("parses item.completed file_change into one event per path", () => {
    const line = JSON.stringify({ type: "item.completed", item: { id: "i1", type: "file_change", status: "completed", changes: [{ path: "/repo/src/a.ts", kind: "update" }, { path: "/repo/src/b.ts", kind: "add" }] } });
    const evs = parseCodexLine(line, "s1");
    const changed = evs.filter((e) => e.type === "file.changed");
    expect(changed.map((e) => e.type === "file.changed" ? e.path : "")).toEqual(["/repo/src/a.ts", "/repo/src/b.ts"]);
    expect(changed.map((e) => e.type === "file.changed" ? e.change : "")).toEqual(["modified", "created"]);
    expect(changed.some((e) => e.type === "file.changed" && e.path === "unknown")).toBe(false);
  });

  it("emits nothing for file_change without paths", () => {
    const started = parseCodexLine(JSON.stringify({ type: "item.started", item: { id: "i2", type: "file_change" } }), "s1");
    expect(started.some(e => e.type === "file.changed")).toBe(false);
    const empty = parseCodexLine(JSON.stringify({ type: "item.completed", item: { id: "i3", type: "file_change", changes: [] } }), "s1");
    expect(empty.some(e => e.type === "file.changed")).toBe(false);
  });
});

describe("session.fallback event", () => {
  it("supports SessionFallbackEvent as a non-terminal AgentEvent", () => {
    const usageLimitFallback = createEvent<SessionFallbackEvent>({
      type: "session.fallback",
      sessionId: "s1",
      from: { harness: "codex", model: "gpt-5" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 1,
    });
    const cooldownFallback = createEvent<SessionFallbackEvent>({
      type: "session.fallback",
      sessionId: "s1",
      from: { harness: "codex", model: "gpt-5" },
      to: { harness: "claude", model: "sonnet" },
      reason: "COOLDOWN",
      tier: 2,
    });
    const events: AgentEvent[] = [usageLimitFallback, cooldownFallback];

    expect(events[0].type).toBe("session.fallback");
    expect(usageLimitFallback.from).toEqual({ harness: "codex", model: "gpt-5" });
    expect(usageLimitFallback.to).toEqual({ harness: "opencode", model: "deepseek-r1" });
    expect(usageLimitFallback.reason).toBe("USAGE_LIMIT");
    expect(usageLimitFallback.tier).toBe(1);
    expect(cooldownFallback.reason).toBe("COOLDOWN");
    expect(cooldownFallback.tier).toBe(2);
    expect(isTerminalEvent(usageLimitFallback)).toBe(false);
    expect(isTerminalEvent(cooldownFallback)).toBe(false);
  });
});
