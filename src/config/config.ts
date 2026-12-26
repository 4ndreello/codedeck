import fs from "node:fs";
import path from "node:path";
import { getLegacyConfigFile, getPaths, hasConfigOverride } from "./paths.js";
import { isAgentId, type AgentId } from "../core/session.js";
import { parseEffort, parseSandbox } from "../core/driver.js";
import type { CodexSandbox, ReasoningEffort } from "../core/driver.js";
import type { Role } from "../core/roles.js";
import type { OrchestratorMode } from "./orchestrator-mode.js";
import type { AutocompactConfig } from "../core/autocompact.js";
import type { ProjectAlias } from "../core/usage-query.js";

export type { AutocompactConfig } from "../core/autocompact.js";

export {
  BALANCED_PRESET,
  DISPATCHER_PRESET,
  EXPLORER_PRESET,
  ORCHESTRATOR_PRESETS,
  isOrchestratorMode,
  orchestratorModeLabel,
  resolveOrchestratorMode,
} from "./orchestrator-mode.js";
export type {
  InvestigateMode,
  OrchestratorMode,
  OrchestratorModeLabel,
  OrchestratorTools,
  SelfWorkMode,
} from "./orchestrator-mode.js";

export interface RoleTier {
  harness: AgentId;
  model: string;
  effort?: ReasoningEffort;
}

export interface TiersConfig {
  cooldownMinutes?: number;
}

export interface LimitRetryConfig {
  enabled?: boolean;
  maxWaitHours?: number;
}

export const DEFAULT_COOLDOWN_MINUTES = 60;
export const DEFAULT_LIMIT_RETRY_HOURS = 12;
export const MAX_ROLE_TIERS = 3;

/**
 * Which harness runs a role, and on which model. Both halves are one answer:
 * a model id means nothing without the harness that lists it, and two
 * harnesses can list the same id.
 */
export interface RoleBinding {
  harness: AgentId;
  model: string;
  effort?: ReasoningEffort;
  fallbacks?: RoleTier[];
}

export interface CodedeckConfig {
  defaultAgent?: AgentId;
  worktree?: boolean;
  defaultModel?: string;
  remoteControl?: boolean;
  defaultSandbox?: CodexSandbox;
  autocompact?: AutocompactConfig;
  autoResume?: { enabled?: boolean; maxAgeHours?: number };
  /**
   * Run interactive sessions under a pty CodeDeck owns, which is what lets it
   * type harness commands — today the `/rename` that names a Claude Code
   * session after the first prompt. Defaults to true; unset it to keep the
   * plain spawn.
   */
  pty?: boolean;
  /**
   * Per harness, and the fallback for whatever `agents` does not answer: a run
   * with no role, or one whose role nobody bound. Setup no longer writes it.
   */
  models?: Partial<Record<AgentId, string>>;
  agents?: Partial<Record<Role, RoleBinding>>;
  tiers?: TiersConfig;
  /**
   * What a session does when the account hits its usage limit and no tier is
   * left: wait for the reset and go on by itself (default), or fail. Read
   * through `resolveLimitRetry`.
   */
  limitRetry?: LimitRetryConfig;
  orchestrator?: OrchestratorMode;
  /** Web console settings; `port` is the preferred console port (default 7777). */
  web?: { port?: number };
  /**
   * Groups the usage "by repository" breakdown: a row whose repository, cwd
   * or worktree contains one of an entry's `match` substrings is counted
   * under its `name`. A list, not a name-keyed object, because the order
   * decides overlaps (first hit wins) and setup rewrites the file with object
   * keys sorted. Read through `resolveProjectAliases`.
   */
  projectAliases?: ProjectAlias[];
}

function parseOptionalEffort(value: unknown): ReasoningEffort | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return parseEffort(value);
  } catch {
    return undefined;
  }
}

function tierKey(harness: AgentId, model: string): string {
  return `${harness}\0${model}`;
}

/**
 * A saved binding is only usable whole. A half-written entry (a harness with
 * no model, or the reverse) resolves to nothing rather than to a guess, so the
 * caller falls back the same way it would for a role nobody configured.
 *
 * The file is JSON someone can edit, and the cast in `loadConfig` believes
 * whatever it finds, so the harness is checked against the four CodeDeck
 * drives. Without that, `{"harness":"wat"}` reached the daemon as an agent id
 * and died there instead of falling back here.
 */
