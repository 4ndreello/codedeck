import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getCodedeckDir } from "../config/paths.js";
import { AGENT_IDS, type AgentId } from "./session.js";
import type { HarnessCooldown } from "../store/cooldowns.js";

/** A quota window as reported by a harness, with a Unix-seconds reset time. */
export interface QuotaWindow {
  usedPercent: number;
  resetsAt: number;
}

export interface QuotaWindows {
  fiveHour?: QuotaWindow;
  weekly?: QuotaWindow;
}

export interface QuotaCooldown {
  /** ISO timestamp when the cooldown ends. */
  until: string;
  reason?: string;
  /** Set when only this provider of the harness is limited. */
  provider?: string;
}

export interface HarnessQuota {
  harness: AgentId;
  windows: QuotaWindows;
  capturedAt?: string;
  cooldown?: QuotaCooldown;
}

export interface ReadCodexQuotaOptions {
  codexHome?: string;
  now?: number;
}

export interface ReadClaudeQuotaOptions {
  codedeckDir?: string;
  now?: number;
}

export interface ReadQuotaOptions extends ReadCodexQuotaOptions, ReadClaudeQuotaOptions {
  cooldowns?: readonly HarnessCooldown[];
}

const CODEX_CANDIDATE_LIMIT = 12;
const CODEX_DAY_LIMIT = 14;
const CODEX_FILES_TO_SCAN = 5;
const CODEX_TAIL_START_BYTES = 64 * 1024;
const CODEX_TAIL_MAX_BYTES = 4 * 1024 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function parseWindow(raw: unknown, usedKey: string): QuotaWindow | undefined {
  if (!isObject(raw)) return undefined;
  const used = finiteNumber(raw[usedKey]);
  const resetsAt = finiteNumber(raw.resets_at);
  if (used === undefined || resetsAt === undefined) return undefined;
  return { usedPercent: clampPercent(used), resetsAt };
}

/**
 * Pure Codex rate_limits parser. The primary window is the 5-hour one and
 * secondary the weekly one, with window_minutes used to place them when it is
 * present and recognised.
 */
export function parseCodexRateLimits(value: unknown): QuotaWindows | undefined {
  if (!isObject(value)) return undefined;
  const windows: QuotaWindows = {};
  const assign = (raw: unknown, fallback: "fiveHour" | "weekly"): void => {
    const parsed = parseWindow(raw, "used_percent");
    if (!parsed) return;
    const minutes = isObject(raw) ? finiteNumber(raw.window_minutes) : undefined;
    const key = minutes === 300 ? "fiveHour" : minutes === 10080 ? "weekly" : fallback;
    if (!windows[key]) windows[key] = parsed;
  };
  assign(value.primary, "fiveHour");
  assign(value.secondary, "weekly");
  return windows.fiveHour || windows.weekly ? windows : undefined;
}

export interface ParsedCodexLine {
  windows: QuotaWindows;
  capturedAt?: string;
}

/** Parses one Codex rollout line and extracts its rate_limits when present. */
export function parseCodexLine(line: string): ParsedCodexLine | undefined {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('"rate_limits"')) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!isObject(parsed)) return undefined;
  const payload = isObject(parsed.payload) ? parsed.payload : undefined;
  const rateLimits = isObject(parsed.rate_limits)
    ? parsed.rate_limits
    : payload && isObject(payload.rate_limits)
      ? payload.rate_limits
      : undefined;
  if (!rateLimits) return undefined;
  const windows = parseCodexRateLimits(rateLimits);
  if (!windows) return undefined;
  const timestamp = typeof parsed.timestamp === "string" && parsed.timestamp.trim()
    ? parsed.timestamp
    : undefined;
  return {
    windows,
    ...(timestamp ? { capturedAt: timestamp } : {}),
  };
}

export interface ParsedClaudeSnapshot {
  windows: QuotaWindows;
  capturedAt?: string;
}

function claudeWindow(raw: unknown): QuotaWindow | undefined {
  if (!isObject(raw)) return undefined;
  const used = finiteNumber(raw.used_percentage) ?? finiteNumber(raw.used_percent);
  const resetsAt = finiteNumber(raw.resets_at);
  if (used === undefined || resetsAt === undefined) return undefined;
  return { usedPercent: clampPercent(used), resetsAt };
}

/**
 * Pure Claude quota snapshot parser: accepts the shape plugin/statusline.sh
 * writes and ignores every unrecognised field.
 */
