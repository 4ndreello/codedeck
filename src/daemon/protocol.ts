import type { AgentId, Session } from "../core/session.js";
import type { CodexSandbox, ReasoningEffort } from "../core/driver.js";
import type { AgentEvent } from "../core/events.js";
import type { Claim } from "../store/claims.js";
import type { CardColumn } from "../core/board.js";
import type { Card, CardEvent } from "../store/board.js";
import type { Night } from "../store/nights.js";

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
  | "board.add"
  | "board.list"
  | "board.projects"
  | "board.get"
  | "board.edit"
  | "board.move"
  | "board.spec"
  | "board.note"
  | "board.archive"
  | "board.log"
  | "night.start"
  | "night.get"
  | "night.stop"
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
  // Board card this session works on; inherited from the parent when absent.
  cardId?: number;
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
  /** limit: most rows to return, newest first (default 100, at most 1000). */
  params: { all?: boolean; json?: boolean; limit?: number };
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
  /** filesOnly skips the patch and stat: `diff` and `stat` come back empty. */
  params: { id: string; filesOnly?: boolean };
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

// ---- Board ----------------------------------------------------------------

export interface BoardCardView extends Card {
  column: CardColumn;
  attention: boolean;
  sessions: Array<{
    id: string;
    role: string | null;
    agent: string;
    status: string;
    createdAt: string;
  }>;
}

export interface BoardCardRevision {
  cardId: number;
  revision: number;
  body: string;
  author: string;
  createdAt: string;
}

export interface AddCardRequest {
  method: "board.add";
  params: { project: string; title: string; ref?: string | null; spec?: string; author: string };
}

export interface ListCardsRequest {
  method: "board.list";
  params: { project: string; archived?: boolean };
}

export interface ListProjectsRequest {
  method: "board.projects";
  params?: Record<string, never>;
}

export interface GetCardRequest {
  method: "board.get";
  params: { cardId: number; revision?: number; revisions?: boolean; log?: boolean };
}

export interface EditCardRequest {
  method: "board.edit";
  params: { cardId: number; title?: string; ref?: string | null; author: string };
}

export interface MoveCardRequest {
  method: "board.move";
  params: { cardId: number; stage: string; author: string };
}

export interface WriteCardSpecRequest {
  method: "board.spec";
  params: { cardId: number; body: string; author: string };
}

export interface NoteCardRequest {
  method: "board.note";
  params: { cardId: number; text: string; author: string };
}

export interface ArchiveCardRequest {
  method: "board.archive";
  params: { cardId: number; archived: boolean; author: string };
}

export interface CardLogRequest {
  method: "board.log";
  params: { cardId: number };
}

export interface StartNightParams {
  project: string;
  cwd: string;
  /** ISO 8601, within the next 24 hours. */
  until: string;
  goal?: string;
}

export interface StartNightRequest {
  method: "night.start";
  params: StartNightParams;
}

/** `night.stop` moves the end to now; the closing turn still runs. */
export interface NightRequest {
  method: "night.get" | "night.stop";
  params: { project: string };
}

export interface NightCardView {
  id: number;
  title: string;
  stage: string;
  ref: string | null;
}

export interface NightView {
  night: Night;
  session: Pick<Session, "id" | "agent" | "model" | "status" | "retryAt"> | null;
  /** Every session under the orchestrator, not only what it dispatched itself. */
  workers: Array<{ id: string; role?: string; cardId?: number; status: string }>;
  /** Cards of the project that changed since the night began. */
  cards: NightCardView[];
  /** Notes on the night card: the report. */
  notes: Array<{ at: string; author: string; text: string }>;
  /** Only from `night.start`: what will not work tonight, checked before it began. */
  warnings?: string[];
}

export type BoardRequest =
  | AddCardRequest
  | ListCardsRequest
  | ListProjectsRequest
  | GetCardRequest
  | EditCardRequest
  | MoveCardRequest
  | WriteCardSpecRequest
  | NoteCardRequest
  | ArchiveCardRequest
  | CardLogRequest;

export interface AddCardResult {
  card: BoardCardView;
}

export interface ListCardsResult {
  cards: BoardCardView[];
}

export interface ListProjectsResult {
  projects: Array<{ project: string; cards: number; updatedAt: string }>;
}

export interface GetCardResult {
  card: BoardCardView;
  spec: string | null;
  revisions?: Array<Omit<BoardCardRevision, "body">>;
  log?: CardEvent[];
}

export interface EditCardResult {
  card: BoardCardView;
}

export interface MoveCardResult {
  card: BoardCardView;
}

export interface WriteCardSpecResult {
  card: BoardCardView;
  revision: number;
  changed: boolean;
}

export interface NoteCardResult {
  event: CardEvent;
}

export interface ArchiveCardResult {
  card: BoardCardView;
}

export interface CardLogResult {
  log: CardEvent[];
}
