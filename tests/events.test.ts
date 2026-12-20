import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseClaudeLine } from "../src/drivers/claude/parser.js";
import { parseCodexLine } from "../src/drivers/codex/parser.js";
import {
  createEvent,
  isTerminalEvent,
  type AgentEvent,
  type SessionFallbackEvent,
} from "../src/core/events.js";
import { Database } from "../src/store/database.js";
import { EventStore } from "../src/store/events.js";
import { SessionStore } from "../src/store/sessions.js";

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

describe("EventStore fallback history queries", () => {
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "events-fallback-"));
    const db = new Database(path.join(dir, "test.db"));
    const handle = db.getHandle();
    const sessions = new SessionStore(handle);
    const events = new EventStore(handle);
    const now = new Date("2026-12-19T12:00:00.000Z");
    const seed = (id: string) => {
      sessions.create({ id, agent: "codex", status: "working", cwd: dir, createdAt: now, updatedAt: now });
    };
    const cleanup = () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    };
    return { handle, events, seed, cleanup };
  }

  it("listAll returns more than 200 events in ascending sequence order", () => {
    const { events, seed, cleanup } = setup();
    try {
      seed("s-all");
      for (let i = 1; i <= 205; i++) {
        events.append(
          "s-all",
          createEvent({ type: "message", sessionId: "s-all", role: "assistant", content: `msg-${i}` }),
        );
      }
      const all = events.listAll("s-all");
      expect(all).toHaveLength(205);
      expect((all[0] as any).content).toBe("msg-1");
      expect((all[204] as any).content).toBe("msg-205");
    } finally {
      cleanup();
    }
  });

  it("listTail returns the newest events of every type in ascending sequence order", () => {
    const { events, seed, cleanup } = setup();
    try {
      seed("s-tail");
      for (let i = 1; i <= 8; i++) {
        events.append(
          "s-tail",
          createEvent({ type: "message", sessionId: "s-tail", role: "assistant", content: `msg-${i}` }),
        );
      }
      events.append("s-tail", createEvent({ type: "text.delta", sessionId: "s-tail", delta: "tick" }));
      events.append("s-tail", createEvent({ type: "session.completed", sessionId: "s-tail", reason: "completed" }));

      const tail = events.listTail("s-tail", 4);
      expect(tail.map((e) => e.type)).toEqual(["message", "message", "text.delta", "session.completed"]);
      expect(tail.slice(0, 2).map((e) => (e as any).content)).toEqual(["msg-7", "msg-8"]);
      expect(events.listTail("s-tail", 100)).toHaveLength(10);
    } finally {
      cleanup();
    }
  });

  it("listByType returns only matching events in ascending sequence order", () => {
    const { events, seed, cleanup } = setup();
    try {
      seed("s-type");
      events.append("s-type", createEvent({ type: "message", sessionId: "s-type", role: "assistant", content: "hi" }));
      events.append(
        "s-type",
        createEvent<SessionFallbackEvent>({
          type: "session.fallback",
          sessionId: "s-type",
          from: { harness: "claude", model: "opus" },
          to: { harness: "opencode", model: "deepseek-r1" },
          reason: "USAGE_LIMIT",
          tier: 1,
        }),
      );
      events.append("s-type", createEvent({ type: "message", sessionId: "s-type", role: "assistant", content: "after" }));
      events.append(
        "s-type",
        createEvent<SessionFallbackEvent>({
          type: "session.fallback",
          sessionId: "s-type",
          from: { harness: "opencode", model: "deepseek-r1" },
          to: { harness: "codex", model: "gpt-5" },
          reason: "USAGE_LIMIT",
          tier: 2,
        }),
      );

      const fallbacks = events.listByType("s-type", "session.fallback") as SessionFallbackEvent[];
      expect(fallbacks).toHaveLength(2);
      expect(fallbacks.map((f) => f.tier)).toEqual([1, 2]);
      expect(fallbacks.map((f) => f.from.harness)).toEqual(["claude", "opencode"]);
    } finally {
      cleanup();
    }
  });

  it("listFirstFallbackBySession returns the earliest fallback from per session in one SQL query", () => {
    const { handle, events, seed, cleanup } = setup();
    try {
      seed("s-1");
      seed("s-2");
      seed("s-none");
      events.append(
        "s-1",
        createEvent<SessionFallbackEvent>({
          type: "session.fallback",
          sessionId: "s-1",
          from: { harness: "claude", model: "opus" },
          to: { harness: "opencode", model: "deepseek-r1" },
          reason: "COOLDOWN",
          tier: 1,
        }),
      );
      events.append(
        "s-1",
        createEvent<SessionFallbackEvent>({
          type: "session.fallback",
          sessionId: "s-1",
          from: { harness: "opencode", model: "deepseek-r1" },
          to: { harness: "codex", model: "gpt-5" },
          reason: "USAGE_LIMIT",
          tier: 2,
        }),
      );
      events.append(
        "s-2",
        createEvent<SessionFallbackEvent>({
          type: "session.fallback",
          sessionId: "s-2",
          from: { harness: "antigravity", model: "gemini" },
          to: { harness: "codex", model: "gpt-5" },
          reason: "USAGE_LIMIT",
          tier: 1,
        }),
      );

      const prepareSpy = vi.spyOn(handle, "prepare");
      expect(events.listFirstFallbackBySession([])).toEqual(new Map());
      expect(prepareSpy).not.toHaveBeenCalled();

      const firstMap = events.listFirstFallbackBySession(["s-1", "s-2", "s-none"]);
      expect(prepareSpy).toHaveBeenCalledTimes(1);
      expect(firstMap.get("s-1")).toEqual({ from: { harness: "claude", model: "opus" } });
      expect(firstMap.get("s-2")).toEqual({ from: { harness: "antigravity", model: "gemini" } });
      expect(firstMap.has("s-none")).toBe(false);
    } finally {
      cleanup();
    }
  });
});
