import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTINUATION_RAW,
  LIMIT_RETRY_PROMPT,
  LimitRetryScheduler,
  buildLimitRetryPrompt,
  ownReset,
  planLimitWait,
  planLimitWake,
  readLimitStreak,
  waitingEvent,
  type LimitStreak,
} from "../src/daemon/limit-retry.js";
import type { RoleTier } from "../src/config/config.js";
import type { AgentEvent } from "../src/core/events.js";
import { parseCodexLine } from "../src/drivers/codex/parser.js";

const NOW = Date.parse("2026-12-20T02:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const policy = { enabled: true, maxWaitMs: 12 * HOUR };
const agy = { harness: "antigravity", model: "gemini-pro" } as const;
const go = { harness: "opencode", model: "opencode-go/glm-5" } as const;
const router = { harness: "opencode", model: "openrouter/deepseek" } as const;
const limited = (harness: RoleTier["harness"], untilMs: number, provider?: string) =>
  ({ harness, until: iso(untilMs), ...(provider ? { provider } : {}) });

const ev = (type: AgentEvent["type"], extra: Record<string, unknown> = {}): AgentEvent =>
  ({ type, sessionId: "s", timestamp: iso(0), ...extra }) as AgentEvent;
const waiting = (since: string, attempt = 1) =>
  waitingEvent("s", { retryAt: iso(HOUR), attempt, since }, new Date(NOW));

describe("planLimitWait", () => {
  const plan = (overrides: Partial<Parameters<typeof planLimitWait>[0]> = {}) =>
    planLimitWait({ nowMs: NOW, tiers: [agy], cooldowns: [], streak: { waits: 0 }, policy, ...overrides });

  it("goes back exactly one second after the announced reset", () => {
    // "Resets in 1h57m10s", the antigravity sample.
    const reset = (117 * 60 + 10) * 1000;
    expect(plan({ cooldowns: [limited("antigravity", reset)] })).toEqual({
      retryAt: iso(reset + 1000), attempt: 1, since: iso(0),
    });
  });

  it("takes the first tier to open, reading opencode providers apart", () => {
    const cooldowns = [
      limited("antigravity", 3 * HOUR),
      limited("opencode", 5 * HOUR, "opencode-go"),
      limited("opencode", 2 * HOUR, "openrouter"),
    ];
    expect(plan({ tiers: [agy, go, router], cooldowns })?.retryAt).toBe(iso(2 * HOUR + 1000));
    expect(plan({ tiers: [agy, go], cooldowns })?.retryAt).toBe(iso(3 * HOUR + 1000));
    expect(plan({ tiers: [go], cooldowns })?.retryAt).toBe(iso(5 * HOUR + 1000));
  });

  it("waits one second on the first attempt when the reset already passed", () => {
    expect(plan({ cooldowns: [limited("antigravity", -MIN)] })?.retryAt).toBe(iso(1000));
  });

  it.each([[1, 1], [2, 2], [3, 4], [4, 8], [5, 16], [6, 32], [7, 60], [20, 60]])(
    "spaces the retry after %i waits without progress by %i minutes",
    (waits, minutes) => {
      expect(plan({ streak: { waits, since: iso(-HOUR) } })).toEqual({
        retryAt: iso(minutes * MIN + 1000), attempt: waits + 1, since: iso(-HOUR),
      });
    },
  );

  it("keeps a later reset over the backoff floor", () => {
    const cooldowns = [limited("antigravity", HOUR)];
    expect(plan({ cooldowns, streak: { waits: 1, since: iso(-HOUR) } })?.retryAt).toBe(iso(HOUR + 1000));
  });

  it("refuses a wait that ends past the limit, counted from the first wait of the streak", () => {
    expect(plan({ cooldowns: [limited("antigravity", 12 * HOUR - 1000)] })).toBeDefined();
    expect(plan({ cooldowns: [limited("antigravity", 12 * HOUR)] })).toBeUndefined();
    const streak: LimitStreak = { waits: 2, since: iso(-11 * HOUR) };
    expect(plan({ streak, cooldowns: [limited("antigravity", 59 * MIN)] })).toBeDefined();
    expect(plan({ streak, cooldowns: [limited("antigravity", HOUR)] })).toBeUndefined();
  });

  it("trusts the reset this tier announced over a later one stored for the same harness", () => {
    const sonnet = { harness: "claude", model: "sonnet", resetsAtMs: NOW + 2 * HOUR } as const;
    const cooldowns = [limited("claude", 5 * 24 * HOUR)];
    expect(plan({ tiers: [sonnet, { harness: "claude", model: "opus" }], cooldowns })?.retryAt).toBe(iso(2 * HOUR + 1000));
    // Only the tier that announced it: any other one still reads the store.
    expect(plan({ tiers: [{ harness: "claude", model: "opus" }], cooldowns })).toBeUndefined();
  });

  it("never waits when turned off", () => {
    expect(plan({ policy: { ...policy, enabled: false } })).toBeUndefined();
  });
});

describe("readLimitStreak", () => {
  const since = iso(-2 * HOUR);
  const retried = ev("turn.started", { prompt: "p", raw: CONTINUATION_RAW });
  const limit = ev("session.failed", { error: "limit" });

  it("counts the waits in a row and keeps when they began", () => {
    expect(readLimitStreak([])).toEqual({ waits: 0 });
    expect(readLimitStreak([
      ev("tool.started", { tool: { name: "x" } }), limit, waiting(since), retried, ev("message"), limit, waiting(since, 2), retried, limit,
    ])).toEqual({ waits: 2, since });
  });

  it("does not take the turn frame codex prints for a user message", () => {
    const codex = parseCodexLine('{"type":"turn.started"}', "s");
    expect(codex.map((event) => event.type)).toEqual(["turn.started"]);
    expect(readLimitStreak([limit, waiting(since), retried, ...codex, limit])).toEqual({ waits: 1, since });
  });

  it.each([
    ["a tool call", ev("tool.started", { tool: { name: "x" } })],
    ["a completed turn", ev("session.completed")],
    ["a user message", ev("turn.started", { prompt: "do this instead" })],
  ])("starts again after %s", (_name, progress) => {
    expect(readLimitStreak([limit, waiting(since), retried, progress, limit])).toEqual({ waits: 0 });
  });
});

describe("planLimitWake", () => {
  const wake = (overrides: Partial<Parameters<typeof planLimitWake>[0]> = {}) => planLimitWake({
    nowMs: NOW, retryAt: iso(0), current: router, roleTiers: [], cooldowns: [], streak: { waits: 1, since: iso(-HOUR) }, policy,
    ...overrides,
  });

  it("stays on the current tier when it is open, even with an earlier tier open too", () => {
    expect(wake({ roleTiers: [agy, router] })).toEqual({ action: "resume" });
  });

  it("switches to the first open tier in config order", () => {
    const cooldowns = [limited("opencode", HOUR, "openrouter"), limited("antigravity", HOUR)];
    expect(wake({ roleTiers: [agy, router, go], cooldowns })).toEqual({ action: "switch", index: 2, to: go });
    expect(wake({ roleTiers: [agy, go, router], cooldowns: [cooldowns[0]] }))
      .toEqual({ action: "switch", index: 0, to: agy });
  });

  it("waits again when nothing opened, and gives up past the limit", () => {
    const cooldowns = [limited("opencode", HOUR), limited("antigravity", 2 * HOUR)];
    expect(wake({ roleTiers: [agy, router], cooldowns })).toEqual({
      action: "wait", wait: { retryAt: iso(HOUR + 1000), attempt: 2, since: iso(-HOUR) },
    });
    expect(wake({ cooldowns, streak: { waits: 1, since: iso(-11.5 * HOUR) } })).toEqual({ action: "give_up" });
  });

  it("goes on once its own reset passed, even with the harness marked for longer", () => {
    const cooldowns = [limited("claude", 5 * 24 * HOUR)];
    const sonnet = (resetsAtMs: number) => ({ harness: "claude", model: "sonnet", resetsAtMs }) as const;
    expect(wake({ current: sonnet(NOW), cooldowns })).toEqual({ action: "resume" });
    expect(wake({ current: sonnet(NOW + HOUR), cooldowns })).toMatchObject({
      action: "wait", wait: { retryAt: iso(HOUR + 1000) },
    });
  });

  it("does not bring back a session overdue by more than the limit", () => {
    expect(wake({ retryAt: iso(-12 * HOUR) })).toEqual({ action: "resume" });
    expect(wake({ retryAt: iso(-12 * HOUR - 1) })).toEqual({ action: "give_up" });
  });
});

describe("buildLimitRetryPrompt", () => {
  const turn = (prompt: string) => ev("turn.started", { prompt });

  it.each(["message", "text.delta", "tool.started", "file.changed"] as const)(
    "continues a turn that got as far as a %s",
    (type) => {
      expect(buildLimitRetryPrompt([turn("build it"), ev(type), ev("session.failed")])).toBe(LIMIT_RETRY_PROMPT);
    },
  );

  it("repeats a turn that produced nothing, reading only the last one", () => {
    expect(buildLimitRetryPrompt([
      turn("build it"), ev("tool.started"), ev("session.completed"),
      turn("now test it"), ev("session.started"), ev("usage.updated"), ev("session.failed"), waiting(iso(0)),
    ])).toBe("now test it");
  });

  it("reads past the turn frame codex prints", () => {
    const codex = parseCodexLine('{"type":"turn.started"}', "s");
    expect(buildLimitRetryPrompt([turn("build it"), ...codex, ev("session.failed")])).toBe("build it");
  });

  it("falls back to the notice without a recorded prompt", () => {
    expect(buildLimitRetryPrompt([])).toBe(LIMIT_RETRY_PROMPT);
    expect(buildLimitRetryPrompt([ev("turn.started")])).toBe(LIMIT_RETRY_PROMPT);
  });
});

describe("ownReset", () => {
  const COOLDOWN = 30 * 60_000;
  const failed = (failure: Record<string, unknown>) => ev("session.failed", { error: "x", failure });
  const read = (events: Parameters<typeof ownReset>[0]) => ownReset(events, NOW, COOLDOWN);

  it("takes the date the last limit announced", () => {
    expect(read([failed({ code: "USAGE_LIMIT", resetsAt: iso(HOUR) }), waiting(iso(0))])).toBe(NOW + HOUR);
  });

  it("counts the cooldown from the limit when no date was announced", () => {
    const old = failed({ code: "USAGE_LIMIT", resetsAt: iso(HOUR) });
    expect(read([old, failed({ code: "USAGE_LIMIT" })])).toBe(NOW + COOLDOWN);
    expect(read([failed({ code: "USAGE_LIMIT", resetsAt: "soon" })])).toBe(NOW + COOLDOWN);
  });

  it("keeps counting from when the wait began once it is on record", () => {
    const wait = { ...waiting(iso(0)), timestamp: iso(-2 * HOUR) };
    expect(read([failed({ code: "USAGE_LIMIT" }), wait])).toBe(NOW - 2 * HOUR + COOLDOWN);
  });

  it("knows nothing when the session did not stop on a limit", () => {
    expect(read([failed({ code: "USAGE_LIMIT" }), failed({ code: "HARNESS_CRASH" })])).toBeUndefined();
    expect(read([])).toBeUndefined();
  });
});

describe("LimitRetryScheduler", () => {
  let dueAt: number | undefined;
  let fired: number[];
  let scheduler: LimitRetryScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    dueAt = undefined;
    fired = [];
    scheduler = new LimitRetryScheduler({
      nextDueAt: () => dueAt,
      fireDue: (now) => {
        if (dueAt === undefined || dueAt > now.getTime()) return;
        fired.push(now.getTime());
        dueAt = undefined;
      },
    });
  });

  afterEach(() => {
    scheduler.stop();
    vi.useRealTimers();
  });

  it("fires at the exact instant, however far", () => {
    dueAt = NOW + 2 * HOUR + 1234;
    scheduler.arm();
    vi.advanceTimersByTime(2 * HOUR + 1233);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([NOW + 2 * HOUR + 1234]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fires within 30 seconds of the machine coming back from suspend", () => {
    dueAt = NOW + HOUR;
    scheduler.arm();
    // Suspended: the wall clock jumps, the timer does not advance.
    vi.setSystemTime(NOW + 8 * HOUR);
    vi.advanceTimersByTime(30_000);
    expect(fired).toHaveLength(1);
  });

  it("fires an overdue session at once and takes an earlier one that arrives later", () => {
    dueAt = NOW - HOUR;
    scheduler.arm();
    vi.advanceTimersByTime(0);
    expect(fired).toEqual([NOW]);

    dueAt = NOW + HOUR;
    scheduler.arm();
    dueAt = NOW + 5000;
    scheduler.arm();
    vi.advanceTimersByTime(5000);
    expect(fired).toEqual([NOW, NOW + 5000]);
  });

  it("asks again every second for a session that is due but cannot go on yet", () => {
    let tries = 0;
    const blocked = new LimitRetryScheduler({ nextDueAt: () => NOW, fireDue: () => { tries += 1; } });
    blocked.arm();
    vi.advanceTimersByTime(3000);
    blocked.stop();
    expect(tries).toBe(4);
  });

  it("survives a store that throws, and reports it", () => {
    const errors: unknown[] = [];
    let busy = true;
    const flaky = new LimitRetryScheduler({
      nextDueAt: () => { if (busy) throw new Error("database is locked"); return dueAt; },
      fireDue: (now) => { fired.push(now.getTime()); dueAt = undefined; if (busy) throw new Error("still locked"); },
      onError: (error) => errors.push(error),
    });
    dueAt = NOW;
    flaky.arm();
    vi.advanceTimersByTime(1000);
    busy = false;
    expect(errors.length).toBeGreaterThanOrEqual(2);
    dueAt = NOW + 1000;
    vi.advanceTimersByTime(1000);
    expect(fired.length).toBeGreaterThanOrEqual(2);
    flaky.stop();
  });

  it("does nothing once stopped", () => {
    dueAt = NOW + 1000;
    scheduler.arm();
    scheduler.stop();
    scheduler.arm();
    vi.advanceTimersByTime(HOUR);
    expect(fired).toEqual([]);
  });
});
