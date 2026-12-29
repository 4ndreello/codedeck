import type { HarnessModels } from "../../src/core/models.js";
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { Daemon } from "../../src/daemon/daemon.js";
import { getRegistry } from "../../src/drivers/registry.js";
import type { AgentDriver, DriverSession, StartOptions } from "../../src/core/driver.js";
import type { AgentEvent } from "../../src/core/events.js";
import type { FailureInfo } from "../../src/core/errors.js";
import type { AgentId, SessionStatus } from "../../src/core/session.js";
import type { RoleTier } from "../../src/config/config.js";
import { makeTempDir, removeTempDir, restoreEnv, seam, seed } from "./daemon-seam.js";

export const USAGE_LIMIT_FAILURE: FailureInfo = {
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

export function makeFakeDriver(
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

export function usageLimitEvent(sessionId: string, sourceKey = "log:10:0", detail = USAGE_LIMIT_FAILURE.detail): AgentEvent {
  return {
    type: "session.failed",
    sessionId,
    timestamp: new Date().toISOString(),
    error: detail ?? "usage limit",
    failure: { ...USAGE_LIMIT_FAILURE, detail },
    sourceKey,
  } as AgentEvent;
}

export function completedEvent(sessionId: string, sourceKey = "log:20:0"): AgentEvent {
  return {
    type: "session.completed",
    sessionId,
    timestamp: new Date().toISOString(),
    reason: "completed",
    sourceKey,
  } as AgentEvent;
}

export async function waitFor(predicate: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}


export function tierEnvironment(prefix: string) {
  const originalData = process.env.CODEDECK_DIR;
  const originalConfig = process.env.CODEDECK_CONFIG_DIR;
  const codedeckDir = makeTempDir(prefix + "-data-");
  const configDir = makeTempDir(prefix + "-cfg-");
  const workDir = makeTempDir(prefix + "-cwd-");
  process.env.CODEDECK_DIR = codedeckDir;
  process.env.CODEDECK_CONFIG_DIR = configDir;
  const registry = getRegistry();
  const savedDrivers = registry.list();
  return {
    codedeckDir,
    workDir,
    writeConfig(config: unknown) {
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
    },
    startRole(general: RoleTier & { fallbacks?: RoleTier[] }) {
      this.writeConfig(roleConfig(general));
      return new Daemon();
    },
    cleanup() {
      for (const driver of savedDrivers) registry.register(driver);
      restoreEnv("CODEDECK_DIR", originalData);
      restoreEnv("CODEDECK_CONFIG_DIR", originalConfig);
      removeTempDir(codedeckDir);
      removeTempDir(configDir);
      removeTempDir(workDir);
    },
  };
}

// The tier suites check how a run ends once its tiers are spent, so waiting for
// the reset is off here. tests/daemon-limit-retry.test.ts covers the wait.
export function roleConfig(general: RoleTier & { fallbacks?: RoleTier[] }) {
  return { agents: { general }, limitRetry: { enabled: false } };
}

export function sessionParams<T extends Record<string, unknown>>(cwd: string, params: T) {
  return { cwd, noWorktree: true, ...params };
}

export function waitForStatus(daemon: Daemon, sessionId: string, status: SessionStatus) {
  return vi.waitFor(() => expect(seam(daemon).sessions.get(sessionId)?.status).toBe(status), { timeout: 5000 });
}

export function limitedDriver(id: AgentId, sourceKey?: string) {
  return makeFakeDriver(id, { eventsForStart: (start) => [usageLimitEvent(start.sessionId, sourceKey)] });
}

export function completedDriver(id: AgentId, sourceKey?: string) {
  return makeFakeDriver(id, { eventsForStart: (start) => [completedEvent(start.sessionId, sourceKey)] });
}

export function registerDrivers(...drivers: FakeDriverControls[]) {
  for (const { driver } of drivers) getRegistry().register(driver);
}

export function seedWorkingTurn(daemon: Daemon, sessionId: string, cwd: string, prompt: string, rawPrompt: string) {
  seed(daemon, sessionId, "working", {
    agent: "claude", model: "claude-opus-4", effort: "high", role: "general", cwd,
  });
  seam(daemon).events.append(sessionId, {
    type: "turn.started", sessionId, timestamp: new Date().toISOString(),
    prompt, raw: { rawPrompt },
  });
}

export function heldCompletedDriver(id: AgentId) {
  const startEntered = Promise.withResolvers<void>();
  const releaseStart = Promise.withResolvers<void>();
  const tier2 = makeFakeDriver(id, {
    onStart: async (_start, attempt) => {
      if (attempt !== 1) return;
      startEntered.resolve();
      await releaseStart.promise;
    },
    eventsForStart: (start) => [completedEvent(start.sessionId)],
  });
  return { tier2, startEntered, releaseStart };
}

export function tierModelCatalog(): HarnessModels[] {
  return [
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
}

export function failedDriver(id: AgentId, error: string, failure: FailureInfo) {
  return makeFakeDriver(id, {
    eventsForStart: (start) => [{
      type: "session.failed", sessionId: start.sessionId,
      timestamp: new Date().toISOString(), error, failure,
    }],
  });
}