export function resolveRoleBinding(
  role: Role | undefined,
  config: CodedeckConfig = {},
): RoleBinding | undefined {
  if (role === undefined) return undefined;
  const binding = config.agents?.[role];
  if (!binding || !isAgentId(binding.harness)) return undefined;
  if (typeof binding.model !== "string" || binding.model.trim() === "") return undefined;
  // A hand-edited effort outside the known levels is dropped rather than
  // killing a good harness:model pairing; callers fall back to the global
  // default exactly as if the role had no effort of its own.
  const effort = parseOptionalEffort(binding.effort);
  return { harness: binding.harness, model: binding.model, ...(effort !== undefined ? { effort } : {}) };
}

function partitionRoleTiers(
  role: Role | undefined,
  config: CodedeckConfig = {},
): { tiers: RoleTier[]; dropped: RoleTier[] } {
  const primary = resolveRoleBinding(role, config);
  if (role === undefined || primary === undefined) return { tiers: [], dropped: [] };
  const rawFallbacks = config.agents?.[role]?.fallbacks;
  if (!Array.isArray(rawFallbacks)) return { tiers: [primary], dropped: [] };

  const tiers: RoleTier[] = [primary];
  const dropped: RoleTier[] = [];
  const seen = new Set<string>([tierKey(primary.harness, primary.model)]);

  for (const entry of rawFallbacks) {
    if (!isJsonObject(entry) || !isAgentId(entry.harness)) continue;
    if (typeof entry.model !== "string" || entry.model.trim() === "") continue;
    const key = tierKey(entry.harness, entry.model);
    if (seen.has(key)) continue;
    seen.add(key);
    const effort = parseOptionalEffort(entry.effort);
    const tier: RoleTier = {
      harness: entry.harness,
      model: entry.model,
      ...(effort !== undefined ? { effort } : {}),
    };
    if (tiers.length >= MAX_ROLE_TIERS) dropped.push(tier);
    else tiers.push(tier);
  }

  return { tiers, dropped };
}

/**
 * Resolve a role's ordered tier list: primary binding followed by valid,
 * deduplicated fallback entries, capped at MAX_ROLE_TIERS. Invalid entries are
 * skipped individually so a hand-edited JSON typo cannot drop valid tiers.
 */
export function resolveRoleTiers(
  role: Role | undefined,
  config: CodedeckConfig = {},
): RoleTier[] {
  return partitionRoleTiers(role, config).tiers;
}

/**
 * Return valid, deduplicated fallback entries ignored because the role
 * already reached MAX_ROLE_TIERS.
 */
export function resolveDroppedRoleTiers(
  role: Role | undefined,
  config: CodedeckConfig = {},
): RoleTier[] {
  return partitionRoleTiers(role, config).dropped;
}

/**
 * Resolve the cooldown duration used when a usage-limit message does not
 * report a reset time. Non-positive or non-finite values fall back to
 * DEFAULT_COOLDOWN_MINUTES.
 */
export function resolveCooldownMinutes(config: CodedeckConfig = {}): number {
  const configured = config.tiers?.cooldownMinutes;
  return typeof configured === "number" && Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_COOLDOWN_MINUTES;
}

/**
 * Resolve how a session waits out a usage limit. Only an explicit `false`
 * turns it off; `maxWaitHours` bounds a wait that makes no progress, and a
 * non-positive or non-finite value falls back to DEFAULT_LIMIT_RETRY_HOURS.
 */
export function resolveLimitRetry(config: CodedeckConfig = {}): { enabled: boolean; maxWaitMs: number } {
  const { enabled, maxWaitHours } = isJsonObject(config.limitRetry) ? config.limitRetry : {};
  const hours = typeof maxWaitHours === "number" && Number.isFinite(maxWaitHours) && maxWaitHours > 0
    ? maxWaitHours
    : DEFAULT_LIMIT_RETRY_HOURS;
  return { enabled: enabled !== false, maxWaitMs: hours * 3_600_000 };
}

