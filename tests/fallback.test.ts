import { tierModelCatalog } from "./helpers/tier-daemon.js";
import { describe, expect, it } from "vitest";
import {
  FALLBACK_NOTICE,
  buildFallbackPrompt,
  deriveTierProgress,
  extractOriginalPrompt,
  extractTaskPrompt,
  FOLLOW_UPS_NOTICE,
  findPendingBootFallback,
  nextFallbackTier,
  pickStartingTier,
  resolveTierStart,
} from "../src/daemon/fallback.js";
import { findCatalogModel, resolveModelEffort } from "../src/core/models.js";
import type { RoleTier } from "../src/config/config.js";
import type { Session } from "../src/core/session.js";
import type { FailureInfo } from "../src/core/errors.js";
import { createEvent, type AgentEvent, type SessionFallbackEvent } from "../src/core/events.js";

const TIERS: RoleTier[] = [
  { harness: "claude", model: "opus", effort: "high" },
  { harness: "opencode", model: "deepseek-r1" },
  { harness: "codex", model: "gpt-5" },
];

const USAGE_LIMIT: FailureInfo = {
  code: "USAGE_LIMIT",
  blame: "infra",
  retryable: true,
  reason: "usage limit reached",
};

function makeSession(overrides: Partial<Session> = {}): Session {
  const now = new Date("2026-12-19T12:00:00.000Z");
  return {
    id: "sess-1",
    origin: "run",
    role: "general",
    agent: "claude",
    model: "opus",
    effort: "medium",
    status: "working",
    cwd: "/repo",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeFallback(
  sequence: number,
  from: { harness: RoleTier["harness"]; model: string },
  to: { harness: RoleTier["harness"]; model: string },
  reason: SessionFallbackEvent["reason"],
  tier: number,
): SessionFallbackEvent {
  return createEvent<SessionFallbackEvent>({
    type: "session.fallback",
    sessionId: "sess-1",
    sequence,
    from,
    to,
    reason,
    tier,
  });
}

describe("buildFallbackPrompt", () => {
  it("appends the partial-work notice after the original prompt", () => {
    expect(buildFallbackPrompt("Fix the parser bug")).toBe("Fix the parser bug\n\nThe previous tier hit its account usage limit before finishing. Inspect `git status` and `git diff` first because the directory may contain partial work, then continue the task.");
    expect(FALLBACK_NOTICE).toContain("git status");
    expect(FALLBACK_NOTICE).toContain("git diff");
  });
});

describe("deriveTierProgress", () => {
  it("returns zero progress with primary as sole tried tier when no fallback events exist", () => {
    const progress = deriveTierProgress([], TIERS[0]);
    expect(progress).toEqual({
      currentTierIndex: 0,
      triedTiers: [{ harness: "claude", model: "opus" }],
      usageLimitFallbacks: 0,
    });
  });

  it("derives index, distinct tried tiers, and usage-limit count from session.fallback events in sequence order", () => {
    const events: AgentEvent[] = [
      makeFallback(8, { harness: "opencode", model: "deepseek-r1" }, { harness: "codex", model: "gpt-5" }, "USAGE_LIMIT", 2),
      createEvent({ type: "message", sessionId: "sess-1", sequence: 3, role: "assistant", content: "hi" }),
      makeFallback(2, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "COOLDOWN", 1),
    ];

    const progress = deriveTierProgress(events, TIERS[0]);
    expect(progress).toEqual({
      currentTierIndex: 2,
      triedTiers: [
        { harness: "claude", model: "opus" },
        { harness: "opencode", model: "deepseek-r1" },
        { harness: "codex", model: "gpt-5" },
      ],
      usageLimitFallbacks: 1,
    });
  });

  it("returns empty triedTiers when no fallback events or primary are given", () => {
    expect(deriveTierProgress([])).toEqual({
      currentTierIndex: 0,
      triedTiers: [],
      usageLimitFallbacks: 0,
    });
  });
});

describe("resolveTierStart", () => {
  // The catalog #162 reads: a level-listed model, a model that takes no
  // effort, and an opencode model with its own variants.
  const catalog = tierModelCatalog();

  it("fits a fallback tier through the same resolveModelEffort a primary binding uses", () => {
    const tier: RoleTier = { harness: "antigravity", model: "gemini-4-carbon", effort: "max" };
    const expected = resolveModelEffort(
      findCatalogModel(catalog, "antigravity", "gemini-4-carbon"),
      "gemini-4-carbon",
      "max",
    );
    const result = resolveTierStart(tier, undefined, catalog);
    expect(result).toEqual({ model: expected.model, effort: expected.effort, warning: expected.warning });
    expect(result).toMatchObject({ model: "gemini-4-carbon", effort: "high" });
  });

  it("keeps the session effort when the tier has none, and drops it for a model that takes none", () => {
    expect(resolveTierStart({ harness: "codex", model: "gpt-5" }, "medium", catalog))
      .toEqual({ model: "gpt-5", effort: "medium" });
    expect(resolveTierStart({ harness: "antigravity", model: "gemini-pro-orchestrator" }, "medium", catalog))
      .toMatchObject({ model: "gemini-pro-orchestrator" });
    expect(resolveTierStart({ harness: "antigravity", model: "gemini-pro-orchestrator" }, "medium", catalog).effort)
      .toBeUndefined();
    expect(resolveTierStart({ harness: "antigravity", model: "gemini-pro-orchestrator", effort: "high" }, undefined, catalog))
      .toMatchObject({ model: "gemini-pro-orchestrator" });
  });

  it("keeps an opencode effort as the model variant, as run does, and drops it from a model that names one", () => {
    expect(resolveTierStart({ harness: "opencode", model: "prov/m", effort: "max" }, undefined, catalog))
      .toEqual({ model: "prov/m", effort: "max" });
    const named = resolveTierStart({ harness: "opencode", model: "prov/m#low", effort: "high" }, undefined, catalog);
    expect(named).toMatchObject({ model: "prov/m#low" });
    expect(named.effort).toBeUndefined();
    expect(named.warning).toContain('"prov/m#low"');
  });
});

function nextTier(events: AgentEvent[], session = makeSession()) {
  return nextFallbackTier({
    session, failure: USAGE_LIMIT, tiers: TIERS, events,
    shuttingDown: false, stopRequested: false,
  });
}

describe("nextFallbackTier", () => {
  it("returns the next tier and incremented logGeneration on USAGE_LIMIT", () => {
    const result = nextTier([], makeSession());
    expect(result).toEqual({
      index: 1,
      from: { harness: "claude", model: "opus" },
      to: TIERS[1],
      logGeneration: 1,
    });
  });

  it("advances past prior fallback events and increments usageLimitFallbacks", () => {
    const events: AgentEvent[] = [
      makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "USAGE_LIMIT", 1),
    ];
    const result = nextTier(events, makeSession({ agent: "opencode", model: "deepseek-r1" }));
    expect(result).toEqual({
      index: 2,
      from: { harness: "opencode", model: "deepseek-r1" },
      to: TIERS[2],
      logGeneration: 2,
    });
  });

  it("skips a previously tried pair after the tier list is reordered, including at boot", () => {
    const events = [
      makeFallback(1, TIERS[0], TIERS[1], "USAGE_LIMIT", 1),
      createEvent({ type: "session.failed", sessionId: "sess-1", error: "limit", failure: USAGE_LIMIT }),
    ];
    const session = makeSession({ agent: "opencode", model: "deepseek-r1" });
    const tiers = [TIERS[2], TIERS[1], TIERS[0]];
    expect(nextFallbackTier({ session, failure: USAGE_LIMIT, tiers, events, shuttingDown: false, stopRequested: false })).toBeNull();
    expect(findPendingBootFallback(session, events, tiers)).toBeNull();
  });

  it("does not count COOLDOWN skips in logGeneration", () => {
    const events: AgentEvent[] = [
      makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "COOLDOWN", 1),
    ];
    const result = nextTier(events, makeSession({ agent: "opencode", model: "deepseek-r1" }));
    expect(result).toEqual({
      index: 2,
      from: { harness: "opencode", model: "deepseek-r1" },
      to: TIERS[2],
      logGeneration: 1,
    });
  });

  it("rejects open sessions, missing role, empty tiers, non-USAGE_LIMIT failures, shutdown, stop, and last tier", () => {
    const base = {
      session: makeSession(),
      failure: USAGE_LIMIT,
      tiers: TIERS,
      events: [] as AgentEvent[],
      shuttingDown: false,
      stopRequested: false,
    };

    expect(nextFallbackTier({ ...base, session: makeSession({ origin: "open" }) })).toBeNull();
    expect(nextFallbackTier({ ...base, session: makeSession({ role: null }) })).toBeNull();
    expect(nextFallbackTier({ ...base, session: makeSession({ role: undefined }) })).toBeNull();
    expect(nextFallbackTier({ ...base, tiers: [] })).toBeNull();
    expect(nextFallbackTier({ ...base, failure: undefined })).toBeNull();
    expect(nextFallbackTier({ ...base, failure: { code: "TASK_ERROR", blame: "task", retryable: false } })).toBeNull();
    expect(nextFallbackTier({ ...base, failure: { code: "SPAWN_FAILED", blame: "infra", retryable: false } })).toBeNull();
    expect(nextFallbackTier({ ...base, shuttingDown: true })).toBeNull();
    expect(nextFallbackTier({ ...base, stopRequested: true })).toBeNull();
    expect(
      nextFallbackTier({
        ...base,
        session: makeSession({ agent: "codex", model: "gpt-5" }),
        events: [
          makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "USAGE_LIMIT", 1),
          makeFallback(2, { harness: "opencode", model: "deepseek-r1" }, { harness: "codex", model: "gpt-5" }, "USAGE_LIMIT", 2),
        ],
      }),
    ).toBeNull();
  });
});

