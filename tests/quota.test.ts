import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyExpiredResets,
  buildHarnessQuotas,
  parseClaudeSnapshot,
  parseCodexLine,
  parseCodexRateLimits,
  readClaudeQuota,
  readCodexQuota,
  spentWindowReset,
  readHarnessQuotas,
  type HarnessQuota,
} from "../src/core/quota.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.join(root, "tests", "fixtures", "quota");
const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const BEFORE_RESETS = 1_700_000_000_000;
const AFTER_RESETS = 1_800_000_000_000;

function codexLine(payload: string, timestamp = "2026-12-20T04:40:18.091Z"): string {
  return JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: { type: "token_count", rate_limits: JSON.parse(payload) },
  });
}

describe("Codex quota parser", () => {
  it("parses the last rate_limits line of a rollout fixture", () => {
    const lines = fs.readFileSync(path.join(fixtures, "codex-rollout.jsonl"), "utf8").trim().split("\n");
    const rates = lines.filter((line) => line.includes('"rate_limits"'));
    const parsed = parseCodexLine(rates.at(-1)!);
    expect(parsed).toEqual({
      windows: {
        fiveHour: { usedPercent: 67, resetsAt: 1797753984 },
        weekly: { usedPercent: 26, resetsAt: 1798321909 },
      },
      capturedAt: "2026-12-20T04:40:18.091Z",
    });
  });

  it("places windows by window_minutes when present and falls back to primary and secondary", () => {
    expect(parseCodexRateLimits({
      primary: { used_percent: 10, window_minutes: 300, resets_at: 100 },
      secondary: { used_percent: 20, window_minutes: 10080, resets_at: 200 },
    })).toEqual({
      fiveHour: { usedPercent: 10, resetsAt: 100 },
      weekly: { usedPercent: 20, resetsAt: 200 },
    });
    expect(parseCodexRateLimits({
      primary: { used_percent: 20, window_minutes: 10080, resets_at: 200 },
      secondary: { used_percent: 10, window_minutes: 300, resets_at: 100 },
    })).toEqual({
      fiveHour: { usedPercent: 10, resetsAt: 100 },
      weekly: { usedPercent: 20, resetsAt: 200 },
    });
    expect(parseCodexRateLimits({
      primary: { used_percent: 10, resets_at: 100 },
      secondary: { used_percent: 20, resets_at: 200 },
    })).toEqual({
      fiveHour: { usedPercent: 10, resetsAt: 100 },
      weekly: { usedPercent: 20, resetsAt: 200 },
    });
  });

  it("ignores lines without usable rate limits and malformed input", () => {
    expect(parseCodexLine("not json")).toBeUndefined();
    expect(parseCodexLine(JSON.stringify({ type: "event_msg", payload: { type: "token_count" } }))).toBeUndefined();
    expect(parseCodexLine(codexLine(JSON.stringify({ primary: { used_percent: "bad", resets_at: 1 } })))).toBeUndefined();
    expect(parseCodexRateLimits(null)).toBeUndefined();
    expect(parseCodexRateLimits({ primary: { used_percent: 10 } })).toBeUndefined();
  });

  it("clamps percentages and rejects non-finite numbers", () => {
    expect(parseCodexRateLimits({
      primary: { used_percent: 140, resets_at: 100 },
      secondary: { used_percent: -5, resets_at: 200 },
    })).toEqual({
      fiveHour: { usedPercent: 100, resetsAt: 100 },
      weekly: { usedPercent: 0, resetsAt: 200 },
    });
    expect(parseCodexRateLimits({
      primary: { used_percent: null, resets_at: 100 },
      secondary: { used_percent: 20, resets_at: "200" },
    })).toBeUndefined();
  });
});

