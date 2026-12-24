export class CodedeckError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class SessionNotFoundError extends CodedeckError {
  constructor(id: string) {
    super(`Session "${id}" not found`, "SESSION_NOT_FOUND", { id });
  }
}

export class WorktreeCreationFailedError extends CodedeckError {
  constructor(cause?: unknown) {
    super("Failed to create git worktree", "WORKTREE_CREATION_FAILED", { cause });
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---- Failure taxonomy -----------------------------------------------------
// Agents consume codedeck as a subprocess and decide what to do next from
// machine-readable facts, not from string-matching error text. `blame`
// separates "the harness crashed" (retry the session) from "the task's work
// failed" (fix the code) from "setup/infra broke" (fix the environment) —
// the distinction a human draws in seconds from a screenshot, serialized.

// Part of event schema v1 (core/events.ts EVENT_SCHEMA_VERSION): adding a
// code keeps v1; removing or renaming one, or changing a blame, does not.
export const FAILURE_BLAMES = ["harness", "task", "infra"] as const;

export type FailureBlame = (typeof FAILURE_BLAMES)[number];

export const FAILURE_CODES = [
  "HARNESS_CRASH", // harness process died (EPIPE, unhandled rejection, fatal signal)
  "TASK_ERROR", // the agent's work failed; retrying unchanged is unlikely to help
  "SPAWN_FAILED", // could not start the harness binary
  "TIMEOUT",
  "SHUTDOWN", // daemon shut down gracefully; session left interrupted
  "STORE_BUSY", // the daemon's SQLite store was locked; the harness may still run
  "USAGE_LIMIT", // the harness account hit its usage or quota limit
  "UNKNOWN",
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

export interface FailureInfo {
  code: FailureCode;
  blame: FailureBlame;
  retryable: boolean;
  // e.g. "unhandled_rejection", "EPIPE", "segfault"
  reason?: string;
  detail?: string;
  // e.g. "Task5Reviewer sub-agent" — where inside the harness it blew up
  where?: string;
  signal?: string;
  // ISO 8601 instant when the harness reports a reset countdown.
  resetsAt?: string;
}

// Only patterns backed by real captured samples live here (codex, antigravity, opencode).
// Do not add speculative patterns for claude, grok or omp without fixtures.
const USAGE_LIMIT_PATTERNS: RegExp[] = [
  /you've hit your usage limit/i,
  /usage limit reached/i,
  /individual quota reached/i,
  /weekly usage limit reached/i,
];

const RESET_DURATION_PATTERN = /resets\s+in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i;

function parseResetDurationMs(text: string): number | undefined {
  const match = RESET_DURATION_PATTERN.exec(text);
  if (!match) return undefined;
  const [, hours, minutes, seconds] = match;
  if (!hours && !minutes && !seconds) return undefined;
  const totalMs =
    (hours ? Number(hours) * 3600 : 0) * 1000 +
    (minutes ? Number(minutes) * 60 : 0) * 1000 +
    (seconds ? Number(seconds) : 0) * 1000;
  return totalMs > 0 ? totalMs : undefined;
}
// Order matters: the most specific signatures first. "EPIPE" alone is LAST —
// it is a substring task output can legitimately contain (e.g. a test grepping
// for EPIPE), while process-level "unhandled rejection" text virtually never
// comes from the task's work.
const HARNESS_CRASH_PATTERNS: Array<[RegExp, string]> = [
  [/unhandled\s+(rejection|promise)/i, "unhandled_rejection"],
  [/unhandled\s+exception/i, "unhandled_exception"],
  [/segmentation fault/i, "segfault"],
  [/heap\s+out\s+of\s+memory|fatal error:/i, "v8_fatal"],
  [/epipe/i, "EPIPE"],
  [/err_stream_/i, "stream_error"],
];

const FATAL_SIGNALS: Record<string, true> = { SIGSEGV: true, SIGBUS: true, SIGABRT: true, SIGILL: true, SIGKILL: true };

// Exit code 128+N is the shell convention for "died by signal N".
const SIGNAL_EXIT_CODES: Record<number, string> = {
  134: "SIGABRT",
  137: "SIGKILL",
  139: "SIGSEGV",
};

// SQLITE_BUSY (5) and its extended codes, e.g. SQLITE_BUSY_SNAPSHOT (517),
// which a WAL read snapshot gets when another writer commits before it
// upgrades to write. busy_timeout never retries that one.
const SQLITE_BUSY = 5;
const STORE_BUSY_PATTERN = /database is locked|SQLITE_BUSY|database is busy/i;

export function isStoreBusy(error: unknown): boolean {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode === "number") return (errcode & 0xff) === SQLITE_BUSY;
  const message = error instanceof Error ? error.message : String(error);
  return STORE_BUSY_PATTERN.test(message);
}

export function classifyFailure(
  text: string,
  exitCode?: number | null,
  signal?: string | null,
  options?: { now?: Date },
): FailureInfo {
  const clean = (text || "").trim();
  const detail = clean.slice(0, 300) || undefined;
  // The daemon's own store, not the harness or the task: checked first so
  // no harness signature claims it.
  if (STORE_BUSY_PATTERN.test(clean)) {
    return { code: "STORE_BUSY", blame: "infra", retryable: true, detail };
  }
  if (USAGE_LIMIT_PATTERNS.some((pattern) => pattern.test(clean))) {
    const resetMs = parseResetDurationMs(clean);
    const info: FailureInfo = { code: "USAGE_LIMIT", blame: "infra", retryable: true, detail };
    if (resetMs !== undefined) {
      const now = options?.now ?? new Date();
      info.resetsAt = new Date(now.getTime() + resetMs).toISOString();
    }
    return info;
  }
  // Written by hidden-console.ts, which stands between the daemon and a
  // Windows harness and so is the one that sees the spawn fail.
  if (clean.startsWith("codedeck: could not start the harness:")) {
    return { code: "SPAWN_FAILED", blame: "infra", retryable: true, detail };
  }
  for (const [pattern, reason] of HARNESS_CRASH_PATTERNS) {
    if (pattern.test(clean)) {
      return { code: "HARNESS_CRASH", blame: "harness", retryable: true, reason, detail };
    }
  }
  if (signal && FATAL_SIGNALS[signal]) {
    return { code: "HARNESS_CRASH", blame: "harness", retryable: true, signal };
  }
  if (exitCode != null && SIGNAL_EXIT_CODES[exitCode]) {
    return { code: "HARNESS_CRASH", blame: "harness", retryable: true, signal: SIGNAL_EXIT_CODES[exitCode] };
  }
  if (exitCode != null && exitCode !== 0) {
    // Non-zero without a harness-crash signature: the honest default is
    // "the work failed" — a blind retry of the same prompt rarely differs.
    return { code: "TASK_ERROR", blame: "task", retryable: false, detail: detail || `exit code ${exitCode}` };
  }
  // No signature at all. Callers reaching this lost the stream mid-flight
  // (driver exception, socket death), which is a harness-side failure.
  return { code: "UNKNOWN", blame: "harness", retryable: true, detail };
}

// CLI exit codes for `codedeck run` (non-detach) and `codedeck wait`,
// documented in README and frozen with event schema v1.
export const EXIT_CODES = {
  ok: 0, // completed, stopped, or interrupted without an infra failure
  task: 1, // the agent's work failed; retrying unchanged won't help
  harness: 2, // the harness crashed; retryable
  infra: 3, // usage limit with no tier left, daemon, worktree, spawn, shutdown
} as const;

export function exitCodeForOutcome(outcome: {
  status?: string | null;
  failure?: FailureInfo | null;
}): number {
  const status = outcome.status || "";
  if (status === "interrupted") {
    if (outcome.failure?.blame === "infra") return EXIT_CODES.infra;
    return EXIT_CODES.ok;
  }
  if (status === "failed" || status === "orphaned") {
    const blame = outcome.failure?.blame;
    if (blame === "harness") return EXIT_CODES.harness;
    if (blame === "infra") return EXIT_CODES.infra;
    return EXIT_CODES.task;
  }
  return EXIT_CODES.ok;
}