describe("pickStartingTier", () => {
  const now = new Date("2026-12-19T12:00:00.000Z");

  it("picks the first tier when no harness is in active cooldown", () => {
    const picked = pickStartingTier(
      TIERS,
      [{ harness: "claude", until: "2026-12-19T12:00:00.000Z" }],
      now,
    );
    expect(picked).toEqual({ index: 0, tier: TIERS[0], skipped: [] });
  });

  it("skips tiers whose harness is in active cooldown and records skipped entries", () => {
    const picked = pickStartingTier(
      TIERS,
      [
        { harness: "claude", until: "2026-12-19T13:00:00.000Z" },
        { harness: "opencode", until: "2026-12-19T12:30:00.000Z" },
      ],
      now,
    );
    expect(picked).toEqual({
      index: 2,
      tier: TIERS[2],
      skipped: [
        { harness: "claude", model: "opus", until: "2026-12-19T13:00:00.000Z" },
        { harness: "opencode", model: "deepseek-r1", until: "2026-12-19T12:30:00.000Z" },
      ],
    });
  });

  it("skips an opencode tier only for its own provider or the whole harness", () => {
    const tiers: RoleTier[] = [
      { harness: "opencode", model: "opencode-go/glm-5" },
      { harness: "opencode", model: "openrouter/deepseek-v4" },
      { harness: "codex", model: "gpt-5" },
    ];
    const go = { harness: "opencode", provider: "opencode-go", until: "2026-12-19T14:00:00.000Z" } as const;
    expect(pickStartingTier(tiers, [go], now)).toEqual({
      index: 1,
      tier: tiers[1],
      skipped: [{ harness: "opencode", model: "opencode-go/glm-5", until: "2026-12-19T14:00:00.000Z" }],
    });
    // The whole harness is out too: the later of the two covers the go tier.
    const whole = { harness: "opencode", until: "2026-12-19T13:00:00.000Z" } as const;
    expect(pickStartingTier(tiers, [whole, go], now)).toEqual({
      index: 2,
      tier: tiers[2],
      skipped: [
        { harness: "opencode", model: "opencode-go/glm-5", until: "2026-12-19T14:00:00.000Z" },
        { harness: "opencode", model: "openrouter/deepseek-v4", until: "2026-12-19T13:00:00.000Z" },
      ],
    });
  });

  it("starts at the primary tier with empty skipped list when all tiers are in cooldown", () => {
    const picked = pickStartingTier(
      TIERS,
      [
        { harness: "claude", until: "2026-12-19T13:00:00.000Z" },
        { harness: "opencode", until: "2026-12-19T13:00:00.000Z" },
        { harness: "codex", until: "2026-12-19T13:00:00.000Z" },
      ],
      now,
    );
    expect(picked).toEqual({ index: 0, tier: TIERS[0], skipped: [] });
  });
});

