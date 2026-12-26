import type { RoleTier } from "../config/config.js";
import type { AgentEvent, SessionWaitingEvent, TurnStartedEvent } from "../core/events.js";
import type { AgentId } from "../core/session.js";
import { cooldownEnd, type HarnessCooldown } from "../store/cooldowns.js";

// How a session waits out a usage limit once no other tier is left. The wait
// itself lives on the session row (status idle + retry_at); this module only
// decides, from the event log and the cooldowns, when and how it goes on.

export const LIMIT_RETRY_PROMPT =
  "The previous turn stopped because the account hit its usage limit, which has reset. Inspect `git status` and `git diff` before acting, then continue the original task from where it stopped.";

// Harnesses round the reset they announce; going back at the exact instant
// can still land on the old window.
const RESET_MARGIN_MS = 1000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

type Cooldowns = readonly Pick<HarnessCooldown, "harness" | "provider" | "until">[];

export interface LimitTier {
  harness: AgentId;
  model?: string;
  /**
   * When this tier's own failure says it reopens (ms). It beats the stored
   * cooldown, which keeps the latest reset any session saw on the harness: one
   * model out for days would otherwise hold back another that is out for hours.
   */
  resetsAtMs?: number;
}

export interface LimitRetryPolicy {
  enabled: boolean;
  maxWaitMs: number;
}

export interface LimitStreak {
  waits: number;
  /** ISO instant of the first wait of the streak. */
  since?: string;
}

/** Marks a `turn.started` the daemon began by itself, not a user message. */
export const CONTINUATION_RAW = { continuation: true } as const;

function isContinuation(event: AgentEvent): boolean {
  return typeof event.raw === "object" && event.raw !== null &&
    (event.raw as { continuation?: unknown }).continuation === true;
}

/**
 * A `turn.started` the daemon recorded. Codex prints a frame of its own by the
 * same name in every turn; that one carries no prompt and starts nothing.
 */
export function isDaemonTurn(event: AgentEvent): event is TurnStartedEvent & { prompt: string } {
  return event.type === "turn.started" && event.prompt !== undefined;
}

/** A turn that carries the user's own words, not one the daemon began. */
export function isUserTurn(event: AgentEvent): event is TurnStartedEvent & { prompt: string } {
  return isDaemonTurn(event) && !isContinuation(event);
}

/**
 * When the limit the session last stopped on resets (ms): what the failure
 * said, or the configured cooldown counted from `limitedAtMs`, which is when
 * the wait began if one is already on record.
 */
export function ownReset(events: readonly AgentEvent[], limitedAtMs: number, cooldownMs: number): number | undefined {
  const index = events.findLastIndex((event) => event.type === "session.failed");
  const last = events[index];
  if (last?.type !== "session.failed" || last.failure?.code !== "USAGE_LIMIT") return undefined;
  const announced = Date.parse(last.failure.resetsAt ?? "");
  if (Number.isFinite(announced)) return announced;
  const wait = events.slice(index + 1).find((event) => event.type === "session.waiting");
  return (wait ? Date.parse(wait.timestamp) : limitedAtMs) + cooldownMs;
}

/**
 * The waits since the session last made progress: a tool call, a completed
 * turn or a new user message starts the count again.
 */
export function readLimitStreak(events: readonly AgentEvent[]): LimitStreak {
  const streak: LimitStreak = { waits: 0 };
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === "session.waiting") {
      streak.waits += 1;
      streak.since = event.since;
    } else if (
      event.type === "tool.started" ||
      event.type === "session.completed" ||
      isUserTurn(event)
    ) {
      break;
    }
  }
  return streak;
}

export interface LimitWait {
  retryAt: string;
  attempt: number;
  since: string;
}

export interface LimitWaitInput {
  nowMs: number;
  /** Every tier the session may go on with; the first one to open sets the wait. */
  tiers: readonly LimitTier[];
  cooldowns: Cooldowns;
  streak: LimitStreak;
  policy: LimitRetryPolicy;
}

function tierOpensAt(cooldowns: Cooldowns, tier: LimitTier, nowMs: number): number {
  const end = cooldownEnd(cooldowns, tier.harness, tier.model, nowMs);
  return end === undefined ? nowMs : Math.max(nowMs, tier.resetsAtMs ?? end);
}

/** Whether a session due at `retryAt` is too old to go on by itself. */
export function isOverdue(retryAt: string, nowMs: number, policy: LimitRetryPolicy): boolean {
  return nowMs > Date.parse(retryAt) + policy.maxWaitMs;
}

