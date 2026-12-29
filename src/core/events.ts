import type { AgentId } from "./session.js";
import type { FailureInfo } from "./errors.js";

// ---- Event schema v1 -------------------------------------------------------
// The normalized event format is a contract with the agents that call
// codedeck: they read it from `run --json`, `logs --json` and the socket. v1 is
// frozen. Adding an event type, a failure code or an optional field keeps v1,
// and consumers must ignore what they do not know. Removing or renaming a type
// or a field, making an optional field required, or changing what a value
// means is a breaking change and needs EVENT_SCHEMA_VERSION 2.
// tests/event-contract-v1.test.ts pins all of it; see docs/events.md.

export const EVENT_SCHEMA_VERSION = 1;

export const AGENT_EVENT_TYPES = [
  "session.started",
  "turn.started",
  "text.delta",
  "message",
  "message.queued",
  "tool.started",
  "tool.completed",
  "file.changed",
  "permission.requested",
  "permission.resolved",
  "usage.updated",
  "turn.completed",
  "session.completed",
  "session.failed",
  "session.fallback",
  "session.waiting",
  "error",
] as const;

export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

export interface BaseAgentEvent {
  type: AgentEventType;
  sessionId: string;
  agent?: AgentId;
  timestamp: string; // ISO
  sequence?: number;
  raw?: unknown;
  // Stable origin for deduplication when a reattached runtime replays a raw
  // line whose events were already committed before a daemon restart.
  sourceKey?: string;
  // Version of this format. Stamped when the event is persisted or streamed;
  // events stored before versioning existed read back as 1.
  schemaVersion?: number;
}

export interface SessionStartedEvent extends BaseAgentEvent {
  type: "session.started";
  nativeSessionId?: string;
}

export interface TurnStartedEvent extends BaseAgentEvent {
  type: "turn.started";
  turnId?: string;
  prompt?: string;
}

export interface TextDeltaEvent extends BaseAgentEvent {
  type: "text.delta";
  delta: string;
  turnId?: string;
}

export interface MessageEvent extends BaseAgentEvent {
  type: "message";
  role: "assistant" | "user" | "system";
  content: string;
  turnId?: string;
}

export interface ToolStartedEvent extends BaseAgentEvent {
  type: "tool.started";
  tool: {
    name: string;
    id?: string;
    input?: unknown;
  };
}

export interface MessageQueuedEvent extends BaseAgentEvent {
  type: "message.queued";
  prompt: string;
  pendingAt: string;
}

export interface ToolCompletedEvent extends BaseAgentEvent {
  type: "tool.completed";
  tool: {
    name: string;
    id?: string;
    output?: unknown;
    success?: boolean;
    error?: string;
  };
  durationMs?: number;
}

export interface FileChangedEvent extends BaseAgentEvent {
  type: "file.changed";
  path: string;
  change: "created" | "modified" | "deleted" | "renamed";
  from?: string;
}

export interface PermissionRequestedEvent extends BaseAgentEvent {
  type: "permission.requested";
  tool?: string;
  requestId?: string;
  description?: string;
}

export interface PermissionResolvedEvent extends BaseAgentEvent {
  type: "permission.resolved";
  requestId?: string;
  approved: boolean;
}

export interface UsageUpdatedEvent extends BaseAgentEvent {
  type: "usage.updated";
  /**
   * When true, the usage payload represents an incremental delta for a step/turn,
   * not the session cumulative total. The daemon will add these tokens and costs
   * to existing totals rather than replacing them.
   */
  incremental?: boolean;
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    cost?: number;
    model?: string;
  };
}

export interface TurnCompletedEvent extends BaseAgentEvent {
  type: "turn.completed";
  turnId?: string;
  reason?: string;
}

export interface SessionCompletedEvent extends BaseAgentEvent {
  type: "session.completed";
  reason?: string;
  exitCode?: number;
}

export interface SessionFailedEvent extends BaseAgentEvent {
  type: "session.failed";
  error: string;
  // Structured classification — see core/errors.ts FailureInfo. Agents branch
  // on `failure.blame` (harness crash → retry; task → fix code) instead of
  // string-matching `error`.
  failure?: FailureInfo;
  exitCode?: number;
}

