import type { ServerResponse } from "node:http";
import type { AgentEvent } from "../core/events.js";
import type { Session } from "../core/session.js";
import { IpcClient } from "../daemon/ipc.js";
import type { WebRoute } from "./server.js";
import { RECENT_EVENTS, describeActivity, rememberSessionTree, snapshotFromSessions, type SessionRun } from "./sessions-routes.js";

export type NeedKind = "question" | "failed" | "interrupted" | "review";

/** Order of the kinds in "Needs you": what blocks a worker comes first. */
export const NEED_ORDER: readonly NeedKind[] = ["question", "failed", "interrupted", "review"];
/** Items one page of GET /api/now holds, and the most a page may ask for. */
export const NEEDS_PAGE = 50;
export const NEEDS_PAGE_MAX = 1000;
const DETAIL_LIMIT = 4000;
const FACT_CONCURRENCY = 8;
/**
 * How long one snapshot answers every caller. The Now, Runs and sidebar polls
 * of every open tab then share one listing and one read of each active
 * session's events instead of each making its own.
 */
export const NOW_REUSE_MS = 1_000;

export interface NeedItem {
  kind: NeedKind;
  id: string;
  name: string | null;
  role: string | null;
  agent: string;
  model: string | null;
  runId: string;
  runLabel: string;
  branch: string | null;
  /** ISO time the session entered this state. */
  since: string;
  /** The question, the failure, or what changed. */
  detail: string;
  cost: number | null;
  /** False for interactive `open` sessions: the daemon cannot send to or stop them. */
  canAct: boolean;
}

export interface NowSnapshot {
  generatedAt: string;
  /** Every item the loader found; GET /api/now answers one page of them. */
  needsYou: NeedItem[];
  /** Items beyond the page GET /api/now answered; 0 in the loader's snapshot. */
  more: number;
  running: SessionRun[];
  /** Set by GET /api/now: the page size it answered with. */
  limit?: number;
}

export interface SessionFacts {
  /** Null when the session wrote nothing, or its events could not be read. */
  lastAssistantMessage: string | null;
  changedFiles: number;
}

export interface NowDependencies {
  listSessions?: () => Promise<Session[]>;
  recentEvents?: (id: string) => Promise<AgentEvent[]>;
  /** Paths the session changed against its base commit. */
  sessionDiff?: (id: string) => Promise<{ files: string[] }>;
  now?: () => Date;
  /** Milliseconds clock of the reuse window; Date.now when omitted. */
  clock?: () => number;
}

/** Loads the Now snapshot, reusing one younger than `maxAgeMs` (NOW_REUSE_MS by default). */
export interface NowLoader {
  (maxAgeMs?: number): Promise<NowSnapshot>;
  /** Drops the reused snapshot, so the next call reads the daemon again (after a send, stop or dismiss). */
  invalidate(): void;
}


function iso(value: string | Date | undefined | null): string {
  if (value == null) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Content of the last message the agent wrote; a user message after it does not count. */
export function lastAssistantMessage(events: readonly AgentEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === "message" && event.role === "assistant") return event.content;
  }
  return null;
}

export function classifyNeed(
  session: Pick<Session, "status" | "dismissedAt">,
  message: string | null,
  hasDiff: boolean,
): NeedKind | null {
  if (session.dismissedAt) return null;
  if (session.status === "failed") return "failed";
  if (session.status === "interrupted") return "interrupted";
  if (session.status !== "completed") return null;
  if (message !== null && message.trim().endsWith("?")) return "question";
  return hasDiff ? "review" : null;
}

function clipDetail(value: string): string {
  const text = value.trim();
  return text.length <= DETAIL_LIMIT ? text : `${text.slice(0, DETAIL_LIMIT - 1)}…`;
}

function runLabel(session: Session, byId: ReadonlyMap<string, Session>): string {
  const root = session.runId ? byId.get(session.runId) : undefined;
  if (root?.name) return root.name;
  const path = (root ?? session).worktree || (root ?? session).cwd || "";
  return path.split(/[\\/]/).filter(Boolean).pop() ?? (session.runId || session.id);
}

function detailOf(kind: NeedKind, session: Session, facts: SessionFacts | undefined): string {
  if (kind === "question") return clipDetail(facts?.lastAssistantMessage ?? "");
  if (kind === "review" && facts?.lastAssistantMessage != null) {
    return `${facts.changedFiles} ${facts.changedFiles === 1 ? "file" : "files"} changed`;
  }
  if (kind === "interrupted" && session.failure?.code === "SHUTDOWN") return "The daemon shut down while this session was running.";
  // A failure with nothing after its code would otherwise end in a bare colon.
  return describeActivity(session, []).replace(/:\s*$/, "");
}

export function buildNowSnapshot(
  sessions: readonly Session[],
  facts: ReadonlyMap<string, SessionFacts>,
  running: readonly SessionRun[],
  now: Date = new Date(),
): NowSnapshot {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const items: NeedItem[] = [];
  for (const session of sessions) {
    const known = facts.get(session.id);
    const kind = classifyNeed(session, known?.lastAssistantMessage ?? null, (known?.changedFiles ?? 0) > 0);
    if (!kind) continue;
    items.push({
      kind,
      id: session.id,
      name: session.name ?? null,
      role: session.role ?? null,
      agent: session.agent,
      model: session.model ?? null,
      runId: session.runId || session.id,
      runLabel: runLabel(session, byId),
      branch: session.branch ?? null,
      since: iso(session.completedAt ?? session.updatedAt),
      detail: detailOf(kind, session, known),
      cost: typeof session.usage?.cost === "number" ? session.usage.cost : null,
      canAct: session.origin !== "open",
    });
  }
  items.sort((a, b) => NEED_ORDER.indexOf(a.kind) - NEED_ORDER.indexOf(b.kind) || b.since.localeCompare(a.since));
  return {
    generatedAt: now.toISOString(),
    needsYou: items,
    more: 0,
    running: running.filter((run) => run.active > 0),
  };
}