/** The next wait, or undefined when the session should fail instead. */
export function planLimitWait(input: LimitWaitInput): LimitWait | undefined {
  const { nowMs, tiers, cooldowns, streak, policy } = input;
  if (!policy.enabled) return undefined;
  const opensMs = Math.min(...tiers.map((tier) => tierOpensAt(cooldowns, tier, nowMs)));
  const attempt = streak.waits + 1;
  // The first wait trusts the announced reset. A limit that comes back with
  // no work done in between means the reset was wrong, so each one waits longer.
  const floorMs = attempt === 1 ? 0 : Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 2), BACKOFF_MAX_MS);
  const retryMs = Math.max(opensMs, nowMs + floorMs) + RESET_MARGIN_MS;
  const since = streak.since ?? new Date(nowMs).toISOString();
  if (retryMs > Date.parse(since) + policy.maxWaitMs) return undefined;
  return { retryAt: new Date(retryMs).toISOString(), attempt, since };
}

export type LimitWake =
  | { action: "resume" }
  | { action: "switch"; index: number; to: RoleTier }
  | { action: "wait"; wait: LimitWait }
  | { action: "give_up" };

export interface LimitWakeInput extends Omit<LimitWaitInput, "tiers"> {
  /** When the session was due; it can be long past after a power-off. */
  retryAt: string;
  current: LimitTier;
  /** The role's configured tiers, in order; empty without a role binding. */
  roleTiers: readonly RoleTier[];
}

/** What to do with a session whose wait is over. */
export function planLimitWake(input: LimitWakeInput): LimitWake {
  const { nowMs, current, roleTiers, cooldowns, policy } = input;
  // A machine that was off for days should not come back running old work.
  if (isOverdue(input.retryAt, nowMs, policy)) return { action: "give_up" };
  const isOpen = (tier: LimitTier) => tierOpensAt(cooldowns, tier, nowMs) <= nowMs;
  // Keeping the conversation is worth more than going back to the first tier.
  if (isOpen(current)) return { action: "resume" };
  const index = roleTiers.findIndex(isOpen);
  if (index >= 0) return { action: "switch", index, to: roleTiers[index] };
  const wait = planLimitWait({ ...input, tiers: [current, ...roleTiers] });
  return wait ? { action: "wait", wait } : { action: "give_up" };
}

/**
 * What to say on resume. A turn cut off half way continues; a turn that never
 * produced anything is asked again, since the harness may not have kept it.
 */
export function buildLimitRetryPrompt(events: readonly AgentEvent[]): string {
  const index = events.findLastIndex(isDaemonTurn);
  const turn = events[index];
  const acted = events.slice(index + 1).some((event) =>
    event.type === "message" || event.type === "text.delta" ||
    event.type === "tool.started" || event.type === "file.changed");
  return !acted && turn?.type === "turn.started" && turn.prompt ? turn.prompt : LIMIT_RETRY_PROMPT;
}

export function waitingEvent(sessionId: string, wait: LimitWait, now: Date): SessionWaitingEvent {
  return {
    type: "session.waiting",
    sessionId,
    timestamp: now.toISOString(),
    reason: "USAGE_LIMIT",
    until: wait.retryAt,
    attempt: wait.attempt,
    since: wait.since,
  };
}

// A timer runs on a clock that stops while the machine is suspended, so a long
// one would fire hours late. Short steps compare against the wall clock.
const MAX_STEP_MS = 30_000;
// A session that is due but cannot go on yet (locked, busy store).
const RECHECK_MS = 1000;

export interface LimitRetrySchedulerOptions {
  /** When the next waiting session is due (ms), or undefined when none waits. */
  nextDueAt: () => number | undefined;
  /** Start every session due by now. Must not block. */
  fireDue: (now: Date) => void;
  onError?: (error: unknown) => void;
}

/**
 * One timer for every waiting session. It keeps no list: the store says who
 * waits, so stop, shutdown and restart never have to cancel anything here.
 */
export class LimitRetryScheduler {
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly options: LimitRetrySchedulerOptions) {}

  /** Look at the store again; call it whenever a session starts waiting. */
  arm(): void {
    this.schedule(0);
  }

  // `overdueMs` is how long to wait for a session that is already due.
  private schedule(overdueMs: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped) return;
    let delayMs: number;
    try {
      const dueAt = this.options.nextDueAt();
      if (dueAt === undefined) return;
      const aheadMs = dueAt - Date.now();
      delayMs = aheadMs > 0 ? Math.min(aheadMs, MAX_STEP_MS) : overdueMs;
    } catch (error) {
      this.options.onError?.(error);
      delayMs = RECHECK_MS;
    }
    this.timer = setTimeout(() => this.tick(), delayMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    try {
      this.options.fireDue(new Date());
    } catch (error) {
      this.options.onError?.(error);
    }
    this.schedule(RECHECK_MS);
  }
}
