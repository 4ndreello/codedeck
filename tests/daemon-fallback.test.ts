import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import { FALLBACK_NOTICE, buildFallbackPrompt } from "../src/daemon/fallback.js";
import { getRegistry } from "../src/drivers/registry.js";
import { parseCodexLine } from "../src/drivers/codex/parser.js";
import { withOpencodeVariant } from "../src/drivers/opencode/driver.js";
import { findCatalogModel, resolveModelEffort, type HarnessModels } from "../src/core/models.js";
import type { ReasoningEffort } from "../src/core/driver.js";
import type { RoleTier } from "../src/config/config.js";
import type { AgentDriver, DriverSession, StartOptions } from "../src/core/driver.js";
import type { AgentEvent, SessionFallbackEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
import * as roles from "../src/core/roles.js";
import { resolvePluginDir, resolveRolePrompt } from "../src/core/roles.js";
import { processStartTime } from "../src/utils/process.js";
import type { AgentId } from "../src/core/session.js";
import {
  fakeSocket,
  makeTempDir,
  removeTempDir,
  restoreEnv,
  seam,
  seed,
} from "./helpers/daemon-seam.js";

let codedeckDir: string;
let configDir: string;
let workDir: string;
let origCodedeckDir: string | undefined;
let origConfigDir: string | undefined;
let daemon: Daemon | undefined;
let savedDrivers: Map<AgentId, AgentDriver>;

const USAGE_LIMIT_FAILURE: FailureInfo = {
  code: "USAGE_LIMIT",
  blame: "infra",
  retryable: true,
  detail: "Individual quota reached. Resets in 1h.",
};

interface FakeDriverControls {
  driver: AgentDriver;
  starts: StartOptions[];
  sends: Array<{ session: DriverSession; message: string }>;
  stops: DriverSession[];
  handles: Map<string, { nativeSessionId?: string; done?: boolean; drained?: boolean }>;
}

function makeFakeDriver(
  id: AgentId,
  opts: {
    eventsForStart?: (start: StartOptions, attempt: number) => AsyncIterable<AgentEvent> | AgentEvent[];
    onStart?: (start: StartOptions, attempt: number) => Promise<void> | void;
    eventsForSend?: (session: DriverSession, message: string) => AsyncIterable<AgentEvent> | AgentEvent[];
    nativeIdForStart?: (start: StartOptions, attempt: number) => string | undefined;
    offsets?: { log: number; stderr: number };
    resume?: boolean;
  } = {},
): FakeDriverControls {
  const starts: StartOptions[] = [];
  const sends: Array<{ session: DriverSession; message: string }> = [];
  const stops: DriverSession[] = [];
  const handles = new Map<string, { nativeSessionId?: string; done?: boolean; drained?: boolean }>();
  const eventQueues = new Map<string, AsyncIterable<AgentEvent> | AgentEvent[]>();
  let startCount = 0;

  const driver: AgentDriver = {
    id,
    displayName: id,
    capabilities: () => ({
      resume: opts.resume ?? true,
      streamEvents: true,
      sandbox: id === "codex",
    }),
    detect: async () => ({ installed: true }),
    start: async (start: StartOptions): Promise<DriverSession> => {
      startCount += 1;
      const attempt = startCount;
      starts.push(start);
      await opts.onStart?.(start, attempt);
      const nativeSessionId = opts.nativeIdForStart?.(start, attempt) ?? `${id}-native-${attempt}`;
      handles.set(start.sessionId, { nativeSessionId, done: false, drained: false });
      const evs = opts.eventsForStart?.(start, attempt) ?? [];
      eventQueues.set(start.sessionId, evs);
      return {
        id: start.sessionId,
        nativeSessionId,
        cwd: start.cwd,
        runId: start.runId,
        model: start.model,
        effort: start.effort,
      };
    },
    send: async (session: DriverSession, message: string): Promise<void> => {
      sends.push({ session, message });
      handles.set(session.id, { nativeSessionId: session.nativeSessionId, done: false, drained: false });
      const evs = opts.eventsForSend?.(session, message) ?? [
        {
          type: "session.completed",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          reason: "completed",
        } as AgentEvent,
      ];
      eventQueues.set(session.id, evs);
    },
    stop: async (session: DriverSession): Promise<void> => {
      stops.push(session);
      const h = handles.get(session.id);
      if (h) {
        h.done = true;
        h.drained = true;
      }
    },
    getHandle: (sessionId: string) => handles.get(sessionId),
    getOffsets: () => opts.offsets,
    async *events(session: DriverSession): AsyncIterable<AgentEvent> {
      const queued = eventQueues.get(session.id);
      eventQueues.delete(session.id);
      const queue = queued ?? opts.eventsForStart?.({ sessionId: session.id, prompt: "", cwd: session.cwd, model: session.model }, 1) ?? [];
      try {
        for await (const ev of queue) {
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

  return { driver, starts, sends, stops, handles };
}

function writeConfig(config: Record<string, unknown>): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
}

function parseJsonLines(writes: string[]): Array<Record<string, any>> {
  return writes
    .flatMap((chunk) => chunk.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, any>);
}

async function createSessionViaIpc(
  d: Daemon,
  params: Record<string, unknown>,
): Promise<string> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: "create-1", method: "session.create", params }, socket);
  const res = parseJsonLines(writes)[0];
  if (res?.error) throw new Error(`session.create failed: ${JSON.stringify(res.error)}`);
  return res.result.session.id as string;
}

async function subscribeViaIpc(d: Daemon, sessionId: string): Promise<string[]> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: "sub-1", method: "session.subscribe", params: { id: sessionId } }, socket);
  return writes;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

function usageLimitEvent(sessionId: string, sourceKey = "log:10:0", detail = USAGE_LIMIT_FAILURE.detail): AgentEvent {
  return {
    type: "session.failed",
    sessionId,
    timestamp: new Date().toISOString(),
    error: detail ?? "usage limit",
    failure: { ...USAGE_LIMIT_FAILURE, detail },
    sourceKey,
  } as AgentEvent;
}

function completedEvent(sessionId: string, sourceKey = "log:20:0"): AgentEvent {
  return {
    type: "session.completed",
    sessionId,
    timestamp: new Date().toISOString(),
    reason: "completed",
    sourceKey,
  } as AgentEvent;
}