describe("Claude quota parser", () => {
  it("parses a snapshot fixture and ignores unrecognised fields", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(fixtures, "claude-snapshot.json"), "utf8"));
    expect(parseClaudeSnapshot(raw)).toEqual({
      windows: {
        fiveHour: { usedPercent: 67, resetsAt: 1797753984 },
        weekly: { usedPercent: 26, resetsAt: 1798321909 },
      },
      capturedAt: "2026-12-20T04:40:18.091Z",
    });
  });

  it("accepts a single window and tolerates defensive field variations", () => {
    expect(parseClaudeSnapshot({
      rate_limits: { five_hour: { used_percentage: 12.5, resets_at: 100 } },
    })).toEqual({
      windows: { fiveHour: { usedPercent: 12.5, resetsAt: 100 } },
    });
    expect(parseClaudeSnapshot({
      capturedAt: "2026-12-20T04:40:18.091Z",
      rate_limits: { seven_day: { used_percent: 20, resets_at: 200, extra: true } },
    })).toEqual({
      windows: { weekly: { usedPercent: 20, resetsAt: 200 } },
      capturedAt: "2026-12-20T04:40:18.091Z",
    });
  });

  it("rejects malformed snapshots and unknown windows", () => {
    expect(parseClaudeSnapshot(null)).toBeUndefined();
    expect(parseClaudeSnapshot({ rate_limits: {} })).toBeUndefined();
    expect(parseClaudeSnapshot({ rate_limits: { spend_limit: { used_percentage: 50, resets_at: 1 } } })).toBeUndefined();
    expect(parseClaudeSnapshot({ rate_limits: { five_hour: { used_percentage: "50", resets_at: 1 } } })).toBeUndefined();
    expect(parseClaudeSnapshot({ rate_limits: { seven_day: { used_percentage: 50 } } })).toBeUndefined();
  });
});

describe("expired reset rule", () => {
  const base: HarnessQuota = {
    harness: "codex",
    windows: {
      fiveHour: { usedPercent: 67, resetsAt: 1000 },
      weekly: { usedPercent: 26, resetsAt: 5000 },
    },
  };

  it("keeps readings while both windows are still in the future", () => {
    expect(applyExpiredResets(base, 999_000)).toEqual(base);
  });

  it("treats a window whose reset time has passed as 100% left", () => {
    const atBoundary = applyExpiredResets(base, 1000 * 1000);
    expect(atBoundary.windows.fiveHour).toEqual({ usedPercent: 0, resetsAt: 1000 });
    expect(atBoundary.windows.weekly).toEqual({ usedPercent: 26, resetsAt: 5000 });

    const bothExpired = applyExpiredResets(base, 5000 * 1000);
    expect(bothExpired.windows.fiveHour).toEqual({ usedPercent: 0, resetsAt: 1000 });
    expect(bothExpired.windows.weekly).toEqual({ usedPercent: 0, resetsAt: 5000 });
    // The input is not mutated.
    expect(base.windows.fiveHour!.usedPercent).toBe(67);
  });
});

describe("spent window reset", () => {
  const NOW = Date.parse("2026-12-20T00:00:00.000Z");
  const inHours = (hours: number) => NOW / 1000 + hours * 3600;
  const iso = (hours: number) => new Date(NOW + hours * 3600_000).toISOString();
  const quota = (fiveHour?: [number, number], weekly?: [number, number]) => ({
    harness: "codex" as const,
    windows: {
      ...(fiveHour ? { fiveHour: { usedPercent: fiveHour[0], resetsAt: inHours(fiveHour[1]) } } : {}),
      ...(weekly ? { weekly: { usedPercent: weekly[0], resetsAt: inHours(weekly[1]) } } : {}),
    },
  });

  it("is the reset of the spent window, and the latest one when both are spent", () => {
    expect(spentWindowReset(quota([100, 2], [40, 90]), NOW)).toBe(iso(2));
    expect(spentWindowReset(quota([30, 2], [100, 90]), NOW)).toBe(iso(90));
    expect(spentWindowReset(quota([100, 2], [100, 90]), NOW)).toBe(iso(90));
  });

  it("is undefined when nothing is spent, the reset passed or there is no reading", () => {
    expect(spentWindowReset(quota([99, 2], [40, 90]), NOW)).toBeUndefined();
    expect(spentWindowReset(quota([100, -1]), NOW)).toBeUndefined();
    expect(spentWindowReset(undefined, NOW)).toBeUndefined();
  });
});

