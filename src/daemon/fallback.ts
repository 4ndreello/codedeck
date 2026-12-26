import type { RoleTier } from "../config/config.js";
import type { ReasoningEffort } from "../core/driver.js";
import type { FailureInfo } from "../core/errors.js";
import type { AgentEvent, SessionFallbackEvent, SessionFailedEvent, TurnStartedEvent } from "../core/events.js";
import type { AgentId, Session } from "../core/session.js";
import { findCatalogModel, loadDiskModelsCache, resolveModelEffort, type HarnessModels } from "../core/models.js";
import { withOpencodeVariant } from "../drivers/opencode/driver.js";
import { cooldownEnd, type HarnessCooldown } from "../store/cooldowns.js";
import { isDaemonTurn, isUserTurn } from "./limit-retry.js";

export const FALLBACK_NOTICE =
  "The previous tier hit its account usage limit before finishing. Inspect `git status` and `git diff` first because the directory may contain partial work, then continue the task.";

export const FOLLOW_UPS_NOTICE =
  "After that, the user sent these messages, oldest first. The last one is the request that was interrupted. Everything before it may already be done.";

// The prompt travels as one argument: 128 KiB on Linux, 32 K for the whole
// command line on Windows, and a role takes some 18 KB of it. A lone original
// prompt is never cut, since the first start already carried it.
const TASK_PROMPT_MAX_BYTES = process.platform === "win32" ? 12_000 : 90_000;
const CUT_MARK = "\n[cut here to fit]";

export function buildFallbackPrompt(originalPrompt: string): string {
  return `${originalPrompt}\n\n${FALLBACK_NOTICE}`;
}

export interface TierProgress {
  currentTierIndex: number;
  triedTiers: Array<{ harness: AgentId; model: string }>;
  usageLimitFallbacks: number;
}

function sortBySequence<T extends AgentEvent>(events: readonly T[]): T[] {
  return events
    .map((event, order) => ({ event, order }))
    .sort((a, b) => {
      if (
        a.event.sequence !== undefined &&
        b.event.sequence !== undefined &&
        a.event.sequence !== b.event.sequence
      ) {
        return a.event.sequence - b.event.sequence;
      }
      return a.order - b.order;
    })
    .map((entry) => entry.event);
}