async function ipcListSessions(): Promise<Session[]> {
  const result = await new IpcClient().request<{ sessions: Session[] }>("session.list", { all: false });
  return result.sessions ?? [];
}

async function ipcRecentEvents(id: string): Promise<AgentEvent[]> {
  const result = await new IpcClient().request<{ events?: AgentEvent[] }>("session.get", { id, recent: RECENT_EVENTS });
  return result.events ?? [];
}

async function ipcSessionDiff(id: string): Promise<{ files: string[] }> {
  const result = await new IpcClient().request<{ files?: string[] }>("session.diff", { id, filesOnly: true });
  return { files: result.files ?? [] };
}

/**
 * Loads the snapshot, reading each finished session's last message and diff
 * once: a terminal session's updatedAt does not move, so id + updatedAt is a
 * stable key and git runs once per session, not once per poll.
 */
export function createNowLoader(dependencies: NowDependencies = {}): NowLoader {
  const listSessions = dependencies.listSessions ?? ipcListSessions;
  const clock = dependencies.clock ?? Date.now;
  const recentEvents = dependencies.recentEvents ?? ipcRecentEvents;
  const sessionDiff = dependencies.sessionDiff ?? ipcSessionDiff;
  const cache = new Map<string, SessionFacts>();

  async function factsOf(session: Session): Promise<{ facts: SessionFacts; complete: boolean }> {
    let complete = true;
    let message: string | null = null;
    try {
      message = lastAssistantMessage(await recentEvents(session.id));
    } catch {
      complete = false;
    }
    if (message !== null && message.trim().endsWith("?")) return { facts: { lastAssistantMessage: message, changedFiles: 0 }, complete };
    let changedFiles = 0;
    try {
      changedFiles = (await sessionDiff(session.id)).files.length;
    } catch {
      complete = false;
    }
    return { facts: { lastAssistantMessage: message, changedFiles }, complete };
  }

  async function compute(): Promise<NowSnapshot> {
    const sessions = await listSessions();
    const facts = new Map<string, SessionFacts>();
    const pending: { key: string; session: Session }[] = [];
    const live = new Set<string>();
    for (const session of sessions) {
      if (session.status !== "completed" || session.dismissedAt) continue;
      const key = `${session.id}\n${iso(session.updatedAt)}`;
      live.add(key);
      const cached = cache.get(key);
      if (cached) facts.set(session.id, cached);
      else pending.push({ key, session });
    }
    for (const key of cache.keys()) if (!live.has(key)) cache.delete(key);
    for (let start = 0; start < pending.length; start += FACT_CONCURRENCY) {
      await Promise.all(pending.slice(start, start + FACT_CONCURRENCY).map(async ({ key, session }) => {
        const read = await factsOf(session);
        facts.set(session.id, read.facts);
        // A failed read is retried on the next poll instead of being remembered.
        if (read.complete) cache.set(key, read.facts);
      }));
    }
    const now = dependencies.now?.() ?? new Date();
    const tree = await snapshotFromSessions(sessions, recentEvents, now);
    const snapshot = buildNowSnapshot(sessions, facts, tree.runs, now);
    rememberSessionTree(snapshot, tree);
    return snapshot;
  }

  // Callers that arrive while a snapshot is being read share it, and a
  // snapshot read less than maxAgeMs ago answers without reading again.
  let last: { at: number; snapshot: NowSnapshot } | undefined;
  let pending: Promise<NowSnapshot> | undefined;
  let generation = 0;
  const load = (maxAgeMs = NOW_REUSE_MS): Promise<NowSnapshot> => {
    if (last && clock() - last.at < maxAgeMs) return Promise.resolve(last.snapshot);
    if (pending) return pending;
    const startedAt = clock();
    const started = generation;
    const current: Promise<NowSnapshot> = compute()
      .then((snapshot) => {
        // A read that began before invalidate() may predate the change.
        if (started === generation) last = { at: startedAt, snapshot };
        return snapshot;
      })
      .finally(() => {
        if (pending === current) pending = undefined;
      });
    pending = current;
    return current;
  };
  return Object.assign(load, {
    invalidate: () => {
      generation += 1;
      last = undefined;
      pending = undefined;
    },
  });
}

function pageLimit(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, NEEDS_PAGE_MAX) : NEEDS_PAGE;
}

/** The first `limit` items of a snapshot, counting the rest in `more`. */
export function pageNowSnapshot(snapshot: NowSnapshot, limit: number = NEEDS_PAGE): NowSnapshot {
  return {
    generatedAt: snapshot.generatedAt,
    needsYou: snapshot.needsYou.slice(0, limit),
    more: Math.max(0, snapshot.needsYou.length + snapshot.more - limit),
    running: snapshot.running,
    limit,
  };
}

export function createNowRoutes(load: () => Promise<NowSnapshot> = createNowLoader()): WebRoute[] {
  return [{
    path: "/api/now",
    kind: "api",
    handler: async (request, response) => {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" });
        return;
      }
      try {
        const limit = pageLimit(new URL(request.url ?? "/", "http://localhost").searchParams.get("limit"));
        writeJson(response, 200, pageNowSnapshot(await load(), limit));
      } catch (error) {
        writeJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    },
  }];
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}
