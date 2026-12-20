import type { AgentId, Session } from "../core/session.js";
import type { CodexSandbox, ReasoningEffort } from "../core/driver.js";
import type { AgentEvent } from "../core/events.js";
import type { Claim } from "../store/claims.js";

export type RequestMethod =
  | "session.create"
  | "session.adopt"
  | "session.patch"
  | "session.release"
  | "session.linkNative"
  | "session.list"
  | "session.get"
  | "session.rename"
  | "session.send"
  | "session.stop"
  | "session.dismiss"
  | "session.logs"
  | "session.diff"
  | "session.subscribe"
  | "claims.add"
  | "claims.query"
  | "claims.release"
  | "daemon.stop"
  | "doctor"
  | "models.list"
  | "usage.get"
  | "usage.query"
  | "web.ensure";

export interface RunOptions {
  prompt: string;
  // Uncomposed user prompt so tier fallback can reapply the target role contract
  // without duplicating ultra.md and role instructions.
  rawPrompt?: string;
  runId?: string | null;
  // Dispatching session, read by `run` from CODEDECK_SESSION_ID.
  parentId?: string | null;
  role?: string | null;
  agent?: AgentId;
  model?: string;
  effort?: ReasoningEffort;
  fast?: boolean;
  sandbox?: CodexSandbox;
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  name?: string;
  cwd?: string;
  worktree?: boolean;
  noWorktree?: boolean;
  detach?: boolean;
}

export interface CreateSessionRequest {
  method: "session.create";
  params: RunOptions;
}

export interface AdoptSessionRequest {
  method: "session.adopt";
  params: {
    agent: AgentId;
    model?: string;
    effort?: ReasoningEffort;
    cwd: string;
    name?: string;
    role?: string;
    worktree?: string;
    branch?: string;
    baseCommit?: string;
    resume?: string;
  };
}

export interface PatchSessionRequest {
  method: "session.patch";
  params: {
    id: string;
    pid?: number;
    pidStartTime?: string;
    worktree?: string;
    branch?: string;
    baseCommit?: string;
    cwd?: string;
  };
}

export interface ReleaseSessionRequest {
  method: "session.release";
  params: {
    id: string;
    status?: "completed" | "failed";
    nativeSessionId?: string;
    error?: string;
  };
}

export interface LinkNativeSessionRequest {
  method: "session.linkNative";
  params: { id: string; nativeId: string };
}

export interface ListSessionsRequest {
  method: "session.list";
  params: { all?: boolean; json?: boolean };
}

export interface GetSessionRequest {
  method: "session.get";
  // recent: return the last n events (without text deltas and usage ticks)
  // instead of the first 10.
  params: { id: string; recent?: number };
}

export interface RenameSessionRequest {
  method: "session.rename";
  params: { id: string; name: string };
}

export interface SendSessionRequest {
  method: "session.send";
  params: { id: string; message: string };
}

export interface StopSessionRequest {
  method: "session.stop";
  params: { id: string };
}

/** Clears a session from the console's "Needs you" list until its next turn. */
export interface DismissSessionRequest {
  method: "session.dismiss";
  params: { id: string };
}

export interface LogsSessionRequest {
  method: "session.logs";
  params: { id: string; follow?: boolean; raw?: boolean; json?: boolean };
}

export interface DiffSessionRequest {
  method: "session.diff";
  params: { id: string };
}

export interface SubscribeSessionRequest {
  method: "session.subscribe";
  params: { id: string };
}

export interface AddClaimRequest {
  method: "claims.add";
  params: { sessionId: string; pathGlob: string; reason: string };
}

export interface QueryClaimsRequest {
  method: "claims.query";
  params: { sessionId: string; path?: string };
}

export interface ReleaseClaimRequest {
  method: "claims.release";
  params: { sessionId: string; claimId: number };
}

export interface ListModelsRequest {
  method: "models.list";
  params: { agent?: AgentId; refresh?: boolean };
}

export interface GetUsageRequest {
  method: "usage.get";
  params: {
    runId: string;
    observe?: { nativeId: string; costUsd: number };
    transcript?: { nativeId: string; path: string };
  };
}

export type UsagePeriod = "today" | "3d" | "7d" | "30d" | "all";

export interface UsageQueryParams {
  period?: UsagePeriod;
  since?: string;
  until?: string;
  repository?: string;
  model?: string;
  agent?: AgentId;
  runId?: string;
}

export interface UsageMetricBucket {
  key: string;
  label?: string;
  sessionCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  costComplete: boolean;
  trend?: number[];
}

export interface UsageTotals {
  sessionCount: number;
  activeSessionCount: number;
  completedSessionCount: number;
  failedSessionCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  costComplete: boolean;
  sessionsWithoutCost: number;
}

export interface UsageQueryResult {
  range: {
    period?: UsagePeriod;
    since: string;
    until: string;
  };
  totals: UsageTotals;
  byDay: UsageMetricBucket[];
  /** Local-time hourly buckets keyed `YYYY-MM-DD HH`; absent from older daemons. */
  byHour?: UsageMetricBucket[];
  byRepository: UsageMetricBucket[];
  byModel: UsageMetricBucket[];
  byAgent: UsageMetricBucket[];
  byRun: UsageMetricBucket[];
  byOrigin: UsageMetricBucket[];
}

export interface QueryUsageRequest {
  method: "usage.query";
  params?: UsageQueryParams;
}

export interface WebEnsureParams {
  /** Explicit bind address from `ui --host`; omitted does not move a running child. */
  host?: string;
  /** Resolved `web.host`; only moves a child that was not started for an explicit host. */
  preferredHost?: string;
  /** Explicit port (`--port`): used only when a child has to start, never a fallback. */
  port?: number;
  /** The caller's resolved preferred port (`web.port` or 7777), sent when there is no explicit port. */
  preferredPort?: number;
  build?: string;
  /** Absolute path of the caller's `dist/web/child.js`; the daemon spawns it as the web child. */
  entry?: string;
}

export interface WebEnsureResult {
  baseUrl: string;
  /** Actual bind address selected for the running child. */
  host: string;
  port: number;
  token: string;
}

export interface EnsureWebRequest {
  method: "web.ensure";
  params?: WebEnsureParams;
}

export interface IpcRequest {
  id: string;
  method: RequestMethod;
  params: unknown;
}

export interface IpcResponse {
  id: string;
  result?: unknown;
  error?: { code: string; message: string; details?: unknown };
  // For streaming, events are sent as separate messages with same id? Use type field
  type?: string;
  event?: AgentEvent;
  session?: Session;
}

export interface SessionAdoptResult {
  session: Session;
}

export interface ClaimAddResult {
  claim: Claim;
}

export interface ClaimQueryResult {
  claims: Claim[];
}

export interface ClaimReleaseResult {
  claim: Claim;
}
