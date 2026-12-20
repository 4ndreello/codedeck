import type { RoleTier } from "../config/config.js";
import type { ReasoningEffort } from "../core/driver.js";
import type { FailureInfo } from "../core/errors.js";
import type { AgentEvent, SessionFallbackEvent, SessionFailedEvent, TurnStartedEvent } from "../core/events.js";
import type { AgentId, Session } from "../core/session.js";
import { findCatalogModel, loadDiskModelsCache, resolveModelEffort, type HarnessModels } from "../core/models.js";
import { withOpencodeVariant } from "../drivers/opencode/driver.js";

export const FALLBACK_NOTICE =
  "The previous tier hit its account usage limit before finishing. Inspect `git status` and `git diff` first because the directory may contain partial work, then continue the task.";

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
  cooldowns: readonly { harness: AgentId; until: string }[],
  now: Date,
): StartingTierSelection {
  if (tiers.length === 0) {
    throw new Error("pickStartingTier requires at least one tier");
  }

  const nowMs = now.getTime();
  const activeCooldowns = new Map<AgentId, string>();
  for (const cooldown of cooldowns) {
    const untilMs = Date.parse(cooldown.until);
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) continue;
    const previous = activeCooldowns.get(cooldown.harness);
    if (!previous || untilMs > Date.parse(previous)) {
      activeCooldowns.set(cooldown.harness, cooldown.until);
    }
  }

  const skipped: SkippedTier[] = [];
  for (let index = 0; index < tiers.length; index++) {
    const tier = tiers[index];
    const until = activeCooldowns.get(tier.harness);
    if (until === undefined) {
      return { index, tier, skipped };
    }
    skipped.push({ harness: tier.harness, model: tier.model, until });
  }

  // Every tier is in cooldown; start from the primary tier without warnings.
  return { index: 0, tier: tiers[0], skipped: [] };
}

export function extractOriginalPrompt(events: readonly AgentEvent[]): string | undefined {
  const firstTurn = sortBySequence(
    events.filter((event): event is TurnStartedEvent => event.type === "turn.started"),
  )[0];
  if (!firstTurn) return undefined;

  if (firstTurn.raw && typeof firstTurn.raw === "object") {
    const rawPrompt = (firstTurn.raw as Record<string, unknown>).rawPrompt;
    if (typeof rawPrompt === "string" && rawPrompt.length > 0) {
      return rawPrompt;
    }
  }
  return firstTurn.prompt;
}

export interface PendingBootFallback {
  mode: "emit_and_start" | "start_only";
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
