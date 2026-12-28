import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentEvent, SessionFallbackEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
import type { AgentId } from "../src/core/session.js";
import { getRegistry } from "../src/drivers/registry.js";
import {
  fakeSocket,
  seam,
} from "./helpers/daemon-seam.js";

import { tierEnvironment, roleConfig, sessionParams, makeFakeDriver, registerDrivers, usageLimitEvent, waitFor } from "./helpers/tier-daemon.js";

let env: ReturnType<typeof tierEnvironment>;
let workDir: string;
let daemon: Daemon | undefined;

async function rpc(d: Daemon, method: string, params: unknown = {}): Promise<any> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: `req-${Math.random()}`, method, params }, socket);
  const parsed = JSON.parse(writes[0]!);
  if (parsed.error) throw new Error(`RPC ${method} failed: ${JSON.stringify(parsed.error)}`);
  return parsed.result;
}

function closeDaemon(d: Daemon | undefined): void {
  if (!d) return;
  try {
    (d as unknown as { shuttingDown: boolean }).shuttingDown = true;
  } catch {}
  try {
    seam(d).db.close();
  } catch {}
}

function cooldownSession(prompt: string, rawPrompt?: string) {
  return sessionParams(workDir, {
    prompt, ...(rawPrompt === undefined ? {} : { rawPrompt }),
    role: "general", agent: "claude", model: "claude-opus", effort: "high",
  });
}

function concurrentLimitDriver(later: string, earlier: string) {
  let count = 0;

  return makeFakeDriver("claude", {
    eventsForStart: (start) => {
      count += 1;
      const resetsAt = count === 1 ? later : earlier;
      return [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          error: "quota reached",
          failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, resetsAt },
        },
      ];
    },
  });
}

function cooldownCompletedDriver(id: AgentId) {
  return makeFakeDriver(id, {
    eventsForStart: (start) => [{
      type: "session.completed", sessionId: start.sessionId,
      timestamp: new Date().toISOString(), reason: "completed",
    }],
  });
}

beforeEach(() => {
  env = tierEnvironment("daemon-cooldown");
  workDir = env.workDir;
  // Only the cooldowns in the doctor result are under test. The real detectAll
  // runs every installed harness's --version, which under a loaded full run
  // took longer than the test timeout.
  vi.spyOn(getRegistry(), "detectAll").mockResolvedValue({} as never);
});

afterEach(() => {
  vi.useRealTimers();
  closeDaemon(daemon);
  daemon = undefined;
  env.cleanup();
});

