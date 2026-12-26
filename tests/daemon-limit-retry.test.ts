import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Daemon } from "../src/daemon/daemon.js";
import { AntigravityDriver } from "../src/drivers/antigravity/driver.js";
import { getRegistry } from "../src/drivers/registry.js";
import type { AgentEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
import type { AgentId, Session } from "../src/core/session.js";
import { LIMIT_RETRY_PROMPT } from "../src/daemon/limit-retry.js";
import { FALLBACK_NOTICE, FOLLOW_UPS_NOTICE } from "../src/daemon/fallback.js";
import { getPaths } from "../src/config/paths.js";
import { resolvePluginDir, resolveRolePrompt } from "../src/core/roles.js";
import * as proc from "../src/utils/process.js";
import { processAlive, processStartTime } from "../src/utils/process.js";
import { fakeSocket, seam, seed } from "./helpers/daemon-seam.js";
import { onWindows } from "./helpers/platform.js";
import { completedEvent, makeFakeDriver, registerDrivers, sessionParams, tierEnvironment, waitFor } from "./helpers/tier-daemon.js";

const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

let env: ReturnType<typeof tierEnvironment>;
let daemon: Daemon;
let savedCodexHome: string | undefined;

beforeEach(() => {
  env = tierEnvironment("daemon-limit-retry");
  savedCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(env.workDir, "codex-home");
});

afterEach(async () => {
  vi.restoreAllMocks();
  close(daemon);
  if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = savedCodexHome;
  env.cleanup();
});

interface Internals {
  shuttingDown: boolean;
  limitRetry: { arm(): void; stop(): void };
  cooldowns: { set(h: AgentId, until: Date, reason?: string, provider?: string): void; clear(h: AgentId, provider?: string): void };
  attachDriverEvents(id: string, driver: unknown, session: unknown): Promise<void>;
  retryAfterLimit(id: string): Promise<void>;
}
const internals = (d: Daemon = daemon) => d as unknown as Internals;

function close(d: Daemon | undefined): void {
  if (!d) return;
  internals(d).shuttingDown = true;
  internals(d).limitRetry.stop();
  try { (d as unknown as { server?: { close(): void } }).server?.close(); } catch {}
  try { seam(d).db.close(); } catch {}
}

async function rpc(method: string, params: unknown = {}, d: Daemon = daemon): Promise<any> {
  const { writes, socket } = fakeSocket();
  await seam(d).handleRequest({ id: "r", method, params }, socket);
  const parsed = JSON.parse(writes[0]!);
  if (parsed.error) throw new Error(`${method}: ${JSON.stringify(parsed.error)}`);
  return parsed.result;
}

function limit(sessionId: string, resetsAt?: string, key = "log:10:0"): AgentEvent {
  const failure: FailureInfo = { code: "USAGE_LIMIT", blame: "infra", retryable: true, detail: "quota", ...(resetsAt ? { resetsAt } : {}) };
  return { type: "session.failed", sessionId, timestamp: iso(0), error: "quota reached", failure, sourceKey: key };
}
const tool = (sessionId: string, key: string): AgentEvent =>
  ({ type: "tool.started", sessionId, timestamp: iso(0), tool: { name: "bash" }, sourceKey: key }) as AgentEvent;

const row = (id: string, d: Daemon = daemon) => seam(d).sessions.get(id) as Session;
const events = (id: string, d: Daemon = daemon) => seam(d).events.listAll(id);
const types = (id: string) => events(id).map((event) => event.type);
const waits = (id: string) => events(id).filter((event) => event.type === "session.waiting") as any[];
const status = (id: string, want: string, d: Daemon = daemon) =>
  waitFor(() => row(id, d)?.status === want, `${id} to be ${want}, is ${row(id, d)?.status}`, 6000);

/** Pretends the reset passed: the quota is back and the session is due. */
function openQuota(id: string, harness: AgentId, provider?: string): void {
  internals().cooldowns.clear(harness, provider);
  seam(daemon).sessions.update(id, { retryAt: iso(-1) });
}

async function wake(id: string, harness: AgentId, provider?: string): Promise<void> {
  openQuota(id, harness, provider);
  await internals().retryAfterLimit(id);
}

async function create(params: Record<string, unknown>): Promise<string> {
  return (await rpc("session.create", sessionParams(env.workDir, params))).session.id;
}

function start(config: unknown = {}): void {
  env.writeConfig(config);
  daemon = new Daemon();
}

describe("waiting out the usage limit", () => {
  it("goes on with the same conversation a second after the reset, with nobody asking", async () => {
    start();
    const resetsAt = iso(1500);
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [tool(s.sessionId, "log:1:0"), limit(s.sessionId, resetsAt)] });
    registerDrivers(agy);
    const id = await create({ prompt: "build it", agent: "antigravity", model: "gemini-pro" });

    await status(id, "idle");
    expect(row(id)).toMatchObject({ retryAt: new Date(Date.parse(resetsAt) + 1000).toISOString() });
    expect(row(id).failure).toBeUndefined();
    expect(row(id).pid).toBeUndefined();
    expect(row(id).completedAt).toBeUndefined();
    expect(types(id).slice(-2)).toEqual(["session.failed", "session.waiting"]);
    expect(waits(id)).toEqual([expect.objectContaining({
      reason: "USAGE_LIMIT", until: row(id).retryAt, attempt: 1, since: expect.any(String),
    })]);

    await status(id, "completed");
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(resetsAt) + 1000);
    expect(agy.starts).toHaveLength(1);
    expect(agy.sends).toEqual([{ message: LIMIT_RETRY_PROMPT, session: expect.objectContaining({ id, nativeSessionId: "antigravity-native-1" }) }]);
    expect(row(id).retryAt).toBeUndefined();
    expect(events(id).findLast((event) => event.type === "turn.started")?.raw).toEqual({ continuation: true });
  });

  it("tells live followers about the wait and never about the failure", async () => {
    start();
    const gate = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) { await gate.promise; yield limit(s.sessionId, iso(HOUR)); },
    });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    const seen = vi.spyOn(daemon as any, "broadcast");
    gate.resolve();
    await status(id, "idle");
    const kinds = seen.mock.calls.map(([, event]) => (event as AgentEvent).type);
    expect(kinds).toContain("session.waiting");
    expect(kinds).not.toContain("session.failed");
  });

  it("takes the configured cooldown when the harness names no reset", async () => {
    start({ tiers: { cooldownMinutes: 25 } });
    registerDrivers(makeFakeDriver("opencode", { eventsForStart: (s) => [limit(s.sessionId)] }));
    const before = Date.now();
    const id = await create({ prompt: "p", agent: "opencode", model: "opencode-go/glm-5" });
    await status(id, "idle");
    const at = Date.parse(row(id).retryAt!);
    expect(at).toBeGreaterThanOrEqual(before + 25 * 60_000 + 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 25 * 60_000 + 1000);
  });

  it("dates a codex limit from the rollout, and ignores its second failure frame", async () => {
    start();
    const resetsAt = Math.floor((Date.now() + 2 * HOUR) / 1000);
    const dir = path.join(process.env.CODEX_HOME!, "sessions/2026/12/26");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "rollout-1.jsonl"), JSON.stringify({
      timestamp: iso(0), type: "event_msg",
      payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: resetsAt } } },
    }) + "\n");
    registerDrivers(makeFakeDriver("codex", {
      eventsForStart: (s) => [limit(s.sessionId, undefined, "log:1:0"), limit(s.sessionId, undefined, "log:2:0")],
    }));
    const id = await create({ prompt: "p", agent: "codex", model: "gpt-5" });
    await status(id, "idle");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(row(id).status).toBe("idle");
    expect(row(id).retryAt).toBe(new Date(resetsAt * 1000 + 1000).toISOString());
    expect(waits(id)).toHaveLength(1);
    expect(events(id).filter((event) => event.type === "session.failed")).toHaveLength(1);
  });

  it("does not wait when it is off, or when the reset is past the limit", async () => {
    start({ limitRetry: { enabled: false } });
    registerDrivers(makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] }));
    const off = await create({ prompt: "p", agent: "antigravity" });
    await status(off, "failed");
    expect(row(off).failure?.code).toBe("USAGE_LIMIT");
    expect(waits(off)).toEqual([]);

    env.writeConfig({ limitRetry: { maxWaitHours: 0.5 } });
    const far = await create({ prompt: "p", agent: "antigravity" });
    await status(far, "failed");
    expect(row(far).retryAt).toBeUndefined();
    expect(waits(far)).toEqual([]);
  });

  it("leaves open sessions alone", async () => {
    start();
    seed(daemon, "sess-open", "working", { agent: "claude", origin: "open", cwd: env.workDir });
    const claude = makeFakeDriver("claude", { eventsForStart: () => [limit("sess-open", iso(HOUR))] });
    await internals().attachDriverEvents("sess-open", claude.driver, { id: "sess-open", cwd: env.workDir });
    expect(row("sess-open").status).toBe("failed");
  });
});

