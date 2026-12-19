import fs from "node:fs";
import path from "node:path";
import type { AgentId } from "./session.js";
import { REASONING_EFFORTS } from "./driver.js";
import type { AgentDriver, AgentInstallation, DriverRegistry, ReasoningEffort } from "./driver.js";
import { getPaths } from "../config/paths.js";

export interface ModelCost {
  input: number;  // USD per 1M tokens
  output: number; // USD per 1M tokens
}

export interface ModelInfo {
  id: string;               // Canonical CLI selector / id (e.g. "gpt-5.6-luna", "openrouter/anthropic/claude-3.7-sonnet")
  name: string;             // Human readable display name
  provider: string;         // Provider slug (e.g. "openai", "anthropic", "openrouter")
  description?: string;     // Human readable description
  aliases?: string[];       // Ergonomic aliases accepted by CLI (e.g. ["sonnet", "claude-sonnet-5"])
  contextWindow?: number;   // Context window tokens
  maxOutputTokens?: number; // Max output completion tokens
  reasoningEfforts?: (ReasoningEffort | string)[]; // Supported reasoning effort levels
  supportsThinking?: boolean;
  isDefault?: boolean;
  cost?: ModelCost;
  raw?: unknown;            // Optional unparsed payload for debugging
}

export interface ProviderModels {
  provider: string;         // e.g. "openai", "anthropic", "openrouter", "amazon-bedrock"
  displayName?: string;     // e.g. "OpenAI", "Anthropic", "OpenRouter"
  models: ModelInfo[];
}

export interface HarnessModels {
  agent: AgentId;
  available: boolean;       // false if harness binary is not installed
  error?: string;           // discovery error or timeout message
  providers: ProviderModels[];
  cachedAt?: string;        // ISO timestamp
}

export interface ListModelsOptions {
  refresh?: boolean;
  signal?: AbortSignal;     // Enables cancellation on CLI Ctrl+C or IPC timeout
  // A detection the caller already ran. Each detect() spawns the harness for
  // its version, so listModels reuses this one instead of probing again.
  install?: AgentInstallation;
}

export const CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

export function loadDiskModelsCache(): HarnessModels[] | null {
  try {
    const p = getPaths();
    if (!fs.existsSync(p.modelsCache)) return null;
    const raw = fs.readFileSync(p.modelsCache, "utf-8");
    const data = JSON.parse(raw) as HarnessModels[];
    if (!Array.isArray(data)) return null;
    return data;
  } catch {
    return null;
  }
}

export function saveDiskModelsCache(models: HarnessModels[]): boolean {
  let temporary: string | undefined;
  try {
    const p = getPaths();
    fs.mkdirSync(p.cacheDir, { recursive: true });
    const tmp = `${p.modelsCache}.${process.pid}.${Date.now()}.tmp`;
    temporary = tmp;
    fs.writeFileSync(tmp, JSON.stringify(models, null, 2), "utf-8");
    fs.renameSync(tmp, p.modelsCache);
    return true;
  } catch {
    if (temporary !== undefined) {
      try {
        fs.unlinkSync(temporary);
      } catch {}
    }
    return false;
  }
}

export async function discoverHarnessModels(
  driver: AgentDriver,
  options?: ListModelsOptions,
): Promise<HarnessModels> {
  let install: AgentInstallation;
  try {
    install = await driver.detect();
  } catch (e) {
    return {
      agent: driver.id,
      available: false,
      error: e instanceof Error ? e.message : String(e),
      providers: [],
      cachedAt: new Date().toISOString(),
    };
  }

  if (!install.installed) {
    return {
      agent: driver.id,
      available: false,
      error: install.error || "binary not found",
      providers: [],
      cachedAt: new Date().toISOString(),
    };
  }

  if (!driver.listModels) {
    return {
      agent: driver.id,
      available: true,
      providers: [],
      cachedAt: new Date().toISOString(),
    };
  }

  try {
    const providers = await driver.listModels({ ...options, install });
    return {
      agent: driver.id,
      available: true,
      providers,
      cachedAt: new Date().toISOString(),
    };
  } catch (e) {
    return {
      agent: driver.id,
      available: true,
      error: e instanceof Error ? e.message : String(e),
      providers: [],
      cachedAt: new Date().toISOString(),
    };
  }
}

