import { describe, expect, it, vi } from "vitest";
import {
  nightCloseMessage, NightRunner, nightSummary, nightWakeMessage, planNight,
  type NightRunnerDeps, type NightSnapshot, type NightWorker,
} from "../src/daemon/night.js";
import type { Night } from "../src/store/nights.js";

const MIN = 60_000;
const NOW = new Date(2026, 11, 27, 2, 14).getTime();
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const night = (extra: Partial<Night> = {}): Night => ({
  sessionId: "aaaa1111bbbb2222", project: "/repo", cardId: 7, until: new Date(2026, 11, 27, 7, 0).toISOString(),
  startedAt: iso(-60 * MIN), turnAt: iso(-10 * MIN), turns: 3, idleTurns: 0, ...extra,
});
const worker = (status: NightWorker["status"], endedAgoMs = 0, extra: Partial<NightWorker> = {}): NightWorker =>
  ({ id: "cccc3333dddd4444", role: "general", cardId: 9, status, endedAtMs: NOW - endedAgoMs, ...extra });
const ended = (agoMs: number, status: NightSnapshot["session"]["status"] = "completed") =>
  ({ status, updatedAt: new Date(NOW), completedAt: new Date(NOW - agoMs), nativeSessionId: "native" });
const plan = (extra: Partial<NightSnapshot> = {}) =>
  planNight({ nowMs: NOW, night: night(), session: ended(1000), workers: [], ...extra });
const late = (ms: number) => ({ nowMs: Date.parse(night().until) + ms });

describe("planNight before the time", () => {
  it.each(["starting", "working"] as const)("leaves a %s orchestrator alone", (status) => {
    expect(plan({ session: ended(0, status) })).toEqual({ action: "wait" });
  });

  it("leaves one waiting out its usage limit alone", () => {
    expect(plan({ session: { ...ended(0, "idle"), retryAt: iso(MIN) } })).toEqual({ action: "wait" });
  });

  it("wakes it at once when it stopped with nothing running", () => {
    expect(plan()).toEqual({ action: "wake", idleTurns: 1, restart: false });
  });

  it("goes on at once with a turn a restart cut, which counts for nothing", () => {
    expect(plan({ session: ended(0, "interrupted"), night: night({ idleTurns: 9 }) })).toEqual({ action: "wake", idleTurns: 9, restart: false });
  });

  it("waits for a worker, and looks in on it every half hour", () => {
    const workers = [worker("working"), worker("completed", 41 * MIN)];
    const after = (agoMs: number) => plan({ session: ended(agoMs), workers, night: night({ idleTurns: 5, turnAt: iso(-40 * MIN) }) });
    expect(after(30 * MIN - 1)).toEqual({ action: "wait" });
    expect(after(30 * MIN)).toEqual({ action: "wake", idleTurns: 0, restart: false });
  });

  it("counts a worker waiting for quota as running", () => {
    expect(plan({ session: ended(2 * MIN), workers: [worker("idle")] })).toEqual({ action: "wait" });
  });

  it.each([
    ["completed", 0], ["failed", 1], ["stopped", 1], ["orphaned", 1], ["interrupted", 1], ["dead", 1],
  ] as const)("wakes it at once when a worker ends %s, even with another one running", (status, idleTurns) => {
    expect(plan({ workers: [worker("working"), worker(status, MIN)] })).toEqual({ action: "wake", idleTurns, restart: false });
  });

  it("tells a worker that ended during the turn, and none twice", () => {
    const after = (agoMs: number) => plan({ session: ended(5 * MIN), workers: [worker("working"), worker("completed", agoMs)] });
    expect(after(10 * MIN)).toMatchObject({ action: "wake" });
    expect(after(10 * MIN + 1)).toEqual({ action: "wait" });
  });

  const nothing: Array<[string, Partial<NightSnapshot>]> = [
    ["dispatched nothing", { workers: [worker("completed", 11 * MIN)] }],
    ["only got failures", { workers: [worker("failed", 1000), worker("working")] }],
    ["failed", { workers: [worker("completed", 1000), worker("working")] }],
  ];
  it.each(nothing)("slows down up to half an hour while turns %s", (why, extra) => {
    const status = why === "failed" ? "failed" : "completed";
    const idle = (idleTurns: number, agoMs: number) => plan({ ...extra, night: night({ idleTurns }), session: ended(agoMs, status) });
    const wake = (idleTurns: number) => ({ action: "wake", idleTurns, restart: status === "failed" && idleTurns > 2 });
    expect(idle(0, 0)).toEqual(wake(1));
    expect(idle(1, MIN - 1)).toEqual({ action: "wait" });
    expect(idle(1, MIN)).toEqual(wake(2));
    expect(idle(3, 4 * MIN - 1)).toEqual({ action: "wait" });
    expect(idle(3, 4 * MIN)).toEqual(wake(4));
    expect(idle(40, 30 * MIN - 1)).toEqual({ action: "wait" });
    expect(idle(40, 30 * MIN)).toEqual(wake(41));
  });

  it("speeds up again as soon as a worker completes", () => {
    expect(plan({ night: night({ idleTurns: 40 }), workers: [worker("completed", 1000), worker("failed", 1000)] }))
      .toEqual({ action: "wake", idleTurns: 0, restart: false });
  });

  it("ends when the orchestrator is stopped by hand", () => {
    expect(plan({ session: ended(0, "stopped") })).toEqual({ action: "finish", outcome: "stopped" });
  });
});

