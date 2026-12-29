import { randomBytes } from "node:crypto";
import type { CodexSandbox, ReasoningEffort } from "./driver.js";
import type { FailureInfo } from "./errors.js";
export const AGENT_IDS = ["claude", "codex", "opencode", "omp", "antigravity", "grok"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export function normalizeAgentId(value: unknown): AgentId | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "agy") return "antigravity";
  return isAgentId(normalized) ? normalized : undefined;
}

/** Narrows a string read off disk or off a flag to a harness CodeDeck drives. */
export function isAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && (AGENT_IDS as readonly string[]).includes(value);
}

export const SESSION_ID_DISPLAY_LENGTH = 8;

export function shortSessionId(id: string): string {
  return id.slice(0, SESSION_ID_DISPLAY_LENGTH);
}

export type SessionStatus =
  | "starting"
  | "working"
  | "needs_input"
  | "idle"
  | "completed"
  | "failed"
  | "stopped"
  | "orphaned"
  | "interrupted";

export interface SessionUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  cost?: number;
}

export interface Session {
  id: string;
  runId?: string | null;
  origin?: "open" | "run" | string | null;
  // Session that dispatched this one (the open session or a worker that ran
  // `codedeck run` itself). runId groups a whole tree flat; parentId is the
  // edge that says who instantiated whom.
  parentId?: string | null;
  // CodeDeck role the session was started with (general, reviewer, ...).
  role?: string | null;
  // Board card this session works on, set at creation by `run --card` or
  // inherited from the parent. Never re-linked; a wrong link is a note.
  cardId?: number;
  name?: string;
  agent: AgentId;
  nativeSessionId?: string;
  model?: string;
  // Reasoning level and OpenAI priority tier the session was started with.
  // Persisted so send() rebuilds the next turn with the same settings.
  effort?: ReasoningEffort;
  fast?: boolean;
  // Codex sandbox selected at creation time. Persisted so the session
  // row records how the harness was launched; resume keeps the original
  // thread's policy (codex exec resume has no -s flag).
  sandbox?: CodexSandbox;
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  status: SessionStatus;
  repository?: string;
  cwd: string;
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  pid?: number;
  // Monotonic process start identity paired with pid; used to reject PID reuse.
  pidStartTime?: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
  // ISO instant when a session waiting out a usage limit goes on by itself.
  // It waits while status is idle; see isWaitingOnLimit.
  retryAt?: string;
  usage?: SessionUsage;
  lastEvent?: string;
  failure?: FailureInfo;
  // One-slot send queue: message waiting for the next turn, set by
  // session.send while busy (last-wins), cleared on dispatch/stop/release.
  pendingMessage?: string | null;
  pendingAt?: string | null;
  // When the user cleared this session from the console's "Needs you" list.
  // Cleared when a new turn starts.
  dismissedAt?: string | null;
  // Byte offsets into the session's log files (see drivers/tailer.ts) after
  // the last fully persisted line, so a reattaching daemon does not replay
  // events already in the store.
  logOffset?: number;
  stderrOffset?: number;
}

export interface CreateSessionOptions {
  agent: AgentId;
  prompt: string;
  cwd: string;
  runId?: string | null;
  model?: string;
  name?: string;
  worktree?: boolean;
  noWorktree?: boolean;
  detach?: boolean;
}

export function isTerminalStatus(status: SessionStatus): boolean {
  return status === "completed" || status === "failed" || status === "stopped" || status === "orphaned" || status === "interrupted";
}

export function isActiveStatus(status: SessionStatus): boolean {
  return status === "starting" || status === "working" || status === "needs_input" || status === "idle";
}

// Display-level liveness shared by `ps` and the daemon read boundary: an
// active session whose recorded process is gone is a corpse ("dead"), never
// "working". Pure (liveness injected) so it is unit-testable; the stored
// row is never mutated, only the served view.
export type LiveSessionStatus = SessionStatus | "dead";
export function liveStatus(
  status: SessionStatus,
  pid: number | null | undefined,
  alive: boolean,
): LiveSessionStatus {
  if (isActiveStatus(status) && pid != null && !alive) return "dead";
  return status;
}

export function generateSessionId(): string {
  return randomBytes(8).toString("hex");
}

export function generateBranchName(slug: string, sessionId: string): string {
  const clean = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 30) || "task";
  return `ra/${clean}-${sessionId}`;
}

/** The session ran out of quota and is waiting for `retryAt` to continue. */
export function isWaitingOnLimit<T extends { status: string; retryAt?: string | null }>(
  session: T,
): session is T & { retryAt: string } {
  return session.status === "idle" && typeof session.retryAt === "string";
}

/** `05:12` within a day from now, `Dec 27 05:12` further away, in the local time zone. */
export function formatRetryAt(retryAt: string, now: Date = new Date()): string {
  const at = new Date(retryAt);
  if (Number.isNaN(at.getTime())) return retryAt;
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (Math.abs(at.getTime() - now.getTime()) < 24 * 60 * 60 * 1000) return time;
  return `${at.toLocaleString("en-US", { month: "short", day: "numeric" })} ${time}`;
}