/**
 * Resolve the model passed to a driver without making driver defaults part of
 * CodeDeck's config. An undefined result lets the selected driver choose its
 * own default.
 */
export function resolveModel(
  agent: AgentId,
  explicit?: string,
  config: CodedeckConfig = {},
): string | undefined {
  return explicit ?? config.models?.[agent] ?? config.defaultModel;
}

/**
 * Resolve a hand-edited sandbox value without allowing an invalid value to
 * reach a driver. An invalid value is treated as absent, so the driver keeps
 * its own fallback.
 */
export function resolveDefaultSandbox(config: CodedeckConfig = {}): CodexSandbox | undefined {
  try {
    const value = config?.defaultSandbox;
    return typeof value === "string" ? parseSandbox(value) : undefined;
  } catch {
    return undefined;
  }
}

const warnedConfigProblems = new Set<string>();

/** One stderr line per distinct problem per process, like an unreadable config. */
function warnConfigOnce(message: string): void {
  if (warnedConfigProblems.has(message)) return;
  warnedConfigProblems.add(message);
  process.stderr.write(`codedeck: ${message}\n`);
}

function isAliasPattern(value: unknown): value is string {
  // A blank pattern would match every row, so it is a typo, not a rule.
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The usable `projectAliases` entries, in file order. The file is hand-edited
 * JSON, so an entry that is not `{ "name": string, "match": [string, ...] }`
 * is skipped with a warning instead of reaching the usage query; the rest
 * still apply.
 */
export function resolveProjectAliases(
  config: CodedeckConfig = {},
  warn: (message: string) => void = warnConfigOnce,
): ProjectAlias[] {
  const raw: unknown = config.projectAliases;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warn('ignoring projectAliases: expected a list of { "name", "match" } entries');
    return [];
  }
  const aliases: ProjectAlias[] = [];
  raw.forEach((entry: unknown, index) => {
    if (
      isJsonObject(entry)
      && typeof entry.name === "string"
      && entry.name.trim() !== ""
      && Array.isArray(entry.match)
      && entry.match.length > 0
      && entry.match.every(isAliasPattern)
    ) {
      aliases.push({ name: entry.name, match: [...entry.match] });
    } else {
      warn(`ignoring projectAliases[${index}]: expected { "name": string, "match": [non-empty strings] }`);
    }
  });
  return aliases;
}

// Native auto-compaction is intentionally not materialized in the default
// object. Existing config and open-argument contracts compare exact vectors;
// enable it explicitly with `autocompact: { enabled: true }`.
export const DEFAULT_CONFIG: CodedeckConfig = {
  defaultAgent: "claude",
  worktree: false,
  remoteControl: true,
  pty: true,
};

export function defaultConfig(): CodedeckConfig {
  return { ...DEFAULT_CONFIG };
}

export type SetupConfigStatus = "ok" | "missing" | "invalid";
export type SetupConfigSource = "none" | "canonical" | "legacy";

export interface SetupConfigRead {
  status: SetupConfigStatus;
  source: SetupConfigSource;
  path: string;
  config: CodedeckConfig | null;
  raw: string | null;
  message: string | null;
  readError?: Error;
}

export interface SetupConfigStore {
  read(): SetupConfigRead;
  save(config: CodedeckConfig): void | boolean;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeConfig(config: CodedeckConfig): string {
  const sortJson = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortJson);
    if (!isJsonObject(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort((left, right) => left.localeCompare(right))
        .map((key) => [key, sortJson(value[key])]),
    );
  };

  return `${JSON.stringify(sortJson(config), null, 2)}\n`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function configInvalidMessage(file: string): string {
  return `Config file "${file}" contains invalid JSON; no changes were written. Repair or move it and retry.`;
}

interface ReadFileResult {
  kind: "missing" | "ok" | "invalid" | "error";
  raw?: string;
  config?: CodedeckConfig;
  message?: string;
  error?: Error;
}

function assertSecureDirectoryPath(directory: string): void {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  const parts = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);

  for (const part of parts) {
    current = path.join(current, part);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`configuration directory component is a symbolic link: ${current}`);
    if (!stat.isDirectory()) throw new Error(`configuration path component is not a directory: ${current}`);
  }
}

