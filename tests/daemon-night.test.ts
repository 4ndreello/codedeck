import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentEvent } from "../src/core/events.js";
import type { Session } from "../src/core/session.js";
import type { StartOptions } from "../src/core/driver.js";
import type { NightView } from "../src/daemon/protocol.js";
import type { Night, NightStore } from "../src/store/nights.js";
import type { BoardStore } from "../src/store/board.js";
import type { NightRunner } from "../src/daemon/night.js";
import { dropNightGuard, nightGuardEnv } from "../src/daemon/night-guard.js";
import { resolvePluginDir } from "../src/core/roles.js";
import { onWindows } from "./helpers/platform.js";
import { fakeSocket, seam, seed } from "./helpers/daemon-seam.js";
import { completedEvent, makeFakeDriver, registerDrivers, tierEnvironment, usageLimitEvent, waitFor } from "./helpers/tier-daemon.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const ORCHESTRATOR = { harness: "opencode", model: "p/m", fallbacks: [{ harness: "antigravity", model: "gemini-pro" }] };

let env: ReturnType<typeof tierEnvironment>;
let daemon: Daemon;

interface Internals {
  shuttingDown: boolean;
  nights: NightStore;
  board: BoardStore;
  nightRunner: NightRunner;
  limitRetry: { stop(): void };
  retryAfterLimit(id: string): Promise<void>;
  endLimitedTurn(session: Session): Promise<boolean>;
  autoResumeInterruptedSessions(maxAgeHours: number): Promise<void>;
}
const internals = (d: Daemon = daemon) => d as unknown as Internals;

beforeEach(() => { env = tierEnvironment("daemon-night"); });
afterEach(() => {
  vi.restoreAllMocks();
  close(daemon);
  env.cleanup();
});

function close(d: Daemon | undefined): void {
  if (!d) return;
  internals(d).shuttingDown = true;
  internals(d).nightRunner.stop();
  internals(d).limitRetry.stop();
  try { seam(d).db.close(); } catch {}
}

function begin(agents: unknown = { orchestrator: ORCHESTRATOR }): void {
  env.writeConfig({ agents });
  daemon = new Daemon();
  // Every look is asked for by the test.
  vi.spyOn(internals().nightRunner, "arm").mockImplementation(() => {});
}

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "r", method, params }, socket);
  const parsed = JSON.parse(writes[0]!);
  if (parsed.error) throw new Error(`${parsed.error.code}: ${parsed.error.message}`);
  return parsed.result;
}

const project = () => env.workDir;
const startNight = (extra: Record<string, unknown> = {}): Promise<NightView> =>
  rpc("night.start", { project: project(), cwd: env.workDir, until: iso(5 * HOUR), ...extra });
const row = (id: string) => seam(daemon).sessions.get(id) as Session;
const night = (id: string) => internals().nights.get(id) as Night;
const events = (id: string) => seam(daemon).events.listAll(id);
const turns = (id: string) => events(id).filter((event) => event.type === "turn.started" && event.prompt !== undefined);
const notes = (cardId: number) => internals().board.log(cardId).filter((event) => event.type === "note").map((event) => event.data.text);
const patchNight = (id: string, set: string, value: string) =>
  seam(daemon).db.getHandle().prepare(`UPDATE nights SET ${set} = ? WHERE session_id = ?`).run(value, id);
const look = (id: string) => internals().nightRunner.step(night(id));

async function settled(id: string, status = "completed"): Promise<void> {
  await waitFor(() => row(id)?.status === status, `${id} to be ${status}, is ${row(id)?.status}`);
  const driver = seam(daemon).registry as unknown as { get(agent: string): { getHandle?(id: string): any } };
  await waitFor(() => {
    const handle = driver.get(row(id).agent).getHandle?.(id);
    return handle === undefined || handle.drained === true;
  }, "turn to drain");
}

/** A harness whose every turn completes, except where the test says otherwise. */
function orchestrator(options: Parameters<typeof makeFakeDriver>[1] = {}) {
  let key = 0;
  const next = () => `log:${++key}00:0`;
  const oc = makeFakeDriver("opencode", {
    eventsForStart: (s) => [completedEvent(s.sessionId, next())],
    eventsForSend: (s) => [completedEvent(s.id, next())],
    ...options,
  });
  registerDrivers(oc, makeFakeDriver("antigravity", { eventsForStart: (s) => [completedEvent(s.sessionId, next())] }));
  return oc;
}

