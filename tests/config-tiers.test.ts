import { describe, expect, it } from "vitest";

import {
  DEFAULT_COOLDOWN_MINUTES,
  MAX_ROLE_TIERS,
  resolveCooldownMinutes,
  resolveDroppedRoleTiers,
  resolveLimitRetry,
  resolveRoleTiers,
  type CodedeckConfig,
} from "../src/config/config.js";

describe("resolveRoleTiers", () => {
  it("returns primary followed by valid fallbacks in configured order", () => {
    const config: CodedeckConfig = {
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          effort: "high",
          fallbacks: [
            { harness: "codex", model: "gpt-5", effort: "medium" },
            { harness: "opencode", model: "deepseek/deepseek-r1" },
          ],
        },
      },
    };

    expect(resolveRoleTiers("general", config)).toEqual([
      { harness: "claude", model: "claude-opus", effort: "high" },
      { harness: "codex", model: "gpt-5", effort: "medium" },
      { harness: "opencode", model: "deepseek/deepseek-r1" },
    ]);
  });

  it("returns an empty array when role is undefined or has no valid primary binding", () => {
    expect(resolveRoleTiers(undefined, {})).toEqual([]);
    expect(resolveRoleTiers("reviewer", {})).toEqual([]);
    expect(
      resolveRoleTiers("reviewer", {
        agents: {
          reviewer: {
            harness: "unknown" as never,
            model: "m",
            fallbacks: [{ harness: "codex", model: "gpt-5" }],
          },
        },
      }),
    ).toEqual([]);
    expect(
      resolveRoleTiers("reviewer", {
        agents: {
          reviewer: {
            harness: "claude",
            model: "   ",
            fallbacks: [{ harness: "codex", model: "gpt-5" }],
          },
        },
      }),
    ).toEqual([]);
  });

  it("returns only the primary tier when fallbacks is absent or not an array", () => {
    const absent: CodedeckConfig = {
      agents: { general: { harness: "claude", model: "opus" } },
    };
    const notArray = {
      agents: {
        general: {
          harness: "claude",
          model: "opus",
          fallbacks: { harness: "codex", model: "gpt-5" },
        },
      },
    } as unknown as CodedeckConfig;

    expect(resolveRoleTiers("general", absent)).toEqual([{ harness: "claude", model: "opus" }]);
    expect(resolveRoleTiers("general", notArray)).toEqual([{ harness: "claude", model: "opus" }]);
  });

  it("skips invalid fallback entries while keeping valid ones and drops invalid effort", () => {
    const config = {
      agents: {
        general: {
          harness: "claude",
          model: "opus",
          fallbacks: [
            null,
            "not-an-object",
            { harness: "unknown", model: "bad-harness" },
            { harness: "codex", model: "" },
            { harness: "codex", model: "   " },
            { harness: "codex", model: 123 },
            { harness: "codex", model: "gpt-5", effort: "bogus" },
            { harness: "opencode", model: "deepseek/r1", effort: "low" },
          ],
        },
      },
    } as unknown as CodedeckConfig;

    expect(resolveRoleTiers("general", config)).toEqual([
      { harness: "claude", model: "opus" },
      { harness: "codex", model: "gpt-5" },
      { harness: "opencode", model: "deepseek/r1", effort: "low" },
    ]);
  });

  it("drops duplicate (harness, model) pairs against the primary and earlier fallbacks", () => {
    const config: CodedeckConfig = {
      agents: {
        general: {
          harness: "claude",
          model: "opus",
          fallbacks: [
            { harness: "claude", model: "opus", effort: "low" },
            { harness: "codex", model: "gpt-5", effort: "high" },
            { harness: "codex", model: "gpt-5", effort: "low" },
            { harness: "claude", model: "sonnet" },
            { harness: "opencode", model: "gpt-5" },
          ],
        },
      },
    };

    expect(resolveRoleTiers("general", config)).toEqual([
      { harness: "claude", model: "opus" },
      { harness: "codex", model: "gpt-5", effort: "high" },
      { harness: "claude", model: "sonnet" },
    ]);
    expect(resolveDroppedRoleTiers("general", config)).toEqual([
      { harness: "opencode", model: "gpt-5" },
    ]);
  });

  it("caps resolved tiers at MAX_ROLE_TIERS (3) and reports excess valid fallbacks", () => {
    const config: CodedeckConfig = {
      agents: {
        general: {
          harness: "claude",
          model: "opus",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
            { harness: "antigravity", model: "gemini-3", effort: "low" },
            { harness: "grok", model: "grok-4" },
          ],
        },
      },
    };

    expect(MAX_ROLE_TIERS).toBe(3);
    expect(resolveRoleTiers("general", config)).toEqual([
      { harness: "claude", model: "opus" },
      { harness: "codex", model: "gpt-5" },
      { harness: "opencode", model: "deepseek/r1" },
    ]);
    expect(resolveDroppedRoleTiers("general", config)).toEqual([
      { harness: "antigravity", model: "gemini-3", effort: "low" },
      { harness: "grok", model: "grok-4" },
    ]);
  });

  it("does not count invalid or duplicate entries toward the three-tier cap", () => {
    const config = {
      agents: {
        general: {
          harness: "claude",
          model: "opus",
          fallbacks: [
            { harness: "unknown", model: "invalid" },
            { harness: "claude", model: "opus" },
            { harness: "codex", model: "gpt-5" },
            { harness: "codex", model: "  " },
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
          ],
        },
      },
    } as unknown as CodedeckConfig;

    expect(resolveRoleTiers("general", config)).toEqual([
      { harness: "claude", model: "opus" },
      { harness: "codex", model: "gpt-5" },
      { harness: "opencode", model: "deepseek/r1" },
    ]);
    expect(resolveDroppedRoleTiers("general", config)).toEqual([]);
  });

  it("returns no dropped tiers when role is undefined, unbound, or within the cap", () => {
    expect(resolveDroppedRoleTiers(undefined, {})).toEqual([]);
    expect(resolveDroppedRoleTiers("reviewer", {})).toEqual([]);
    expect(
      resolveDroppedRoleTiers("general", {
        agents: {
          general: {
            harness: "claude",
            model: "opus",
            fallbacks: [{ harness: "codex", model: "gpt-5" }],
          },
        },
      }),
    ).toEqual([]);
  });
});

