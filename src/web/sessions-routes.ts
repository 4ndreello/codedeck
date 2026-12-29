import type { ServerResponse } from "node:http";
import type { AgentEvent } from "../core/events.js";
import { formatRetryAt, isActiveStatus, isWaitingOnLimit, type Session, type SessionStatus } from "../core/session.js";
import { IpcClient } from "../daemon/ipc.js";
import type { WebPageLink } from "./brand.js";
import type { NeedKind, NowSnapshot } from "./now-routes.js";
import type { WebRoute } from "./server.js";
import { renderSessionsPage } from "./sessions-page.js";

/** Events fetched per active session to derive what it is doing now. */
export const RECENT_EVENTS = 12;

export interface SessionNode {
  id: string;
  runId: string;
  parentId: string | null;
  origin: string | null;
  role: string | null;
  name: string | null;
  agent: string;
  originAgent?: string | null;
  model: string | null;
  effort: string | null;
  status: string;
  active: boolean;
  failure?: {
    code: string;
    blame: string;
    retryable: boolean;
    resetsAt?: string;
    detail?: string;
  } | null;
  path: string | null;
  branch: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  tokens: number;
  cost: number | null;
  activity: string;
  /** Why this session waits for the user, when it does. */
  need: NeedKind | null;
  /** The question or the failure behind `need`, in words. */
  needDetail?: string | null;
  /** Commit the session started from; its changes are read against it. */
  baseCommit?: string | null;
  children: SessionNode[];
}

export interface SessionRun {
  /** The run id, or `dir:<directory>` for a directory group. The same on every listing. */
  runId: string;
  /** Set when the run groups unlinked sessions by working directory. */
  directory: string | null;
  active: number;
  total: number;
  updatedAt: string;
  roots: SessionNode[];
}

export interface SessionsSnapshot {
  generatedAt: string;
  active: number;
  runs: SessionRun[];
  /** Set by GET /api/sessions: more sessions exist past `limit`. */
  more?: boolean;
  limit?: number;
}

/** Sessions one page of GET /api/sessions holds, and the most a page may ask for. */
export const SESSIONS_PAGE = 100;
export const SESSIONS_PAGE_MAX = 999;

function pageLimit(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, SESSIONS_PAGE_MAX) : SESSIONS_PAGE;
}

export interface SessionsRoutesOptions {
  /** `all` lifts the 24 h window of the default listing; `limit` caps the rows, newest first. */
  listSessions?: (all?: boolean, limit?: number) => Promise<Session[]>;
  /** Source of each session's need kind; omitted, every node has `need: null`. */
  loadNow?: () => Promise<NowSnapshot>;
  recentEvents?: (id: string) => Promise<AgentEvent[]>;
  now?: () => Date;
  pages?: WebPageLink[];
}

export type SessionLike = Omit<Session, "createdAt" | "updatedAt" | "completedAt"> & {
  createdAt: string | Date;
  updatedAt: string | Date;
  completedAt?: string | Date;
  originAgent?: string | null;
};

const ACTIVITY_WIDTH = 120;

function iso(value: string | Date | undefined | null): string {
  if (value == null) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

function clip(value: string, width = ACTIVITY_WIDTH): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
}

function shortPath(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.length <= 3 ? value : `…/${parts.slice(-3).join("/")}`;
}

/** The argument that says most about a tool call: a path, a command, a query. */
export function toolArgument(input: unknown): string {
  if (typeof input === "string") return input;
  if (input == null || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of ["file_path", "filePath", "path", "notebook_path"]) {
    const value = record[key];
    if (typeof value === "string" && value) return shortPath(value);
  }
  for (const key of ["command", "cmd", "pattern", "query", "url", "description", "prompt"]) {
    const value = record[key];
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
  }
  return "";
}

/** What a session is doing, read from its latest events (oldest first). */
export function describeActivity(session: Pick<SessionLike, "status" | "lastEvent" | "failure" | "retryAt">, events: readonly AgentEvent[]): string {
  const status = session.status as SessionStatus;
  if (!isActiveStatus(status)) {
    if (session.failure?.code === "USAGE_LIMIT") {
      return session.failure.resetsAt
        ? clip(`Account limit reached (resets ${session.failure.resetsAt})`)
        : "Account limit reached";
    }
    if (session.failure?.code) return clip(`${session.failure.code}: ${session.lastEvent ?? ""}`);
    return clip(session.lastEvent ?? status);
  }
  if (status === "needs_input") return "waiting for input";
  if (isWaitingOnLimit(session)) return `usage limit, retrying at ${formatRetryAt(session.retryAt)}`;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    switch (event.type) {
      case "permission.requested":
        return clip(`waiting for permission${event.tool ? `: ${event.tool}` : ""}`);
      case "tool.started": {
        const argument = toolArgument(event.tool.input);
        return clip(argument ? `${event.tool.name} ${argument}` : event.tool.name);
      }
      case "tool.completed":
        // Some parsers put the call id in tool.name here, so the call that
        // matters is the tool.started before it.
        continue;
      case "file.changed":
        return clip(`${event.change} ${shortPath(event.path)}`);
      case "message":
        return "writing a reply";
      case "message.queued":
        return clip(`queued: ${event.prompt}`);
      case "turn.completed":
        return status === "idle" ? "idle, turn done" : "turn done";
      case "turn.started":
      case "session.started":
        return "thinking";
      default:
        break;
    }
  }
  if (status === "idle") return "idle";
  return clip(session.lastEvent ?? (status === "starting" ? "starting" : "working"));
}

