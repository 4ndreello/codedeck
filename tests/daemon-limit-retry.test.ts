import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentEvent } from "../src/core/events.js";
import type { FailureInfo } from "../src/core/errors.js";
import type { AgentId, Session } from "../src/core/session.js";
import { LIMIT_RETRY_PROMPT } from "../src/daemon/limit-retry.js";
import { FALLBACK_NOTICE } from "../src/daemon/fallback.js";
import { getPaths } from "../src/config/paths.js";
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
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [limit(s.sessionId, iso(HOUR))] });
    registerDrivers(agy);
    const id = await create({ prompt: "p", agent: "antigravity" });
    await status(id, "idle");
    internals().cooldowns.set("antigravity", new Date(Date.now() + 3 * HOUR), "USAGE_LIMIT");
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

  it.skipIf(onWindows)("ends a harness an earlier daemon left running before resuming", async () => {
    const { id, agy } = await waiting();
    restart();
    agy.handles.clear();
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    child.unref();
    const file = path.join(getPaths().logsDir, `${id}.process.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: child.pid, pidStartTime: processStartTime(child.pid!) }));
    await wake(id, "antigravity");
    expect(processAlive(child.pid!)).toBe(false);
    expect(agy.sends).toHaveLength(1);
  });
});