describe("coming back", () => {
  it("repeats a turn that never produced anything", async () => {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy);
    const id = await create({ prompt: "build it", agent: "antigravity" });
    await status(id, "idle");
    await wake(id, "antigravity");
    expect(agy.sends.map((sent) => sent.message)).toEqual(["build it"]);
    await status(id, "completed");
  });

  it("starts over on the same tier when there is no native conversation", async () => {
    start();
    const agy = makeFakeDriver("antigravity", {
      nativeIdForStart: () => "",
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(HOUR))] : [completedEvent(s.sessionId)],
    });
    registerDrivers(agy);
    const id = await create({ prompt: "build it", agent: "antigravity", model: "gemini-pro" });
    await status(id, "idle");
    await wake(id, "antigravity");
    await status(id, "completed");
    expect(agy.sends).toEqual([]);
    expect(agy.starts).toHaveLength(2);
    expect(agy.starts[1]).toMatchObject({ sessionId: id, model: "gemini-pro", prompt: `build it\n\n${FALLBACK_NOTICE}` });
    expect(types(id)).not.toContain("session.fallback");
    expect(row(id).retryAt).toBeUndefined();
  });

  it("counts attempts while nothing gets done and starts again after a tool call", async () => {
    start();
    let turn = 0;
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: (s) => [limit(s.sessionId, iso(1000))],
      eventsForSend: (s) => {
        turn += 1;
        const key = `log:${turn}00:0`;
        return turn < 3 ? [limit(s.id, iso(1000), key)] : [tool(s.id, `log:${turn}01:0`), limit(s.id, iso(1000), key)];
      },
    });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    const expected = [{ attempt: 1, floor: 1000 }, { attempt: 2, floor: 60_000 }, { attempt: 3, floor: 120_000 }, { attempt: 1, floor: 1000 }];
    for (const [index, { attempt, floor }] of expected.entries()) {
      await waitFor(() => waits(id).length === index + 1 && row(id).status === "idle", `wait ${index + 1}`);
      const wait = waits(id)[index];
      expect(wait.attempt).toBe(attempt);
      expect(Date.parse(wait.until) - Date.parse(wait.timestamp)).toBeGreaterThanOrEqual(floor);
      if (index === 1 || index === 2) expect(wait.since).toBe(waits(id)[0].since);
      if (index < 3) {
        await waitFor(() => (agy.handles.get(id) as any).drained === true, "turn to drain");
        await wake(id, "antigravity");
      }
    }
    expect(waits(id)[3].since).not.toBe(waits(id)[0].since);
  });

  it("moves to a tier that opened first and records the switch", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(2 * HOUR))] : [completedEvent(s.sessionId)],
    });
    const oc = makeFakeDriver("opencode", { eventsForStart: (s) => [limit(s.sessionId, iso(5 * HOUR), "log:11:0")] });
    registerDrivers(agy, oc);
    const id = await create({ prompt: "composed", rawPrompt: "build it", role: "general", agent: "antigravity", model: "gemini-pro" });
    await status(id, "idle");
    // Waits for the first tier to open, not for the one it stopped on.
    expect(row(id)).toMatchObject({ agent: "opencode", model: "openrouter/r1" });
    expect(Date.parse(row(id).retryAt!)).toBeLessThan(Date.now() + 2 * HOUR + 1001);

    await wake(id, "antigravity");
    await status(id, "completed");
    expect(row(id)).toMatchObject({ agent: "antigravity", model: "gemini-pro" });
    expect(row(id).retryAt).toBeUndefined();
    expect(agy.starts[1].logGeneration).toBe(2);
    expect(seam(daemon).events.listByType(id, "session.fallback").at(-1)).toMatchObject({
      from: { harness: "opencode", model: "openrouter/r1" }, to: { harness: "antigravity", model: "gemini-pro" }, reason: "USAGE_LIMIT", tier: 0,
    });
  });

  it("waits again without starting anything when no tier opened, and gives up past the limit", async () => {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(3 * HOUR))] });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    seam(daemon).sessions.update(id, { retryAt: iso(-1) });
    await internals().retryAfterLimit(id);
    expect(row(id).status).toBe("idle");
    expect(Date.parse(row(id).retryAt!)).toBeGreaterThan(Date.now() + 2.9 * HOUR);
    expect(waits(id).map((wait) => wait.attempt)).toEqual([1, 2]);

    env.writeConfig({ limitRetry: { maxWaitHours: 1 } });
    seam(daemon).sessions.update(id, { retryAt: iso(-1) });
    await internals().retryAfterLimit(id);
    expect(row(id)).toMatchObject({ status: "failed", failure: { code: "USAGE_LIMIT" } });
    expect(row(id).retryAt).toBeUndefined();
    expect(agy.starts).toHaveLength(1);
    expect(agy.sends).toEqual([]);
  });

  it("ends failed with a classified failure when the retry cannot start", async () => {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    agy.driver.send = async () => { throw Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" }); };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    await wake(id, "antigravity");
    expect(row(id)).toMatchObject({ status: "failed", failure: { code: "SPAWN_FAILED" } });
    expect(row(id).retryAt).toBeUndefined();
  });

  it("stops a harness that never exited before resuming", async () => {
    start();
    const release = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) { yield limit(s.sessionId, iso(HOUR)); await release.promise; },
    });
    const stop = agy.driver.stop;
    agy.driver.stop = async (session) => { release.resolve(); await stop(session); };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    expect(agy.stops).toEqual([]);
    await wake(id, "antigravity");
    expect(agy.stops).toHaveLength(1);
    expect(agy.sends).toHaveLength(1);
    await status(id, "completed");
  });

  it("holds a retry while the limited turn is still being read", async () => {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    await waitFor(() => (agy.handles.get(id) as any).drained === true, "turn to drain");
    agy.handles.set(id, { nativeSessionId: "n", done: true, drained: false });
    await wake(id, "antigravity");
    expect(agy.sends).toEqual([]);
    expect(row(id).status).toBe("idle");
    agy.handles.set(id, { nativeSessionId: "n", done: true, drained: true });
    await internals().retryAfterLimit(id);
    expect(agy.sends).toHaveLength(1);
  });

  it("resumes both of two sessions due at the same instant", async () => {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy);
    const ids = [await create({ prompt: "a", agent: "antigravity" }), await create({ prompt: "b", agent: "antigravity" })];
    for (const id of ids) await status(id, "idle");
    for (const id of ids) openQuota(id, "antigravity");
    internals().limitRetry.arm();
    for (const id of ids) await status(id, "completed");
    expect(agy.sends.map((sent) => sent.session.id).sort()).toEqual([...ids].sort());
  });
});

