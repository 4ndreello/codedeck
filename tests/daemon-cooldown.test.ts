import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import { getRegistry } from "../src/drivers/registry.js";
import type { AgentDriver, DriverSession, StartOptions } from "../src/core/driver.js";
import type { AgentEvent, SessionFallbackEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
import type { AgentId } from "../src/core/session.js";
import {
  fakeSocket,
  makeTempDir,
  removeTempDir,
  restoreEnv,
  seam,
} from "./helpers/daemon-seam.js";

let codedeckDir: string;
let configDir: string;
let workDir: string;
let origCodedeckDir: string | undefined;
let origConfigDir: string | undefined;
let daemon: Daemon | undefined;
let savedDrivers: Map<AgentId, AgentDriver>;

function writeConfig(config: unknown): void {
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify(config, null, 2));
}

function makeFakeDriver(
  id: AgentId,
  opts: {
    eventsForStart?: (start: StartOptions, attempt: number) => AsyncIterable<AgentEvent> | AgentEvent[];
  } = {},
) {
  const starts: StartOptions[] = [];
  const handles = new Map<string, { nativeSessionId?: string; done?: boolean; drained?: boolean }>();
  const eventQueues = new Map<string, AsyncIterable<AgentEvent> | AgentEvent[]>();
  let startCount = 0;

  const driver: AgentDriver = {
    id,
    displayName: id,
    capabilities: () => ({
      resume: true,
      streamEvents: true,
      sandbox: id === "codex",
    }),
    detect: async () => ({ installed: true }),
    start: async (start: StartOptions): Promise<DriverSession> => {
      startCount += 1;
      starts.push(start);
      const nativeSessionId = `${id}-native-${startCount}`;
      handles.set(start.sessionId, { nativeSessionId, done: false, drained: false });
      eventQueues.set(start.sessionId, opts.eventsForStart?.(start, startCount) ?? []);
      return {
        id: start.sessionId,
        nativeSessionId,
        cwd: start.cwd,
        runId: start.runId,
        model: start.model,
        effort: start.effort,
      };
    },
    send: async () => {},
    stop: async () => {},
    getHandle: (sessionId: string) => handles.get(sessionId),
    async *events(session: DriverSession): AsyncIterable<AgentEvent> {
      const queued = eventQueues.get(session.id) ?? [];
      eventQueues.delete(session.id);
      try {
        for await (const ev of queued) {
          yield ev;
        }
      } finally {
        const h = handles.get(session.id);
        if (h) {
          h.done = true;
          h.drained = true;
        }
      }
    },
  };

  return { driver, starts };
}

function registerDriver(driver: AgentDriver): void {
  const reg = getRegistry() as unknown as { drivers: Map<AgentId, AgentDriver> };
  reg.drivers.set(driver.id, driver);
}

