import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionFallbackEvent } from "../src/core/events.js";

const request = vi.fn();

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = vi.fn(async () => {});
    request = request;
  },
}));

const { registerShowCommand } = await import("../src/cli/commands/show.js");

function runShow(argv: string[]) {
  const program = new Command();
  program.exitOverride();
  registerShowCommand(program);
  return program.parseAsync(["node", "codedeck", "show", ...argv]);
}

let output: string[];

beforeEach(() => {
  output = [];
  request.mockReset();
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    output.push(args.join(" "));
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const baseSession = {
  id: "abcd1234ef567890",
  agent: "opencode",
  model: "deepseek-r1",
  status: "completed",
  cwd: "/tmp/work",
  createdAt: new Date(Date.now() - 60_000).toISOString(),
};

const sampleFallbacks: SessionFallbackEvent[] = [
  {
    type: "session.fallback",
    sessionId: baseSession.id,
    timestamp: "2026-01-01T10:00:00.000Z",
    from: { harness: "claude", model: "claude-opus-4" },
    to: { harness: "codex", model: "gpt-5" },
    reason: "COOLDOWN",
    tier: 1,
  },
  {
    type: "session.fallback",
    sessionId: baseSession.id,
    timestamp: "2026-01-01T10:05:00.000Z",
    from: { harness: "codex", model: "gpt-5" },
    to: { harness: "opencode", model: "deepseek-r1" },
    reason: "USAGE_LIMIT",
    tier: 2,
  },
];

describe("codedeck show tiers (TIER-17)", () => {
  it("lists fallback transitions in order with reasons in human output", async () => {
    request.mockResolvedValue({
      session: baseSession,
      events: [],
      eventCount: 2,
      fallbacks: sampleFallbacks,
    });

    await runShow([baseSession.id]);
    const text = output.join("\n");

    expect(text).toContain("Tiers:");
    const first = text.indexOf("claude/claude-opus-4 -> codex/gpt-5 (COOLDOWN)");
    const second = text.indexOf("codex/gpt-5 -> opencode/deepseek-r1 (USAGE_LIMIT)");
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
  });

  it("keeps fallbacks in --json output", async () => {
    request.mockResolvedValue({
      session: baseSession,
      events: [],
      eventCount: 2,
      fallbacks: sampleFallbacks,
    });

    await runShow([baseSession.id, "--json"]);
    const parsed = JSON.parse(output.join("\n"));

    expect(parsed.fallbacks).toEqual(sampleFallbacks);
  });

  it("leaves human output unchanged when a session has no fallbacks", async () => {
    request.mockResolvedValue({
      session: { ...baseSession, agent: "claude", model: "claude-opus-4" },
      events: [],
      eventCount: 0,
    });

    await runShow([baseSession.id]);
    const text = output.join("\n");

    expect(text).not.toContain("Tiers");
    expect(text).toContain("Session       abcd1234");
    expect(text).toContain("Agent         claude");
  });
});

describe("codedeck show usage limit wait (LIMIT-19)", () => {
  const retryAt = "2026-12-20T04:00:01.000Z";

  it("prints when a waiting session goes on, and only then", async () => {
    request.mockResolvedValue({ session: { ...baseSession, status: "idle", retryAt }, events: [], eventCount: 0 });
    await runShow([baseSession.id]);
    expect(output).toContain(`Retry at      ${new Date(retryAt).toLocaleString()} (usage limit)`);

    output.length = 0;
    request.mockResolvedValue({ session: baseSession, events: [], eventCount: 0 });
    await runShow([baseSession.id]);
    expect(output.join("\n")).not.toContain("Retry at");
  });
});