describe("what must not go wrong while nobody looks", () => {
  const locked = () => new Error("database is locked");

  /** Makes the next `times` row writes that match fail as a busy store does. */
  function lockRowWrites(times: number, matches: (patch: any) => boolean) {
    const { sessions } = seam(daemon);
    const update = sessions.update.bind(sessions);
    let left = times;
    vi.spyOn(sessions, "update").mockImplementation((id: string, patch: any) => {
      if (left > 0 && matches(patch)) { left -= 1; throw locked(); }
      update(id, patch);
    });
    return () => left;
  }

  it("waits for its own reset when another model of the same harness is out for days", async () => {
    start({ agents: { general: { harness: "claude", model: "opus", fallbacks: [{ harness: "claude", model: "sonnet" }] } } });
    const resetsAt = iso(2 * HOUR);
    const claude = makeFakeDriver("claude", {
      eventsForStart: (s, attempt) => [attempt === 1
        ? limit(s.sessionId, iso(5 * 24 * HOUR))
        : limit(s.sessionId, resetsAt, "log:11:0")],
    });
    registerDrivers(claude);
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "claude", model: "opus" });
    await waitFor(() => claude.starts.length === 2, "the second tier");
    await status(id, "idle");
    expect(row(id)).toMatchObject({ model: "sonnet", retryAt: new Date(Date.parse(resetsAt) + 1000).toISOString() });

    // Two hours later opus is still out, and sonnet goes on.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(resetsAt) + 1000 });
    try { await internals().retryAfterLimit(id); } finally { vi.useRealTimers(); }
    expect(claude.sends).toHaveLength(1);
  });

  it("does not take the long reset of another session for its own when it was told none", async () => {
    start({ tiers: { cooldownMinutes: 25 } });
    const claude = makeFakeDriver("claude", { eventsForStart: (s) => [limit(s.sessionId)] });
    registerDrivers(claude);
    internals().cooldowns.set("claude", new Date(Date.now() + 5 * 24 * HOUR), "USAGE_LIMIT");
    const id = await create({ prompt: "p", agent: "claude", model: "sonnet" });
    await status(id, "idle");
    const due = Date.parse(row(id).retryAt!);
    expect(Math.abs(due - (Date.now() + 25 * 60_000 + 1000))).toBeLessThan(5000);

    internals().cooldowns.set("claude", new Date(Date.now() + 5 * 24 * HOUR), "USAGE_LIMIT");
    await waitFor(() => (claude.handles.get(id) as any).drained === true, "turn to drain");
    vi.useFakeTimers({ toFake: ["Date"], now: due });
    try { await internals().retryAfterLimit(id); } finally { vi.useRealTimers(); }
    expect(claude.sends).toHaveLength(1);
  });

  it("ends the limited harness before the next tier starts in the same directory", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const gone = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) {
        yield limit(s.sessionId, iso(HOUR));
        await gone.promise;
        // What it still says is about a tier the session has left.
        yield completedEvent(s.sessionId, "log:30:0");
      },
    });
    const { stop } = agy.driver;
    agy.driver.stop = async (session) => { await stop(session); gone.resolve(); };
    let stopsAtStart = -1;
    const running = Promise.withResolvers<void>();
    const oc = makeFakeDriver("opencode", {
      onStart: () => { stopsAtStart = agy.stops.length; },
      eventsForStart: async function* (s) { await running.promise; yield completedEvent(s.sessionId, "log:40:0"); },
    });
    const released: string[] = [];
    agy.driver.release = (sessionId) => { released.push(sessionId); };
    registerDrivers(agy, oc);
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await waitFor(() => oc.starts.length === 1 && released.length === 1, "the switch");
    expect(stopsAtStart).toBe(1);
    expect(row(id)).toMatchObject({ agent: "opencode" });
    expect(types(id)).not.toContain("session.completed");
    running.resolve();
    await status(id, "completed");
  });

  /** A harness that hits its limit at once and, the first time, takes `ended` to go away. */
  function slowToEnd(harness: AgentId, ended: Promise<void>, key = "log:10:0") {
    const fake = makeFakeDriver(harness, { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR), key)] });
    const ending = Promise.withResolvers<void>();
    const { stop } = fake.driver;
    fake.driver.stop = async (session) => {
      await stop(session);
      if (fake.stops.length > 1) return;
      ending.resolve();
      await ended;
    };
    return { ...fake, ending: ending.promise };
  }

  it("a stop while the second tier is being ended keeps the third from starting", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [
        { harness: "opencode", model: "openrouter/r1" }, { harness: "claude", model: "sonnet" },
      ] } },
    });
    const ended = Promise.withResolvers<void>();
    const second = slowToEnd("opencode", ended.promise, "log:11:0");
    const third = makeFakeDriver("claude", { eventsForStart: (s) => [completedEvent(s.sessionId, "log:12:0")] });
    registerDrivers(makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] }), second, third);
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await second.ending;
    // The switch that started the second tier is over by now.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await rpc("session.stop", { id });
    // Queued now, it would wait for a turn that never comes.
    await expect(rpc("session.send", { id, message: "one more thing" })).rejects.toThrow("SESSION_BUSY");
    ended.resolve();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(row(id).pendingMessage).toBeUndefined();
    expect(third.starts).toEqual([]);
    expect(row(id)).toMatchObject({ status: "stopped", agent: "opencode" });
    // Refused only while the switch lets go.
    expect(await rpc("session.send", { id, message: "go on" })).toMatchObject({ ok: true, queued: false });
  });

  it("a message sent while a tier is being ended goes to the next one, once", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const ended = Promise.withResolvers<void>();
    const first = slowToEnd("antigravity", ended.promise);
    const oc = makeFakeDriver("opencode", {
      eventsForStart: (s) => [completedEvent(s.sessionId, "log:20:0")],
      eventsForSend: (s) => [completedEvent(s.id, "log:30:0")],
    });
    registerDrivers(first, oc);
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await first.ending;
    expect(await rpc("session.send", { id, message: "and test it" })).toEqual({ ok: true, queued: true });
    ended.resolve();
    await waitFor(() => oc.sends.length === 1, "the message");
    expect(first.sends).toEqual([]);
    expect(oc.starts).toHaveLength(1);
    expect(oc.starts[0].prompt).not.toContain("and test it");
    expect(oc.sends[0].message).toBe("and test it");
    await status(id, "completed");
  });

  it("never resumes the conversation a previous tier left in its runtime", async () => {
    const { id, agy } = await limited();
    seam(daemon).sessions.update(id, { nativeSessionId: null as unknown as undefined });
    expect((agy.handles.get(id) as any).nativeSessionId).toBe("antigravity-native-1");
    await wake(id, "antigravity");
    expect(agy.sends).toEqual([]);
    expect(agy.starts).toHaveLength(2);
  });

  it("says once in the log that a retry is held back", async () => {
    const { id, agy } = await limited();
    agy.handles.clear();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }));
    vi.spyOn(proc, "pidIdentity").mockReturnValue("unknown");
    await wake(id, "antigravity");
    await internals().retryAfterLimit(id);
    const log = fs.readFileSync(getPaths().daemonLog, "utf8");
    expect(log.split("holding the retry")).toHaveLength(2);
  });

  it("hands a new tier the message that was interrupted, not only the first prompt", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(HOUR))] : [completedEvent(s.sessionId, "log:99:0")],
    });
    const oc = makeFakeDriver("opencode", {
      eventsForStart: (s) => [completedEvent(s.sessionId)],
      eventsForSend: (s) => [limit(s.id, iso(5 * HOUR), "log:50:0")],
    });
    registerDrivers(agy, oc);
    const id = await create({ prompt: "composed", rawPrompt: "FIRST TASK", role: "general", agent: "antigravity", model: "gemini-pro" });
    await status(id, "completed");
    await waitFor(() => (oc.handles.get(id) as any)?.drained === true, "turn to drain");
    await rpc("session.send", { id, message: "SECOND TASK" });
    await status(id, "idle");
    await wake(id, "antigravity");
    await status(id, "completed");
    expect(agy.starts[1].prompt).toContain(`FIRST TASK\n\n${FOLLOW_UPS_NOTICE}\n\n1. SECOND TASK\n\n${FALLBACK_NOTICE}`);
  });

  it.each([
    [72, "failed", undefined, true],
    [2, "idle", undefined, true],
    // A tier with quota left is no reason to run three-day-old work.
    [72, "failed", "general", true],
    [72, "failed", "general", false],
    [2, "completed", "general", true],
    // Older than the 12 hours, but late by less than that: only the switch is refused.
    [12.5, "idle", undefined, true],
    [12.5, "idle", "reviewer", true],
    [12.5, "failed", "general", true],
  ] as const)("a limit found at boot in a log last written %s hours ago leaves the session %s (role: %s, frame with a date: %s)", async (hours, want, role, dated) => {
    start(role ? {
      agents: {
        general: { harness: "opencode", model: "opencode-go/glm-5", fallbacks: [{ harness: "antigravity", model: "gemini-pro" }] },
        reviewer: { harness: "opencode", model: "opencode-go/glm-5" },
      },
    } : {});
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [completedEvent(s.sessionId, "log:99:0")] });
    registerDrivers(agy);
    const at = Date.now() - hours * HOUR;
    const file = path.join(getPaths().logsDir, "sess-old.ndjson");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      type: "error", ...(dated ? { timestamp: at } : {}), sessionID: "ses_old",
      error: { name: "APIError", data: { message: "OpenCode Go weekly usage limit reached." } },
    }) + "\n");
    fs.utimesSync(file, new Date(at), new Date(at));
    const deadPid = spawnSync(process.execPath, ["-e", ""]).pid!;
    seed(daemon, "sess-old", "working", {
      agent: "opencode", model: "opencode-go/glm-5", nativeSessionId: "ses_old", cwd: env.workDir, role,
      pid: deadPid, pidStartTime: "1", logOffset: 0, stderrOffset: 0,
    });
    const retry = vi.spyOn(internals().limitRetry, "arm").mockImplementation(() => {});
    await seam(daemon).recover();
    await status("sess-old", want);
    if (want === "failed") {
      expect(row("sess-old").failure?.code).toBe("USAGE_LIMIT");
      expect(retry).not.toHaveBeenCalled();
      // Nor at the next boot, which reads it from the store.
      close(daemon);
      daemon = new Daemon();
      vi.spyOn(internals().limitRetry, "arm").mockImplementation(() => {});
      await seam(daemon).recover();
      expect(row("sess-old").status).toBe("failed");
      expect(agy.starts).toEqual([]);
    } else if (want === "completed") {
      expect(agy.starts).toHaveLength(1);
    } else {
      // Counted from when the harness stopped, not from this boot.
      expect(Math.abs(Date.parse(row("sess-old").retryAt!) - (at + HOUR + 1000))).toBeLessThan(2000);
    }
  });

  it.each([
    // [hours since the log was written, what is left of "Resets in 3h"]
    [2, HOUR],
    [10, 0],
  ])("a relative reset with no date, read %i hours late, counts from the log", async (hours, left) => {
    start();
    const at = Date.now() - hours * HOUR;
    const file = path.join(getPaths().logsDir, "sess-undated.ndjson");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ error: "Individual quota reached. Resets in 3h." }) + "\n");
    fs.utimesSync(file, new Date(at), new Date(at));
    seed(daemon, "sess-undated", "working", {
      agent: "antigravity", nativeSessionId: "n", cwd: env.workDir,
      pid: spawnSync(process.execPath, ["-e", ""]).pid!, pidStartTime: "1", logOffset: 0, stderrOffset: 0,
    });
    vi.spyOn(internals().limitRetry, "arm").mockImplementation(() => {});
    await seam(daemon).recover();
    await status("sess-undated", "idle");
    expect(Math.abs(Date.parse(row("sess-undated").retryAt!) - (at + 3 * HOUR + 1000))).toBeLessThan(2000);
    expect(Date.parse(row("sess-undated").retryAt!) - Date.now()).toBeLessThan(left + 2000);
  });

  async function limited(options: Parameters<typeof makeFakeDriver>[1] = {}) {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))], ...options });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity", model: "gemini-pro" });
    await status(id, "idle");
    await waitFor(() => (agy.handles.get(id) as any).drained === true, "turn to drain");
    return { id, agy };
  }

  it("tries again after a busy store that also kept the row from going back to idle", async () => {
    const { id, agy } = await limited();
    openQuota(id, "antigravity");
    seam(daemon).sessions.update(id, { status: "working" });
    internals().limitRetry.arm();
    await status(id, "completed");
    expect(agy.sends).toHaveLength(1);
  });

  it("keeps reading a harness whose start could not be written down at first", async () => {
    const { id, agy } = await limited();
    openQuota(id, "antigravity");
    const left = lockRowWrites(3, (patch) => patch.status === "working" && patch.retryAt === null);
    await internals().retryAfterLimit(id);
    expect(left()).toBe(0);
    await status(id, "completed");
    expect(agy.sends).toHaveLength(1);
    expect(agy.stops).toEqual([]);
  });

  it("keeps reading a restarted harness whose start could not be written down at first", async () => {
    const { id, agy } = await limited({
      nativeIdForStart: () => "",
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(HOUR))] : [completedEvent(s.sessionId, "log:99:0")],
    });
    openQuota(id, "antigravity");
    const left = lockRowWrites(3, (patch) => patch.retryAt === null && patch.status === undefined);
    await internals().retryAfterLimit(id);
    expect(left()).toBe(0);
    await status(id, "completed");
    expect(agy.starts).toHaveLength(2);
    expect(agy.stops).toEqual([]);
  });

  it("retries a tier switch after a busy store, and records it once", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(HOUR))] : [completedEvent(s.sessionId, "log:99:0")],
    });
    registerDrivers(agy, makeFakeDriver("opencode", { eventsForStart: (s) => [limit(s.sessionId, iso(5 * HOUR), "log:11:0")] }));
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await waitFor(() => row(id).agent === "opencode" && row(id).status === "idle", "the wait on the second tier");
    // Neither the switch nor the turn that starts it may be left half made.
    const switching = lockRowWrites(1, (patch) => patch.agent === "antigravity");
    const starting = lockRowWrites(2, (patch) => patch.status === "working" && !patch.agent);
    await wake(id, "antigravity");
    expect([switching(), starting()]).toEqual([0, 0]);
    await status(id, "completed");
    expect(agy.starts).toHaveLength(2);
    expect(seam(daemon).events.listByType(id, "session.fallback")).toHaveLength(2);
  });

  it("a stop wins over a tier switch that is waiting for the store", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy, makeFakeDriver("opencode", { eventsForStart: (s) => [limit(s.sessionId, iso(5 * HOUR), "log:11:0")] }));
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await waitFor(() => row(id).agent === "opencode" && row(id).status === "idle", "the wait on the second tier");
    let busy = true;
    const left = lockRowWrites(1000, (patch) => busy && patch.agent === "antigravity");
    const switching = wake(id, "antigravity");
    await waitFor(() => left() < 1000, "the busy store");
    await rpc("session.stop", { id });
    busy = false;
    await switching;
    expect(row(id)).toMatchObject({ status: "stopped", agent: "opencode" });
    expect(seam(daemon).events.listByType(id, "session.fallback")).toHaveLength(1);
    expect(agy.starts).toHaveLength(1);
  });

  it("holds the retry while a process that may be the old harness lives, and only up to the limit", async () => {
    const { id, agy } = await limited();
    close(daemon);
    daemon = new Daemon();
    agy.handles.clear();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }));
    // Windows and macOS cannot tell a recycled PID from the harness.
    vi.spyOn(proc, "pidIdentity").mockReturnValue("unknown");
    await wake(id, "antigravity");
    expect(agy.sends).toEqual([]);
    expect(row(id).status).toBe("idle");

    seam(daemon).sessions.update(id, { retryAt: iso(-13 * HOUR) });
    await internals().retryAfterLimit(id);
    expect(agy.sends).toEqual([]);
    expect(row(id)).toMatchObject({ status: "failed", failure: { code: "USAGE_LIMIT" } });
  });

  it("goes on past a live PID recorded before the machine last booted", async () => {
    const { id, agy } = await limited();
    agy.handles.clear();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }));
    fs.utimesSync(file, new Date(0), new Date(0));
    vi.spyOn(proc, "pidIdentity").mockReturnValue("unknown");
    await wake(id, "antigravity");
    expect(agy.sends).toHaveLength(1);
  });

  it("forgets the process of a turn it saw end, so its PID cannot hold a later daemon", async () => {
    start();
    const file = (id: string) => path.join(getPaths().logsDir, `${id}.process.json`);
    seed(daemon, "sess-seen", "working", { agent: "antigravity", cwd: env.workDir, nativeSessionId: "n" });
    fs.mkdirSync(getPaths().logsDir, { recursive: true });
    fs.writeFileSync(file("sess-seen"), JSON.stringify({ pid: 4242 }));
    const agy = makeFakeDriver("antigravity", { eventsForStart: () => [limit("sess-seen", iso(HOUR))] });
    const other = { id: "sess-seen", cwd: env.workDir, pid: 4243 };
    await internals().attachDriverEvents("sess-seen", agy.driver, other);
    expect(fs.existsSync(file("sess-seen"))).toBe(true);
    seam(daemon).sessions.update("sess-seen", { status: "working" });
    const again = makeFakeDriver("antigravity", { eventsForStart: () => [limit("sess-seen", iso(HOUR), "log:20:0")] });
    await internals().attachDriverEvents("sess-seen", again.driver, { ...other, pid: 4242 });
    expect(fs.existsSync(file("sess-seen"))).toBe(false);
  });

  it("moves the log cursor past a second failure frame it skips", async () => {
    const offsets = { log: 100, stderr: 0 };
    const { id } = await limited({
      offsets,
      eventsForStart: async function* (s) {
        yield limit(s.sessionId, iso(HOUR));
        offsets.log = 250;
        yield limit(s.sessionId, iso(HOUR), "log:100:0");
      },
    });
    expect(row(id).logOffset).toBe(250);
    expect(waits(id)).toHaveLength(1);
  });

  it("a stop that fails leaves the wait on, even past its time", async () => {
    const { id, agy } = await limited();
    const { retryAt } = row(id);
    const { stop } = agy.driver;
    agy.driver.stop = async () => { throw new Error("EPERM"); };
    await expect(rpc("session.stop", { id })).rejects.toThrow("STOP_FAILED");
    expect(row(id)).toMatchObject({ status: "idle", retryAt });

    // The timer finds nothing due while a stop has the row, and must come back.
    openQuota(id, "antigravity");
    agy.driver.stop = async () => {
      internals().limitRetry.arm();
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new Error("EPERM");
    };
    await expect(rpc("session.stop", { id })).rejects.toThrow("STOP_FAILED");
    agy.driver.stop = stop;
    await status(id, "completed");
    expect(agy.sends).toHaveLength(1);
  });

  it("a stop ends the wait but owns up to a process it cannot prove to be the old harness", async () => {
    const { id, agy } = await limited();
    agy.handles.clear();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }));
    vi.spyOn(proc, "pidIdentity").mockReturnValue("unknown");
    await expect(rpc("session.stop", { id })).rejects.toThrow(new RegExp(`STOP_UNSAFE.*PID ${process.pid} `));
    expect(row(id).status).toBe("stopped");
    expect(row(id).retryAt).toBeUndefined();
    await wake(id, "antigravity").catch(() => {});
    expect(agy.sends).toEqual([]);
  });

  it("ignores a completion that arrives while the retry ends the old harness, and resumes once", async () => {
    start();
    const gone = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) {
        yield limit(s.sessionId, iso(HOUR));
        await gone.promise;
        yield completedEvent(s.sessionId, "log:30:0");
      },
      eventsForSend: (s) => [completedEvent(s.id, "log:99:0")],
    });
    const { stop } = agy.driver;
    agy.driver.stop = async (session) => {
      gone.resolve();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await stop(session);
    };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    openQuota(id, "antigravity");
    internals().limitRetry.arm();
    await status(id, "completed");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(agy.sends).toHaveLength(1);
    expect(events(id).filter((event) => event.type === "session.completed")).toHaveLength(1);
    expect(events(id).filter((event) => event.type === "session.failed")).toHaveLength(1);
  });

  it("keeps a stopped session stopped when its harness completes on the way out", async () => {
    start();
    const gone = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) {
        yield limit(s.sessionId, iso(HOUR));
        await gone.promise;
        yield completedEvent(s.sessionId, "log:30:0");
      },
    });
    const { stop } = agy.driver;
    agy.driver.stop = async (session) => {
      gone.resolve();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await stop(session);
    };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    await rpc("session.stop", { id });
    expect(row(id).status).toBe("stopped");
    expect(types(id).slice(-2)).toEqual(["session.waiting", "session.completed"]);
    expect(events(id).at(-1)).toMatchObject({ reason: "stopped" });
  });

  it("fails out loud when the store is busy as an immediate switch begins", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "gemini-pro", fallbacks: [{ harness: "opencode", model: "openrouter/r1" }] } },
    });
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    const store = seam(daemon).events;
    const { stop } = agy.driver;
    // Called right before the switch reads the history.
    agy.driver.stop = async (session) => {
      await stop(session);
      vi.spyOn(store, "listAll").mockImplementationOnce(() => { throw locked(); });
    };
    registerDrivers(agy, makeFakeDriver("opencode"));
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "gemini-pro" });
    await status(id, "failed");
    expect(row(id).failure?.code).toBe("STORE_BUSY");
  });

  it("gives up in one write: a busy store does not record it twice", async () => {
    const { id } = await limited();
    await rpc("session.send", { id, message: "and test it" });
    seam(daemon).sessions.update(id, { retryAt: iso(-13 * HOUR) });
    const { sessions } = seam(daemon);
    const setStatus = sessions.setStatus.bind(sessions);
    let busy = 1;
    vi.spyOn(sessions, "setStatus").mockImplementation((sid: string, next: any, extra?: any) => {
      if (next === "failed" && busy > 0) { busy -= 1; throw locked(); }
      return setStatus(sid, next, extra);
    });
    await internals().retryAfterLimit(id);
    expect(busy).toBe(0);
    expect(row(id).status).toBe("idle");
    await internals().retryAfterLimit(id);
    expect(events(id).filter((event) => event.type === "session.failed")).toHaveLength(2);
    expect(row(id).failure?.detail).toBe("quota (queued message not sent: and test it)");
  });

  it("starts over with the run instructions when the session has no role", async () => {
    start();
    const agy = makeFakeDriver("antigravity", {
      nativeIdForStart: () => "",
      eventsForStart: (s, attempt) => attempt === 1 ? [limit(s.sessionId, iso(HOUR))] : [completedEvent(s.sessionId, "log:99:0")],
    });
    registerDrivers(agy);
    const composed = resolveRolePrompt(resolvePluginDir(), undefined, "build it");
    const id = await create({ prompt: composed, rawPrompt: "build it", agent: "antigravity" });
    await status(id, "idle");
    await wake(id, "antigravity");
    await status(id, "completed");
    expect(agy.starts[1].prompt).toBe(`${composed}\n\n${FALLBACK_NOTICE}`);
  });

  it("tries again when the store is busy before the resumed turn starts", async () => {
    const { id, agy } = await limited();
    openQuota(id, "antigravity");
    const left = lockRowWrites(1, (patch) => patch.status === "working");
    await internals().retryAfterLimit(id);
    expect(left()).toBe(0);
    expect(agy.sends).toEqual([]);
    expect(row(id)).toMatchObject({ status: "idle", retryAt: expect.any(String) });
    internals().limitRetry.arm();
    await status(id, "completed");
    expect(agy.sends).toHaveLength(1);
  });

  it("records the failure and the wait together or not at all", async () => {
    start();
    seed(daemon, "sess-atomic", "working", { agent: "antigravity", cwd: env.workDir, nativeSessionId: "n" });
    const store = seam(daemon).events;
    const append = store.append.bind(store);
    let busy = 1;
    vi.spyOn(store, "append").mockImplementation((id: string, event: AgentEvent, raw?: unknown) => {
      if (event.type === "session.waiting" && busy > 0) { busy -= 1; throw locked(); }
      return append(id, event, raw);
    });
    const agy = makeFakeDriver("antigravity", { eventsForStart: () => [limit("sess-atomic", iso(HOUR))] });
    await internals().attachDriverEvents("sess-atomic", agy.driver, { id: "sess-atomic", cwd: env.workDir });
    expect(busy).toBe(0);
    expect(row("sess-atomic")).toMatchObject({ status: "idle", retryAt: expect.any(String) });
    expect(types("sess-atomic")).toEqual(["session.failed", "session.waiting"]);
  });

  it("drops the PID of the limited turn", async () => {
    start();
    seed(daemon, "sess-pid", "working", { agent: "antigravity", cwd: env.workDir, pid: 4242, pidStartTime: "7" });
    const agy = makeFakeDriver("antigravity", { eventsForStart: () => [limit("sess-pid", iso(HOUR))] });
    await internals().attachDriverEvents("sess-pid", agy.driver, { id: "sess-pid", cwd: env.workDir });
    expect(row("sess-pid").status).toBe("idle");
    expect(row("sess-pid").pid).toBeUndefined();
    expect(row("sess-pid").pidStartTime).toBeUndefined();
  });

  it("starts one harness however many times a slow retry is asked for", async () => {
    const release = Promise.withResolvers<void>();
    start();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) { yield limit(s.sessionId, iso(HOUR)); await release.promise; },
    });
    const { stop } = agy.driver;
    agy.driver.stop = async (session) => { await new Promise((resolve) => setTimeout(resolve, 60)); release.resolve(); await stop(session); };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    openQuota(id, "antigravity");
    await Promise.all([1, 2, 3].map(() => internals().retryAfterLimit(id)));
    expect(agy.sends).toHaveLength(1);
  });

  it("counts as waiting until the resumed harness runs, and not after", async () => {
    const running = Promise.withResolvers<void>();
    const { id, agy } = await limited({
      eventsForSend: async function* (s) { await running.promise; yield completedEvent(s.id, "log:99:0"); },
    });
    let atSpawn: Session | undefined;
    const { send } = agy.driver;
    agy.driver.send = async (session, message) => { atSpawn = row(id); await send(session, message); };
    await wake(id, "antigravity");
    expect(atSpawn?.retryAt).toBeDefined();
    expect(row(id).status).toBe("working");
    expect(row(id).retryAt).toBeUndefined();
    running.resolve();
    await status(id, "completed");
  });

  it.each([
    ["has no native conversation", { nativeIdForStart: () => "" }],
    ["cannot resume", { resume: false }],
  ])("a restart of a harness that %s waits until it runs, keeps its log and counts the attempt", async (_name, options) => {
    start();
    const running = Promise.withResolvers<void>();
    let atSpawn: Session | undefined;
    const agy = makeFakeDriver("antigravity", {
      ...options,
      onStart: (s, attempt) => { if (attempt === 2) atSpawn = row(s.sessionId); },
      eventsForStart: async function* (s, attempt) {
        if (attempt === 2) await running.promise;
        yield limit(s.sessionId, iso(HOUR), `log:${attempt}0:0`);
      },
    });
    registerDrivers(agy);
    const id = await create({ prompt: "build it", agent: "antigravity" });
    await status(id, "idle");
    await waitFor(() => (agy.handles.get(id) as any).drained === true, "turn to drain");
    const log = path.join(getPaths().logsDir, `${id}.ndjson`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, "line\n");
    seam(daemon).sessions.update(id, { logOffset: 5 });

    void wake(id, "antigravity");
    await waitFor(() => atSpawn !== undefined && row(id).retryAt === undefined, "the restart to be on record");
    expect(atSpawn?.retryAt).toBeDefined();
    expect(row(id)).toMatchObject({ status: "working", logOffset: 5 });
    expect(fs.existsSync(log)).toBe(true);
    expect(agy.sends).toEqual([]);
    running.resolve();
    await status(id, "idle");
    expect(waits(id).map((wait) => wait.attempt)).toEqual([1, 2]);
    expect(waits(id)[1].since).toBe(waits(id)[0].since);
  });

  it("ends the wait when the harness gets through the limit by itself", async () => {
    start();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: (s) => [limit(s.sessionId, iso(HOUR)), completedEvent(s.sessionId)],
    });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "completed");
    expect(row(id).retryAt).toBeUndefined();
    expect(agy.sends).toEqual([]);
  });

  it("names the tiers it went through once when it gives up", async () => {
    start({
      agents: { general: { harness: "antigravity", model: "a", fallbacks: [{ harness: "opencode", model: "x/b" }] } },
    });
    registerDrivers(
      makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] }),
      makeFakeDriver("opencode", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR), "log:11:0")] }),
    );
    const id = await create({ prompt: "composed", rawPrompt: "p", role: "general", agent: "antigravity", model: "a" });
    await waitFor(() => row(id).agent === "opencode" && row(id).status === "idle", "the wait on the second tier");
    seam(daemon).sessions.update(id, { retryAt: iso(-13 * HOUR) });
    await internals().retryAfterLimit(id);
    expect(row(id).failure?.detail).toBe("quota (tried: antigravity/a -> opencode/x/b)");
  });

  it("says which queued message never went out when it gives up", async () => {
    const { id } = await limited();
    await rpc("session.send", { id, message: "and test it" });
    seam(daemon).sessions.update(id, { retryAt: iso(-13 * HOUR) });
    await internals().retryAfterLimit(id);
    expect(row(id)).toMatchObject({ status: "failed", failure: { code: "USAGE_LIMIT" }, pendingMessage: "and test it" });
    expect(row(id).failure?.detail).toBe("quota (queued message not sent: and test it)");
  });
});