/** Makes the last turn look `minutes` old. */
function age(id: string, minutes: number): void {
  const at = new Date(Date.now() - minutes * MIN);
  seam(daemon).sessions.update(id, { completedAt: at });
}

function child(id: string, parentId: string, status: Session["status"], extra: Partial<Session> = {}): void {
  seed(daemon, id, status, { agent: "opencode", parentId, role: "general", cwd: env.workDir, ...extra });
}

describe("night.start", () => {
  it("opens a card and a background orchestrator on it, in place, with the contract (NIGHT-01)", async () => {
    begin();
    const oc = orchestrator();
    const { night: started, session } = await startNight({ goal: "finish the export" });
    await settled(started.sessionId);
    expect(session).toMatchObject({ id: started.sessionId, agent: "opencode", model: "p/m" });
    expect(row(started.sessionId)).toMatchObject({ role: "orchestrator", cardId: started.cardId, cwd: env.workDir });
    expect(row(started.sessionId).worktree).toBeUndefined();
    const card = internals().board.get(started.cardId);
    expect(card).toMatchObject({ project: project(), stage: "doing" });
    expect(card.title).toMatch(/^Night \d{4}-\d{2}-\d{2}$/);
    expect(oc.starts).toHaveLength(1);
    expect(oc.starts[0].prompt).toContain("You are the CodeDeck orchestrator");
    expect(oc.starts[0].prompt).toContain("# Night mode");
    expect(oc.starts[0].prompt).toContain("- Goal: finish the export");
    expect(oc.starts[0].prompt).toContain(`- Night card: ${started.cardId}`);
    expect(night(started.sessionId)).toMatchObject({ turns: 1, goal: "finish the export" });
  });

  it("works in place even where worktrees are the default (NIGHT-01)", async () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: env.workDir });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    env.writeConfig({ agents: { orchestrator: ORCHESTRATOR }, worktree: true });
    daemon = new Daemon();
    vi.spyOn(internals().nightRunner, "arm").mockImplementation(() => {});
    orchestrator();
    const { night: { sessionId: id } } = await startNight();
    await settled(id);
    expect(row(id)).toMatchObject({ cwd: env.workDir });
    expect(row(id).worktree).toBeUndefined();
  });

  it("refuses without an orchestrator binding, leaving nothing behind (NIGHT-02)", async () => {
    begin({});
    orchestrator();
    await expect(startNight()).rejects.toThrow("ROLE_NOT_BOUND");
    expect(internals().board.list(project())).toEqual([]);
    expect(seam(daemon).sessions.list(50, true)).toEqual([]);
  });

  it("refuses a second night on the same project, also while the first is being created (NIGHT-02)", async () => {
    begin();
    orchestrator();
    const both = await Promise.allSettled([startNight(), startNight()]);
    expect(both.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(startNight()).rejects.toThrow(/NIGHT_ACTIVE.*session \w+/);
    expect(internals().board.list(project())).toHaveLength(1);
    await expect(startNight({ project: "/other" })).resolves.toBeDefined();
  });

  it("refuses an end in the past or more than a day away (NIGHT-01)", async () => {
    begin();
    orchestrator();
    for (const until of [iso(-1000), iso(25 * HOUR + MIN), "soon"]) await expect(startNight({ until })).rejects.toThrow("INVALID_REQUEST");
    expect(internals().board.list(project())).toEqual([]);
  });

  it("archives the card when the session cannot be created", async () => {
    begin();
    orchestrator();
    vi.spyOn(seam(daemon).sessions, "create").mockImplementation(() => { throw new Error("disk full"); });
    await expect(startNight()).rejects.toThrow("disk full");
    expect(internals().board.list(project(), { archived: true })).toEqual([expect.objectContaining({ archived: true })]);
    expect(internals().nights.listRunning()).toEqual([]);
  });
});