async function rpc(d: Daemon, method: string, params: unknown = {}): Promise<any> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: `req-${Math.random()}`, method, params }, socket);
  const parsed = JSON.parse(writes[0]!);
  if (parsed.error) throw new Error(`RPC ${method} failed: ${JSON.stringify(parsed.error)}`);
  return parsed.result;
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for: ${label}`);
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

beforeEach(() => {
  origCodedeckDir = process.env.CODEDECK_DIR;
  origConfigDir = process.env.CODEDECK_CONFIG_DIR;
  codedeckDir = makeTempDir("codedeck-daemon-cooldown-");
  configDir = makeTempDir("codedeck-config-cooldown-");
  workDir = makeTempDir("codedeck-work-cooldown-");
  process.env.CODEDECK_DIR = codedeckDir;
  process.env.CODEDECK_CONFIG_DIR = configDir;
  const reg = getRegistry() as unknown as { drivers: Map<AgentId, AgentDriver> };
  savedDrivers = new Map(reg.drivers);
});

afterEach(() => {
  vi.useRealTimers();
  closeDaemon(daemon);
  daemon = undefined;
  const reg = getRegistry() as unknown as { drivers: Map<AgentId, AgentDriver> };
  reg.drivers.clear();
  for (const [k, v] of savedDrivers) reg.drivers.set(k, v);
  restoreEnv("CODEDECK_DIR", origCodedeckDir);
  restoreEnv("CODEDECK_CONFIG_DIR", origConfigDir);
  removeTempDir(codedeckDir);
  removeTempDir(configDir);
  removeTempDir(workDir);
});

describe("Daemon harness cooldowns (TIER-14..TIER-16)", () => {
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
    registerDriver(claude.driver);
    writeConfig({
      agents: {
        general: { harness: "claude", model: "claude-opus", effort: "high" },
      },
    });

    daemon = new Daemon();
    const created = await rpc(daemon, "session.create", {
      prompt: "do work",
      rawPrompt: "do work",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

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
    registerDriver(codex.driver);
    writeConfig({
      tiers: { cooldownMinutes: 25 },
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
    let count = 0;

    const claude = makeFakeDriver("claude", {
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
    registerDriver(claude.driver);
    writeConfig({
      agents: {
        general: { harness: "claude", model: "claude-opus", effort: "high" },
      },
    });

    daemon = new Daemon();
    const [first, second] = await Promise.all([
      rpc(daemon, "session.create", {
        prompt: "first",
        role: "general",
        agent: "claude",
        model: "claude-opus",
        effort: "high",
        cwd: workDir,
        noWorktree: true,
      }),
      rpc(daemon, "session.create", {
        prompt: "second",
        role: "general",
        agent: "claude",
        model: "claude-opus",
        effort: "high",
        cwd: workDir,
        noWorktree: true,
      }),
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
    const opencode = makeFakeDriver("opencode", {
      eventsForStart: (start) => [
        {
          type: "session.completed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          reason: "completed",
        },
      ],
    });
    registerDriver(claude.driver);
    registerDriver(opencode.driver);
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek/r1" }],
        },
      },
    });

    daemon = new Daemon();
    const first = await rpc(daemon, "session.create", {
      prompt: "first run",
      rawPrompt: "first run",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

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

    const second = await rpc(daemon, "session.create", {
      prompt: "second run",
      rawPrompt: "second run",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await waitFor(
      () => seam(daemon!).sessions.get(second.session.id)?.status === "completed",
      "second run to complete on opencode",
    );

    expect(claude.starts).toHaveLength(1);
    expect(opencode.starts).toHaveLength(2);
    expect(opencode.starts[1].model).toBe("deepseek/r1");
    expect(opencode.starts[1].effort).toBeUndefined();
    expect(second.session.agent).toBe("opencode");
    expect(second.session.model).toBe("deepseek/r1");
    expect(second.session.effort).toBeUndefined();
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
    registerDriver(opencode.driver);
    registerDriver(codex.driver);
    writeConfig({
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
    let count = 0;

    const claude = makeFakeDriver("claude", {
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
    const opencode = makeFakeDriver("opencode", {
      eventsForStart: (start) => [
        {
          type: "session.completed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          reason: "completed",
        },
      ],
    });
    registerDriver(claude.driver);
    registerDriver(opencode.driver);
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek/r1" }],
        },
      },
    });

    daemon = new Daemon();
    const create = () =>
      rpc(daemon, "session.create", {
        prompt: "concurrent",
        role: "general",
        agent: "claude",
        model: "claude-opus",
        effort: "high",
        cwd: workDir,
        noWorktree: true,
      });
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
    const claude = makeFakeDriver("claude", {
      eventsForStart: (start) => [
        {
          type: "session.completed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          reason: "completed",
        },
      ],
    });
    const opencode = makeFakeDriver("opencode");
    registerDriver(claude.driver);
    registerDriver(opencode.driver);
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [{ harness: "opencode", model: "deepseek/r1" }],
        },
      },
    });

    daemon = new Daemon();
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
    const claude = makeFakeDriver("claude", {
      eventsForStart: (start) => [
        {
          type: "session.completed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          reason: "completed",
        },
      ],
    });
    const codex = makeFakeDriver("codex");
    registerDriver(claude.driver);
    registerDriver(codex.driver);
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          effort: "high",
          fallbacks: [{ harness: "codex", model: "gpt-5" }],
        },
      },
    });

    daemon = new Daemon();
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

    const created = await rpc(daemon, "session.create", {
      prompt: "all cooled",
      role: "general",
      agent: "claude",
      model: "claude-opus",
      effort: "high",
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
    const codex = makeFakeDriver("codex", {
      eventsForStart: (start) => [
        {
          type: "session.completed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          reason: "completed",
        },
      ],
    });
    registerDriver(codex.driver);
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