describe("Daemon harness cooldowns (TIER-14..TIER-16)", () => {
  it("links a card and its child when the primary tier is in cooldown", async () => {
    const until = new Date(Date.now() + 60 * 60_000);
    registerDrivers(makeFakeDriver("claude"), cooldownCompletedDriver("opencode"));
    daemon = env.startRole({
      harness: "claude", model: "claude-opus", effort: "high",
      fallbacks: [{ harness: "opencode", model: "deepseek/r1" }],
    });
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "claude", until, "USAGE_LIMIT",
    );
    const { card } = await rpc(daemon, "board.add", {
      project: workDir, title: "Fallback work", author: "human",
    });

    const parent = await rpc(daemon, "session.create", {
      ...cooldownSession("parent"), cardId: card.id,
    });

    expect(parent.skippedTiers).toEqual([
      { harness: "claude", model: "claude-opus", until: until.toISOString() },
    ]);
    expect(parent.session.agent).toBe("opencode");
    expect(parent.session.cardId).toBe(card.id);
    expect(seam(daemon).sessions.get(parent.session.id)?.cardId).toBe(card.id);
    expect(seam(daemon).board.get(card.id).stage).toBe("doing");
    const events = () => seam(daemon!).board.log(card.id).map(({ type, author, data }) => ({ type, author, data }));
    expect(events()).toEqual([
      { type: "created", author: "human", data: {} },
      { type: "session_linked", author: "system", data: { sessionId: parent.session.id } },
      { type: "stage_changed", author: "system", data: { from: "backlog", to: "doing" } },
    ]);

    const child = await rpc(daemon, "session.create", {
      ...cooldownSession("child"), parentId: parent.session.id,
    });
    expect(child.skippedTiers).toEqual(parent.skippedTiers);
    expect(child.session.agent).toBe("opencode");
    expect(child.session.cardId).toBe(card.id);
    expect(seam(daemon).sessions.get(child.session.id)?.cardId).toBe(card.id);
    expect(events()).toEqual([
      { type: "created", author: "human", data: {} },
      { type: "session_linked", author: "system", data: { sessionId: parent.session.id } },
      { type: "stage_changed", author: "system", data: { from: "backlog", to: "doing" } },
      { type: "session_linked", author: "system", data: { sessionId: child.session.id } },
    ]);
    await waitFor(() => seam(daemon!).sessions.get(child.session.id)?.status === "completed", "child completion");
  });

  it("marks cooldown until resetsAt on USAGE_LIMIT even with no fallback and exposes it in doctor", async () => {
    const resetsAt = new Date(Date.now() + 90 * 60_000).toISOString();
    const failure: FailureInfo = {
      code: "USAGE_LIMIT",
      blame: "infra",
      retryable: true,
      resetsAt,
    };
    const claude = makeFakeDriver("claude", {
      eventsForStart: (start) => [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          error: "Individual quota reached",
          failure,
        },
      ],
    });
    registerDrivers(claude);
    env.writeConfig(roleConfig({ harness: "claude", model: "claude-opus", effort: "high" }));

    daemon = new Daemon();
    const created = await rpc(daemon, "session.create", cooldownSession("do work", "do work"));

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "failed",
      "session to fail with USAGE_LIMIT",
    );

    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toEqual([
      expect.objectContaining({
        harness: "claude",
        until: resetsAt,
        reason: "USAGE_LIMIT",
      }),
    ]);
  });

  it("limits only the opencode provider that hit the limit, and clears only that one", async () => {
    let limited = true;
    const opencode = makeFakeDriver("opencode", {
      eventsForStart: (start) => limited
        ? [usageLimitEvent(start.sessionId)]
        : [{
            type: "session.completed", sessionId: start.sessionId,
            timestamp: new Date().toISOString(), reason: "completed",
          }],
    });
    registerDrivers(opencode, cooldownCompletedDriver("codex"));
    daemon = env.startRole({
      harness: "opencode", model: "opencode-go/glm-5", effort: "high",
      fallbacks: [{ harness: "opencode", model: "openrouter/deepseek-v4" }],
    });
    const direct = (model: string) => rpc(daemon!, "session.create", {
      prompt: "go", agent: "opencode", model, cwd: workDir, noWorktree: true,
    });
    const settled = async (id: string, status: string) =>
      waitFor(() => seam(daemon!).sessions.get(id)?.status === status, `${id} to be ${status}`);
    const cooling = async () => (await rpc(daemon!, "doctor", {})).cooldowns.map((c: any) => [c.harness, c.provider]);

    await settled((await direct("opencode-go/glm-5")).session.id, "failed");
    expect(await cooling()).toEqual([["opencode", "opencode-go"]]);

    limited = false;
    const viaRole = await rpc(daemon, "session.create", cooldownSession("work", "work"));
    expect(viaRole.session.model).toBe("openrouter/deepseek-v4");
    expect(viaRole.skippedTiers).toMatchObject([{ harness: "opencode", model: "opencode-go/glm-5" }]);
    await settled(viaRole.session.id, "completed");
    expect(await cooling()).toEqual([["opencode", "opencode-go"]]);

    await settled((await direct("opencode-go/glm-5")).session.id, "completed");
    expect(await cooling()).toEqual([]);
  });

  it("uses tiers.cooldownMinutes (default 60) when USAGE_LIMIT omits resetsAt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date("2026-12-19T22:00:00.000Z");
    vi.setSystemTime(now);

    const codex = makeFakeDriver("codex", {
      eventsForStart: (start) => [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: now.toISOString(),
          error: "Usage limit reached",
          failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true },
        },
      ],
    });
    registerDrivers(codex);
    env.writeConfig({
      tiers: { cooldownMinutes: 25 },
      limitRetry: { enabled: false },
      agents: {
        general: { harness: "codex", model: "gpt-5", effort: "high" },
      },
    });

    daemon = new Daemon();
    const created = await rpc(daemon, "session.create", {
      prompt: "do work",
      role: "general",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "failed",
      "codex session to fail",
    );

    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toEqual([
      expect.objectContaining({
        harness: "codex",
        until: new Date(now.getTime() + 25 * 60_000).toISOString(),
        reason: "USAGE_LIMIT",
      }),
    ]);
  });

  it("keeps the latest resetsAt when two workers hit USAGE_LIMIT concurrently", async () => {
    const earlier = new Date(Date.now() + 30 * 60_000).toISOString();
    const later = new Date(Date.now() + 120 * 60_000).toISOString();
    const claude = concurrentLimitDriver(later, earlier);
    registerDrivers(claude);
    env.writeConfig(roleConfig({ harness: "claude", model: "claude-opus", effort: "high" }));

    daemon = new Daemon();
    const [first, second] = await Promise.all([
      rpc(daemon, "session.create", cooldownSession("first")),
      rpc(daemon, "session.create", cooldownSession("second")),
    ]);

    await waitFor(
      () =>
        seam(daemon!).sessions.get(first.session.id)?.status === "failed" &&
        seam(daemon!).sessions.get(second.session.id)?.status === "failed",
      "both workers to fail",
    );

    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toHaveLength(1);
    expect(doc.cooldowns[0]).toMatchObject({ harness: "claude", until: later });
  });

  it("skips a cooled-down primary tier on session.create, records COOLDOWN fallback, returns skippedTiers, and preserves cooldown across restart", async () => {
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const claude = makeFakeDriver("claude", {
      eventsForStart: (start) => [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          error: "quota reached",
          failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, resetsAt },
        },
      ],
    });
    const opencode = cooldownCompletedDriver("opencode");
    registerDrivers(claude, opencode);
    daemon = env.startRole({ harness: "claude", model: "claude-opus", effort: "high", fallbacks: [{ harness: "opencode", model: "deepseek/r1" }] });
    const first = await rpc(daemon, "session.create", cooldownSession("first run", "first run"));

    await waitFor(
      () => seam(daemon!).sessions.get(first.session.id)?.status === "completed",
      "first run to fall back and complete",
    );
    expect(claude.starts).toHaveLength(1);
    expect(opencode.starts).toHaveLength(1);

    // Simulate daemon restart against the same CODEDECK_DIR.
    closeDaemon(daemon);
    daemon = new Daemon();

    const docAfterRestart = await rpc(daemon, "doctor", {});
    expect(docAfterRestart.cooldowns).toEqual([
      expect.objectContaining({ harness: "claude", until: resetsAt }),
    ]);

    const second = await rpc(daemon, "session.create", cooldownSession("second run", "second run"));

    await waitFor(
      () => seam(daemon!).sessions.get(second.session.id)?.status === "completed",
      "second run to complete on opencode",
    );

    expect(claude.starts).toHaveLength(1);
    expect(opencode.starts).toHaveLength(2);
    expect(opencode.starts[1].model).toBe("deepseek/r1");
    expect(opencode.starts[1].effort).toBe("high");
    expect(second.session.agent).toBe("opencode");
    expect(second.session.model).toBe("deepseek/r1");
    expect(second.session.effort).toBe("high");
    expect(second.skippedTiers).toEqual([
      { harness: "claude", model: "claude-opus", until: resetsAt },
    ]);

    const fallbacks = seam(daemon)
      .events.listByType(second.session.id, "session.fallback") as SessionFallbackEvent[];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toMatchObject({
      type: "session.fallback",
      from: { harness: "claude", model: "claude-opus" },
      to: { harness: "opencode", model: "deepseek/r1" },
      reason: "COOLDOWN",
      tier: 1,
    });
  });

  // TIER-11: `failure.detail` lists the tiers that actually ran. A tier
  // skipped for cooldown never executed, so it must not appear as tried.
  it("lists only the attempted tiers in failure.detail when the primary was skipped for cooldown", async () => {
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const usageLimit = (sessionId: string): AgentEvent => ({
      type: "session.failed",
      sessionId,
      timestamp: new Date().toISOString(),
      error: "quota reached",
      failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, resetsAt },
    });
    const opencode = makeFakeDriver("opencode", { eventsForStart: (start) => [usageLimit(start.sessionId)] });
    const codex = makeFakeDriver("codex", { eventsForStart: (start) => [usageLimit(start.sessionId)] });
    registerDrivers(opencode, codex);
    env.writeConfig({
      limitRetry: { enabled: false },
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [
            { harness: "opencode", model: "deepseek/r1" },
            { harness: "codex", model: "gpt-5" },
          ],
        },
      },
    });

    daemon = new Daemon();
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "claude",
      new Date(resetsAt),
      "USAGE_LIMIT",
    );

    const created = await rpc(daemon, "session.create", {
      prompt: "cooldown then limits",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      cwd: workDir,
      noWorktree: true,
    });
    expect(created.session.agent).toBe("opencode");

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "failed",
      "both fallback tiers to hit the limit",
    );

    const failure = seam(daemon).sessions.get(created.session.id)!.failure!;
    expect(failure.code).toBe("USAGE_LIMIT");
    expect(failure.detail).toContain("opencode/deepseek/r1 -> codex/gpt-5");
    expect(failure.detail).not.toContain("claude/claude-opus");
  });

  // TIER-14: the existing concurrent test runs a role with no fallbacks. This
  // one gives the role a second tier and proves each worker descends into it
  // independently while the cooldown keeps the later resetsAt.
  it("descends both concurrent workers into the fallback tier and keeps the later resetsAt", async () => {
    const earlier = new Date(Date.now() + 30 * 60_000).toISOString();
    const later = new Date(Date.now() + 120 * 60_000).toISOString();
    const claude = concurrentLimitDriver(later, earlier);
    const opencode = cooldownCompletedDriver("opencode");
    registerDrivers(claude, opencode);
    daemon = env.startRole({ harness: "claude", model: "claude-opus", effort: "high", fallbacks: [{ harness: "opencode", model: "deepseek/r1" }] });
    const create = () =>
      rpc(daemon, "session.create", cooldownSession("concurrent"));
    const [first, second] = await Promise.all([create(), create()]);

    await waitFor(
      () =>
        seam(daemon!).sessions.get(first.session.id)?.status === "completed" &&
        seam(daemon!).sessions.get(second.session.id)?.status === "completed",
      "both workers to complete on tier 2",
    );

    expect(claude.starts).toHaveLength(2);
    expect(opencode.starts).toHaveLength(2);
    for (const id of [first.session.id, second.session.id]) {
      const row = seam(daemon).sessions.get(id)!;
      expect(row.agent).toBe("opencode");
      expect(row.model).toBe("deepseek/r1");
      const fallbacks = seam(daemon).events.listByType(id, "session.fallback") as SessionFallbackEvent[];
      expect(fallbacks).toHaveLength(1);
      expect(fallbacks[0]).toMatchObject({ reason: "USAGE_LIMIT", tier: 1 });
    }
    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toHaveLength(1);
    expect(doc.cooldowns[0]).toMatchObject({ harness: "claude", until: later });
  });

  // TIER-14: once the cooldown expires, a new run starts on the primary tier
  // again with no skippedTiers and no session.fallback event.
  it("starts on the primary tier again after the cooldown expires", async () => {
    const claude = cooldownCompletedDriver("claude");
    const opencode = makeFakeDriver("opencode");
    registerDrivers(claude, opencode);
    daemon = env.startRole({ harness: "claude", model: "claude-opus", fallbacks: [{ harness: "opencode", model: "deepseek/r1" }] });
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "claude",
      new Date(Date.now() - 60_000),
      "USAGE_LIMIT",
    );

    const created = await rpc(daemon, "session.create", {
      prompt: "expired cooldown",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      cwd: workDir,
      noWorktree: true,
    });

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "completed",
      "primary run to complete",
    );

    expect(created.session.agent).toBe("claude");
    expect(created.skippedTiers).toBeUndefined();
    expect(claude.starts).toHaveLength(1);
    expect(opencode.starts).toHaveLength(0);
    expect(seam(daemon).events.listByType(created.session.id, "session.fallback")).toHaveLength(0);
  });

  it("starts from the primary tier when every tier in the role is in cooldown", async () => {
    const untilClaude = new Date(Date.now() + 60 * 60_000);
    const untilCodex = new Date(Date.now() + 90 * 60_000);
    const claude = cooldownCompletedDriver("claude");
    const codex = makeFakeDriver("codex");
    registerDrivers(claude, codex);
    daemon = env.startRole({ harness: "claude", model: "claude-opus", effort: "high", fallbacks: [{ harness: "codex", model: "gpt-5" }] });
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "claude",
      untilClaude,
      "USAGE_LIMIT",
    );
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "codex",
      untilCodex,
      "USAGE_LIMIT",
    );

    const created = await rpc(daemon, "session.create", cooldownSession("all cooled"));

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "completed",
      "primary run to complete",
    );

    expect(created.session.agent).toBe("claude");
    expect(created.skippedTiers).toBeUndefined();
    expect(claude.starts).toHaveLength(1);
    expect(codex.starts).toHaveLength(0);
    expect(seam(daemon).events.listByType(created.session.id, "session.fallback")).toHaveLength(0);
    // Completing on claude also clears claude's cooldown while leaving codex's intact.
    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toEqual([
      expect.objectContaining({ harness: "codex", until: untilCodex.toISOString() }),
    ]);
  });

  it("clears a harness cooldown when a session completes on it", async () => {
    const until = new Date(Date.now() + 60 * 60_000);
    const codex = cooldownCompletedDriver("codex");
    registerDrivers(codex);
    daemon = new Daemon();
    (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
      "codex",
      until,
      "USAGE_LIMIT",
    );

    const created = await rpc(daemon, "session.create", {
      prompt: "ok",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await waitFor(
      () => seam(daemon!).sessions.get(created.session.id)?.status === "completed",
      "session to complete",
    );

    const doc = await rpc(daemon, "doctor", {});
    expect(doc.cooldowns).toEqual([]);
  });
});