describe("extractOriginalPrompt", () => {
  it("prefers raw.rawPrompt from the earliest turn.started event", () => {
    const events: AgentEvent[] = [
      createEvent({
        type: "turn.started",
        sessionId: "sess-1",
        sequence: 5,
        prompt: "follow-up",
        raw: { rawPrompt: "wrong turn" },
      }),
      createEvent({
        type: "turn.started",
        sessionId: "sess-1",
        sequence: 1,
        prompt: "role contract + original prompt",
        raw: { rawPrompt: "original prompt" },
      }),
    ];
    expect(extractOriginalPrompt(events)).toBe("original prompt");
  });

  it("falls back to event.prompt for legacy sessions without raw.rawPrompt", () => {
    const events: AgentEvent[] = [
      createEvent({
        type: "turn.started",
        sessionId: "sess-1",
        sequence: 1,
        prompt: "legacy prompt",
      }),
    ];
    expect(extractOriginalPrompt(events)).toBe("legacy prompt");
  });

  it("returns undefined when no turn.started event exists", () => {
    expect(extractOriginalPrompt([])).toBeUndefined();
  });
});

describe("extractTaskPrompt", () => {
  const turn = (sequence: number, prompt: string | undefined, raw?: unknown) =>
    createEvent({ type: "turn.started", sessionId: "sess-1", sequence, prompt, raw });

  it("is the original prompt while the user sent nothing else", () => {
    expect(extractTaskPrompt([turn(1, "role + build it", { rawPrompt: "build it" })])).toBe("build it");
    expect(extractTaskPrompt([])).toBeUndefined();
  });

  it("adds what the user sent since, in order, and nothing the daemon or the harness began", () => {
    const events = [
      turn(1, "role + build it", { rawPrompt: "build it" }),
      turn(2, undefined),
      turn(3, "test it"),
      turn(4, "limit is over", { continuation: true }),
      createEvent({
        type: "session.fallback", sessionId: "sess-1", sequence: 5, reason: "USAGE_LIMIT", tier: 1,
        from: { harness: "claude", model: "a" }, to: { harness: "opencode", model: "b/c" },
      }),
      turn(6, "role + build it + notice"),
      turn(7, "resumed after a shutdown: ship it", { rawPrompt: "ship it" }),
    ];
    expect(extractTaskPrompt(events)).toBe(`build it\n\n${FOLLOW_UPS_NOTICE}\n\n1. test it\n\n2. ship it`);
  });

  it("drops the oldest messages in between when a long session does not fit in one argument", () => {
    const events = [turn(1, "build it"), turn(2, "a".repeat(60)), turn(3, "b".repeat(60)), turn(4, "ship it")];
    expect(extractTaskPrompt(events, 100)).toBe([
      "build it", FOLLOW_UPS_NOTICE, "(1 earlier message(s) left out to fit.)", `2. ${"b".repeat(60)}`, "3. ship it",
    ].join("\n\n"));
  });

  it("cuts the last message and the original prompt only when they alone do not fit", () => {
    const task = extractTaskPrompt([turn(1, "é".repeat(300)), turn(2, "ç".repeat(300))], 400)!;
    expect(task).toMatch(/^é+\n\[cut here to fit\]\n/);
    expect(task).toMatch(/1\. ç+\n\[cut here to fit\]$/);
    expect(task).not.toContain("\ufffd");
    expect(Buffer.byteLength(task)).toBeLessThan(400 + 250);
  });

  it("keeps the prompt of a very long session under the size of one argument", () => {
    const huge = Array.from({ length: 8 }, (_, index) => turn(index + 1, `${index} `.padEnd(60_000, "x")));
    expect(Buffer.byteLength(extractTaskPrompt(huge)!)).toBeLessThan(100_000);
    // A prompt with nothing after it already fitted the first start.
    expect(extractTaskPrompt([huge[0]])).toHaveLength(60_000);
  });
});