beforeEach(() => {
  origCodedeckDir = process.env.CODEDECK_DIR;
  origConfigDir = process.env.CODEDECK_CONFIG_DIR;
  codedeckDir = makeTempDir("daemon-fallback-data-");
  configDir = makeTempDir("daemon-fallback-cfg-");
  workDir = makeTempDir("daemon-fallback-cwd-");
  process.env.CODEDECK_DIR = codedeckDir;
  process.env.CODEDECK_CONFIG_DIR = configDir;

  const reg = getRegistry();
  savedDrivers = new Map(reg.list().map((driver) => [driver.id, driver]));
});

afterEach(async () => {
  if (daemon) {
    const state = daemon as unknown as {
      fallbackInFlight?: Set<string>;
      shuttingDown: boolean;
    };
    if (state.fallbackInFlight && !state.shuttingDown) {
      await vi.waitFor(() => expect(state.fallbackInFlight!.size).toBe(0), { timeout: 3000 }).catch(() => {});
    }
    try { seam(daemon).db.close(); } catch {}
    daemon = undefined;
  }
  const reg = getRegistry();
  for (const [, driver] of savedDrivers) reg.register(driver);
  vi.restoreAllMocks();
  restoreEnv("CODEDECK_DIR", origCodedeckDir);
  restoreEnv("CODEDECK_CONFIG_DIR", origConfigDir);
  removeTempDir(codedeckDir);
  removeTempDir(configDir);
  removeTempDir(workDir);
});