describe("planNight from the time on", () => {
  it("lets a running turn end, then closes once, then ends", () => {
    expect(plan({ ...late(0), session: ended(0, "working") })).toEqual({ action: "wait" });
    expect(plan(late(0))).toEqual({ action: "close" });
    expect(plan({ ...late(MIN), night: night({ closingAt: iso(0) }), session: ended(0, "working") })).toEqual({ action: "wait" });
    expect(plan({ ...late(MIN), night: night({ closingAt: iso(0) }) })).toEqual({ action: "finish", outcome: "deadline" });
  });

  it("gives running workers half an hour after the closing turn, and no more", () => {
    const closed = { night: night({ closingAt: iso(0) }), workers: [worker("working")] };
    expect(plan({ ...late(30 * MIN - 1), ...closed })).toEqual({ action: "wait" });
    for (const status of ["working", "completed", "failed"] as const) {
      expect(plan({ ...late(30 * MIN), ...closed, session: ended(0, status) })).toEqual({ action: "finish", outcome: "deadline" });
    }
  });

  it("opens no closing turn without a conversation, which would start the night over", () => {
    expect(plan({ ...late(0), session: { ...ended(0), nativeSessionId: undefined } })).toEqual({ action: "finish", outcome: "deadline" });
  });

  it("opens no closing turn without quota, and still gives running workers their half hour", () => {
    const session = { ...ended(0, "idle" as const), retryAt: iso(0) };
    expect(plan({ ...late(0), session })).toEqual({ action: "finish", outcome: "deadline" });
    const workers = [worker("working")];
    expect(plan({ ...late(30 * MIN - 1), session, workers })).toEqual({ action: "wait" });
    expect(plan({ ...late(30 * MIN), session, workers })).toEqual({ action: "finish", outcome: "deadline" });
  });
});