function limitedTurnEvents(): AgentEvent[] {
  return [
    createEvent({ type: "turn.started", sessionId: "sess-1", sequence: 1, prompt: "go" }),
    createEvent({ type: "session.failed", sessionId: "sess-1", sequence: 2, error: "limit", failure: USAGE_LIMIT }),
  ];
}

describe("findPendingBootFallback", () => {
  it("returns emit_and_start for a failed USAGE_LIMIT session with an untried next tier", () => {
    const events = limitedTurnEvents();
    const plan = findPendingBootFallback(
      makeSession({ status: "failed", failure: USAGE_LIMIT }),
      events,
      TIERS,
    );
    expect(plan).toEqual({
      mode: "emit_and_start",
      index: 1,
      from: { harness: "claude", model: "opus" },
      to: TIERS[1],
      logGeneration: 1,
    });
  });

  it("returns null for emit_and_start when a turn.started occurred after the last session.failed", () => {
    const events: AgentEvent[] = [
      createEvent({ type: "session.failed", sessionId: "sess-1", sequence: 1, error: "limit", failure: USAGE_LIMIT }),
      createEvent({ type: "turn.started", sessionId: "sess-1", sequence: 2, prompt: "retried" }),
    ];
    expect(
      findPendingBootFallback(makeSession({ status: "failed", failure: USAGE_LIMIT }), events, TIERS),
    ).toBeNull();
  });

  it("returns start_only when a starting/working session ends on USAGE_LIMIT session.fallback ignoring usage.updated", () => {
    const events: AgentEvent[] = [
      makeFallback(1, { harness: "claude", model: "opus" }, { harness: "codex", model: "gpt-5" }, "USAGE_LIMIT", 2),
      createEvent({ type: "usage.updated", sessionId: "sess-1", sequence: 2, usage: { inputTokens: 10 } }),
    ];
    const plan = findPendingBootFallback(
      makeSession({ status: "starting", agent: "codex", model: "gpt-5" }),
      events,
      TIERS,
    );
    expect(plan).toEqual({
      mode: "start_only",
      index: 2,
      to: TIERS[2],
      logGeneration: 1,
    });
  });

  it("returns emit_and_start when a starting/working session already recorded the USAGE_LIMIT failure", () => {
    // Daemon died between the COMMIT of session.failed and executeFallback.
    // The row is still active with no failure recorded on it, so only the
    // last meaningful event says a tier is owed (TIER-13).
    const events = limitedTurnEvents();
    const plan = findPendingBootFallback(makeSession({ status: "working", failure: undefined }), events, TIERS);
    expect(plan).toEqual({
      mode: "emit_and_start",
      index: 1,
      from: { harness: "claude", model: "opus" },
      to: TIERS[1],
      logGeneration: 1,
    });
  });

  it("returns emit_and_start for a starting row whose last meaningful event is the USAGE_LIMIT failure", () => {
    const events: AgentEvent[] = [
      ...limitedTurnEvents(),
      createEvent({ type: "usage.updated", sessionId: "sess-1", sequence: 3, usage: { inputTokens: 10 } }),
    ];
    const plan = findPendingBootFallback(makeSession({ status: "starting" }), events, TIERS);
    expect(plan).toEqual({
      mode: "emit_and_start",
      index: 1,
      from: { harness: "claude", model: "opus" },
      to: TIERS[1],
      logGeneration: 1,
    });
  });

  it("returns null for an active row whose failure was followed by a new turn or has no next tier", () => {
    const failedThenTurn: AgentEvent[] = [
      createEvent({ type: "session.failed", sessionId: "sess-1", sequence: 1, error: "limit", failure: USAGE_LIMIT }),
      createEvent({ type: "turn.started", sessionId: "sess-1", sequence: 2, prompt: "retried" }),
    ];
    expect(findPendingBootFallback(makeSession({ status: "working" }), failedThenTurn, TIERS)).toBeNull();

    const lastTier: AgentEvent[] = [
      makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "USAGE_LIMIT", 1),
      makeFallback(2, { harness: "opencode", model: "deepseek-r1" }, { harness: "codex", model: "gpt-5" }, "USAGE_LIMIT", 2),
      createEvent({ type: "session.failed", sessionId: "sess-1", sequence: 3, error: "limit", failure: USAGE_LIMIT }),
    ];
    expect(
      findPendingBootFallback(makeSession({ status: "working", agent: "codex", model: "gpt-5" }), lastTier, TIERS),
    ).toBeNull();

    const taskError: AgentEvent[] = [
      createEvent({
        type: "session.failed",
        sessionId: "sess-1",
        sequence: 1,
        error: "tests failed",
        failure: { code: "TASK_ERROR", blame: "task", retryable: false },
      }),
    ];
    expect(findPendingBootFallback(makeSession({ status: "working" }), taskError, TIERS)).toBeNull();
  });

  it("returns null for open sessions, COOLDOWN fallback as last event, or exhausted tiers", () => {
    const cooldownEvents: AgentEvent[] = [
      makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "COOLDOWN", 1),
    ];
    expect(
      findPendingBootFallback(makeSession({ origin: "open", status: "failed", failure: USAGE_LIMIT }), [], TIERS),
    ).toBeNull();
    expect(
      findPendingBootFallback(makeSession({ status: "starting", agent: "opencode", model: "deepseek-r1" }), cooldownEvents, TIERS),
    ).toBeNull();
    expect(
      findPendingBootFallback(
        makeSession({ status: "failed", agent: "codex", model: "gpt-5", failure: USAGE_LIMIT }),
        [
          makeFallback(1, { harness: "claude", model: "opus" }, { harness: "opencode", model: "deepseek-r1" }, "USAGE_LIMIT", 1),
          makeFallback(2, { harness: "opencode", model: "deepseek-r1" }, { harness: "codex", model: "gpt-5" }, "USAGE_LIMIT", 2),
          createEvent({ type: "session.failed", sessionId: "sess-1", sequence: 3, error: "limit", failure: USAGE_LIMIT }),
        ],
        TIERS,
      ),
    ).toBeNull();
  });
});