describe("resolveCooldownMinutes", () => {
  it("defaults to 60 minutes when unset", () => {
    expect(DEFAULT_COOLDOWN_MINUTES).toBe(60);
    expect(resolveCooldownMinutes()).toBe(60);
    expect(resolveCooldownMinutes({})).toBe(60);
    expect(resolveCooldownMinutes({ tiers: {} })).toBe(60);
  });

  it("returns configured positive finite cooldownMinutes", () => {
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: 15 } })).toBe(15);
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: 0.5 } })).toBe(0.5);
  });

  it("ignores non-finite, non-positive, and non-numeric values", () => {
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: 0 } })).toBe(60);
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: -10 } })).toBe(60);
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: Number.NaN } })).toBe(60);
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: Number.POSITIVE_INFINITY } })).toBe(60);
    expect(resolveCooldownMinutes({ tiers: { cooldownMinutes: Number.NEGATIVE_INFINITY } })).toBe(60);
    expect(
      resolveCooldownMinutes({ tiers: { cooldownMinutes: "30" as unknown as number } }),
    ).toBe(60);
  });
});

describe("resolveLimitRetry", () => {
  const HOUR = 3_600_000;

  it("is on for 12 hours unless told otherwise", () => {
    expect(resolveLimitRetry()).toEqual({ enabled: true, maxWaitMs: 12 * HOUR });
    expect(resolveLimitRetry({ limitRetry: {} })).toEqual({ enabled: true, maxWaitMs: 12 * HOUR });
    expect(resolveLimitRetry({ limitRetry: { maxWaitHours: 1.5 } })).toEqual({ enabled: true, maxWaitMs: 1.5 * HOUR });
  });

  it("turns off only on an explicit false", () => {
    expect(resolveLimitRetry({ limitRetry: { enabled: false } }).enabled).toBe(false);
    expect(resolveLimitRetry({ limitRetry: { enabled: "no" } } as unknown as CodedeckConfig).enabled).toBe(true);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "24", null])("reads maxWaitHours %s as the default", (value) => {
    const config = { limitRetry: { maxWaitHours: value } } as unknown as CodedeckConfig;
    expect(resolveLimitRetry(config).maxWaitMs).toBe(12 * HOUR);
  });

  it.each([true, "on", null, [1]])("reads limitRetry %s as the default", (value) => {
    expect(resolveLimitRetry({ limitRetry: value } as unknown as CodedeckConfig))
      .toEqual({ enabled: true, maxWaitMs: 12 * HOUR });
  });
});