describe("NightRunner", () => {
  const over = () => night({ until: new Date(Date.now() - 60 * MIN).toISOString() });
  const runner = (extra: Partial<NightRunnerDeps> = {}) => {
    const deps = {
      running: vi.fn(() => [night()]),
      session: vi.fn(() => ({ id: "aaaa1111bbbb2222", ...ended(0), completedAt: new Date(0) }) as never),
      workers: vi.fn((): NightWorker[] => []),
      wake: vi.fn(async () => true),
      recordTurn: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      finish: vi.fn(async () => {}),
      log: vi.fn(),
      ...extra,
    };
    return { deps, runner: new NightRunner(deps) };
  };

  it("keeps looking after a store that was busy", () => {
    vi.useFakeTimers();
    try {
      const { deps, runner: nights } = runner({ running: vi.fn(() => { throw new Error("database is locked"); }) });
      nights.arm();
      vi.advanceTimersByTime(10_000);
      expect(deps.running).toHaveBeenCalledTimes(2);
      nights.stop();
      nights.arm();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("records no turn that did not open", async () => {
    const { deps, runner: nights } = runner({ wake: vi.fn(async () => false) });
    await nights.step({ ...night(), until: new Date(Date.now() + 60 * MIN).toISOString() });
    expect(deps.wake).toHaveBeenCalledTimes(1);
    expect(deps.recordTurn).not.toHaveBeenCalled();
  });

  it("takes one step at a time", async () => {
    const slow = Promise.withResolvers<void>();
    const { deps, runner: nights } = runner({ stop: vi.fn(() => slow.promise) });
    const steps = [nights.step(over()), nights.step(over())];
    slow.resolve();
    await Promise.all(steps);
    expect(deps.finish).toHaveBeenCalledTimes(1);
  });

  it("ends though nothing can be stopped, after three tries at the workers", async () => {
    const { deps, runner: nights } = runner({
      workers: vi.fn(() => [worker("working"), worker("completed")]),
      stop: vi.fn(async () => { throw new Error("STOP_UNSAFE"); }),
    });
    await nights.step(over());
    expect(deps.stop).toHaveBeenCalledTimes(4);
    expect(deps.finish).toHaveBeenCalledTimes(1);
  });

  it("tries again at an orchestrator that did not stop", async () => {
    const statuses = ["working", "working", "working"];
    const { deps, runner: nights } = runner({
      session: vi.fn(() => ({ id: "aaaa1111bbbb2222", ...ended(0), status: statuses.shift() ?? "stopped" }) as never),
      stop: vi.fn().mockRejectedValueOnce(new Error("database is locked")),
    });
    await nights.step(over());
    expect(vi.mocked(deps.stop).mock.calls).toEqual([["aaaa1111bbbb2222"], ["aaaa1111bbbb2222"], ["aaaa1111bbbb2222"]]);
    expect(deps.finish).toHaveBeenCalledTimes(1);
  });

  it("ends a night whose session is gone", async () => {
    const { deps, runner: nights } = runner({ session: vi.fn(() => null) });
    await nights.step(night());
    expect(deps.finish).toHaveBeenCalledWith(night(), "stopped", "Night over: its session is gone.");
  });
});

describe("what the orchestrator and the report are told", () => {
  it("gives the time, what runs and what finished since the last turn", () => {
    const message = nightWakeMessage(night(), [
      worker("working"), worker("completed", 5 * MIN, { id: "eeee5555", cardId: undefined }), worker("failed", 50 * MIN, { id: "ffff6666" }),
    ], new Date(NOW));
    expect(message).toContain("It is 02:14 and the night goes until 07:00.");
    expect(message).toMatch(/Workers running: cccc\w* working \(general, card 9\)\./);
    expect(message).toMatch(/Finished since your last turn began: eeee\w* completed \(general\)\./);
    expect(message).not.toContain("ffff");
  });

  it("closes with the cut time and the card that takes the report", () => {
    const message = nightCloseMessage(night(), []);
    expect(message).toContain("Start nothing new");
    expect(message).toContain("Workers still running: none.");
    expect(message).toContain("everything still running at 07:30 is cut");
    expect(message).toContain("one last note to card 7");
  });

  it("sums the night up, with the failure it ended on", () => {
    const workers = [worker("completed"), worker("completed"), worker("stopped")];
    expect(nightSummary(night(), "deadline", workers, undefined, new Date(NOW)))
      .toBe("Night over at 02:14: the time was up. 3 turn(s), 3 worker(s) (2 completed, 1 stopped).");
    expect(nightSummary(night(), "stopped", [], "boom", new Date(NOW)))
      .toBe("Night over at 02:14: it was stopped. 3 turn(s), 0 worker(s). The last turn of the orchestrator failed: boom");
  });
});