describe("stop, send and restart while waiting", () => {
  async function waiting(prompt = "p") {
    start();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy);
    const id = await create({ prompt, agent: "antigravity" });
    await status(id, "idle");
    await waitFor(() => (agy.handles.get(id) as any).drained === true, "turn to drain");
    return { id, agy };
  }

  function restart(): void {
    close(daemon);
    daemon = new Daemon();
  }

  it("stop ends the wait for good", async () => {
    const { id, agy } = await waiting();
    await rpc("session.stop", { id });
    expect(row(id).status).toBe("stopped");
    expect(row(id).retryAt).toBeUndefined();
    expect(events(id).at(-1)).toMatchObject({ type: "session.completed", reason: "stopped" });
    internals().cooldowns.clear("antigravity");
    await internals().retryAfterLimit(id);
    expect(agy.sends).toEqual([]);
  });

  it("stop wins over a retry that is still ending the old harness", async () => {
    start();
    const release = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) { yield limit(s.sessionId, iso(HOUR)); await release.promise; },
    });
    const { stop } = agy.driver;
    agy.driver.stop = async (session) => { await new Promise((resolve) => setTimeout(resolve, 50)); release.resolve(); await stop(session); };
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    openQuota(id, "antigravity");
    const retry = internals().retryAfterLimit(id);
    expect(await rpc("session.stop", { id })).toEqual({ ok: true });
    await retry;
    expect(row(id).status).toBe("stopped");
    expect(row(id).retryAt).toBeUndefined();
    expect(agy.sends).toEqual([]);
  });

  it("stop ends a turn the retry had just started", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { id, agy } = await waiting();
    const { send } = agy.driver;
    agy.driver.send = async (session, message) => { entered.resolve(); await release.promise; await send(session, message); };
    openQuota(id, "antigravity");
    const retry = internals().retryAfterLimit(id);
    await entered.promise;
    const stopped = rpc("session.stop", { id });
    release.resolve();
    await Promise.all([retry, stopped]);
    expect(agy.stops).toHaveLength(1);
    expect(row(id).status).toBe("stopped");
  });

  it("send queues even while the retry is ending the old harness", async () => {
    start();
    const gone = Promise.withResolvers<void>();
    const agy = makeFakeDriver("antigravity", {
      eventsForStart: async function* (s) { yield limit(s.sessionId, iso(HOUR)); await gone.promise; },
      eventsForSend: async function* (s) { await new Promise((resolve) => setTimeout(resolve, 30)); yield completedEvent(s.id, `log:${agy.sends.length}00:0`); },
    });
    const { stop } = agy.driver;
    const ending = Promise.withResolvers<void>();
    agy.driver.stop = async (session) => { ending.resolve(); await new Promise((resolve) => setTimeout(resolve, 50)); gone.resolve(); await stop(session); };
    registerDrivers(agy);
    const id = await create({ prompt: "build it", agent: "antigravity" });
    await status(id, "idle");
    openQuota(id, "antigravity");
    internals().limitRetry.arm();
    await ending.promise;
    expect(await rpc("session.send", { id, message: "and test it" })).toEqual({ ok: true, queued: true });
    await waitFor(() => agy.sends.length === 2, "the queued message");
    expect(agy.sends.map((sent) => sent.message)).toEqual(["build it", "and test it"]);
    await status(id, "completed");
  });

  it.skipIf(onWindows)("send queues while a new daemon ends the harness an earlier one left running", async () => {
    const { id, agy } = await waiting("build it");
    restart();
    agy.handles.clear();
    leftRunning(id);
    // Marked as going on, but the daemon died before the new process was on record.
    seam(daemon).sessions.update(id, { status: "working" });
    openQuota(id, "antigravity");
    const retry = internals().retryAfterLimit(id);
    expect(await rpc("session.send", { id, message: "and test it" })).toEqual({ ok: true, queued: true });
    await retry;
    await waitFor(() => agy.sends.length === 2, "the queued message");
    expect(agy.sends.map((sent) => sent.message)).toEqual(["build it", "and test it"]);
    await status(id, "completed");
  });

  it("send queues, and the message goes out after the retried turn", async () => {
    const { id, agy } = await waiting("build it");
    expect(await rpc("session.send", { id, message: "and test it" })).toEqual({ ok: true, queued: true });
    expect(agy.sends).toEqual([]);
    expect(row(id)).toMatchObject({ status: "idle", pendingMessage: "and test it" });
    await wake(id, "antigravity");
    await waitFor(() => agy.sends.length === 2, "the queued message");
    expect(agy.sends.map((sent) => sent.message)).toEqual(["build it", "and test it"]);
    await status(id, "completed");
  });

  it("shutdown leaves the wait in place and the next daemon goes on with it", async () => {
    const { id, agy } = await waiting();
    const { retryAt } = row(id);
    await seam(daemon).handleShutdown("SIGTERM");
    restart();
    expect(row(id)).toMatchObject({ status: "idle", retryAt });
    expect(types(id).at(-1)).toBe("session.waiting");

    // No runtime survives a restart: the row alone has to be enough.
    agy.handles.clear();
    openQuota(id, "antigravity");
    await seam(daemon).recover();
    expect(row(id).status).toBe("idle");
    internals().limitRetry.arm();
    await status(id, "completed");
    expect(agy.sends).toEqual([expect.objectContaining({ session: expect.objectContaining({ nativeSessionId: "antigravity-native-1" }) })]);
  });

  it.each(["working", "starting"] as const)("a retry caught by a crash while %s waits again on the next boot", async (caught) => {
    const { id } = await waiting();
    seam(daemon).sessions.update(id, { status: caught });
    restart();
    await seam(daemon).recover();
    expect(row(id).status).toBe("idle");
    expect(row(id).retryAt).toBeDefined();
  });

  it("a retry caught by a shutdown waits again instead of being interrupted", async () => {
    const { id } = await waiting();
    seam(daemon).sessions.update(id, { status: "working" });
    await seam(daemon).handleShutdown("SIGTERM");
    restart();
    expect(row(id).status).toBe("idle");
    expect(row(id).retryAt).toBeDefined();
  });

  it("boot recovery finishes a recent switch, however old the limit behind it", async () => {
    start({ agents: { general: { harness: "antigravity", model: "m", fallbacks: [{ harness: "opencode", model: "x/y" }] } } });
    const oc = makeFakeDriver("opencode", { eventsForStart: (s) => [completedEvent(s.sessionId, "log:20:0")] });
    registerDrivers(makeFakeDriver("antigravity"), oc);
    seed(daemon, "sess-late", "starting", { agent: "opencode", model: "x/y", role: "general", cwd: env.workDir });
    const events = [
      { type: "turn.started", sessionId: "sess-late", timestamp: iso(-14 * HOUR), prompt: "composed", raw: { rawPrompt: "p" } },
      { ...limit("sess-late"), timestamp: iso(-13 * HOUR) },
      {
        type: "session.fallback", sessionId: "sess-late", timestamp: iso(-HOUR), reason: "USAGE_LIMIT", tier: 1,
        from: { harness: "antigravity", model: "m" }, to: { harness: "opencode", model: "x/y" },
      },
    ] as AgentEvent[];
    for (const event of events) seam(daemon).events.append("sess-late", event);
    await seam(daemon).recover();
    await status("sess-late", "completed");
    expect(oc.starts).toHaveLength(1);
  });

  it("boot recovery does not take a waiting session with a role for an unfinished fallback", async () => {
    start({ agents: { general: { harness: "antigravity", model: "m", fallbacks: [{ harness: "opencode", model: "x/y" }] } } });
    const oc = makeFakeDriver("opencode");
    registerDrivers(makeFakeDriver("antigravity"), oc);
    seed(daemon, "sess-role", "idle", { agent: "antigravity", model: "m", role: "general", cwd: env.workDir, retryAt: iso(HOUR) });
    seam(daemon).events.append("sess-role", limit("sess-role", iso(HOUR)));
    await seam(daemon).recover();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(row("sess-role").status).toBe("idle");
    expect(oc.starts).toEqual([]);
  });

  /** A harness that hung after its limit and outlived the daemon that ran it. */
  function leftRunning(id: string): number {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    child.unref();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: child.pid, pidStartTime: processStartTime(child.pid!) }));
    return child.pid!;
  }

  it.skipIf(onWindows)("ends a harness an earlier daemon left running before resuming", async () => {
    const { id, agy } = await waiting();
    restart();
    agy.handles.clear();
    const pid = leftRunning(id);
    await wake(id, "antigravity");
    expect(processAlive(pid)).toBe(false);
    expect(agy.sends).toHaveLength(1);
  });

  it.skipIf(onWindows)("stop also ends a harness an earlier daemon left running", async () => {
    const { id } = await waiting();
    restart();
    getRegistry().register(new AntigravityDriver());
    const pid = leftRunning(id);
    await rpc("session.stop", { id });
    expect(row(id).status).toBe("stopped");
    expect(processAlive(pid)).toBe(false);
  });

  it("a daemon that starts goes on with a wait that is due, with nobody arming anything", async () => {
    const { id, agy } = await waiting();
    openQuota(id, "antigravity");
    close(daemon);
    agy.handles.clear();
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    const before = new Map(signals.map((name) => [name, process.listeners(name)]));
    daemon = new Daemon({ webSupervisor: { ensure: async () => ({}) as never, close() {} } });
    try {
      await daemon.start();
      await status(id, "completed");
      expect(agy.sends).toHaveLength(1);
      await seam(daemon).handleShutdown("SIGTERM");
    } finally {
      for (const name of signals) {
        for (const listener of process.listeners(name)) {
          if (!before.get(name)!.includes(listener)) process.off(name, listener);
        }
      }
    }
  });
});