describe("while the night goes on", () => {
  async function going(options: Parameters<typeof makeFakeDriver>[1] = {}, extra: Record<string, unknown> = {}) {
    begin();
    const oc = orchestrator(options);
    const { night: { sessionId: id, cardId } } = await startNight(extra);
    return { id, cardId, oc };
  }

  it("opens the next turn in the same conversation, as the daemon's own (NIGHT-03)", async () => {
    const { id, oc } = await going();
    await settled(id);
    age(id, 1);
    await look(id);
    await settled(id);
    expect(oc.starts).toHaveLength(1);
    expect(oc.sends).toEqual([{ session: expect.objectContaining({ id, nativeSessionId: "opencode-native-1" }), message: expect.stringContaining("[CodeDeck night] It is") }]);
    expect(turns(id).at(-1)?.raw).toEqual({ continuation: true });
    expect(night(id)).toMatchObject({ turns: 2, idleTurns: 1 });
  });

  it("tells what finished once (NIGHT-03)", async () => {
    const { id, oc } = await going();
    await settled(id);
    child("worker-1", id, "completed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await look(id);
    await settled(id);
    age(id, 1);
    await look(id);
    expect(oc.sends.map(({ message }) => /Finished since your last turn began: (.*)\./.exec(message)![1]))
      .toEqual([expect.stringMatching(/completed \(general\)$/), "none"]);
  });

  it("holds while a worker runs and goes on when it ends (NIGHT-04)", async () => {
    const { id, oc } = await going();
    await settled(id);
    child("worker-1", id, "working");
    child("grandchild", "worker-1", "completed");
    await look(id);
    expect(oc.sends).toEqual([]);
    seam(daemon).sessions.setStatus("worker-1", "completed");
    await look(id);
    expect(oc.sends).toHaveLength(1);
    expect(oc.sends[0].message).toMatch(/Workers running: none\.\nFinished since your last turn began: \S+ completed \(general\)\./);
    expect(night(id).idleTurns).toBe(0);
  });

  it("slows down while nothing comes of the turns, whatever they write on the board (NIGHT-05)", async () => {
    const { id, cardId, oc } = await going();
    await settled(id);
    const turn = async (worker: string) => {
      internals().board.note(cardId, "nothing left to do", id);
      child(worker, id, "failed");
      await look(id);
      await settled(id);
    };
    await turn("worker-1");
    expect(night(id)).toMatchObject({ turns: 2, idleTurns: 1 });
    await turn("worker-2");
    expect(oc.sends).toHaveLength(1);
    age(id, 1);
    await look(id);
    expect(night(id)).toMatchObject({ turns: 3, idleTurns: 2 });
  });

  it("starts over from the contract when there is no conversation to go back to (NIGHT-06)", async () => {
    const { id, oc } = await going({ nativeIdForStart: () => "" }, { goal: "finish the export" });
    await settled(id);
    age(id, 1);
    await look(id);
    await waitFor(() => oc.starts.length === 2, "the second start");
    expect(oc.sends).toEqual([]);
    expect(oc.starts[1].prompt).toContain("- Goal: finish the export");
    expect(oc.starts[1].prompt).toContain("You are the CodeDeck orchestrator");
    await settled(id);
  });

  it("tries a failing orchestrator again until the time, in a new conversation from the third failure on (NIGHT-06)", async () => {
    const { id, cardId, oc } = await going();
    oc.driver.send = async () => { throw new Error("opencode exploded"); };
    await settled(id);
    await look(id);
    expect(row(id).status).toBe("failed");
    for (const idleTurns of [2, 3]) {
      expect(oc.starts).toHaveLength(1);
      await look(id);
      expect(night(id).idleTurns).toBe(idleTurns - 1);
      age(id, 60);
      await look(id);
      expect(night(id).idleTurns).toBe(idleTurns);
    }
    await waitFor(() => oc.starts.length === 2, "the new conversation");
    await settled(id);
    expect(notes(cardId)).toEqual([]);

    age(id, 60);
    await look(id);
    expect(row(id).status).toBe("failed");
    patchNight(id, "until", iso(-31 * MIN));
    await look(id);
    expect(night(id).outcome).toBe("deadline");
    expect(notes(cardId).at(-1)).toMatch(/The last turn of the orchestrator failed: opencode exploded$/);
  });

  it("counts a worker whose process is gone as over (edge)", async () => {
    const { id, oc } = await going();
    await settled(id);
    child("worker-1", id, "working", { pid: 2 ** 22 - 3 });
    await look(id);
    expect(oc.sends[0]!.message).toMatch(/Workers running: none\.\nFinished since your last turn began: \S+ dead/);
  });

  it("leaves the session alone while something else is being done to it", async () => {
    const { id, oc } = await going();
    await settled(id);
    seam(daemon).sessionLocks.add(id);
    await look(id);
    expect(oc.sends).toEqual([]);
    seam(daemon).sessionLocks.delete(id);
    await look(id);
    expect(oc.sends).toHaveLength(1);
  });

  it("is not held back by whatever now has the PID of a harness that left (edge)", async () => {
    const { id, oc } = await going();
    await settled(id);
    vi.spyOn(internals(), "endLimitedTurn").mockResolvedValue(false);
    await look(id);
    expect(oc.sends).toHaveLength(1);
  });

  it("ends a harness that reported its result and never left, before the next turn (edge)", async () => {
    const { id, oc } = await going();
    await settled(id);
    const handle = oc.handles.get(id)!;
    Object.assign(handle, { done: false, drained: false });
    await look(id);
    expect([oc.stops.length, oc.sends.length]).toEqual([0, 0]);
    age(id, 11 / 60);
    await look(id);
    expect([oc.stops.length, oc.sends.length]).toEqual([1, 1]);
  });

  it("leaves the wait for quota to the limit retry (NIGHT-07)", async () => {
    begin({ orchestrator: { harness: "opencode", model: "p/m" } });
    const oc = orchestrator({ eventsForStart: (s) => [usageLimitEvent(s.sessionId)] });
    const { night: { sessionId: id } } = await startNight();
    await settled(id, "idle");
    age(id, 60);
    await look(id);
    expect(oc.sends).toEqual([]);
    expect(row(id).retryAt).toBeDefined();
  });

  it("hands a new tier the contract and the goal, not the messages that woke the old one (NIGHT-07)", async () => {
    begin();
    const agy: StartOptions[] = [];
    let key = 0;
    const oc = makeFakeDriver("opencode", {
      eventsForStart: (s) => [completedEvent(s.sessionId, `log:${++key}00:0`)],
      eventsForSend: (s) => [usageLimitEvent(s.id, `log:${++key}00:0`)],
    });
    registerDrivers(oc, makeFakeDriver("antigravity", {
      onStart: (start) => { agy.push(start); },
      eventsForStart: (s) => [completedEvent(s.sessionId, "log:9900:0")],
    }));
    const { night: { sessionId: id } } = await startNight({ goal: "finish the export" });
    await settled(id);
    age(id, 1);
    await look(id);
    await waitFor(() => agy.length === 1, "the next tier");
    expect(agy[0].prompt).toContain("- Goal: finish the export");
    expect(agy[0].prompt).toContain("You are the CodeDeck orchestrator");
    expect(agy[0].prompt).not.toContain("[CodeDeck night] It is");
    await settled(id);
  });

  it("goes on with the next daemon, waking the turn the shutdown cut (NIGHT-08)", async () => {
    const { id, oc } = await going({ eventsForStart: async function* () { await new Promise(() => {}); } });
    await waitFor(() => row(id).status === "working" && row(id).nativeSessionId !== undefined, "the first turn");
    close(daemon);
    daemon = new Daemon();
    vi.spyOn(internals().nightRunner, "arm").mockImplementation(() => {});
    oc.handles.clear();
    seam(daemon).sessions.setStatus(id, "interrupted", { failure: { code: "SHUTDOWN", blame: "infra", retryable: true } });
    age(id, 1);
    await look(id);
    await settled(id);
    expect(oc.sends).toHaveLength(1);
  });

  it("is taken up by a daemon that starts, with nobody asking (NIGHT-08)", async () => {
    const { id } = await going();
    await settled(id);
    close(daemon);
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    const before = new Map(signals.map((name) => [name, process.listeners(name)]));
    daemon = new Daemon({ webSupervisor: { ensure: async () => ({}) as never, close() {} } });
    const arm = vi.spyOn(internals().nightRunner, "arm");
    try {
      await daemon.start();
      expect(arm).toHaveBeenCalled();
      expect(night(id).endedAt).toBeUndefined();
      await seam(daemon).handleShutdown("SIGTERM");
    } finally {
      for (const name of signals) {
        for (const listener of process.listeners(name)) if (!before.get(name)!.includes(listener)) process.off(name, listener);
      }
    }
  });

  it("takes a step again when the store was busy, and does not wake twice at once", async () => {
    const { id, oc } = await going();
    await settled(id);
    age(id, 1);
    const before = night(id);
    vi.spyOn(seam(daemon).sessions, "listDescendants").mockImplementationOnce(() => { throw new Error("database is locked"); });
    await look(id);
    expect(oc.sends).toEqual([]);
    await Promise.all([internals().nightRunner.step(before), internals().nightRunner.step(before)]);
    expect(oc.sends).toHaveLength(1);
  });

  it("delivers what the human sends and keeps going (edge)", async () => {
    const { id, oc } = await going();
    await settled(id);
    await rpc("session.send", { id, message: "look at the login first" });
    await settled(id);
    age(id, 1);
    await look(id);
    expect(oc.sends.map((sent) => sent.message)).toEqual(["look at the login first", expect.stringContaining("[CodeDeck night]")]);
  });
});

describe("when the time comes", () => {
  async function overdue(minutes: number, options: Parameters<typeof makeFakeDriver>[1] = {}) {
    begin();
    const oc = orchestrator(options);
    const { night: { sessionId: id, cardId } } = await startNight();
    return { id, cardId, oc, end: () => patchNight(id, "until", iso(-minutes * MIN)) };
  }

  it("closes once, stops the workers, reports and ends (NIGHT-09, NIGHT-10, NIGHT-11)", async () => {
    const { id, cardId, oc, end } = await overdue(1);
    await settled(id);
    child("worker-1", id, "working");
    child("grandchild", "worker-1", "working");
    child("worker-2", id, "completed");
    child("stranger", "nobody", "working");
    end();
    await look(id);
    await settled(id);
    expect(oc.sends.map((sent) => sent.message)).toEqual([expect.stringContaining("Time is up. Start nothing new")]);
    // The closing turn is over, and what is about to finish still may.
    await look(id);
    expect(row("worker-1").status).toBe("working");
    expect(night(id).endedAt).toBeUndefined();

    patchNight(id, "until", iso(-31 * MIN));
    await look(id);
    expect(night(id)).toMatchObject({ outcome: "deadline", endedAt: expect.any(String) });
    expect([row("worker-1"), row("grandchild"), row("worker-2"), row("stranger")].map((s) => s.status))
      .toEqual(["stopped", "stopped", "completed", "working"]);
    expect(internals().board.get(cardId).stage).toBe("review");
    expect(notes(cardId).at(-1)).toMatch(/^Night over at \d\d:\d\d: the time was up\. 2 turn\(s\), 3 worker\(s\) \(2 stopped, 1 completed\)\.$/);
    expect(internals().nights.listRunning()).toEqual([]);
    expect(oc.sends).toHaveLength(1);
  });

  it("ends right after the closing turn when nothing runs any more (NIGHT-10)", async () => {
    const { id, end } = await overdue(1);
    await settled(id);
    child("worker-1", id, "completed");
    end();
    await look(id);
    await settled(id);
    await look(id);
    expect(night(id)).toMatchObject({ outcome: "deadline", turns: 2, endedAt: expect.any(String) });
    expect(row(id).status).toBe("completed");
  });

  it("also stops what a worker starts while the others are being stopped, and ends whatever happens (NIGHT-10)", async () => {
    const { id, oc, end } = await overdue(31);
    await settled(id);
    child("worker-1", id, "working");
    child("stubborn", id, "working");
    end();
    const { stop } = oc.driver;
    let late = false;
    oc.driver.stop = async (session) => {
      if (session.id === "stubborn") throw new Error("cannot");
      if (session.id === "worker-1" && !late) { late = true; child("late", "worker-1", "working"); }
      await stop(session);
    };
    await look(id);
    expect(row("late").status).toBe("stopped");
    expect(night(id).outcome).toBe("deadline");
  });

  it("closes once and reports once though the store was busy (NIGHT-09, NIGHT-11)", async () => {
    const { id, cardId, oc, end } = await overdue(1);
    await settled(id);
    end();
    const busy = () => { throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }); };
    vi.spyOn(internals().nights, "recordTurn").mockImplementationOnce(busy);
    await look(id);
    await settled(id);
    vi.spyOn(internals().board, "note").mockImplementationOnce(busy);
    await look(id);
    expect(night(id).endedAt).toBeUndefined();
    vi.spyOn(internals().board, "move").mockImplementationOnce(busy);
    await look(id);
    expect(night(id).endedAt).toBeUndefined();
    vi.spyOn(internals().nights, "finish").mockImplementationOnce(busy);
    await look(id);
    expect(night(id)).toMatchObject({ turns: 2, outcome: "deadline" });
    expect(oc.sends).toHaveLength(1);
    expect(notes(cardId)).toHaveLength(1);
  });

  /** An orchestrator whose wait for quota has just come to its end. */
  async function quotaIsBack() {
    begin({ orchestrator: { harness: "opencode", model: "p/m" } });
    const oc = orchestrator({ eventsForStart: (s) => {
      const event = usageLimitEvent(s.sessionId) as Extract<AgentEvent, { type: "session.failed" }>;
      return [{ ...event, failure: { ...event.failure!, resetsAt: iso(200) } }];
    } });
    const { night: { sessionId: id } } = await startNight();
    await settled(id, "idle");
    await new Promise((resolve) => setTimeout(resolve, 250));
    seam(daemon).sessions.update(id, { retryAt: iso(-1) });
    return { id, oc };
  }

  it("still goes on by itself when the quota is back before the time (NIGHT-07)", async () => {
    const { id, oc } = await quotaIsBack();
    await internals().retryAfterLimit(id);
    expect(oc.sends).toHaveLength(1);
    await settled(id);
  });

  it("cuts a turn that does not end within half an hour (NIGHT-10)", async () => {
    const { id, oc, end } = await overdue(31, { eventsForStart: async function* () { await new Promise(() => {}); } });
    await waitFor(() => row(id).status === "working", "the turn");
    end();
    vi.spyOn(internals().board, "note").mockImplementationOnce(() => {
      throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
    });
    await look(id);
    expect(oc.stops).toHaveLength(1);
    expect(row(id).status).toBe("stopped");
    // Taken again, the end still knows that it was the time.
    await look(id);
    expect(night(id).outcome).toBe("deadline");
  });

  it("also ends a harness that reported its last turn and never left (NIGHT-10)", async () => {
    const { id, oc, end } = await overdue(31);
    await settled(id);
    end();
    Object.assign(oc.handles.get(id)!, { done: false, drained: false });
    await look(id);
    expect(oc.stops).toHaveLength(1);
  });

  it("is not resumed by autoResume once its time has come (NIGHT-10)", async () => {
    const { id, oc, end } = await overdue(120);
    await settled(id);
    const cut = { failure: { code: "SHUTDOWN", blame: "infra", retryable: true } } as const;
    seam(daemon).sessions.setStatus(id, "interrupted", cut);
    child("worker-1", id, "interrupted", { nativeSessionId: "ses_worker", ...cut });
    await internals().autoResumeInterruptedSessions(24);
    // Its worker goes on while there is a night to report to.
    expect(oc.sends).toHaveLength(1);
    await settled("worker-1");
    seam(daemon).sessions.setStatus("worker-1", "interrupted", cut);
    end();
    await internals().autoResumeInterruptedSessions(24);
    await look(id);
    expect(night(id).endedAt).toBeDefined();
    // Nor at the boots after that.
    await internals().autoResumeInterruptedSessions(24);
    expect(oc.sends).toHaveLength(1);
  });

  it("ends without a turn when the machine comes back long after (NIGHT-10)", async () => {
    const { id, oc, end } = await overdue(120);
    await settled(id);
    end();
    await look(id);
    expect(oc.sends).toEqual([]);
    expect(night(id).outcome).toBe("deadline");
  });

  it("ends the wait for quota with the night (NIGHT-10)", async () => {
    const { id, oc } = await quotaIsBack();
    patchNight(id, "until", iso(-1000));
    await internals().retryAfterLimit(id);
    expect(oc.sends).toEqual([]);
    expect(row(id).status).toBe("idle");
    await look(id);
    expect(row(id).status).toBe("stopped");
    expect(row(id).retryAt).toBeUndefined();
    expect(night(id).outcome).toBe("deadline");
  });

  it("ends with its workers when the orchestrator is stopped by hand (NIGHT-12)", async () => {
    const { id, cardId } = await overdue(0, { eventsForStart: async function* () { await new Promise(() => {}); } });
    await waitFor(() => row(id).status === "working", "the turn");
    child("worker-1", id, "working");
    await rpc("session.stop", { id });
    await look(id);
    expect(row("worker-1").status).toBe("stopped");
    expect(night(id).outcome).toBe("stopped");
    expect(notes(cardId).at(-1)).toContain("it was stopped");
  });

  it("ends when the orchestrator is stopped between two turns (NIGHT-12)", async () => {
    const { id, oc } = await overdue(0);
    await settled(id);
    child("worker-1", id, "working");
    expect(await rpc("session.stop", { id })).toEqual({ ok: true });
    await look(id);
    expect([row(id).status, row("worker-1").status]).toEqual(["stopped", "stopped"]);
    expect(night(id).outcome).toBe("stopped");
    expect(oc.sends).toEqual([]);
    // Over for good: another stop answers what it does for any session.
    oc.handles.clear();
    await expect(rpc("session.stop", { id })).rejects.toThrow("SESSION_NOT_RUNNING");
  });

  it("night.stop moves the end to now, and only while there is a night (NIGHT-12)", async () => {
    const { id } = await overdue(0);
    await settled(id);
    const { night: stopped } = await rpc("night.stop", { project: project() });
    expect(Date.parse(stopped.until)).toBeLessThanOrEqual(Date.now());
    await look(id);
    expect(night(id).closingAt).toBeDefined();
    // Asked again, it does not give the workers another half hour.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await rpc("night.stop", { project: project() })).night.until).toBe(stopped.until);
    await settled(id);
    await look(id);
    await expect(rpc("night.stop", { project: project() })).rejects.toThrow("NIGHT_NOT_FOUND");
    const second = await startNight();
    expect((await rpc("night.get", { project: project() })).night.sessionId).toBe(second.night.sessionId);
    await expect(rpc("night.get", { project: "/other" })).rejects.toThrow("NIGHT_NOT_FOUND");
  });

  it("still ends when its card was archived by hand", async () => {
    const { id, cardId, end } = await overdue(120);
    await settled(id);
    internals().board.setArchived(cardId, true, "human", false);
    end();
    await look(id);
    expect(night(id).outcome).toBe("deadline");
  });

  it.skipIf(onWindows)("keeps its limits on every session of the night, and only while it lasts (PERM-01, PERM-02)", async () => {
    const guarded = (env: NodeJS.ProcessEnv | undefined) => /^[^:]*\/night-guard\/bin\/git:/.test(env?.PATH ?? "");
    begin();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [completedEvent(s.sessionId, `log:9${s.sessionId.length}00:0`)] });
    const oc = orchestrator();
    registerDrivers(oc, agy);
    const run = async (parentId?: string, agent = "opencode"): Promise<string> => {
      const { session } = await rpc("session.create", { prompt: "x", cwd: env.workDir, agent, parentId });
      await settled(session.id);
      return session.id;
    };
    const send = async (id: string) => {
      await rpc("session.send", { id, message: "go on" });
      await waitFor(() => oc.sends.some(({ session }) => session.id === id), "the message");
      await settled(id);
      return oc.sends.findLast(({ session }) => session.id === id)!.session.env;
    };

    const outsider = await run();
    const { night: { sessionId: id } } = await startNight();
    await settled(id);
    const worker = await run(id);
    const helper = await run(worker);
    await run(helper, "antigravity");
    expect(oc.starts.map((start) => [start.sessionId, guarded(start.env)])).toEqual([[outsider, false], [id, true], [worker, true], [helper, true]]);
    expect(agy.starts.map((start) => guarded(start.env))).toEqual([true]);
    age(id, 1);
    await look(id);
    await settled(id);
    expect(guarded(oc.sends[0].session.env)).toBe(true);
    expect(guarded(await send(worker))).toBe(true);
    expect(await send(outsider)).toBeUndefined();

    patchNight(id, "ended_at", iso(0));
    oc.sends.length = 0;
    expect(await send(worker)).toBeUndefined();
    await run(worker);
    expect(oc.starts.at(-1)!.env).toBeUndefined();
  });

  it.skipIf(onWindows)("does not pass its limits on to a daemon that one of its sessions starts (PERM-02)", () => {
    dropNightGuard(process.env);
    const own = { PATH: process.env.PATH, BASH_ENV: process.env.BASH_ENV };
    Object.assign(process.env, nightGuardEnv(resolvePluginDir()));
    try {
      expect(process.env.PATH).not.toBe(own.PATH);
      begin();
      expect({ PATH: process.env.PATH, BASH_ENV: process.env.BASH_ENV }).toEqual(own);
    } finally {
      dropNightGuard(process.env);
    }
  });

  it.skipIf(onWindows)("keeps its limits on the next tier (PERM-01)", async () => {
    begin();
    const agy = makeFakeDriver("antigravity", { eventsForStart: (s) => [completedEvent(s.sessionId, "log:9900:0")] });
    registerDrivers(makeFakeDriver("opencode", { eventsForStart: (s) => [usageLimitEvent(s.sessionId, "log:100:0")] }), agy);
    const { night: { sessionId: id } } = await startNight();
    await waitFor(() => agy.starts.length === 1, "the next tier");
    expect(JSON.stringify(agy.starts[0].env)).toContain("night-guard");
    await settled(id);
  });

  it("starts anyway and says what will not work tonight (PERM-07, PERM-08)", async () => {
    begin({ orchestrator: ORCHESTRATOR, general: { harness: "codex", model: "gpt" } });
    const oc = orchestrator();
    const { night: { sessionId: id }, warnings } = await startNight();
    await settled(id);
    expect(warnings).toEqual([expect.stringContaining("nothing can be pushed"), ...(onWindows ? [expect.stringContaining("On Windows")] : []), expect.stringContaining("Workers may run on codex")]);
    for (const warning of warnings!) expect(oc.starts[0].prompt).toContain(`- Checked at the start: ${warning}`);
  });

  it("does not warn about a codex that is out of the sandbox (PERM-08)", async () => {
    begin({ orchestrator: ORCHESTRATOR, general: { harness: "codex", model: "gpt" } });
    env.writeConfig({ agents: { orchestrator: ORCHESTRATOR, general: { harness: "codex", model: "gpt" } }, defaultSandbox: "danger-full-access" });
    orchestrator();
    const { night: { sessionId: id }, warnings } = await startNight();
    await settled(id);
    expect(warnings!.join()).not.toContain("codex");
  });

  it("shows the last night: workers, cards that moved and the report (NIGHT-13)", async () => {
    const { id, cardId } = await overdue(0);
    await settled(id);
    const old = internals().board.add({ project: project(), title: "Old", author: "human" });
    seam(daemon).db.getHandle().prepare(`UPDATE nights SET started_at = ? WHERE session_id = ?`).run(iso(1), id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const card = internals().board.add({ project: project(), title: "Fix the export", author: id });
    internals().board.move(card.id, "review", id);
    internals().board.note(cardId, "Export fixed", id);
    child("worker-1", id, "working", { cardId: card.id });
    const view: NightView = await rpc("night.get", { project: project() });
    expect(view.night.sessionId).toBe(id);
    expect(view.session).toMatchObject({ status: "completed" });
    expect(view.workers).toEqual([{ id: "worker-1", role: "general", cardId: card.id, status: "working" }]);
    expect(view.cards).toEqual([{ id: card.id, title: "Fix the export", stage: "review", ref: null }]);
    expect(view.cards.map(({ id: shown }) => shown)).not.toContain(old.id);
    expect(view.notes).toEqual([{ at: expect.any(String), author: id, text: "Export fixed" }]);
  });

  it("looks by itself every few seconds, and stops looking when no night is left", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      begin();
      vi.mocked(internals().nightRunner.arm).mockRestore();
      const oc = orchestrator();
      const { night: { sessionId: id } } = await startNight();
      await settled(id);
      age(id, 1);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(5000);
      await waitFor(() => oc.sends.length === 1, "the wake");
      await settled(id);
      patchNight(id, "until", iso(-2 * HOUR));
      vi.advanceTimersByTime(5000);
      await waitFor(() => night(id).endedAt !== undefined, "the end");
      vi.advanceTimersByTime(5000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