describe("quota readers", () => {
  it("reads the newest Codex rollout file and applies the expired rule", () => {
    const codexHome = tempDir("codedeck-codex-");
    const oldDir = path.join(codexHome, "sessions", "2026", "12", "19");
    const newDir = path.join(codexHome, "sessions", "2026", "12", "20");
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    const older = path.join(oldDir, "rollout-old.jsonl");
    fs.writeFileSync(older, `${codexLine(JSON.stringify({
      primary: { used_percent: 91, window_minutes: 300, resets_at: 1797753900 },
      secondary: { used_percent: 80, window_minutes: 10080, resets_at: 1798321800 },
    }))}\n`);
    const newer = path.join(newDir, "rollout-new.jsonl");
    fs.writeFileSync(newer, fs.readFileSync(path.join(fixtures, "codex-rollout.jsonl"), "utf8"));
    fs.utimesSync(older, new Date(BEFORE_RESETS), new Date(BEFORE_RESETS));
    fs.utimesSync(newer, new Date(BEFORE_RESETS + 60_000), new Date(BEFORE_RESETS + 60_000));

    expect(readCodexQuota({ codexHome, now: BEFORE_RESETS })).toEqual({
      harness: "codex",
      windows: {
        fiveHour: { usedPercent: 67, resetsAt: 1797753984 },
        weekly: { usedPercent: 26, resetsAt: 1798321909 },
      },
      capturedAt: "2026-12-20T04:40:18.091Z",
    });
    expect(readCodexQuota({ codexHome, now: AFTER_RESETS })?.windows).toEqual({
      fiveHour: { usedPercent: 0, resetsAt: 1797753984 },
      weekly: { usedPercent: 0, resetsAt: 1798321909 },
    });
  });

  it("skips a newest rollout with no rate_limits line", () => {
    const codexHome = tempDir("codedeck-codex-");
    const dir = path.join(codexHome, "sessions", "2026", "12", "20");
    fs.mkdirSync(dir, { recursive: true });
    const withQuota = path.join(dir, "rollout-a.jsonl");
    fs.writeFileSync(withQuota, fs.readFileSync(path.join(fixtures, "codex-rollout.jsonl"), "utf8"));
    const empty = path.join(dir, "rollout-b.jsonl");
    fs.writeFileSync(empty, `${JSON.stringify({ timestamp: "2026-12-20T04:41:00.000Z", type: "event_msg", payload: { type: "other" } })}\n`);
    fs.utimesSync(withQuota, new Date(BEFORE_RESETS), new Date(BEFORE_RESETS));
    fs.utimesSync(empty, new Date(BEFORE_RESETS + 60_000), new Date(BEFORE_RESETS + 60_000));

    expect(readCodexQuota({ codexHome, now: BEFORE_RESETS })?.windows.fiveHour?.usedPercent).toBe(67);
  });

  it("returns undefined when there is no Codex session tree", () => {
    expect(readCodexQuota({ codexHome: path.join(tempDir("codedeck-codex-"), "missing") })).toBeUndefined();
  });

  // Root reads everything, and Windows has no mode bits to take reading away.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("skips an unreadable rollout and falls back to an older one", () => {
    const codexHome = tempDir("codedeck-codex-");
    const dir = path.join(codexHome, "sessions", "2026", "12", "20");
    fs.mkdirSync(dir, { recursive: true });
    const readable = path.join(dir, "rollout-a.jsonl");
    fs.writeFileSync(readable, fs.readFileSync(path.join(fixtures, "codex-rollout.jsonl"), "utf8"));
    const unreadable = path.join(dir, "rollout-b.jsonl");
    fs.writeFileSync(unreadable, `${codexLine(JSON.stringify({
      primary: { used_percent: 91, window_minutes: 300, resets_at: 1797753900 },
      secondary: { used_percent: 80, window_minutes: 10080, resets_at: 1798321800 },
    }))}\n`);
    fs.utimesSync(readable, new Date(BEFORE_RESETS), new Date(BEFORE_RESETS));
    fs.utimesSync(unreadable, new Date(BEFORE_RESETS + 60_000), new Date(BEFORE_RESETS + 60_000));
    fs.chmodSync(unreadable, 0o000);
    try {
      expect(readCodexQuota({ codexHome, now: BEFORE_RESETS })?.windows.fiveHour?.usedPercent).toBe(67);
    } finally {
      fs.chmodSync(unreadable, 0o600);
    }
  });

  it("reads the Claude snapshot and handles missing or invalid files", () => {
    const codedeckDir = tempDir("codedeck-dir-");
    fs.mkdirSync(path.join(codedeckDir, "quota"), { recursive: true });
    fs.writeFileSync(
      path.join(codedeckDir, "quota", "claude.json"),
      fs.readFileSync(path.join(fixtures, "claude-snapshot.json"), "utf8"),
    );
    expect(readClaudeQuota({ codedeckDir, now: BEFORE_RESETS })).toEqual({
      harness: "claude",
      windows: {
        fiveHour: { usedPercent: 67, resetsAt: 1797753984 },
        weekly: { usedPercent: 26, resetsAt: 1798321909 },
      },
      capturedAt: "2026-12-20T04:40:18.091Z",
    });
    expect(readClaudeQuota({ codedeckDir, now: AFTER_RESETS })?.windows.fiveHour?.usedPercent).toBe(0);

    const broken = tempDir("codedeck-dir-");
    fs.mkdirSync(path.join(broken, "quota"), { recursive: true });
    fs.writeFileSync(path.join(broken, "quota", "claude.json"), "{not json");
    expect(readClaudeQuota({ codedeckDir: broken })).toBeUndefined();
    expect(readClaudeQuota({ codedeckDir: path.join(broken, "missing") })).toBeUndefined();
  });

  it("combines snapshots and cooldowns in harness order and includes cooldown-only harnesses", () => {
    const now = BEFORE_RESETS;
    const quotas = readHarnessQuotas({
      codexHome: path.join(tempDir("codedeck-codex-"), "missing"),
      codedeckDir: path.join(tempDir("codedeck-dir-"), "missing"),
      cooldowns: [
        { harness: "grok", until: "2026-12-20T06:00:00.000Z", reason: "USAGE_LIMIT", updatedAt: "2026-12-20T04:40:00.000Z" },
        { harness: "codex", until: "2026-12-20T06:00:00.000Z", updatedAt: "2026-12-20T04:40:00.000Z" },
      ],
      now,
    });
    expect(quotas).toEqual([
      { harness: "codex", windows: {}, cooldown: { until: "2026-12-20T06:00:00.000Z" } },
      {
        harness: "grok",
        windows: {},
        cooldown: { until: "2026-12-20T06:00:00.000Z", reason: "USAGE_LIMIT" },
      },
    ]);
  });

  it("attaches a cooldown to the matching snapshot instead of duplicating it", () => {
    const quotas = buildHarnessQuotas({
      claude: {
        harness: "claude",
        windows: { fiveHour: { usedPercent: 30, resetsAt: 1797753984 } },
        capturedAt: "2026-12-20T04:40:18.091Z",
      },
      cooldowns: [
        { harness: "claude", until: "2026-12-20T06:00:00.000Z", reason: "USAGE_LIMIT", updatedAt: "2026-12-20T04:40:00.000Z" },
      ],
      now: BEFORE_RESETS,
    });
    expect(quotas).toEqual([{
      harness: "claude",
      windows: { fiveHour: { usedPercent: 30, resetsAt: 1797753984 } },
      capturedAt: "2026-12-20T04:40:18.091Z",
      cooldown: { until: "2026-12-20T06:00:00.000Z", reason: "USAGE_LIMIT" },
    }]);
  });

  it("shows the last provider to return when several of one harness are limited", () => {
    const at = (provider: string, until: string) =>
      ({ harness: "opencode" as const, provider, until, updatedAt: "2026-12-20T04:40:00.000Z" });
    const early = at("openrouter", "2026-12-20T06:00:00.000Z");
    const late = at("opencode-go", "2026-12-20T09:00:00.000Z");
    for (const cooldowns of [[early, late], [late, early]]) {
      expect(buildHarnessQuotas({ cooldowns, now: BEFORE_RESETS })).toEqual([{
        harness: "opencode",
        windows: {},
        cooldown: { until: late.until, provider: "opencode-go" },
      }]);
    }
  });
});
