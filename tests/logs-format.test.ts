import { describe, expect, it } from "vitest";
import { formatEvent } from "../src/cli/commands/logs.js";

describe("formatEvent", () => {
  it("prints full assistant and user messages", () => {
    const content = "m".repeat(1200);

    for (const role of ["assistant", "user"]) {
      const formatted = formatEvent({
        type: "message",
        timestamp: "2026-09-25T12:00:00.000Z",
        role,
        content,
      });

      expect(formatted.endsWith(content)).toBe(true);
    }
  });

  it("keeps tool.completed output truncated to 200 characters", () => {
    const output = "x".repeat(300);
    const formatted = formatEvent({
      type: "tool.completed",
      timestamp: "2026-09-25T12:00:00.000Z",
      tool: { name: "read", success: true, output },
    });

    expect(formatted.endsWith(output.slice(0, 200))).toBe(true);
    expect(formatted).not.toContain(output);
  });

  it("formats session.waiting with the local retry time and the attempt", () => {
    const at = new Date(Date.now() + 60 * 60 * 1000);
    const formatted = formatEvent({
      type: "session.waiting", timestamp: new Date().toISOString(),
      reason: "USAGE_LIMIT", until: at.toISOString(), attempt: 2, since: new Date().toISOString(),
    });
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    expect(formatted).toContain(`Usage limit: retrying at ${time} (attempt 2)`);
  });

  it("formats session.fallback with tier, from, to and reason", () => {
    for (const reason of ["USAGE_LIMIT", "COOLDOWN"] as const) {
      const formatted = formatEvent({
        type: "session.fallback",
        timestamp: "2026-09-25T12:00:00.000Z",
        from: { harness: "claude", model: "claude-opus-4" },
        to: { harness: "opencode", model: "deepseek-r1" },
        reason,
        tier: 1,
      });

      expect(formatted).toContain("tier 1");
      expect(formatted).toContain("claude/claude-opus-4");
      expect(formatted).toContain("opencode/deepseek-r1");
      expect(formatted).toContain(reason);
    }
  });
});