describe("Daemon harness tier fallback (TIER-07..TIER-13)", { timeout: 15000 }, () => {
  it("tier 1 fails with USAGE_LIMIT and the same session id completes on tier 2 in the same cwd", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();
    const logsDir = path.join(codedeckDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true });

    const tier1 = makeFakeDriver("claude", {
      offsets: { log: 120, stderr: 40 },
      eventsForStart: (start) => {
        fs.writeFileSync(path.join(logsDir, `${start.sessionId}.ndjson`), '{"tier":1}\n');
        fs.writeFileSync(path.join(logsDir, `${start.sessionId}.stderr.log`), "limit hit\n");
        fs.writeFileSync(path.join(logsDir, `${start.sessionId}.process.json`), '{"pid":111}\n');
        return [usageLimitEvent(start.sessionId)];
      },
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId, "log:5:0")],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const parentId = "parent-1";
    seed(daemon, parentId, "working");

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: resolveRolePrompt(resolvePluginDir(), "general", "fix the bug"),
      rawPrompt: "fix the bug",
      role: "general",
      runId: "run-42",
      parentId,
      name: "worker-alpha",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.id).toBe(sessionId);
    expect(finalSession.runId).toBe("run-42");
    expect(finalSession.parentId).toBe(parentId);
    expect(finalSession.role).toBe("general");
    expect(finalSession.name).toBe("worker-alpha");
    expect(finalSession.cwd).toBe(workDir);
    expect(finalSession.agent).toBe("opencode");
    expect(finalSession.model).toBe("deepseek-r1");
    expect(tier2.starts).toHaveLength(1);
    expect(tier2.starts[0]!.cwd).toBe(workDir);
    expect(tier2.starts[0]!.logGeneration).toBe(1);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.tier-0.ndjson`))).toBe(true);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.tier-0.stderr.log`))).toBe(true);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.tier-0.process.json`))).toBe(true);
  });

  it("the session is never terminal in between and no done broadcast is sent for the intermediate failure", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "codex", model: "gpt-5" }],
        },
      },
    });
    daemon = new Daemon();

    const observedStatuses: string[] = [];
    const store = seam(daemon).sessions;
    const origSetStatus = store.setStatus.bind(store);
    vi.spyOn(store, "setStatus").mockImplementation((id, status, extra) => {
      observedStatuses.push(status);
      return origSetStatus(id, status, extra);
    });
    const origUpdate = store.update.bind(store);
    vi.spyOn(store, "update").mockImplementation((id, patch) => {
      if (patch.status) observedStatuses.push(patch.status);
      return origUpdate(id, patch);
    });

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    let releaseTier2!: () => void;
    const tier2Gate = new Promise<void>((resolve) => { releaseTier2 = resolve; });
    const tier2 = makeFakeDriver("codex", {
      eventsForStart: (start) => ({
        async *[Symbol.asyncIterator]() {
          await tier2Gate;
          yield completedEvent(start.sessionId);
        },
      }),
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-nonterm";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "composed",
      raw: { rawPrompt: "do task" },
    } as AgentEvent);

    const subWrites = await subscribeViaIpc(daemon, sessionId);
    await (daemon as any).attachDriverEvents(sessionId, tier1.driver, { id: sessionId, cwd: workDir });
    await vi.waitFor(() => expect(tier2.starts).toHaveLength(1), { timeout: 5000 });

    const beforeDone = parseJsonLines(subWrites);
    expect(beforeDone.some((msg) => msg.type === "done")).toBe(false);
    expect(beforeDone.some((msg) => msg.type === "event" && msg.event.type === "session.failed")).toBe(false);
    expect(beforeDone.some((msg) => msg.type === "event" && msg.event.type === "session.fallback")).toBe(true);
    expect(observedStatuses).not.toContain("failed");
    expect(seam(daemon).sessions.get(sessionId)?.status).not.toBe("failed");

    releaseTier2();
    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });
    expect(parseJsonLines(subWrites).filter((msg) => msg.type === "done")).toHaveLength(1);
  });

  it("emits exactly one session.fallback event with from, to, reason USAGE_LIMIT and tier index", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    const fallbacks = seam(daemon).events.listByType(sessionId, "session.fallback") as SessionFallbackEvent[];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toMatchObject({
      type: "session.fallback",
      sessionId,
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 1,
    });
  });

  it("sends tier 2 the original raw prompt plus the partial-work notice with the role contract composed once", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek-r1" },
          ],
        },
      },
    });
    daemon = new Daemon();

    const rawTask = "implement retry backoff";
    const pluginDir = resolvePluginDir();
    const initialComposed = resolveRolePrompt(pluginDir, "general", rawTask);
    const expectedFallbackPrompt = resolveRolePrompt(pluginDir, "general", buildFallbackPrompt(rawTask));

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId, "log:1:0")],
    });
    const tier2 = makeFakeDriver("codex", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId, "log:2:0")],
    });
    const tier3 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId, "log:3:0")],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);
    seam(daemon).registry.register(tier3.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: initialComposed,
      rawPrompt: rawTask,
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    expect(tier2.starts[0]!.prompt).toBe(expectedFallbackPrompt);
    expect(countOccurrences(tier2.starts[0]!.prompt, FALLBACK_NOTICE)).toBe(1);
    expect(countOccurrences(tier2.starts[0]!.prompt, "# CodeDeck Ultra")).toBe(1);
    expect(countOccurrences(tier2.starts[0]!.prompt, rawTask)).toBe(1);

    // Tier 3 must still derive from the original rawPrompt, never double-composing.
    expect(tier3.starts[0]!.prompt).toBe(expectedFallbackPrompt);
    expect(countOccurrences(tier3.starts[0]!.prompt, FALLBACK_NOTICE)).toBe(1);
    expect(countOccurrences(tier3.starts[0]!.prompt, "# CodeDeck Ultra")).toBe(1);
  });

  it("updates agent, model and effort and clears nativeSessionId on fallback", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    let observedMidSwitch: { agent?: string; model?: string; effort?: string; nativeSessionId?: string; logOffset?: number; stderrOffset?: number } | undefined;
    const tier1 = makeFakeDriver("claude", {
      offsets: { log: 321, stderr: 99 },
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      nativeIdForStart: () => undefined,
      onStart: (start) => {
        const s = seam(daemon!).sessions.get(start.sessionId)!;
        observedMidSwitch = {
          agent: s.agent,
          model: s.model,
          effort: s.effort,
          nativeSessionId: s.nativeSessionId,
          logOffset: s.logOffset,
          stderrOffset: s.stderrOffset,
        };
      },
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-clear-native";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      nativeSessionId: "claude-old-native",
      logOffset: 321,
      stderrOffset: 99,
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task" },
    } as AgentEvent);

    await (daemon as any).attachDriverEvents(sessionId, tier1.driver, { id: sessionId, cwd: workDir });
    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    expect(observedMidSwitch).toEqual({
      agent: "opencode",
      model: "deepseek-r1",
      effort: "high",
      nativeSessionId: undefined,
      logOffset: 0,
      stderrOffset: 0,
    });
  });

  it("steps one tier only on the codex duplicate error then turn.failed with the same text", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "codex",
          model: "gpt-5",
          effort: "high",
          fallbacks: [
            { harness: "claude", model: "claude-sonnet-4" },
            { harness: "opencode", model: "deepseek-r1" },
          ],
        },
      },
    });
    daemon = new Daemon();

    const fixturePath = path.resolve("tests/fixtures/codex/error-turn-failed.jsonl");
    const lines = fs.readFileSync(fixturePath, "utf8").trim().split("\n");
    const sessionId = "sess-codex-dup";
    const parsedEvents = lines.flatMap((line) => parseCodexLine(line, sessionId));

    const codex = makeFakeDriver("codex", {
      eventsForStart: () => parsedEvents,
    });
    const claude = makeFakeDriver("claude", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    const opencode = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(codex.driver);
    seam(daemon).registry.register(claude.driver);
    seam(daemon).registry.register(opencode.driver);

    seed(daemon, sessionId, "working", {
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task" },
    } as AgentEvent);

    await (daemon as any).attachDriverEvents(sessionId, codex.driver, { id: sessionId, cwd: workDir });
    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    const fallbacks = seam(daemon).events.listByType(sessionId, "session.fallback") as SessionFallbackEvent[];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]!.to).toEqual({ harness: "claude", model: "claude-sonnet-4" });
    expect(claude.starts).toHaveLength(1);
    expect(opencode.starts).toHaveLength(0);
  });

  it("ends failed with the tried tiers in failure.detail when the last tier fails with USAGE_LIMIT", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId, "log:1:0")],
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId, "log:2:0", "OpenCode Go weekly usage limit reached")],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("failed"), { timeout: 5000 });

    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.failure?.code).toBe("USAGE_LIMIT");
    expect(finalSession.failure?.detail).toContain("claude/claude-opus-4");
    expect(finalSession.failure?.detail).toContain("opencode/deepseek-r1");
    expect(seam(daemon).events.listByType(sessionId, "session.fallback")).toHaveLength(1);
  });

  it("ends with the non-USAGE_LIMIT failure on a fallback tier without trying the next tier", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek-r1" },
          ],
        },
      },
    });
    daemon = new Daemon();

    const taskError: FailureInfo = { code: "TASK_ERROR", blame: "task", retryable: false, detail: "tests failed" };
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("codex", {
      eventsForStart: (start) => [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          error: "tests failed",
          failure: taskError,
        } as AgentEvent,
      ],
    });
    const tier3 = makeFakeDriver("opencode");
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);
    seam(daemon).registry.register(tier3.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("failed"), { timeout: 5000 });

    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.agent).toBe("codex");
    expect(finalSession.failure).toEqual(taskError);
    expect(tier3.starts).toHaveLength(0);
  });

  it("ends with SPAWN_FAILED when the next tier fails to spawn", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek-r1" },
          ],
        },
      },
    });
    daemon = new Daemon();

    const spawnFailure: FailureInfo = {
      code: "SPAWN_FAILED",
      blame: "infra",
      retryable: false,
      detail: "spawn codex ENOENT",
    };
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("codex", {
      eventsForStart: (start) => [
        {
          type: "session.failed",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          error: "spawn codex ENOENT",
          failure: spawnFailure,
        } as AgentEvent,
      ],
    });
    const tier3 = makeFakeDriver("opencode");
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);
    seam(daemon).registry.register(tier3.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("failed"), { timeout: 5000 });

    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.failure?.code).toBe("SPAWN_FAILED");
    expect(finalSession.agent).toBe("codex");
    expect(tier3.starts).toHaveLength(0);
  });

  // TIER-11: a driver whose start() rejects (rather than emitting its own
  // session.failed) is still a failed spawn. ENOENT means the binary is
  // missing, which must read as SPAWN_FAILED/infra so agents do not retry the
  // prompt as if the work had failed.
  it("ends with SPAWN_FAILED when the next tier's driver.start rejects with ENOENT", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek-r1" },
          ],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("codex", {
      onStart: async () => {
        const error = new Error("spawn codex ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
    });
    const tier3 = makeFakeDriver("opencode");
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);
    seam(daemon).registry.register(tier3.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("failed"), { timeout: 5000 });

    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.failure?.code).toBe("SPAWN_FAILED");
    expect(finalSession.failure?.blame).toBe("infra");
    expect(finalSession.agent).toBe("codex");
    expect(tier3.starts).toHaveLength(0);
  });

  // TIER-01: the task's own output can contain a limit pattern with no harness
  // failure. The session must complete on its tier instead of descending.
  it("completes without a fallback when the turn output quotes a usage limit", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [
        {
          type: "message",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          role: "assistant",
          content: "The upstream call returned: You've hit your usage limit. Resets in 2h.",
        } as AgentEvent,
        completedEvent(start.sessionId),
      ],
    });
    const tier2 = makeFakeDriver("opencode");
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    expect(tier2.starts).toHaveLength(0);
    expect(seam(daemon).events.listByType(sessionId, "session.fallback")).toHaveLength(0);
    expect(seam(daemon).sessions.get(sessionId)?.failure).toBeUndefined();
  });

  // TIER-07 edge case: a tier limit arrives after the agent edited files. The
  // next tier resumes in the same directory with the work exactly as it was:
  // no reset, no stash, no clean. A git repo and a real worktree prove it.
  it("hands the next tier the edited files and the same worktree untouched", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    const repo = makeTempDir("daemon-fallback-repo-");
    try {
      const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
      run("init", "-q", "-b", "main");
      run("config", "user.email", "test@example.com");
      run("config", "user.name", "Test");
      fs.writeFileSync(path.join(repo, "app.ts"), "export const value = 1;\n", "utf8");
      run("add", "app.ts");
      run("commit", "-q", "-m", "initial");

      daemon = new Daemon();
      let tier2Cwd: string | undefined;
      const tier1 = makeFakeDriver("claude", {
        onStart: (start) => {
          // The agent edited a tracked file and left an untracked one behind.
          fs.writeFileSync(path.join(start.cwd, "app.ts"), "export const value = 2;\n", "utf8");
          fs.writeFileSync(path.join(start.cwd, "notes.txt"), "partial work\n", "utf8");
        },
        eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
      });
      const tier2 = makeFakeDriver("opencode", {
        onStart: (start) => { tier2Cwd = start.cwd; },
        eventsForStart: (start) => [completedEvent(start.sessionId)],
      });
      seam(daemon).registry.register(tier1.driver);
      seam(daemon).registry.register(tier2.driver);

      const sessionId = await createSessionViaIpc(daemon, {
        prompt: "composed",
        rawPrompt: "edit app.ts",
        role: "general",
        agent: "claude",
        model: "claude-opus-4",
        cwd: repo,
        worktree: true,
      });

      await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

      const row = seam(daemon).sessions.get(sessionId)!;
      expect(row.worktree).toBeDefined();
      expect(tier2Cwd).toBe(row.worktree);
      expect(fs.readFileSync(path.join(row.worktree!, "app.ts"), "utf8")).toBe("export const value = 2;\n");
      expect(fs.readFileSync(path.join(row.worktree!, "notes.txt"), "utf8")).toBe("partial work\n");
      expect(fs.readFileSync(path.join(repo, "app.ts"), "utf8")).toBe("export const value = 1;\n");
    } finally {
      removeTempDir(repo);
    }
  });

  it("leaves origin open, no role and unbound role untouched without fallback", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude");
    const tier2 = makeFakeDriver("opencode");
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const cases: Array<{ id: string; extra: Record<string, unknown> }> = [
      { id: "sess-open", extra: { origin: "open", role: "general", model: "claude-opus-4" } },
      { id: "sess-norole", extra: { role: undefined, model: "claude-opus-4" } },
      { id: "sess-unbound", extra: { role: "reviewer", model: "claude-opus-4" } },
    ];

    for (const c of cases) {
      seed(daemon, c.id, "working", { agent: "claude", cwd: workDir, ...c.extra });
      const drv = makeFakeDriver("claude", {
        eventsForStart: () => [usageLimitEvent(c.id)],
      });
      await (daemon as any).attachDriverEvents(c.id, drv.driver, { id: c.id, cwd: workDir });
      expect(seam(daemon).sessions.get(c.id)?.status).toBe("failed");
      expect(seam(daemon).sessions.get(c.id)?.failure?.code).toBe("USAGE_LIMIT");
      expect(seam(daemon).events.listByType(c.id, "session.fallback")).toHaveLength(0);
    }
    expect(tier2.starts).toHaveLength(0);
  });

  it("ends stopped and never starts the next tier when stop arrives during the switch", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-stop-switch";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task" },
    } as AgentEvent);

    const stopCalls: Promise<void>[] = [];
    const origResolve = roles.resolveRolePrompt;
    vi.spyOn(roles, "resolveRolePrompt").mockImplementation((pluginDir, roleInput, prompt) => {
      const { socket } = fakeSocket();
      stopCalls.push(seam(daemon!).handleRequest({ id: "stop-1", method: "session.stop", params: { id: sessionId } }, socket));
      return origResolve(pluginDir, roleInput, prompt);
    });

    await (daemon as any).attachDriverEvents(sessionId, tier1.driver, { id: sessionId, cwd: workDir });
    await Promise.all(stopCalls);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(seam(daemon).sessions.get(sessionId)?.status).toBe("stopped");
    expect(tier2.starts).toHaveLength(0);
  });

  it("ends interrupted with SHUTDOWN when shutdown arrives during the switch", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-shutdown-switch";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task" },
    } as AgentEvent);

    let shutdownPromise: Promise<void> | undefined;
    const origResolve = roles.resolveRolePrompt;
    vi.spyOn(roles, "resolveRolePrompt").mockImplementation((pluginDir, roleInput, prompt) => {
      shutdownPromise = seam(daemon!).handleShutdown("SIGTERM");
      return origResolve(pluginDir, roleInput, prompt);
    });

    await (daemon as any).attachDriverEvents(sessionId, tier1.driver, { id: sessionId, cwd: workDir });
    await shutdownPromise;

    // Reopen SQLite directly because handleShutdown closed daemon.db.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(codedeckDir, "codedeck.db"));
    try {
      const row = db.prepare("SELECT status, failure FROM sessions WHERE id = ?").get(sessionId) as {
        status: string;
        failure: string | null;
      };
      expect(row.status).toBe("interrupted");
      expect(row.failure ? JSON.parse(row.failure).code : undefined).toBe("SHUTDOWN");
    } finally {
      db.close();
    }
    expect(tier2.starts).toHaveLength(0);
  });

  // TIER-13: the real cancellation window is the pending driver.start of the
  // next tier. Stop must kill the harness that just spawned and end the row
  // stopped, never leaving tier 2 running after the user stopped it.
  it("stops the tier 2 harness that spawns after a stop during driver.start", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const startEntered = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      onStart: async (_start, attempt) => {
        if (attempt !== 1) return;
        startEntered.resolve();
        await releaseStart.promise;
      },
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });
    await startEntered.promise;

    const { socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "stop-mid-start", method: "session.stop", params: { id: sessionId } },
      socket,
    );
    expect(seam(daemon).sessions.get(sessionId)?.status).toBe("stopped");

    releaseStart.resolve();
    await vi.waitFor(() => expect(tier2.stops).toHaveLength(1), { timeout: 5000 });

    expect(seam(daemon).sessions.get(sessionId)?.status).toBe("stopped");
    expect(tier2.starts).toHaveLength(1);
    const statuses = seam(daemon).events.listAll(sessionId).map((event) => event.type);
    expect(statuses.filter((type) => type === "session.completed")).toHaveLength(1);
  });

  // TIER-13: same window under SIGTERM. The row ends interrupted/SHUTDOWN and
  // the harness that spawned during the drain is stopped, not left running.
  it("interrupts with SHUTDOWN and stops the tier 2 harness when shutdown lands during driver.start", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const startEntered = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      onStart: async (_start, attempt) => {
        if (attempt !== 1) return;
        startEntered.resolve();
        await releaseStart.promise;
      },
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });
    await startEntered.promise;

    const shutdown = seam(daemon).handleShutdown("SIGTERM");
    releaseStart.resolve();
    await shutdown;
    await vi.waitFor(() => expect(tier2.stops).toHaveLength(1), { timeout: 5000 });

    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(codedeckDir, "codedeck.db"));
    try {
      const row = db.prepare("SELECT status, failure FROM sessions WHERE id = ?").get(sessionId) as {
        status: string;
        failure: string | null;
      };
      expect(row.status).toBe("interrupted");
      expect(row.failure ? JSON.parse(row.failure).code : undefined).toBe("SHUTDOWN");
    } finally {
      db.close();
    }
    expect(tier2.starts).toHaveLength(1);
  });

  // TIER-13: the state transition is all-or-nothing. When the switch was
  // already cancelled (stop arrived as the plan was committed), the row must
  // still name the tier that ran, no session.fallback may be recorded, and the
  // logs must not be rotated for a tier that never starts.
  it("leaves the session on the tier that ran when the switch was cancelled before it started", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-cancelled-before-start";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    const logsDir = path.join(codedeckDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, `${sessionId}.ndjson`), "{\"type\":\"turn\"}\n", "utf8");

    const state = daemon as unknown as { cancellingFallback: Set<string> };
    state.cancellingFallback.add(sessionId);
    await (daemon as any).executeFallback(sessionId, {
      mode: "emit_and_start",
      index: 1,
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "opencode", model: "deepseek-r1" },
      logGeneration: 1,
    });
    state.cancellingFallback.delete(sessionId);

    const row = seam(daemon).sessions.get(sessionId)!;
    expect(row.agent).toBe("claude");
    expect(row.model).toBe("claude-opus-4");
    expect(seam(daemon).events.listByType(sessionId, "session.fallback")).toHaveLength(0);
    expect(tier2.starts).toHaveLength(0);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.ndjson`))).toBe(true);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.tier-0.ndjson`))).toBe(false);
  });

  // TIER-13: a stop that lands after the failure commit but before the new
  // harness starts cancels the switch. The row must not claim the tier that
  // never ran: no session.fallback, no rotated logs, harness/model unchanged.
  it("does not record the next tier when stop arrives before the new harness starts", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-stop-before-start";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    const logsDir = path.join(codedeckDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, `${sessionId}.ndjson`), "{\"type\":\"turn\"}\n", "utf8");
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task" },
    } as AgentEvent);

    const stopCalls: Promise<void>[] = [];
    const origResolve = roles.resolveRolePrompt;
    vi.spyOn(roles, "resolveRolePrompt").mockImplementation((pluginDir, roleInput, prompt) => {
      const { socket } = fakeSocket();
      stopCalls.push(seam(daemon!).handleRequest({ id: "stop-1", method: "session.stop", params: { id: sessionId } }, socket));
      return origResolve(pluginDir, roleInput, prompt);
    });

    await (daemon as any).attachDriverEvents(sessionId, tier1.driver, { id: sessionId, cwd: workDir });
    await Promise.all(stopCalls);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const row = seam(daemon).sessions.get(sessionId)!;
    expect(row.status).toBe("stopped");
    expect(row.agent).toBe("claude");
    expect(row.model).toBe("claude-opus-4");
    expect(seam(daemon).events.listByType(sessionId, "session.fallback")).toHaveLength(0);
    expect(tier2.starts).toHaveLength(0);
    expect(fs.existsSync(path.join(logsDir, `${sessionId}.tier-0.ndjson`))).toBe(false);
  });

  // TIER-13 / dedupe: after a restart, a session on tier 2 or 3 reattaches
  // with its rotation namespace. Without it the tier's own log replays as
  // generation 0 and collides with tier 1's keys in the event store.
  it("reattaches a session on tier 2 with the log generation of its tier", async () => {
    daemon = new Daemon();

    const attached: unknown[] = [];
    const tier1 = makeFakeDriver("claude");
    const tier2 = makeFakeDriver("opencode", {
      nativeIdForStart: () => "opencode-native-tier-2",
    });
    const claudeDriver: AgentDriver = {
      ...tier1.driver,
      capabilities: () => ({ resume: true, streamEvents: true } as never),
      attach: async (req) => { attached.push(req); },
    };
    const opencodeDriver: AgentDriver = {
      ...tier2.driver,
      attach: async (req) => { attached.push(req); },
    };
    seam(daemon).registry.register(claudeDriver);
    seam(daemon).registry.register(opencodeDriver);

    const sessionId = "sess-reattach-tier-2";
    const logsDir = path.join(codedeckDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, `${sessionId}.ndjson`), "{\"type\":\"message\"}\n", "utf8");
    seed(daemon, sessionId, "working", {
      agent: "opencode",
      model: "deepseek-r1",
      role: "general",
      cwd: workDir,
      pid: process.pid,
      pidStartTime: processStartTime(process.pid),
      logOffset: 0,
      stderrOffset: 0,
    });
    seam(daemon).events.append(sessionId, {
      type: "session.fallback",
      sessionId,
      timestamp: new Date().toISOString(),
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 1,
    } as AgentEvent);

    await seam(daemon).recover();

    expect(attached).toHaveLength(1);
    expect(attached[0]).toMatchObject({ sessionId, logGeneration: 1 });
  });

  // TIER-11: while executeFallback owns the session, a second USAGE_LIMIT
  // frame (a duplicate error/turn.failed from the same harness, or a retried
  // line) must not plan another tier on top of the switch in flight. The
  // guard keeps the intermediate failure from spawning a parallel plan.
  it("returns no fallback plan for a usage-limit frame that lands while a switch is in flight", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();
    const tier1 = makeFakeDriver("claude");
    seam(daemon).registry.register(tier1.driver);

    const sessionId = "sess-in-flight";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      role: "general",
      cwd: workDir,
    });
    const state = daemon as unknown as { fallbackInFlight: Set<string> };
    state.fallbackInFlight.add(sessionId);
    try {
      const persisted = await (daemon as any).persistDriverEvent(
        sessionId,
        tier1.driver,
        usageLimitEvent(sessionId, "log:30:0"),
      );

      expect(persisted?.fallbackPlan).toBeUndefined();
      expect(persisted?.inserted).toBe(1);
    } finally {
      state.fallbackInFlight.delete(sessionId);
    }

    expect(seam(daemon).sessions.get(sessionId)?.status).toBe("failed");
    const fallbacks = seam(daemon).events.listByType(sessionId, "session.fallback");
    expect(fallbacks).toHaveLength(0);
  });

  it("boot recovery starts the pending tier once for emit_and_start and start_only and never retries a tier already tried", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier2.driver);

    // Case A: failed with USAGE_LIMIT before fallback started (emit_and_start).
    seed(daemon, "sess-boot-emit", "failed", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
      failure: USAGE_LIMIT_FAILURE,
    });
    seam(daemon).events.append("sess-boot-emit", {
      type: "turn.started",
      sessionId: "sess-boot-emit",
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task a" },
    } as AgentEvent);
    seam(daemon).events.append("sess-boot-emit", usageLimitEvent("sess-boot-emit"));

    // Case B: session.fallback persisted, daemon crashed before starting tier 2 (start_only).
    seed(daemon, "sess-boot-start", "starting", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
    });
    seam(daemon).events.append("sess-boot-start", {
      type: "turn.started",
      sessionId: "sess-boot-start",
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task b" },
    } as AgentEvent);
    seam(daemon).events.append("sess-boot-start", {
      type: "session.fallback",
      sessionId: "sess-boot-start",
      timestamp: new Date().toISOString(),
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 1,
    } as SessionFallbackEvent);

    // Case C: last tier already failed with USAGE_LIMIT; must never retry.
    seed(daemon, "sess-boot-done", "failed", {
      agent: "opencode",
      model: "deepseek-r1",
      role: "general",
      cwd: workDir,
      failure: USAGE_LIMIT_FAILURE,
    });
    seam(daemon).events.append("sess-boot-done", {
      type: "turn.started",
      sessionId: "sess-boot-done",
      timestamp: new Date().toISOString(),
      prompt: "old",
      raw: { rawPrompt: "task c" },
    } as AgentEvent);
    seam(daemon).events.append("sess-boot-done", {
      type: "session.fallback",
      sessionId: "sess-boot-done",
      timestamp: new Date().toISOString(),
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 1,
    } as SessionFallbackEvent);
    seam(daemon).events.append("sess-boot-done", usageLimitEvent("sess-boot-done"));

    await seam(daemon).recover();

    await vi.waitFor(() => {
      expect(seam(daemon!).sessions.get("sess-boot-emit")?.status).toBe("completed");
      expect(seam(daemon!).sessions.get("sess-boot-start")?.status).toBe("completed");
    }, { timeout: 5000 });

    expect(seam(daemon).events.listByType("sess-boot-emit", "session.fallback")).toHaveLength(1);
    expect(seam(daemon).events.listByType("sess-boot-start", "session.fallback")).toHaveLength(1);
    expect(seam(daemon).sessions.get("sess-boot-done")?.status).toBe("failed");
    expect(tier2.starts.map((s) => s.sessionId).sort()).toEqual(["sess-boot-emit", "sess-boot-start"]);
  });

  // TIER-13: the daemon died between the COMMIT of the intermediate
  // USAGE_LIMIT failure and session.fallback. The row is working with no
  // failure and a dead PID; recover() must start the next tier instead of
  // attaching and synthesizing a HARNESS_CRASH.
  it("boot recovery starts the next tier when the failure was committed but the fallback was not", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const tier2 = makeFakeDriver("opencode", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
    });
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = "sess-boot-owed";
    seed(daemon, sessionId, "working", {
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      role: "general",
      cwd: workDir,
      pid: 999999999,
    });
    seam(daemon).events.append(sessionId, {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt: "composed",
      raw: { rawPrompt: "task owed" },
    } as AgentEvent);
    seam(daemon).events.append(sessionId, usageLimitEvent(sessionId));

    await seam(daemon).recover();

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    expect(tier2.starts).toHaveLength(1);
    expect(tier1.starts).toHaveLength(0);
    const finalSession = seam(daemon).sessions.get(sessionId)!;
    expect(finalSession.failure).toBeUndefined();
    expect(finalSession.agent).toBe("opencode");
    const fallbacks = seam(daemon).events.listByType(sessionId, "session.fallback") as SessionFallbackEvent[];
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toMatchObject({ from: { harness: "claude" }, to: { harness: "opencode" }, reason: "USAGE_LIMIT" });
  });

  // TIER-09: during executeFallback the row is "starting", then "working" with
  // no pid and no runtime yet while driver.start() is in flight. A send in
  // that window must queue behind the new tier instead of launching a second
  // harness on the same session id.
  it("queues a send that lands while the fallback tier is still starting", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "opencode", model: "deepseek-r1" }],
        },
      },
    });
    daemon = new Daemon();

    const startEntered = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("opencode", {
      onStart: async (_start, attempt) => {
        if (attempt === 1) {
          startEntered.resolve();
          await releaseStart.promise;
        }
      },
      eventsForStart: (start) => [completedEvent(start.sessionId)],
      eventsForSend: (session) => [completedEvent(session.id)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });
    await startEntered.promise;
    expect(seam(daemon).sessions.get(sessionId)?.agent).toBe("opencode");

    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "send-race", method: "session.send", params: { id: sessionId, message: "follow up" } },
      socket,
    );
    const res = parseJsonLines(writes)[0];

    expect(res.result).toEqual({ ok: true, queued: true });
    expect(tier2.sends).toHaveLength(0);
    expect(tier2.starts).toHaveLength(1);

    releaseStart.resolve();
    await vi.waitFor(() => expect(tier2.sends).toHaveLength(1), { timeout: 5000 });
    expect(tier2.sends[0]!.message).toBe("follow up");
    expect(tier2.starts).toHaveLength(1);
  });

  it("send after a fallback runs on the harness the session ended on", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          effort: "high",
          fallbacks: [{ harness: "codex", model: "gpt-5" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("codex", {
      nativeIdForStart: () => "codex-native-after-fallback",
      eventsForStart: (start) => [
        {
          type: "session.started",
          sessionId: start.sessionId,
          timestamp: new Date().toISOString(),
          nativeSessionId: "codex-native-after-fallback",
        } as AgentEvent,
        completedEvent(start.sessionId),
      ],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      effort: "high",
      cwd: workDir,
      noWorktree: true,
    });

    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });

    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "send-1", method: "session.send", params: { id: sessionId, message: "follow up" } },
      socket,
    );
    const res = parseJsonLines(writes)[0];
    expect(res.result).toEqual({ ok: true, queued: false });
    expect(tier1.sends).toHaveLength(0);
    expect(tier2.sends).toHaveLength(1);
    expect(tier2.sends[0]!.session.nativeSessionId).toBe("codex-native-after-fallback");
    expect(tier2.sends[0]!.message).toBe("follow up");
  });

  // TIER-09: the follow-up turn runs on tier 2, whose log file was rotated and
  // restarted at offset 0. Without the tier's log generation the events land on
  // source keys tier 1 already used and the EventStore drops them.
  it("send after a fallback carries the log generation of the tier it runs on", async () => {
    writeConfig({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus-4",
          fallbacks: [{ harness: "codex", model: "gpt-5" }],
        },
      },
    });
    daemon = new Daemon();

    const tier1 = makeFakeDriver("claude", {
      eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
    });
    const tier2 = makeFakeDriver("codex", {
      eventsForStart: (start) => [completedEvent(start.sessionId)],
      eventsForSend: (session) => [completedEvent(session.id)],
    });
    seam(daemon).registry.register(tier1.driver);
    seam(daemon).registry.register(tier2.driver);

    const sessionId = await createSessionViaIpc(daemon, {
      prompt: "composed",
      rawPrompt: "task",
      role: "general",
      agent: "claude",
      model: "claude-opus-4",
      cwd: workDir,
      noWorktree: true,
    });
    await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });
    expect(tier2.starts[0]!.logGeneration).toBe(1);

    const { socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "send-gen", method: "session.send", params: { id: sessionId, message: "follow up" } },
      socket,
    );

    expect(tier2.sends).toHaveLength(1);
    expect(tier2.sends[0]!.session.logGeneration).toBe(1);
  });

  it("returns ordered fallbacks from session.get even when the session has more than 10 events", async () => {
    daemon = new Daemon();
    const sessionId = "sess-get-fallbacks";
    seed(daemon, sessionId, "completed", { agent: "opencode", model: "deepseek-r1", role: "general", cwd: workDir });

    const ts = "2026-01-01T10:00:00.000Z";
    const fb1: SessionFallbackEvent = {
      type: "session.fallback",
      sessionId,
      timestamp: ts,
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "codex", model: "gpt-5" },
      reason: "USAGE_LIMIT",
      tier: 1,
    };
    const fb2: SessionFallbackEvent = {
      type: "session.fallback",
      sessionId,
      timestamp: "2026-01-01T10:01:00.000Z",
      from: { harness: "codex", model: "gpt-5" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 2,
    };
    seam(daemon).events.append(sessionId, fb1);
    seam(daemon).events.append(sessionId, fb2);
    for (let i = 0; i < 12; i += 1) {
      seam(daemon).events.append(sessionId, {
        type: "message",
        sessionId,
        timestamp: ts,
        role: "assistant",
        content: `msg-${i}`,
      } as AgentEvent);
    }

    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "get-fb", method: "session.get", params: { id: sessionId } },
      socket,
    );
    const res = parseJsonLines(writes)[0];
    expect(res.result.eventCount).toBe(14);
    expect(res.result.events).toHaveLength(10);
    expect(res.result.fallbacks).toEqual([fb1, fb2]);

    const plainId = "sess-get-no-fallbacks";
    seed(daemon, plainId, "completed", { agent: "claude", model: "claude-opus-4", cwd: workDir });
    const plainSock = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "get-plain", method: "session.get", params: { id: plainId } },
      plainSock.socket,
    );
    const plainRes = parseJsonLines(plainSock.writes)[0];
    expect(plainRes.result.fallbacks).toBeUndefined();
  });

  it("enriches session.list with originAgent in a single listFirstFallbackBySession query", async () => {    daemon = new Daemon();
    seed(daemon, "sess-list-fb", "completed", { agent: "opencode", model: "deepseek-r1", role: "general", cwd: workDir });
    seed(daemon, "sess-list-plain", "completed", { agent: "claude", model: "claude-opus-4", role: "general", cwd: workDir });

    seam(daemon).events.append("sess-list-fb", {
      type: "session.fallback",
      sessionId: "sess-list-fb",
      timestamp: "2026-01-01T10:00:00.000Z",
      from: { harness: "claude", model: "claude-opus-4" },
      to: { harness: "codex", model: "gpt-5" },
      reason: "USAGE_LIMIT",
      tier: 1,
    } as SessionFallbackEvent);
    seam(daemon).events.append("sess-list-fb", {
      type: "session.fallback",
      sessionId: "sess-list-fb",
      timestamp: "2026-01-01T10:01:00.000Z",
      from: { harness: "codex", model: "gpt-5" },
      to: { harness: "opencode", model: "deepseek-r1" },
      reason: "USAGE_LIMIT",
      tier: 2,
    } as SessionFallbackEvent);

    const spy = vi.spyOn(seam(daemon).events, "listFirstFallbackBySession");
    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: "list-fb", method: "session.list", params: { all: true } },
      socket,
    );
    const res = parseJsonLines(writes)[0];
    expect(spy).toHaveBeenCalledTimes(1);
    const byId = new Map<string, any>(res.result.sessions.map((s: any) => [s.id, s]));
    expect(byId.get("sess-list-fb")?.originAgent).toBe("claude");
    expect(byId.get("sess-list-plain")?.originAgent).toBeUndefined();
  });

  // TIER + #162: a tier reached by fallback or cooldown must hand the driver
  // the same model and effort a direct run on that binding produces, for every
  // kind of harness #162 distinguishes: a level-listed model, a model that
  // takes none, and opencode with its variant channel.
  describe("resolveTierStart parity with a direct run", () => {
    const CATALOG: HarnessModels[] = [
      {
        agent: "antigravity",
        available: true,
        providers: [{
          provider: "google",
          models: [
            { id: "gemini-4-carbon", name: "Carbon", provider: "google", reasoningEfforts: ["low", "medium", "high"] },
            { id: "gemini-pro-orchestrator", name: "Orchestrator", provider: "google", reasoningEfforts: [] },
          ],
        }],
      },
      {
        agent: "opencode",
        available: true,
        providers: [{ provider: "prov", models: [{ id: "prov/m", name: "M", provider: "prov", reasoningEfforts: ["low", "high", "max"] }] }],
      },
    ];

    function writeModelsCache(): void {
      fs.mkdirSync(path.join(codedeckDir, "cache"), { recursive: true });
      fs.writeFileSync(path.join(codedeckDir, "cache", "models.json"), JSON.stringify(CATALOG), "utf8");
    }

    // The pair a direct run stores for a binding, computed by the same shared
    // function run uses (src/cli/commands/run.ts:126-143).
    function directRunPair(harness: RoleTier["harness"], model: string, effort: ReasoningEffort | undefined) {
      const fitted = resolveModelEffort(findCatalogModel(CATALOG, harness, model), model, effort);
      return { model: fitted.model, effort: fitted.effort };
    }

    async function startOnTier(
      harness: RoleTier["harness"],
      fallback: RoleTier,
      params: { model: string; effort?: ReasoningEffort; cooldown?: boolean },
    ): Promise<StartOptions> {
      daemon = new Daemon();
      const tier1 = makeFakeDriver(harness, {
        eventsForStart: (start) => [usageLimitEvent(start.sessionId)],
      });
      const tier2 = makeFakeDriver(fallback.harness, {
        eventsForStart: (start) => [completedEvent(start.sessionId)],
      });
      seam(daemon).registry.register(tier1.driver);
      seam(daemon).registry.register(tier2.driver);
      const sessionId = await createSessionViaIpc(daemon, {
        prompt: "composed",
        rawPrompt: "task",
        role: "general",
        agent: harness,
        model: params.model,
        ...(params.effort === undefined ? {} : { effort: params.effort }),
        cwd: workDir,
        noWorktree: true,
      });
      await vi.waitFor(() => expect(seam(daemon!).sessions.get(sessionId)?.status).toBe("completed"), { timeout: 5000 });
      expect(tier2.starts).toHaveLength(1);
      return tier2.starts[0]!;
    }

    it("antigravity level pass: a cooldown start on gemini-4-carbon clamps max to high like a direct run", async () => {
      writeConfig({
        tiers: { cooldownMinutes: 60 },
        agents: {
          general: {
            harness: "claude",
            model: "claude-opus-4",
            effort: "high",
            fallbacks: [{ harness: "antigravity", model: "gemini-4-carbon", effort: "max" }],
          },
        },
      });
      writeModelsCache();
      daemon = new Daemon();
      (seam(daemon) as unknown as { cooldowns: { set(h: AgentId, u: Date, r?: string): void } }).cooldowns.set(
        "claude",
        new Date(Date.now() + 60 * 60_000),
        "USAGE_LIMIT",
      );
      const tier2 = makeFakeDriver("antigravity", { eventsForStart: (start) => [completedEvent(start.sessionId)] });
      seam(daemon).registry.register(tier2.driver);

      const created = await createSessionViaIpc(daemon, {
        prompt: "cooldown",
        role: "general",
        agent: "claude",
        model: "claude-opus-4",
        effort: "high",
        cwd: workDir,
        noWorktree: true,
      });
      await vi.waitFor(() => expect(seam(daemon!).sessions.get(created)?.status).toBe("completed"), { timeout: 5000 });

      expect(tier2.starts).toHaveLength(1);
      expect(tier2.starts[0]).toMatchObject({ model: "gemini-4-carbon", effort: "high" });
      expect(tier2.starts[0]?.effort).toBe(directRunPair("antigravity", "gemini-4-carbon", "max").effort);
    });

    it("antigravity no-effort model: a fallback drops the inherited effort like a direct run", async () => {
      writeConfig({
        agents: {
          general: {
            harness: "claude",
            model: "claude-opus-4",
            effort: "high",
            fallbacks: [{ harness: "antigravity", model: "gemini-pro-orchestrator" }],
          },
        },
      });
      writeModelsCache();
      const start = await startOnTier("claude", { harness: "antigravity", model: "gemini-pro-orchestrator" }, {
        model: "claude-opus-4",
        effort: "high",
      });

      expect(start.model).toBe("gemini-pro-orchestrator");
      expect(start.effort).toBeUndefined();
      expect(start.effort).toBe(directRunPair("antigravity", "gemini-pro-orchestrator", "high").effort);
    });

    it("opencode variant: a fallback stores the base model and the effort, and the driver appends the variant", async () => {
      writeConfig({
        agents: {
          general: {
            harness: "claude",
            model: "claude-opus-4",
            effort: "high",
            fallbacks: [{ harness: "opencode", model: "prov/m", effort: "max" }],
          },
        },
      });
      writeModelsCache();
      const start = await startOnTier("claude", { harness: "opencode", model: "prov/m", effort: "max" }, {
        model: "claude-opus-4",
        effort: "high",
      });

      expect(start.model).toBe("prov/m");
      expect(start.effort).toBe("max");
      expect(start).toMatchObject(directRunPair("opencode", "prov/m", "max"));
      expect(withOpencodeVariant(start.model!, start.effort)).toEqual({ model: "prov/m#max", dropped: false });
    });
  });
});
