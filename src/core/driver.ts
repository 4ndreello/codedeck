import type { AgentCapabilities } from "./capabilities.js";
import type { AgentEvent } from "./events.js";
import type { AgentId } from "./session.js";
import type { ListModelsOptions, ProviderModels } from "./models.js";
import type { AutocompactExplicit } from "./autocompact.js";

export interface AgentInstallation {
  installed: boolean;
  version?: string;
  path?: string;
  authenticated?: boolean;
  details?: string;
  error?: string;
}

// The three harnesses spell reasoning effort differently (codex takes a config
// override, claude takes --effort, omp takes --thinking) but agree on this set
// of levels, so drivers forward the level verbatim and only vary the flag.
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

// Validated at the CLI boundary. An unvalidated level reaches codex as a TOML
// config override and fails at spawn time -- after the session row exists, so
// the user gets a dead session instead of a usage error.
export function parseEffort(value: string): ReasoningEffort {
  if ((REASONING_EFFORTS as readonly string[]).includes(value)) return value as ReasoningEffort;
  throw new Error(`Invalid effort "${value}". Valid levels: ${REASONING_EFFORTS.join(", ")}`);
}

// Codex sandbox modes — from `codex exec --help` (-s, --sandbox).
// workspace-write is the default (allows writes inside the workspace).
// danger-full-access removes FS restrictions; read-only blocks writes.
export type CodexSandbox = "read-only" | "workspace-write" | "danger-full-access";

export const CODEX_SANDBOXES: readonly CodexSandbox[] = ["read-only", "workspace-write", "danger-full-access"];

export function parseSandbox(value: string): CodexSandbox {
  if ((CODEX_SANDBOXES as readonly string[]).includes(value)) return value as CodexSandbox;
  throw new Error(`Invalid sandbox "${value}". Valid modes: ${CODEX_SANDBOXES.join(", ")}`);
}

export interface StartOptions {
  sessionId: string;
  prompt: string;
  cwd: string;
  runId?: string;
  model?: string;
  effort?: ReasoningEffort;
  // Claude's native compaction setting. Other drivers ignore this field.
  autocompact?: AutocompactExplicit;
  // Optional model metadata used when resolving Claude's context-based default.
  contextWindow?: number;
  // Reserved for callers that already own a final harness passthrough.
  passthrough?: readonly string[];
  // OpenAI "priority" service tier (1.5x speed). Codex and omp support it;
  // Claude has no equivalent flag, so its driver ignores this.
  fast?: boolean;
  // Codex sandbox policy (-s). Only the codex driver reads this; other
  // agents ignore it. Defaults to workspace-write when omitted.
  sandbox?: CodexSandbox;
  // When true, pass --dangerously-bypass-approvals-and-sandbox to codex
  // (both exec and resume). Only the codex driver reads this.
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  worktree?: string;
  branch?: string;
  resumeSessionId?: string;
  fork?: boolean;
  // Incremented on each USAGE_LIMIT fallback so rotated logs do not collide
  // with prior tier source keys in the event store.
  logGeneration?: number;
  // Added to the harness's environment, over the daemon's own.
  env?: NodeJS.ProcessEnv;
}

export interface DriverSession {
  id: string;
  runId?: string;
  nativeSessionId?: string;
  pid?: number;
  // Log generation of the tier this session is on, so a send or auto-resume
  // turn keeps the rotated-log namespace (see StartOptions.logGeneration).
  logGeneration?: number;
  // Linux /proc start tick captured with the PID; prevents killing/reattaching
  // an unrelated process after PID reuse.
  pidStartTime?: string;
  cwd: string;
  model?: string;
  effort?: ReasoningEffort;
  fast?: boolean;
  sandbox?: CodexSandbox;
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  // Environment of the next turn (see StartOptions.env).
  env?: NodeJS.ProcessEnv;
  // opaque handle for driver to store process etc
  handle?: unknown;
}

export interface AgentDriver {
  readonly id: AgentId;

  detect(): Promise<AgentInstallation>;

  capabilities(): AgentCapabilities;
  listModels?(options?: ListModelsOptions): Promise<ProviderModels[]>;

  start(options: StartOptions): Promise<DriverSession>;

  send(session: DriverSession, message: string): Promise<void>;

  stop(session: DriverSession): Promise<void>;

  // Rebuild the event feed for a session whose detached process outlived a
  // daemon restart: resume tailing the session's log files from the
  // persisted offsets. MUST NOT spawn anything — the process is already
  // running (or already dead, in which case the driver drains and
  // classifies the death from the logs).
  attach?(session: ReattachRequest): Promise<void>;

  // Byte offsets of the last fully consumed line in the session's log
  // files, persisted by the daemon so reattach does not replay events that
  // are already in the store.
  getOffsets?(sessionId: string): { log: number; stderr: number } | undefined;

  // Internal lifecycle handle; daemon uses it to distinguish a verified
  // in-memory process from a PID-only fallback after restart.
  getHandle?(sessionId: string): unknown;

  // Drop the heavy state of a finished turn whose events are all persisted.
  // getHandle/getOffsets keep answering as for a finished, drained runtime.
  release?(sessionId: string): void;

  events(session: DriverSession): AsyncIterable<AgentEvent>;

}
export interface ReattachRequest {
  sessionId: string;
  pid?: number;
  pidStartTime?: string;
  nativeSessionId?: string;
  // Persisted byte offsets into the session's log files (drivers/tailer.ts).
  logOffset?: number;
  stderrOffset?: number;
  logGeneration?: number;
  // The process ended with the daemon, unseen: a Windows logoff or shutdown,
  // or a reboot. Its PID may be a stranger's by now and must not be watched
  // or signaled, and a log without a terminal frame means interrupted, not
  // crashed.
  lostToShutdown?: boolean;
}

export interface DriverRegistry {
  get(agent: AgentId): AgentDriver;
  has(agent: AgentId): boolean;
  list(): AgentDriver[];
  detectAll(): Promise<Record<AgentId, AgentInstallation>>;
}