export interface SessionFallbackEvent extends BaseAgentEvent {
  type: "session.fallback";
  from: { harness: AgentId; model: string };
  to: { harness: AgentId; model: string };
  reason: "USAGE_LIMIT" | "COOLDOWN";
  tier: number;
}

/**
 * The account hit its usage limit and no other tier is left: the session is
 * still active and goes on by itself at `until`. Not a terminal event.
 */
export interface SessionWaitingEvent extends BaseAgentEvent {
  type: "session.waiting";
  reason: "USAGE_LIMIT";
  until: string; // ISO, the same instant as session.retryAt
  attempt: number; // 1 for the first wait since the session last made progress
  since: string; // ISO, when that run of waits began; bounds how long it may last
}

export interface ErrorEvent extends BaseAgentEvent {
  type: "error";
  error: string;
}

export type AgentEvent =
  | SessionStartedEvent
  | TurnStartedEvent
  | TextDeltaEvent
  | MessageEvent
  | MessageQueuedEvent
  | ToolStartedEvent
  | ToolCompletedEvent
  | FileChangedEvent
  | PermissionRequestedEvent
  | PermissionResolvedEvent
  | UsageUpdatedEvent
  | TurnCompletedEvent
  | SessionCompletedEvent
  | SessionFailedEvent
  | SessionFallbackEvent
  | SessionWaitingEvent
  | ErrorEvent;

export function createEvent<T extends AgentEvent>(
  base: Omit<T, "timestamp"> & { timestamp?: string },
): T {
  return {
    timestamp: new Date().toISOString(),
    ...base,
  } as T;
}

export function isTerminalEvent(event: AgentEvent): boolean {
  return event.type === "session.completed" || event.type === "session.failed";
}

/**
 * The fields each event type requires on top of `type`, `sessionId` and
 * `timestamp`. Checked against the interfaces above at compile time, so a
 * field cannot become required (or stop being required) without this list
 * and the v1 contract test changing with it.
 */
export const EVENT_REQUIRED_FIELDS = {
  "session.started": [],
  "turn.started": [],
  "text.delta": ["delta"],
  message: ["role", "content"],
  "message.queued": ["prompt", "pendingAt"],
  "tool.started": ["tool"],
  "tool.completed": ["tool"],
  "file.changed": ["path", "change"],
  "permission.requested": [],
  "permission.resolved": ["approved"],
  "usage.updated": ["usage"],
  "turn.completed": [],
  "session.completed": [],
  "session.failed": ["error"],
  "session.fallback": ["from", "to", "reason", "tier"],
  "session.waiting": ["reason", "until", "attempt", "since"],
  error: ["error"],
} as const satisfies Record<AgentEventType, readonly string[]>;

export const BASE_EVENT_REQUIRED_FIELDS = ["type", "sessionId", "timestamp"] as const;

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
type OwnRequiredKeys<T extends AgentEventType> = Exclude<
  RequiredKeys<Extract<AgentEvent, { type: T }>>,
  RequiredKeys<BaseAgentEvent>
>;
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type RequiredFieldsMatch = false extends {
  [T in AgentEventType]: SameKeys<OwnRequiredKeys<T>, (typeof EVENT_REQUIRED_FIELDS)[T][number]>;
}[AgentEventType]
  ? false
  : true;
type BaseFieldsMatch = SameKeys<RequiredKeys<BaseAgentEvent>, (typeof BASE_EVENT_REQUIRED_FIELDS)[number]>;
type AllEventsListed = SameKeys<AgentEvent["type"], AgentEventType>;
// A compile error on one of these lines means the lists above no longer
// describe the event interfaces.
const requiredFieldsMatch: RequiredFieldsMatch = true;
const baseFieldsMatch: BaseFieldsMatch = true;
const allEventsListed: AllEventsListed = true;
void requiredFieldsMatch;
void baseFieldsMatch;
void allEventsListed;

/** Returns the event with `schemaVersion` set, keeping a version it already has. */
export function withSchemaVersion<T extends AgentEvent>(event: T): T {
  if (event.schemaVersion !== undefined) return event;
  return { ...event, schemaVersion: EVENT_SCHEMA_VERSION };
}