export async function discoverAllModels(
  registry: DriverRegistry,
  options?: { agent?: AgentId; agents?: readonly AgentId[]; refresh?: boolean; signal?: AbortSignal },
): Promise<HarnessModels[]> {
  const drivers = options?.agents
    ? options.agents.map((agent) => registry.get(agent))
    : options?.agent
      ? [registry.get(options.agent)]
      : registry.list();
  const results = await Promise.all(
    drivers.map((d) => discoverHarnessModels(d, { refresh: options?.refresh, signal: options?.signal })),
  );
  return results;
}

export async function getCachedOrDiscoverModels(
  registry: DriverRegistry,
  options?: { agent?: AgentId; refresh?: boolean },
): Promise<HarnessModels[]> {
  const disk = loadDiskModelsCache();
  const now = Date.now();

  if (!options?.refresh && disk && Array.isArray(disk)) {
    const isFresh = (item: HarnessModels) =>
      Boolean(item.cachedAt && now - new Date(item.cachedAt).getTime() < CACHE_TTL_MS);

    if (options?.agent) {
      const match = disk.find((d) => d.agent === options.agent);
      if (match && isFresh(match)) {
        return [match];
      }
    } else {
      const allKnownAgents: AgentId[] = registry.list().map((d) => d.id);
      const hasAllFresh = allKnownAgents.every((id) => {
        const found = disk.find((d) => d.agent === id);
        return found && isFresh(found);
      });
      if (hasAllFresh) {
        return disk;
      }
    }
  }

  // Need discovery
  const freshResults = await discoverAllModels(registry, options);

  // Merge with existing disk cache if partial query
  let merged = freshResults;
  if (disk && options?.agent) {
    merged = disk.filter((d) => d.agent !== options.agent).concat(freshResults);
  }

  saveDiskModelsCache(merged);
  return options?.agent ? freshResults : merged;
}

export interface BatchDiscoveryRequest {
  agents: readonly AgentId[];
  refresh: boolean;
  signal: AbortSignal;
  timeoutMs: number;
}

export type BatchDiscovery = (
  registry: DriverRegistry,
  request: BatchDiscoveryRequest,
) => Promise<HarnessModels[]>;

export interface BatchModelsOptions {
  agents?: readonly AgentId[];
  refresh?: boolean;
  allowNetwork?: boolean;
  now?: () => number;
  timeoutMs?: number;
  discover?: BatchDiscovery;
  saveCache?: (models: HarnessModels[]) => void | boolean;
  onDiscoveryStart?: () => void;
}

export interface BatchModelsResult {
  models: HarnessModels[];
  status: "fresh" | "offline" | "unavailable";
  source: "cache" | "network" | "stale-cache" | "none";
  ageMs: number | null;
  discoveryError?: string;
  // Harnesses whose discovery failed while others succeeded. Their entry in
  // `models`, when there is one, comes from the cache and may be out of date.
  stale?: AgentId[];
  cacheWriteFailed: boolean;
}

interface CacheAge {
  ageMs: number;
  fresh: boolean;
}

function cacheAge(cachedAt: string | undefined, now: number): CacheAge {
  const parsed = cachedAt === undefined ? Number.NaN : new Date(cachedAt).getTime();
  const age = now - parsed;
  if (!Number.isFinite(age) || age < 0) return { ageMs: CACHE_TTL_MS, fresh: false };
  return { ageMs: age, fresh: age < CACHE_TTL_MS };
}

function maxAge(entries: Array<{ age: CacheAge }>): number | null {
  if (entries.length === 0) return null;
  return Math.max(...entries.map((entry) => entry.age.ageMs));
}