export interface EventLine {
  time: string;
  kind: string;
  argument: string;
}

/** One event as a line of a worker's history; null for events that add nothing to read. */
export function describeEvent(event: AgentEvent): EventLine | null {
  const line = (kind: string, argument = ""): EventLine => ({ time: event.timestamp, kind, argument: clip(argument, 200) });
  switch (event.type) {
    case "session.started": return line("started");
    case "turn.started": return line("turn started", event.prompt ?? "");
    case "message": return line(event.role === "assistant" ? "reply" : event.role, event.content);
    case "message.queued": return line("queued", event.prompt);
    case "tool.started": return line(event.tool.name, toolArgument(event.tool.input));
    case "file.changed": return line(event.change, shortPath(event.path));
    case "permission.requested": return line("permission", event.tool ?? "");
    case "turn.completed": return line("turn done", event.reason ?? "");
    case "session.completed": return line("completed", event.reason ?? "");
    case "session.failed": return line("failed", event.failure?.code ? `${event.failure.code}: ${event.error}` : event.error);
    case "session.fallback": return line("fallback", `${event.from.harness}/${event.from.model} -> ${event.to.harness}/${event.to.model} (${event.reason})`);
    case "session.waiting": return line("usage limit", `retrying at ${formatRetryAt(event.until, new Date(event.timestamp))} (attempt ${event.attempt})`);
    case "error": return line("error", event.error);
    default: return null;
  }
}

function lastReply(events: readonly AgentEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === "message" && event.role === "assistant") return event.content;
  }
  return null;
}

function toNode(session: SessionLike, activity: string): SessionNode {
  const usage = session.usage ?? {};
  return {
    id: session.id,
    runId: session.runId || session.id,
    parentId: session.parentId ?? null,
    origin: session.origin ?? null,
    role: session.role ?? null,
    name: session.name ?? null,
    agent: session.agent,
    originAgent: session.originAgent ?? null,
    model: session.model ?? null,
    effort: session.effort ?? null,
    status: session.status,
    active: isActiveStatus(session.status),
    failure: session.failure
      ? {
          code: session.failure.code,
          blame: session.failure.blame,
          retryable: session.failure.retryable,
          ...(session.failure.resetsAt ? { resetsAt: session.failure.resetsAt } : {}),
          ...(session.failure.detail ? { detail: session.failure.detail } : {}),
        }
      : null,
    path: session.worktree || session.cwd || null,
    branch: session.branch ?? null,
    baseCommit: session.baseCommit ?? null,
    createdAt: iso(session.createdAt),
    updatedAt: iso(session.updatedAt),
    completedAt: session.completedAt ? iso(session.completedAt) : null,
    tokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
    cost: typeof usage.cost === "number" ? usage.cost : null,
    activity,
    need: null,
    children: [],
  };
}

function compareNodes(a: SessionNode, b: SessionNode): number {
  if (a.active !== b.active) return a.active ? -1 : 1;
  return b.createdAt.localeCompare(a.createdAt);
}

function sortTree(nodes: SessionNode[]): void {
  nodes.sort(compareNodes);
  for (const node of nodes) sortTree(node.children);
}

function latest(node: SessionNode): string {
  return node.children.reduce((max, child) => {
    const value = latest(child);
    return value > max ? value : max;
  }, node.updatedAt);
}

/**
 * Group sessions by run and hang each one from its dispatcher. A session whose
 * parent is not in the list hangs from the run's root (the session whose id is
 * the runId) or, failing that, becomes a root of its run.
 */