export function parseClaudeSnapshot(value: unknown): ParsedClaudeSnapshot | undefined {
  if (!isObject(value)) return undefined;
  const rateLimits = isObject(value.rate_limits) ? value.rate_limits : undefined;
  if (!rateLimits) return undefined;
  const windows: QuotaWindows = {};
  const fiveHour = claudeWindow(rateLimits.five_hour);
  const weekly = claudeWindow(rateLimits.seven_day);
  if (fiveHour) windows.fiveHour = fiveHour;
  if (weekly) windows.weekly = weekly;
  if (!windows.fiveHour && !windows.weekly) return undefined;
  const capturedAt = typeof value.capturedAt === "string" && value.capturedAt.trim()
    ? value.capturedAt
    : undefined;
  return {
    windows,
    ...(capturedAt ? { capturedAt } : {}),
  };
}

/**
 * A window whose reset time has passed belongs to the rolled-over period, so
 * its old percentage is stale: treat it as 100% left until a new reading arrives.
 */
export function applyExpiredResets(quota: HarnessQuota, nowMs: number): HarnessQuota {
  const expire = (window: QuotaWindow | undefined): QuotaWindow | undefined => {
    if (!window) return undefined;
    return window.resetsAt * 1000 <= nowMs ? { ...window, usedPercent: 0 } : window;
  };
  const fiveHour = expire(quota.windows.fiveHour);
  const weekly = expire(quota.windows.weekly);
  const windows: QuotaWindows = {};
  if (fiveHour) windows.fiveHour = fiveHour;
  if (weekly) windows.weekly = weekly;
  return { ...quota, windows };
}

/**
 * When a usage limit ends, as an ISO instant, read from the windows: the
 * latest reset still ahead among the windows with nothing left. Undefined
 * when no window is spent, so a limit is never dated by a healthy window.
 */
export function spentWindowReset(quota: HarnessQuota | undefined, nowMs: number): string | undefined {
  const resets = [quota?.windows.fiveHour, quota?.windows.weekly]
    .filter((window): window is QuotaWindow => window !== undefined && window.usedPercent >= 100)
    .map((window) => window.resetsAt * 1000)
    .filter((resetMs) => resetMs > nowMs && resetMs < 8.64e15);
  return resets.length > 0 ? new Date(Math.max(...resets)).toISOString() : undefined;
}

interface CodexFileCandidate {
  path: string;
  mtimeMs: number;
  size: number;
}

function numericDirectories(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => Number(b) - Number(a));
  } catch {
    return [];
  }
}

function newestCodexFiles(codexHome: string): CodexFileCandidate[] {
  const root = path.join(codexHome, "sessions");
  const candidates: CodexFileCandidate[] = [];
  let daysVisited = 0;

  outer: for (const year of numericDirectories(root)) {
    for (const month of numericDirectories(path.join(root, year))) {
      for (const day of numericDirectories(path.join(root, year, month))) {
        daysVisited += 1;
        const dayDir = path.join(root, year, month, day);
        let names: string[];
        try {
          names = fs.readdirSync(dayDir).filter((name) => name.endsWith(".jsonl"));
        } catch {
          names = [];
        }
        for (const name of names) {
          const filePath = path.join(dayDir, name);
          try {
            const stat = fs.statSync(filePath);
            if (!stat.isFile()) continue;
            candidates.push({ path: filePath, mtimeMs: stat.mtimeMs, size: stat.size });
          } catch {
            // A file can disappear while the directory is being read.
          }
        }
        if (candidates.length >= CODEX_CANDIDATE_LIMIT || daysVisited >= CODEX_DAY_LIMIT) break outer;
      }
      if (candidates.length >= CODEX_CANDIDATE_LIMIT || daysVisited >= CODEX_DAY_LIMIT) break outer;
    }
    if (candidates.length >= CODEX_CANDIDATE_LIMIT || daysVisited >= CODEX_DAY_LIMIT) break outer;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path));
  return candidates.slice(0, CODEX_CANDIDATE_LIMIT);
}

function readLastRateLimitInFile(filePath: string): ParsedCodexLine | undefined {
  const fd = fs.openSync(filePath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= 0) return undefined;
    let bytes = Math.min(size, CODEX_TAIL_START_BYTES);
    while (true) {
      const start = size - bytes;
      const buffer = Buffer.allocUnsafe(bytes);
      const read = fs.readSync(fd, buffer, 0, bytes, start);
      const text = buffer.subarray(0, read).toString("utf8");
      const lines = text.split(/\r?\n/);
      if (start > 0) lines.shift();
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]!;
        if (!line.includes('"rate_limits"')) continue;
        const parsed = parseCodexLine(line);
        if (parsed) return parsed;
      }
      if (start === 0 || bytes >= CODEX_TAIL_MAX_BYTES) return undefined;
      bytes = Math.min(size, bytes * 2, CODEX_TAIL_MAX_BYTES);
    }
  } finally {
    fs.closeSync(fd);
  }
}

let codexCache: { key: string; parsed?: ParsedCodexLine } | undefined;