// Per harness. Covers the slowest driver budget: omp spends up to 10 s on
// `models refresh` and 12 s on `models --json`. Discovery returns as soon as
// every harness answers.
export const CATALOG_DISCOVERY_TIMEOUT_MS = 25_000;

async function discoverWithTimeout(
  registry: DriverRegistry,
  request: BatchDiscoveryRequest,
  discover: BatchDiscovery,
): Promise<HarnessModels[]> {
  const discovery = Promise.resolve().then(() => discover(registry, request));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`model catalog discovery timed out after ${request.timeoutMs} ms`));
    }, request.timeoutMs);
  });

  try {
    return await Promise.race([discovery, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Batch-only catalog access. It never writes the cache unless discovery was
 * explicitly allowed, and then only the harnesses that answered are written.
 */
export async function getBatchModels(
  registry: DriverRegistry,
  options: BatchModelsOptions = {},
): Promise<BatchModelsResult> {
  const requested = [...new Set(options.agents ?? registry.list().map((driver) => driver.id))];
  const refresh = options.refresh === true;
  const allowNetwork = options.allowNetwork === true;
  const now = options.now ?? Date.now;
  const disk = loadDiskModelsCache();
  const currentTime = now();
  const cached = requested.flatMap((agent) => {
    const model = disk?.find((candidate) => candidate.agent === agent);
    return model === undefined ? [] : [{ model, age: cacheAge(model.cachedAt, currentTime) }];
  });
  const completeCache = cached.length === requested.length;
  const allFresh = completeCache && cached.every((entry) => entry.age.fresh);

  if (!refresh && allFresh) {
    return {
      models: cached.map((entry) => entry.model),
      status: "fresh",
      source: "cache",
      ageMs: maxAge(cached),
      cacheWriteFailed: false,
    };
  }

  if (!allowNetwork) {
    return completeCache
      ? {
          models: cached.map((entry) => entry.model),
          status: "offline",
          source: "stale-cache",
          ageMs: maxAge(cached),
          cacheWriteFailed: false,
        }
      : {
          models: cached.map((entry) => entry.model),
          status: "unavailable",
          source: "none",
          ageMs: null,
          cacheWriteFailed: false,
        };
  }

  const timeoutMs = options.timeoutMs ?? CATALOG_DISCOVERY_TIMEOUT_MS;
  const discover = options.discover ?? ((selected: DriverRegistry, request: BatchDiscoveryRequest) =>
    discoverAllModels(selected, {
      agents: request.agents,
      refresh: request.refresh,
      signal: request.signal,
    }));
  options.onDiscoveryStart?.();

  // One discovery and one timeout per harness, so a harness that fails or
  // hangs costs only its own entry and the others still reach the cache.
  const outcomes = await Promise.all(
    requested.map(async (agent): Promise<{ agent: AgentId; model?: HarnessModels; error?: string }> => {
      const controller = new AbortController();
      try {
        const found = await discoverWithTimeout(
          registry,
          { agents: [agent], refresh: true, signal: controller.signal, timeoutMs },
          discover,
        );
        const model = found.find((candidate) => candidate.agent === agent);
        if (model === undefined) return { agent, error: "model discovery returned an incomplete catalog" };
        if (model.available && model.error) return { agent, error: model.error };
        return { agent, model };
      } catch (error) {
        return { agent, error: error instanceof Error ? error.message : String(error) };
      } finally {
        controller.abort();
      }
    }),
  );

  const discovered = outcomes.flatMap((outcome) => (outcome.model === undefined ? [] : [outcome.model]));
  const failed = outcomes.filter((outcome) => outcome.model === undefined);
  const discoveryError = failed.length === 0
    ? undefined
    : failed.length === requested.length && new Set(failed.map((outcome) => outcome.error)).size === 1
      ? failed[0]!.error
      : failed.map((outcome) => `${outcome.agent}: ${outcome.error}`).join("; ");

  let cacheWriteFailed = false;
  if (discovered.length > 0) {
    const refreshed = new Set(discovered.map((model) => model.agent));
    const merged = (disk ?? []).filter((model) => !refreshed.has(model.agent)).concat(discovered);
    try {
      cacheWriteFailed = (options.saveCache ?? saveDiskModelsCache)(merged) === false;
    } catch {
      cacheWriteFailed = true;
    }
  }

  if (failed.length === 0) {
    return { models: discovered, status: "fresh", source: "network", ageMs: 0, cacheWriteFailed };
  }

  // A harness whose discovery failed keeps its cached entry. After an explicit
  // refresh an entry still inside the TTL is dropped rather than passed off as
  // the answer to that refresh.
  const fallback = cached.filter(
    (entry) => failed.some((outcome) => outcome.agent === entry.model.agent) && (!refresh || !entry.age.fresh),
  );

  if (discovered.length > 0) {
    const byAgent = new Map<AgentId, HarnessModels>(
      [...discovered, ...fallback.map((entry) => entry.model)].map((model) => [model.agent, model]),
    );
    return {
      models: requested.flatMap((agent) => byAgent.get(agent) ?? []),
      status: "fresh",
      source: "network",
      ageMs: 0,
      stale: failed.map((outcome) => outcome.agent),
      discoveryError,
      cacheWriteFailed,
    };
  }

  const complete = fallback.length === requested.length;
  return {
    models: fallback.map((entry) => entry.model),
    status: complete ? "offline" : "unavailable",
    source: complete ? "stale-cache" : "none",
    ageMs: complete ? maxAge(fallback) : null,
    discoveryError,
    cacheWriteFailed: false,
  };
}

export function levenshtein(a: string, b: string): number {
  const al = a.length;
  const bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;

  const matrix: number[][] = [];
  for (let i = 0; i <= al; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= bl; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      );
    }
  }

  return matrix[al][bl];
}

/**
 * A harness groups its models by provider, and every caller that wants to look
 * one up has to walk both levels first. `open`, `run` and `setup` each did that
 * walk themselves.
 */
export function flattenModels(harness: HarnessModels): ModelInfo[] {
  return harness.providers.flatMap((provider) => provider.models);
}

/**
 * A model id that ends in an effort level: antigravity lists one row per level
 * (`gemini-4-neon-medium`) for a base id it accepts with `--effort`. The
 * catalog parser, the resolver and the antigravity args builder all split on
 * this one pattern so they cannot disagree.
 */
export const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/;

/**
 * Fit a requested level to the levels a model lists: the highest listed level
 * at or below the request, or the lowest listed level when none is lower.
 * `levels` must be non-empty.
 */
export function clampEffort(
  levels: readonly (ReasoningEffort | string)[],
  requested: ReasoningEffort,
): ReasoningEffort {
  const rank = (level: string) => (REASONING_EFFORTS as readonly string[]).indexOf(level);
  const known = levels.filter((level) => rank(level) >= 0).sort((a, b) => rank(a) - rank(b)) as ReasoningEffort[];
  if (known.length === 0) return requested;
  const atOrBelow = known.filter((level) => rank(level) <= rank(requested));
  return atOrBelow.length > 0 ? atOrBelow[atOrBelow.length - 1] : known[0];
}

/** The catalog entry a harness lists for `model`, matched by id or alias. */
export function findCatalogModel(
  catalog: readonly HarnessModels[] | null | undefined,
  harness: AgentId,
  model: string,
): ModelInfo | undefined {
  const entry = catalog?.find((item) => item.agent === harness);
  if (!entry) return undefined;
  return flattenModels(entry).find((candidate) => candidate.id === model || candidate.aliases?.includes(model));
}

export interface ModelEffortResolution {
  /** The base id when `model` was an effort alias, otherwise `model` as given. */
  model: string;
  /** Undefined: the harness gets no effort. */
  effort?: ReasoningEffort;
  /** One line for stderr when the effort was changed or dropped. */
  warning?: string;
}

/**
 * Fit a (model, effort) pair to what the catalog says the model takes, before a
 * session exists, so the session row stores the level that is applied.
 * `reasoningEfforts: []` means the model takes no effort; an absent field means
 * the catalog does not say, and the effort passes as given.
 */
export function resolveModelEffort(
  entry: ModelInfo | undefined,
  model: string,
  effort: ReasoningEffort | undefined,
): ModelEffortResolution {
  const pass = (m: string, e: ReasoningEffort | undefined): ModelEffortResolution =>
    e === undefined ? { model: m } : { model: m, effort: e };
  if (!entry) return pass(model, effort);

  let resolvedModel = model;
  let resolvedEffort = effort;
  const suffix = model.match(EFFORT_SUFFIX);
  if (suffix && model !== entry.id && entry.aliases?.includes(model) && model.slice(0, suffix.index) === entry.id) {
    resolvedModel = entry.id;
    resolvedEffort ??= suffix[1] as ReasoningEffort;
  }

  const levels = entry.reasoningEfforts;
  if (levels === undefined || resolvedEffort === undefined) return pass(resolvedModel, resolvedEffort);
  if (levels.length === 0) {
    return {
      model: resolvedModel,
      ...(effort === undefined
        ? {}
        : { warning: `Warning: model "${resolvedModel}" takes no effort; ignoring effort "${effort}".` }),
    };
  }
  const applied = clampEffort(levels, resolvedEffort);
  if (applied === resolvedEffort) return pass(resolvedModel, applied);
  return {
    model: resolvedModel,
    effort: applied,
    warning: `Warning: model "${resolvedModel}" has no "${resolvedEffort}" effort (levels: ${levels.join(", ")}); using "${applied}".`,
  };
}

/** Every string a user could reasonably type to mean one of these models. */
export function modelNames(harness: HarnessModels): string[] {
  return flattenModels(harness).flatMap((model) => [model.id, ...(model.aliases ?? [])]);
}

export function findClosestModel(query: string, candidates: string[]): string | undefined {
  if (!query || candidates.length === 0) return undefined;
  const q = query.toLowerCase();

  // 1. Exact match
  for (const candidate of candidates) {
    if (candidate.toLowerCase() === q) return candidate;
  }

  // 2. Substring match - pick candidate with smallest length difference
  let bestSubMatch: string | undefined;
  let minSubDelta = Infinity;

  for (const candidate of candidates) {
    const c = candidate.toLowerCase();
    if (c.includes(q) || q.includes(c)) {
      const delta = Math.abs(c.length - q.length);
      if (delta < minSubDelta) {
        minSubDelta = delta;
        bestSubMatch = candidate;
      }
    }
  }

  // 3. Fuzzy Levenshtein match
  let bestFuzzyMatch: string | undefined;
  let minDistance = Infinity;

  for (const candidate of candidates) {
    const c = candidate.toLowerCase();
    const dist = levenshtein(q, c);
    const maxThreshold = Math.max(3, Math.floor(candidate.length / 2));
    if (dist < minDistance && dist <= maxThreshold) {
      minDistance = dist;
      bestFuzzyMatch = candidate;
    }
  }

  // A substring hit is not automatically the better answer. "claude-opus-4-9"
  // contains "opus", so returning on the substring pass suggested the alias and
  // never even looked at "claude-opus-4-8", one character away. Both passes are
  // kept because each catches what the other misses: the substring pass reaches
  // matches the distance threshold rejects as too long, such as "Sonnet" for
  // "claude-sonnet-5".
  if (bestSubMatch === undefined) return bestFuzzyMatch;
  if (bestFuzzyMatch === undefined) return bestSubMatch;
  return minDistance < levenshtein(q, bestSubMatch.toLowerCase()) ? bestFuzzyMatch : bestSubMatch;
}