export function buildSessionTree(sessions: readonly SessionLike[], activities: ReadonlyMap<string, string> = new Map(), now: Date = new Date()): SessionsSnapshot {
  const nodes = new Map<string, SessionNode>();
  const linked = new Set<string>();
  for (const session of sessions) {
    if (!session?.id || nodes.has(session.id)) continue;
    if (session.runId || session.parentId || session.origin === "open") linked.add(session.id);
    nodes.set(session.id, toNode(session, activities.get(session.id) ?? describeActivity(session, [])));
  }

  const runs = new Map<string, SessionNode[]>();
  for (const node of nodes.values()) {
    const parent = node.parentId && node.parentId !== node.id ? nodes.get(node.parentId) : undefined;
    const runRoot = node.runId !== node.id ? nodes.get(node.runId) : undefined;
    const host = parent ?? runRoot;
    if (host && !createsCycle(node, host, nodes)) {
      host.children.push(node);
      continue;
    }
    // A worker dispatched outside `codedeck open` (from the Claude desktop app,
    // say) carries no run link. Group those by the directory they work in.
    const key = !linked.has(node.id) && node.path ? `dir:${node.path}` : `run:${node.runId}`;
    const roots = runs.get(key) ?? [];
    roots.push(node);
    runs.set(key, roots);
  }

  const result: SessionRun[] = [];
  for (const [key, roots] of runs) {
    const directory = key.startsWith("dir:") ? key.slice(4) : null;
    // The first root changes whenever a worker starts or ends, so a directory
    // group is identified by its directory: a selected run stays selected.
    const runId = directory === null ? key.slice(4) : key;
    sortTree(roots);
    const all = flatten(roots);
    result.push({
      runId,
      directory,
      active: all.filter((node) => node.active).length,
      total: all.length,
      updatedAt: roots.map(latest).reduce((max, value) => (value > max ? value : max), ""),
      roots,
    });
  }
  result.sort((a, b) => {
    if ((a.active > 0) !== (b.active > 0)) return a.active > 0 ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return {
    generatedAt: now.toISOString(),
    active: result.reduce((sum, run) => sum + run.active, 0),
    runs: result,
  };
}

function createsCycle(node: SessionNode, host: SessionNode, nodes: Map<string, SessionNode>): boolean {
  const seen = new Set<string>([node.id]);
  let cursor: SessionNode | undefined = host;
  while (cursor) {
    if (seen.has(cursor.id)) return true;
    seen.add(cursor.id);
    const parent: SessionNode | undefined = cursor.parentId ? nodes.get(cursor.parentId) : undefined;
    cursor = parent ?? (cursor.runId !== cursor.id ? nodes.get(cursor.runId) : undefined);
  }
  return false;
}

function flatten(nodes: SessionNode[]): SessionNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/**
 * Build the run tree of already listed sessions, reading the latest events of
 * the active ones. An active session found in `known` keeps that activity and
 * is not read again.
 */
export async function snapshotFromSessions(
  sessions: readonly Session[],
  recentEvents: (id: string) => Promise<AgentEvent[]>,
  now: Date = new Date(),
  known: ReadonlyMap<string, string> = new Map(),
): Promise<SessionsSnapshot> {
  const activities = new Map<string, string>();
  await Promise.all(sessions.filter((session) => isActiveStatus(session.status)).map(async (session) => {
    const activity = known.get(session.id);
    if (activity !== undefined) {
      activities.set(session.id, activity);
      return;
    }
    try {
      activities.set(session.id, describeActivity(session, await recentEvents(session.id)));
    } catch {
      // One unreadable session keeps its fallback activity (AC7).
    }
  }));
  return buildSessionTree(sessions, activities, now);
}

const sessionTrees = new WeakMap<NowSnapshot, SessionsSnapshot>();

/** Records the run tree a Now snapshot was built from (see sessionTreeOf). */
export function rememberSessionTree(snapshot: NowSnapshot, tree: SessionsSnapshot): void {
  sessionTrees.set(snapshot, tree);
}

/**
 * The run tree of the default (24 h) listing a snapshot of createNowLoader was
 * built from, so /api/sessions can answer from it instead of listing and
 * reading the events of every active session a second time. Undefined for a
 * snapshot from anywhere else. Shared: copy it before changing it.
 */
export function sessionTreeOf(snapshot: NowSnapshot): SessionsSnapshot | undefined {
  return sessionTrees.get(snapshot);
}

/** Fetch every listed session plus the latest events of the active ones. */
export async function loadSessionsSnapshot(options: Required<Pick<SessionsRoutesOptions, "listSessions" | "recentEvents">> & { now?: () => Date }): Promise<SessionsSnapshot> {
  return snapshotFromSessions(await options.listSessions(), options.recentEvents, options.now?.() ?? new Date());
}

async function ipcListSessions(all = false, limit = SESSIONS_PAGE): Promise<Session[]> {
  const result = await new IpcClient().request<{ sessions: Session[] }>("session.list", { all, limit });
  return result.sessions ?? [];
}

interface SessionGetResult {
  events?: AgentEvent[];
  fallbacks?: AgentEvent[];
}

function fallbackKey(event: AgentEvent): string {
  return event.type === "session.fallback"
    ? [event.sequence ?? "", event.timestamp, event.tier, event.from.harness, event.from.model, event.to.harness, event.to.model, event.reason].join("\0")
    : "";
}

async function ipcRecentEvents(id: string): Promise<AgentEvent[]> {
  const result = await new IpcClient().request<SessionGetResult>("session.get", { id, recent: RECENT_EVENTS });
  const recent = result.events ?? [];
  const fallbacks = result.fallbacks ?? [];
  if (fallbacks.length === 0) return recent;
  // session.get returns the tier switches apart from the recent window, so a
  // worker that emitted more than RECENT_EVENTS after falling back still shows
  // every session.fallback. Everything outside the window predates it, so the
  // missing switches lead the list in sequence order.
  const present = new Set(recent.map(fallbackKey));
  const missing = fallbacks.filter((event) => !present.has(fallbackKey(event)));
  return missing.length === 0 ? recent : [...missing, ...recent];
}

export function createSessionsRoutes(options: SessionsRoutesOptions = {}): WebRoute[] {
  const listSessions = options.listSessions ?? ipcListSessions;
  const recentEvents = options.recentEvents ?? ipcRecentEvents;
  return [
    {
      path: "/sessions",
      kind: "page",
      label: "Sessions",
      handler: (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(renderSessionsPage({ pages: options.pages }));
      },
    },
    {
      path: "/api/sessions",
      kind: "api",
      handler: async (request, response) => {
        if (request.method !== "GET") {
          writeJson(response, 405, { error: "method not allowed" });
          return;
        }
        try {
          const params = new URL(request.url ?? "/", "http://localhost").searchParams;
          const all = params.get("all") === "1";
          const limit = pageLimit(params.get("limit"));
          const now = options.now?.() ?? new Date();
          // One row past the page says whether there is more to show.
          const [current, listed] = await Promise.all([
            nowSnapshot(options.loadNow),
            all || !options.loadNow ? listSessions(all, limit + 1) : undefined,
          ]);
          const needs = new Map((current?.needsYou ?? []).map((item) => [item.id, item]));
          // The Now snapshot was built from the same default listing: answer
          // from its tree instead of listing and reading events again. With
          // all=1 only the sessions it did not cover are read.
          const shared = current ? sessionTreeOf(current) : undefined;
          let snapshot: SessionsSnapshot;
          if (shared && !all) {
            snapshot = { ...structuredClone(shared), generatedAt: now.toISOString(), more: false, limit };
          } else {
            const page = listed ?? await listSessions(all, limit + 1);
            const more = page.length > limit;
            const sessions = more ? page.slice(0, limit) : page;
            snapshot = { ...await snapshotFromSessions(sessions, recentEvents, now, shared ? activeActivities(shared) : undefined), more, limit };
          }
          for (const node of snapshot.runs.flatMap((run) => flatten(run.roots))) {
            const need = needs.get(node.id);
            node.need = need?.kind ?? null;
            node.needDetail = need?.detail ?? null;
          }
          writeJson(response, 200, snapshot);
        } catch (error) {
          writeJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      path: "/api/sessions/events",
      kind: "api",
      handler: async (request, response) => {
        if (request.method !== "GET") {
          writeJson(response, 405, { error: "method not allowed" });
          return;
        }
        const id = new URL(request.url ?? "/", "http://localhost").searchParams.get("id");
        if (!id) {
          writeJson(response, 400, { error: "id is required" });
          return;
        }
        try {
          const events = await recentEvents(id);
          writeJson(response, 200, {
            id,
            message: lastReply(events),
            events: events.flatMap((event) => describeEvent(event) ?? []),
          });
        } catch (error) {
          const notFound = (error as { code?: unknown })?.code === "SESSION_NOT_FOUND";
          writeJson(response, notFound ? 404 : 500, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
  ];
}

/** A failing need lookup leaves every node without a need instead of failing the listing. */
async function nowSnapshot(loadNow: SessionsRoutesOptions["loadNow"]): Promise<NowSnapshot | undefined> {
  if (!loadNow) return undefined;
  try {
    return await loadNow();
  } catch {
    return undefined;
  }
}

function activeActivities(tree: SessionsSnapshot): Map<string, string> {
  return new Map(tree.runs.flatMap((run) => flatten(run.roots)).filter((node) => node.active).map((node) => [node.id, node.activity]));
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}