/**
 * `strict` is for setup, which writes back: it refuses symbolic links along
 * the path. Loading only reads, so it follows them (a config kept in a
 * dotfiles repo and linked into place must still apply).
 */
function readConfigFile(file: string, strict = true): ReadFileResult {
  if (strict) {
    try {
      assertSecureDirectoryPath(path.dirname(file));
    } catch (error) {
      return { kind: "error", error: error instanceof Error ? error : new Error(String(error)) };
    }
  }

  let stat: fs.Stats;
  try {
    stat = strict ? fs.lstatSync(file) : fs.statSync(file);
  } catch (error) {
    if (isMissing(error)) return { kind: "missing" };
    return { kind: "error", error: error instanceof Error ? error : new Error(String(error)) };
  }

  if (stat.isSymbolicLink()) {
    return { kind: "error", error: new Error("configuration path is a symbolic link") };
  }
  if (!stat.isFile()) {
    return { kind: "error", error: new Error("configuration path is not a regular file") };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { kind: "error", error: error instanceof Error ? error : new Error(String(error)) };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isJsonObject(parsed)) return { kind: "invalid", raw };
    return { kind: "ok", raw, config: { ...DEFAULT_CONFIG, ...parsed } };
  } catch {
    return { kind: "invalid", raw };
  }
}

function setupConfigResult(
  file: string,
  source: SetupConfigSource,
  result: ReadFileResult,
): SetupConfigRead {
  if (result.kind === "missing") {
    return {
      status: "missing",
      source: "none",
      path: file,
      config: defaultConfig(),
      raw: null,
      message: null,
    };
  }
  if (result.kind === "error") {
    return {
      status: "invalid",
      source,
      path: file,
      config: null,
      raw: result.raw ?? null,
      message: result.error?.message ?? "Unable to read configuration.",
      readError: result.error,
    };
  }
  if (result.config === undefined) {
    return {
      status: "invalid",
      source,
      path: file,
      config: null,
      raw: result.raw ?? null,
      message: configInvalidMessage(file),
    };
  }
  return {
    status: "ok",
    source,
    path: file,
    config: result.config,
    raw: result.raw ?? null,
    message: null,
  };
}

/**
 * Finds the config the way every reader must: the canonical file, else the
 * legacy `~/.codedeck/config.json` when no config override is set.
 */
function readConfigSource(strict: boolean): SetupConfigRead {
  const paths = getPaths();
  const canonical = readConfigFile(paths.configFile, strict);
  if (canonical.kind !== "missing") {
    return setupConfigResult(paths.configFile, "canonical", canonical);
  }

  if (!hasConfigOverride()) {
    const legacyPath = getLegacyConfigFile();
    const legacy = readConfigFile(legacyPath, strict);
    if (legacy.kind !== "missing") return setupConfigResult(legacyPath, "legacy", legacy);
  }

  return {
    status: "missing",
    source: "none",
    path: paths.configFile,
    config: defaultConfig(),
    raw: null,
    message: null,
  };
}

/** Reads setup config without replacing malformed JSON with defaults. */
export function readConfigForSetup(): SetupConfigRead {
  return readConfigSource(true);
}

function ensureSecureDirectory(directory: string): void {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  const parts = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);

  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error(`configuration directory component is a symbolic link: ${current}`);
      if (!stat.isDirectory()) throw new Error(`configuration path component is not a directory: ${current}`);
    } catch (error) {
      if (!isMissing(error)) throw error;
      try {
        fs.mkdirSync(current, { mode: 0o700 });
      } catch (mkdirError) {
        if (!isMissing(mkdirError) && (mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
      }
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error(`configuration directory component is a symbolic link: ${current}`);
      if (!stat.isDirectory()) throw new Error(`configuration path component is not a directory: ${current}`);
    }
  }
}