/** Reads the newest Codex rollout's last rate_limits line, best effort. */
export function readCodexQuota(options: ReadCodexQuotaOptions = {}): HarnessQuota | undefined {
  try {
    const codexHome = options.codexHome
      ?? (process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex"));
    const candidates = newestCodexFiles(codexHome);
    if (candidates.length === 0) return undefined;
    const scan = candidates.slice(0, CODEX_FILES_TO_SCAN);
    const key = scan.map((file) => `${file.path}:${file.mtimeMs}:${file.size}`).join("|");
    let parsed: ParsedCodexLine | undefined;
    if (codexCache?.key === key) {
      parsed = codexCache.parsed;
    } else {
      for (const file of scan) {
        let found: ParsedCodexLine | undefined;
        try {
          found = readLastRateLimitInFile(file.path);
        } catch {
          // A rollout can disappear or become unreadable after the listing: try the next one.
          continue;
        }
        if (found) {
          parsed = {
            windows: found.windows,
            capturedAt: found.capturedAt ?? new Date(file.mtimeMs).toISOString(),
          };
          break;
        }
      }
      codexCache = { key, ...(parsed ? { parsed } : {}) };
    }
    if (!parsed) return undefined;
    const quota: HarnessQuota = {
      harness: "codex",
      windows: parsed.windows,
      ...(parsed.capturedAt ? { capturedAt: parsed.capturedAt } : {}),
    };
    return applyExpiredResets(quota, options.now ?? Date.now());
  } catch {
    return undefined;
  }
}

/** Reads the Claude snapshot written by plugin/statusline.sh, best effort. */
export function readClaudeQuota(options: ReadClaudeQuotaOptions = {}): HarnessQuota | undefined {
  try {
    const base = options.codedeckDir ?? getCodedeckDir();
    const raw = fs.readFileSync(path.join(base, "quota", "claude.json"), "utf8");
    const parsed = parseClaudeSnapshot(JSON.parse(raw));
    if (!parsed) return undefined;
    const quota: HarnessQuota = {
      harness: "claude",
      windows: parsed.windows,
      ...(parsed.capturedAt ? { capturedAt: parsed.capturedAt } : {}),
    };
    return applyExpiredResets(quota, options.now ?? Date.now());
  } catch {
    return undefined;
  }
}

export interface BuildHarnessQuotasOptions {
  codex?: HarnessQuota;
  claude?: HarnessQuota;
  cooldowns?: readonly HarnessCooldown[];
  now?: number;
}

/** Merges snapshots and active cooldowns into the sidebar list, in harness order. */
export function buildHarnessQuotas(options: BuildHarnessQuotasOptions = {}): HarnessQuota[] {
  const nowMs = options.now ?? Date.now();
  const byHarness = new Map<AgentId, HarnessQuota>();
  for (const quota of [options.codex, options.claude]) {
    if (quota) byHarness.set(quota.harness, quota);
  }
  for (const cooldown of options.cooldowns ?? []) {
    const entry: QuotaCooldown = {
      until: cooldown.until,
      ...(cooldown.reason !== undefined ? { reason: cooldown.reason } : {}),
      ...(cooldown.provider !== undefined ? { provider: cooldown.provider } : {}),
    };
    const existing = byHarness.get(cooldown.harness);
    // One card per harness: with several providers out, show the last to return.
    if (existing?.cooldown && Date.parse(existing.cooldown.until) >= Date.parse(entry.until)) continue;
    if (existing) byHarness.set(cooldown.harness, { ...existing, cooldown: entry });
    else byHarness.set(cooldown.harness, { harness: cooldown.harness, windows: {}, cooldown: entry });
  }
  return [...byHarness.values()]
    .map((quota) => applyExpiredResets(quota, nowMs))
    .filter((quota) => quota.windows.fiveHour || quota.windows.weekly || quota.cooldown)
    .sort((a, b) => AGENT_IDS.indexOf(a.harness) - AGENT_IDS.indexOf(b.harness));
}

/** Reads every accessible quota source. Never throws. */
export function readHarnessQuotas(options: ReadQuotaOptions = {}): HarnessQuota[] {
  const now = options.now ?? Date.now();
  const codex = readCodexQuota({
    ...(options.codexHome !== undefined ? { codexHome: options.codexHome } : {}),
    now,
  });
  const claude = readClaudeQuota({
    ...(options.codedeckDir !== undefined ? { codedeckDir: options.codedeckDir } : {}),
    now,
  });
  return buildHarnessQuotas({
    ...(codex ? { codex } : {}),
    ...(claude ? { claude } : {}),
    ...(options.cooldowns ? { cooldowns: options.cooldowns } : {}),
    now,
  });
}