export function deriveTierProgress(events: readonly AgentEvent[], primary?: RoleTier): TierProgress {
  const fallbacks = sortBySequence(
    events.filter((event): event is SessionFallbackEvent => event.type === "session.fallback"),
  );

  const seen = new Set<string>();
  const triedTiers: Array<{ harness: AgentId; model: string }> = [];
  const recordTried = (tier: { harness: AgentId; model: string }) => {
    const key = `${tier.harness}\0${tier.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    triedTiers.push({ harness: tier.harness, model: tier.model });
  };

  if (fallbacks.length === 0) {
    if (primary) recordTried(primary);
    return { currentTierIndex: 0, triedTiers, usageLimitFallbacks: 0 };
  }

  recordTried(fallbacks[0].from);
  let usageLimitFallbacks = 0;
  for (const fallback of fallbacks) {
    recordTried(fallback.to);
    if (fallback.reason === "USAGE_LIMIT") {
      usageLimitFallbacks += 1;
    }
  }

  return {
    currentTierIndex: fallbacks[fallbacks.length - 1].tier,
    triedTiers,
    usageLimitFallbacks,
  };
}

export function exhaustedTierFailure(failure: FailureInfo, events: readonly AgentEvent[]): FailureInfo {
  // A cooldown skip never executed its source tier.
  const attempted = deriveTierProgress(events.filter(
    (event) => event.type !== "session.fallback" || event.reason === "USAGE_LIMIT",
  )).triedTiers;
  if (attempted.length < 2) return failure;
  const tried = attempted.map((tier) => `${tier.harness}/${tier.model}`).join(" -> ");
  const detail = failure.detail?.trim();
  return { ...failure, detail: detail ? `${detail} (tried: ${tried})` : `tried: ${tried}` };
}

export interface TierStart {
  model: string;
  effort?: ReasoningEffort;
  warning?: string;
}

/**
 * Resolve the model and effort a run gets when it starts on `tier`, through
 * the same fit `run` applies to a primary binding before the session row
 * exists (EFF-01..EFF-11): an effort alias becomes its base id, an unlisted
 * level is clamped, a model that takes no effort gets none, and an opencode
 * model that already names a variant keeps it with the effort dropped. The
 * session stores the same pair a direct run on that binding stores, so the
 * driver appends the opencode variant exactly once, at start.
 */
export function resolveTierStart(
  tier: RoleTier,
  requestedEffort: ReasoningEffort | undefined,
  catalog: readonly HarnessModels[] | null | undefined = loadDiskModelsCache(),
): TierStart {
  const fitted = resolveModelEffort(
    findCatalogModel(catalog, tier.harness, tier.model),
    tier.model,
    tier.effort ?? requestedEffort,
  );
  const model = fitted.model;
  const fitWarning = fitted.warning;
  if (tier.harness === "opencode" && fitted.effort !== undefined && withOpencodeVariant(model, fitted.effort).dropped) {
    const dropped = `Warning: model "${model}" already names a variant; ignoring effort "${fitted.effort}".`;
    const warning = [fitWarning, dropped].filter((line): line is string => line !== undefined).join(" ");
    return { model, warning };
  }
  return {
    model,
    ...(fitted.effort === undefined ? {} : { effort: fitted.effort }),
    ...(fitWarning === undefined ? {} : { warning: fitWarning }),
  };
}

export interface NextFallbackTierInput {
  session: Session;
  failure: FailureInfo | undefined;
  tiers: readonly RoleTier[];
  events: readonly AgentEvent[];
  shuttingDown: boolean;
  stopRequested: boolean;
}

export interface NextFallbackTierPlan {
  index: number;
  from: RoleTier;
  to: RoleTier;
  logGeneration: number;
}

export function nextFallbackTier(input: NextFallbackTierInput): NextFallbackTierPlan | null {
  const { session, failure, tiers, events, shuttingDown, stopRequested } = input;
  if (shuttingDown || stopRequested) return null;
  if (session.origin === "open" || !session.role || tiers.length === 0) return null;
  if (failure?.code !== "USAGE_LIMIT") return null;

  const from = { harness: session.agent, model: session.model ?? tiers[0].model };
  const progress = deriveTierProgress(events, from);
  const nextIndex = tiers.findIndex((tier, index) =>
    index > progress.currentTierIndex && !progress.triedTiers.some((tried) =>
      tried.harness === tier.harness && tried.model === tier.model),
  );
  if (nextIndex < 0) return null;

  return {
    index: nextIndex,
    from,
    to: tiers[nextIndex],
    logGeneration: progress.usageLimitFallbacks + 1,
  };
}

export interface SkippedTier {
  harness: AgentId;
  model: string;
  until: string;
}

export interface StartingTierSelection {
  index: number;
  tier: RoleTier;
  skipped: SkippedTier[];
}

export function pickStartingTier(
  tiers: readonly RoleTier[],
  cooldowns: readonly Pick<HarnessCooldown, "harness" | "provider" | "until">[],
  now: Date,
): StartingTierSelection {
  if (tiers.length === 0) {
    throw new Error("pickStartingTier requires at least one tier");
  }

  const skipped: SkippedTier[] = [];
  for (let index = 0; index < tiers.length; index++) {
    const tier = tiers[index];
    const end = cooldownEnd(cooldowns, tier.harness, tier.model, now.getTime());
    if (end === undefined) {
      return { index, tier, skipped };
    }
    skipped.push({ harness: tier.harness, model: tier.model, until: new Date(end).toISOString() });
  }

  // Every tier is in cooldown; start from the primary tier without warnings.
  return { index: 0, tier: tiers[0], skipped: [] };
}

/** The user's own words, before a role was composed around them. */
export function rawPromptOf(turn: AgentEvent | undefined): string | undefined {
  if (!turn?.raw || typeof turn.raw !== "object") return undefined;
  const { rawPrompt } = turn.raw as Record<string, unknown>;
  return typeof rawPrompt === "string" && rawPrompt.length > 0 ? rawPrompt : undefined;
}

export function extractOriginalPrompt(events: readonly AgentEvent[]): string | undefined {
  const firstTurn = sortBySequence(
    events.filter((event): event is TurnStartedEvent => event.type === "turn.started"),
  )[0];
  if (!firstTurn) return undefined;

  return rawPromptOf(firstTurn) ?? firstTurn.prompt;
}

/**
 * The whole job for a harness that has none of the conversation: the original
 * prompt plus whatever the user sent since. Without the later messages the new
 * tier would redo the first request and drop the one that was interrupted.
 */
export function extractTaskPrompt(
  events: readonly AgentEvent[],
  maxBytes: number = TASK_PROMPT_MAX_BYTES,
): string | undefined {
  const original = extractOriginalPrompt(events);
  if (original === undefined) return undefined;
  const followUps: string[] = [];
  let first = true;
  let startsTier = false;
  for (const event of sortBySequence([...events])) {
    if (event.type === "session.fallback") {
      startsTier = true;
    } else if (isDaemonTurn(event)) {
      // Rows from before the continuation mark: the turn right after a
      // fallback is the daemon starting the new tier.
      if (!first && !startsTier && isUserTurn(event)) followUps.push(rawPromptOf(event) ?? event.prompt);
      first = false;
      startsTier = false;
    }
  }
  const last = followUps.pop();
  if (last === undefined) return original;

  // The interrupted request comes first, then the original one, then as many
  // of the messages in between as fit, newest first.
  let room = maxBytes;
  const take = (text: string, limit: number) => {
    const part = cutToBytes(text, limit);
    room -= Buffer.byteLength(part);
    return part;
  };
  const lastPart = take(last, maxBytes - Math.floor(maxBytes / 4));
  const originalPart = take(original, room);
  const between: string[] = [];
  while (followUps.length > 0 && Buffer.byteLength(followUps.at(-1)!) <= room) {
    between.unshift(take(followUps.pop()!, room));
  }
  const left = followUps.length > 0 ? [`(${followUps.length} earlier message(s) left out to fit.)`] : [];
  const list = [...between, lastPart].map((message, index) => `${followUps.length + index + 1}. ${message}`);
  return [originalPart, FOLLOW_UPS_NOTICE, ...left, ...list].join("\n\n");
}

/** At most `limit` bytes of `text`, never half a character, saying so when it had to cut. */
function cutToBytes(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  let end = Math.max(0, limit - Buffer.byteLength(CUT_MARK));
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8") + CUT_MARK;
}

export interface PendingBootFallback {
  /** "restart" runs the current tier again from the original prompt. */
  mode: "emit_and_start" | "start_only" | "restart";
  index: number;
  from?: RoleTier;
  to: RoleTier;
  logGeneration: number;
}

export function findPendingBootFallback(
  session: Session,
  events: readonly AgentEvent[],
  tiers: readonly RoleTier[],
  hasProcessMetadata = false,
): PendingBootFallback | null {
  if (session.origin === "open" || !session.role || tiers.length === 0) return null;

  const ordered = sortBySequence(events);
  const progress = deriveTierProgress(ordered, tiers[0]);

  // A USAGE_LIMIT failure owed a tier: the daemon died between persisting it
  // and executeFallback, so the row may still be failed (nothing flipped it
  // back) or already active with no failure mirrored on it.
  const owedTierPlan = (): PendingBootFallback | null => {
    let lastFailedIdx = -1;
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (ordered[i].type === "session.failed") {
        lastFailedIdx = i;
        break;
      }
    }
    if (lastFailedIdx < 0) return null;
    const failure = (ordered[lastFailedIdx] as SessionFailedEvent).failure;
    if (failure?.code !== "USAGE_LIMIT") return null;
    const startedAfterFailure = ordered
      .slice(lastFailedIdx + 1)
      .some((event) => event.type === "turn.started");
    if (startedAfterFailure) return null;

    const plan = nextFallbackTier({
      session, failure, tiers, events: ordered, shuttingDown: false, stopRequested: false,
    });
    return plan ? { mode: "emit_and_start", ...plan } : null;
  };

  if (session.status === "failed" && session.failure?.code === "USAGE_LIMIT") {
    return owedTierPlan();
  }

  if (session.status === "starting" || session.status === "working") {
    const meaningful = ordered.filter((event) => event.type !== "usage.updated");
    const last = meaningful[meaningful.length - 1];
    // A durable turn is only an intent to spawn until a process identity exists.
    const pendingStart = last?.type === "turn.started" &&
      session.pid == null && session.pidStartTime == null && !hasProcessMetadata
      ? meaningful.findLast((event) => event.type !== "turn.started")
      : last;
    if (pendingStart?.type === "session.fallback" && pendingStart.reason === "USAGE_LIMIT") {
      const configuredTier = tiers[pendingStart.tier];
      const effort =
        configuredTier?.harness === pendingStart.to.harness && configuredTier?.model === pendingStart.to.model
          ? configuredTier.effort
          : undefined;
      return {
        mode: "start_only",
        index: pendingStart.tier,
        to: {
          harness: pendingStart.to.harness,
          model: pendingStart.to.model,
          ...(effort !== undefined ? { effort } : {}),
        },
        logGeneration: progress.usageLimitFallbacks,
      };
    }
    // Active row whose last meaningful event is the owed USAGE_LIMIT failure.
    if (last?.type === "session.failed" && last.failure?.code === "USAGE_LIMIT") {
      return owedTierPlan();
    }
  }

  return null;
}