function existingConfigBytes(file: string): string | undefined {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error("configuration target is a symbolic link");
    if (!stat.isFile()) throw new Error("configuration target is not a regular file");
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

let tempSequence = 0;

/**
 * O_NOFOLLOW where the platform has it. Windows does not: Node leaves the
 * constant undefined there. The temporary is still safe without it, because
 * O_CREAT | O_EXCL maps to CREATE_NEW, which fails on any existing entry,
 * a symlink or junction included, instead of following it.
 */
export function noFollowFlag(constants: Record<string, number | undefined> = fs.constants): number {
  return constants.O_NOFOLLOW ?? 0;
}

const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * rename(2) over an existing file. POSIX replaces atomically. Windows replaces
 * too (MoveFileEx with REPLACE_EXISTING), but fails with EPERM/EACCES/EBUSY
 * while another process briefly holds the target open: an antivirus scan, an
 * editor, or a CLI reading the config at that instant. Retry for a moment
 * before giving up.
 */
export function renameReplacing(
  from: string,
  to: string,
  deps: { platform?: NodeJS.Platform; rename?: (from: string, to: string) => void; wait?: (ms: number) => void } = {},
): void {
  const rename = deps.rename ?? fs.renameSync;
  const wait = deps.wait ?? ((ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  const attempts = (deps.platform ?? process.platform) === "win32" ? 10 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= attempts || !RENAME_RETRY_CODES.has(code)) throw error;
      wait(25 * attempt);
    }
  }
}

/** Writes a complete config document without following a symlink. */
export function writeConfigAtomically(file: string, contents: string): boolean {
  const absoluteFile = path.resolve(file);
  const parent = path.dirname(absoluteFile);
  ensureSecureDirectory(parent);

  const noFollow = noFollowFlag();

  if (existingConfigBytes(absoluteFile) === contents) return false;

  let temporary: string | undefined;
  let fd: number | undefined;
  let renamed = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const name = `${path.basename(absoluteFile)}.${process.pid}.${Date.now()}.${tempSequence++}.${attempt}.tmp`;
    const candidate = path.join(parent, name);
    try {
      fd = fs.openSync(
        candidate,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollow,
        0o600,
      );
      temporary = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  if (fd === undefined || temporary === undefined) throw new Error("could not create a unique config temporary file");

  try {
    fs.fchmodSync(fd, 0o600);
    const bytes = Buffer.from(contents, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new Error("config write made no progress");
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    try {
      const target = fs.lstatSync(absoluteFile);
      if (target.isSymbolicLink()) throw new Error("configuration target is a symbolic link");
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    renameReplacing(temporary, absoluteFile);
    renamed = true;

    // Windows opens a directory read-only but refuses to fsync that handle
    // (EPERM), and NTFS journals the rename's directory entry itself.
    if (process.platform === "win32") return true;
    const directoryFlag = (fs.constants as typeof fs.constants & { O_DIRECTORY?: number }).O_DIRECTORY ?? 0;
    const directoryFd = fs.openSync(parent, fs.constants.O_RDONLY | directoryFlag | noFollow);
    try {
      fs.fsyncSync(directoryFd);
    } finally {
      fs.closeSync(directoryFd);
    }
    return true;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    if (!renamed && temporary !== undefined) {
      try {
        fs.unlinkSync(temporary);
      } catch {}
    }
  }
}

const warnedConfigFiles = new Set<string>();

/**
 * Where the config every command runs with comes from, and whether it parsed.
 * Same lookup as setup (canonical, then legacy), so both see one config.
 */
export function readConfigForLoad(): SetupConfigRead {
  return readConfigSource(false);
}

export function loadConfig(): CodedeckConfig {
  const read = readConfigForLoad();
  if (read.status === "ok" && read.config !== null) return read.config;
  if (read.status === "invalid" && !warnedConfigFiles.has(read.path)) {
    // Once per file per process: the daemon and the status line call this
    // often, and one line is enough to say why settings are not applied.
    warnedConfigFiles.add(read.path);
    const reason = read.readError?.message ?? "invalid JSON";
    process.stderr.write(`codedeck: ignoring config ${read.path} (${reason}); using defaults\n`);
  }
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(cfg: CodedeckConfig): boolean {
  const { configFile } = getPaths();
  return writeConfigAtomically(configFile, serializeConfig(cfg));
}

export function createSetupConfigStore(): SetupConfigStore {
  return {
    read: readConfigForSetup,
    save: saveConfig,
  };
}
