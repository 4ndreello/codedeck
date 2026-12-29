import type { DatabaseSync } from "node:sqlite";
import { type Session, type SessionStatus, type AgentId, isActiveStatus } from "../core/session.js";
import type { ReasoningEffort } from "../core/driver.js";
import type { FailureInfo } from "../core/errors.js";
import { cachedInInputFor, computeSessionCost, totalTokensFor } from "../core/pricing.js";
import { getPaths } from "../config/paths.js";
import type { UsageQueryParams, UsageQueryResult, UsageMetricBucket, UsageTotals } from "../daemon/protocol.js";
import type { ProjectAlias } from "../core/usage-query.js";

export interface SessionRow {
  id: string;
  run_id: string | null;
  name: string | null;
  agent: string;
  native_session_id: string | null;
  model: string | null;
  status: string;
  repository: string | null;
  cwd: string;
  worktree: string | null;
  branch: string | null;
  base_commit: string | null;
  pid: number | null;
  pid_start_time: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  usage_input_tokens: number | null;
  usage_output_tokens: number | null;
  usage_cached_tokens: number | null;
  usage_cost: number | null;
  last_event: string | null;
  effort: string | null;
  fast: number | null;
  sandbox: string | null;
  dangerously_bypass_approvals_and_sandbox: number | null;
  failure: string | null;
  log_offset: number | null;
  stderr_offset: number | null;
  origin: string | null;
  parent_id: string | null;
  role: string | null;
  pending_message: string | null;
  pending_at: string | null;
  card_id: number | null;
  dismissed_at: string | null;
  retry_at: string | null;
}

interface UsageLegacyRow {
  native_id: string;
  ended_at: string;
  cwd: string | null;
  repository: string | null;
  model: string | null;
  cost: number | null;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
}


function rowToSession(row: SessionRow): Session {
  // `failure` is stored as JSON text; tolerate a corrupt blob rather than
  // losing the whole session row over it.
  let failure: FailureInfo | undefined;
  if (row.failure) {
    try {
      failure = JSON.parse(row.failure) as FailureInfo;
    } catch {}
  }

  return {
    id: row.id,
    runId: row.run_id ?? undefined,
    origin: (row.origin as Session["origin"]) ?? undefined,
    parentId: row.parent_id ?? undefined,
    role: row.role ?? undefined,
    cardId: row.card_id ?? undefined,
    name: row.name ?? undefined,
    agent: row.agent as AgentId,
    nativeSessionId: row.native_session_id ?? undefined,
    model: row.model ?? undefined,
    effort: (row.effort as Session["effort"]) ?? undefined,
    // Stored as INTEGER; normalise to a real boolean so `ps --json` and the
    // resume path never see 0/1/null.
    fast: !!row.fast,
    sandbox: (row.sandbox as Session["sandbox"]) ?? undefined,
    dangerouslyBypassApprovalsAndSandbox: !!row.dangerously_bypass_approvals_and_sandbox,
    status: row.status as SessionStatus,
    repository: row.repository ?? undefined,
    cwd: row.cwd,
    worktree: row.worktree ?? undefined,
    branch: row.branch ?? undefined,
    baseCommit: row.base_commit ?? undefined,
    pid: row.pid ?? undefined,
    pidStartTime: row.pid_start_time ?? undefined,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : undefined,
    usage:
      row.usage_input_tokens != null ||
      row.usage_output_tokens != null ||
      row.usage_cached_tokens != null ||
      row.usage_cost != null
        ? {
            inputTokens: row.usage_input_tokens ?? undefined,
            outputTokens: row.usage_output_tokens ?? undefined,
            cachedTokens: row.usage_cached_tokens ?? undefined,
            cost: row.usage_cost ?? undefined,
          }
        : undefined,
    lastEvent: row.last_event ?? undefined,
    failure,
    pendingMessage: row.pending_message ?? undefined,
    pendingAt: row.pending_at ?? undefined,
    dismissedAt: row.dismissed_at ?? undefined,
    retryAt: row.retry_at ?? undefined,
    logOffset: row.log_offset ?? undefined,
    stderrOffset: row.stderr_offset ?? undefined,
  };
}

/** Window for the default `ps` view: sessions updated within this are "recent". */
export const PS_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

type SessionUpdate = Omit<
  Partial<Session>,
  "completedAt" | "failure" | "lastEvent" | "pid" | "pidStartTime" | "nativeSessionId" | "effort" | "retryAt"
> & {
  completedAt?: Date | null;
  failure?: FailureInfo | null;
  lastEvent?: string | null;
  pid?: number | null;
  pidStartTime?: string | null;
  nativeSessionId?: string | null;
  effort?: ReasoningEffort | null;
  retryAt?: string | null;
};

export class AmbiguousSessionIdError extends Error {
  readonly code = "SESSION_AMBIGUOUS";

  constructor(readonly prefix: string, readonly candidates: string[]) {
    super(`Ambiguous session ID "${prefix}". Matches: ${candidates.join(", ")}`);
    this.name = "AmbiguousSessionIdError";
  }
}

export class SessionStore {
  constructor(private db: DatabaseSync) {}

  create(session: Session): void {
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        id, name, agent, native_session_id, model, status,
        repository, cwd, worktree, branch, base_commit, pid,
        pid_start_time, created_at, updated_at, completed_at,
        usage_input_tokens, usage_output_tokens, usage_cached_tokens, usage_cost,
        last_event, effort, fast, sandbox, dangerously_bypass_approvals_and_sandbox, failure, log_offset, stderr_offset,
        run_id, origin, pending_message, pending_at, parent_id, role, card_id, dismissed_at,
        retry_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?
      )
    `);
    stmt.run(
      session.id,
      session.name ?? null,
      session.agent,
      session.nativeSessionId ?? null,
      session.model ?? null,
      session.status,
      session.repository ?? null,
      session.cwd,
      session.worktree ?? null,
      session.branch ?? null,
      session.baseCommit ?? null,
      session.pid ?? null,
      session.pidStartTime ?? null,
      session.createdAt.toISOString(),
      session.updatedAt.toISOString(),
      session.completedAt ? session.completedAt.toISOString() : null,
      session.usage?.inputTokens ?? null,
      session.usage?.outputTokens ?? null,
      session.usage?.cachedTokens ?? null,
      session.usage?.cost ?? null,
      session.lastEvent ?? null,
      session.effort ?? null,
      session.fast ? 1 : 0,
      session.sandbox ?? null,
      session.dangerouslyBypassApprovalsAndSandbox ? 1 : 0,
      session.failure ? JSON.stringify(session.failure) : null,
      session.logOffset ?? null,
      session.stderrOffset ?? null,
      session.runId ?? null,
      session.origin ?? null,
      session.pendingMessage ?? null,
      session.pendingAt ?? null,
      session.parentId ?? null,
      session.role ?? null,
      session.cardId ?? null,
      session.dismissedAt ?? null,
      session.retryAt ?? null,
    );
  }

  get(id: string): Session | null {
    const exact = this.getExact(id);
    if (exact) return exact;
    const normalizedId = id.toLowerCase();
    if (normalizedId !== id) {
      const normalizedExact = this.getExact(normalizedId);
      if (normalizedExact) return normalizedExact;
    }
    if (normalizedId.length === 0) return null;

    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE substr(id, 1, length(?)) = ? ORDER BY id`,
    ).all(normalizedId, normalizedId) as unknown as SessionRow[];
    if (rows.length === 0) return null;
    if (rows.length > 1) throw new AmbiguousSessionIdError(normalizedId, rows.map((row) => row.id));
    return rowToSession(rows[0]!);
  }

  getExact(id: string): Session | null {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  list(limit = 50, includeAll = false): Session[] {
    if (includeAll) {
      const rows = this.db.prepare(
        `SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?`,
      ).all(limit) as unknown as SessionRow[];
      return rows.map(rowToSession);
    }
    const cutoff = new Date(Date.now() - PS_RECENT_WINDOW_MS).toISOString();
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE status IN ('starting','working','needs_input','idle') OR updated_at >= ? ORDER BY updated_at DESC LIMIT ?`,
    ).all(cutoff, limit) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  /** Rows excluded from the default `ps` view by the 24h window (LIMIT truncation excluded). */
  countHiddenByWindow(): number {
    const cutoff = new Date(Date.now() - PS_RECENT_WINDOW_MS).toISOString();
    const row = this.db.prepare(
      `SELECT COUNT(*) AS count FROM sessions WHERE status NOT IN ('starting','working','needs_input','idle') AND updated_at < ?`,
    ).get(cutoff) as unknown as { count: number };
    return row.count;
  }

  listActive(): Session[] {
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE status IN ('starting','working','needs_input','idle') ORDER BY updated_at DESC`,
    ).all() as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  // Both read any active row, not only `idle`: a retry that lost its store
  // half way leaves the row `working` with `retry_at` still set, and only the
  // scheduler can pick it up. One really under way is held by its locks.
  /** Sessions waiting out a usage limit whose time is up at `now`, oldest first. */
  listRetryDue(now: Date): Session[] {
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE status IN ('starting','working','needs_input','idle') AND retry_at <= ? ORDER BY retry_at ASC`,
    ).all(now.toISOString()) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  /** When the next waiting session is due (ms), or undefined when none waits. */
  nextRetryAt(): number | undefined {
    const row = this.db.prepare(
      `SELECT MIN(retry_at) AS at FROM sessions WHERE status IN ('starting','working','needs_input','idle')`,
    ).get() as { at: string | null };
    return row.at === null ? undefined : Date.parse(row.at);
  }

  // Rows the pre-STORE_BUSY event loop failed on a locked SQLite store
  // ("database is locked" was classified UNKNOWN), plus STORE_BUSY rows.
  listStoreBusyFailures(): Session[] {
    const rows = this.db.prepare(`
      SELECT * FROM sessions
      WHERE status = 'failed' AND failure IS NOT NULL
        AND (json_extract(failure, '$.code') = 'STORE_BUSY'
          OR json_extract(failure, '$.detail') LIKE '%database is locked%')
      ORDER BY updated_at DESC
    `).all() as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  getByRunId(runId: string): Session[] {
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE run_id = ? ORDER BY updated_at DESC`,
    ).all(runId) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  /** Every session under this one, a parent always before its children. */
  listDescendants(id: string): Session[] {
    const rows = this.db.prepare(`
      WITH RECURSIVE tree(id, depth) AS (
        SELECT id, 1 FROM sessions WHERE parent_id = ?
        UNION SELECT sessions.id, tree.depth + 1 FROM sessions
          INNER JOIN tree ON sessions.parent_id = tree.id WHERE tree.depth < 20
      )
      SELECT sessions.* FROM sessions INNER JOIN tree ON tree.id = sessions.id
      ORDER BY tree.depth, sessions.created_at
    `).all(id) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  // Every session of the given cards, with no age window: the board must show
  // sessions older than `ps` hides (BOARD-29), so it reads this and never
  // `list`.
  listByCards(cardIds: number[]): Session[] {
    if (cardIds.length === 0) return [];
    const placeholders = cardIds.map(() => "?").join(", ");
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE card_id IN (${placeholders}) ORDER BY created_at ASC, id ASC`,
    ).all(...cardIds) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  update(id: string, patch: SessionUpdate): void {
    const existing = this.get(id);
    if (!existing) throw new Error(`Session ${id} not found`);
    const now = new Date().toISOString();
    const fields: string[] = [];
    const values: unknown[] = [];

    const map: Record<string, unknown> = {
      name: patch.name,
      agent: patch.agent,
      native_session_id: patch.nativeSessionId,
      model: patch.model,
      status: patch.status,
      repository: patch.repository,
      cwd: patch.cwd,
      worktree: patch.worktree,
      branch: patch.branch,
      base_commit: patch.baseCommit,
      pid: patch.pid === undefined ? undefined : patch.pid ?? null,
      completed_at: patch.completedAt === undefined
        ? undefined
        : patch.completedAt === null
          ? null
          : patch.completedAt.toISOString(),
      usage_input_tokens: patch.usage?.inputTokens,
      usage_output_tokens: patch.usage?.outputTokens,
      usage_cached_tokens: patch.usage?.cachedTokens,
      usage_cost: patch.usage?.cost,
      last_event: patch.lastEvent === undefined ? undefined : patch.lastEvent ?? null,
      effort: patch.effort === undefined ? undefined : patch.effort ?? null,
      fast: patch.fast === undefined ? undefined : patch.fast ? 1 : 0,
      sandbox: patch.sandbox,
      dangerously_bypass_approvals_and_sandbox: patch.dangerouslyBypassApprovalsAndSandbox === undefined ? undefined : patch.dangerouslyBypassApprovalsAndSandbox ? 1 : 0,
      pid_start_time: patch.pidStartTime === undefined ? undefined : patch.pidStartTime ?? null,
      log_offset: patch.logOffset,
      stderr_offset: patch.stderrOffset,
      failure: patch.failure === undefined
        ? undefined
        : patch.failure === null
          ? null
          : JSON.stringify(patch.failure),
      origin: patch.origin,
      pending_message: patch.pendingMessage === undefined ? undefined : (patch.pendingMessage ?? null),
      pending_at: patch.pendingAt === undefined ? undefined : (patch.pendingAt ?? null),
      dismissed_at: patch.dismissedAt === undefined ? undefined : (patch.dismissedAt ?? null),
      retry_at: patch.retryAt === undefined ? undefined : (patch.retryAt ?? null),
    };

    for (const [col, val] of Object.entries(map)) {
      if (val !== undefined) {
        fields.push(`${col} = ?`);
        values.push(val);
      }
    }
    // Always update updated_at unless explicitly set
    if (!fields.includes("updated_at = ?")) {
      fields.push("updated_at = ?");
      values.push(patch.updatedAt ? (patch.updatedAt as Date).toISOString() : now);
    }
    if (fields.length === 0) return;
    values.push(id);
    (this.db.prepare(`UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`) as any).run(...(values as any));
  }

  setStatus(id: string, status: SessionStatus, extra?: SessionUpdate): void {
    const patch: SessionUpdate & { status: SessionStatus } = { status, updatedAt: new Date(), ...extra };
    if (status === "completed" || status === "failed" || status === "stopped" || status === "orphaned" || status === "interrupted") {
      patch.completedAt = new Date();
      // A finished session never comes back by itself.
      patch.retryAt = null;
    }
    this.update(id, patch);
  }

  delete(id: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  findByNativeId(nativeId: string): Session | null {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE native_session_id = ? LIMIT 1`).get(nativeId) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  listOpenByNativeId(nativeId: string): Session[] {
    const rows = this.db.prepare(
      `SELECT * FROM sessions WHERE origin = 'open' AND native_session_id = ? ORDER BY updated_at DESC, id ASC`,
    ).all(nativeId) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  /**
   * The distinct repository/cwd/worktree triples of the rows `queryUsage`
   * would read for `params` (sessions and legacy rows in its date range), so
   * a caller can resolve each path's git remote once before the query.
   */
  usageRowPaths(params: UsageQueryParams = {}): UsageRowPaths[] {
    const { since, until } = resolveUsageDateRange(params);
    const rows = this.db.prepare(`
      SELECT DISTINCT repository, cwd, worktree FROM sessions
      WHERE created_at >= ? AND created_at <= ?
    `).all(since, until) as UsageRowPaths[];
    const hasLegacyTable = this.db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage_legacy'`,
    ).get() !== undefined;
    if (hasLegacyTable) {
      rows.push(...(this.db.prepare(`
        SELECT DISTINCT repository, cwd, NULL AS worktree FROM usage_legacy
        WHERE ended_at >= ? AND ended_at <= ?
      `).all(since, until) as UsageRowPaths[]));
    }
    return rows.map(({ repository, cwd, worktree }) => ({ repository, cwd, worktree }));
  }

  /**
   * `projectAliases` groups the by-repository breakdown; the caller resolves
   * it from config once per query, so the store never reads the config.
   * `remoteProjects` maps a row's repository, cwd or worktree path to its git
   * remote's `owner/repo` (see `queryUsageByProject`): the store stays
   * synchronous and never runs git.
   */
  queryUsage(
    params: UsageQueryParams = {},
    options: { projectAliases?: readonly ProjectAlias[]; remoteProjects?: ReadonlyMap<string, string | null> } = {},
  ): UsageQueryResult {
    const projectAliases = options.projectAliases ?? [];
    const remoteProjects = options.remoteProjects;
    const { since, until } = resolveUsageDateRange(params);

    const rows = this.db.prepare(`
      SELECT 
        id, run_id, name, agent, model, status,
        repository, cwd, worktree,
        created_at, updated_at, completed_at,
        usage_input_tokens, usage_output_tokens, usage_cached_tokens, usage_cost, origin
      FROM sessions
      WHERE created_at >= ? AND created_at <= ?
      ORDER BY created_at ASC
    `).all(since, until) as Array<{
      id: string;
      run_id: string | null;
      name: string | null;
      agent: string;
      model: string | null;
      status: string;
      repository: string | null;
      cwd: string;
      worktree: string | null;
      created_at: string;
      updated_at: string;
      completed_at: string | null;
      usage_input_tokens: number | null;
      usage_output_tokens: number | null;
      usage_cached_tokens: number | null;
      usage_cost: number | null;
      origin: string | null;
    }>;
    const hasLegacyTable = this.db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage_legacy'`,
    ).get() !== undefined;
    const legacyRows: UsageLegacyRow[] = hasLegacyTable
      ? this.db.prepare(`
          SELECT native_id, ended_at, cwd, repository, model, cost,
            input_tokens, output_tokens, cached_tokens
          FROM usage_legacy
          WHERE ended_at >= ? AND ended_at <= ?
          ORDER BY ended_at ASC
        `).all(since, until) as unknown as UsageLegacyRow[]
      : [];
    const unknownOpenCostSessionIds = new Set(
      (this.db.prepare(`
        SELECT DISTINCT session_native_links.session_id
        FROM session_native_links
        INNER JOIN sessions ON sessions.id = session_native_links.session_id
        WHERE sessions.origin = 'open'
          AND session_native_links.state IN ('missing', 'no-price')
      `).all() as Array<{ session_id: string }>).map((row) => row.session_id),
    );

    const totals: UsageTotals = {
      sessionCount: 0,
      activeSessionCount: 0,
      completedSessionCount: 0,
      failedSessionCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      costComplete: true,
      sessionsWithoutCost: 0,
    };

    const byDayMap = new Map<string, UsageMetricBucket>();
    const byHourMap = new Map<string, UsageMetricBucket>();
    const byRepoMap = new Map<string, UsageMetricBucket>();
    const byModelMap = new Map<string, UsageMetricBucket>();
    const byAgentMap = new Map<string, UsageMetricBucket>();
    const byRunMap = new Map<string, UsageMetricBucket>();
    const byOriginMap = new Map<string, UsageMetricBucket>();

    const repoFilter = params.repository?.toLowerCase();
    const modelFilter = params.model?.toLowerCase();
    const agentFilter = params.agent;
    const runIdFilter = params.runId;

    const accumulate = (
      map: Map<string, UsageMetricBucket>,
      key: string,
      inputTokens: number,
      outputTokens: number,
      cachedTokens: number,
      totalTokens: number,
      cost: number | null,
      label?: string,
    ) => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = {
          key,
          label: label ?? key,
          sessionCount: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          costComplete: true,
        };
        map.set(key, bucket);
      }
      bucket.sessionCount++;
      bucket.inputTokens += inputTokens;
      bucket.outputTokens += outputTokens;
      bucket.cachedTokens += cachedTokens;
      bucket.totalTokens += totalTokens;
      if (cost === null) {
        bucket.costComplete = false;
      } else {
        bucket.costUsd += cost;
      }
    };

    const usageRows = [
      ...rows.map((row) => ({
        id: row.id,
        runId: row.run_id,
        name: row.name,
        agent: row.agent,
        model: row.model,
        status: row.status,
        repository: row.repository,
        cwd: row.cwd,
        worktree: row.worktree,
        repoSearch: [row.repository, row.cwd, row.worktree].filter(Boolean).join(" "),
        timestamp: row.created_at,
        inputTokens: row.usage_input_tokens ?? 0,
        outputTokens: row.usage_output_tokens ?? 0,
        cachedTokens: row.usage_cached_tokens ?? 0,
        reportedCost: row.usage_cost,
        origin: row.origin === "open" ? "orchestrator" : "worker",
        legacy: false,
      })),
      ...legacyRows.map((row) => ({
        id: undefined,
        runId: null,
        name: null,
        agent: "claude",
        model: row.model,
        status: undefined,
        repository: row.repository,
        cwd: row.cwd ?? "",
        worktree: null,
        repoSearch: [row.repository, row.cwd].filter(Boolean).join(" "),
        timestamp: row.ended_at,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cachedTokens: row.cached_tokens,
        reportedCost: row.cost,
        origin: "orchestrator",
        legacy: true,
      })),
    ];

    const projects = usageRows.map((row) => normalizeProjectName(row, projectAliases, remoteProjects));
    // A filter that is some row's project name is a bucket key (the Usage
    // page filters by the key it shows, and an "owner/repo" or alias name need
    // not occur in any path): match it exactly, so "acme/web" leaves out
    // "acme/web-admin". Any other filter, such as an old basename bookmark,
    // still matches paths and project names as a substring.
    const exactProjectFilter = Boolean(repoFilter)
      && projects.some((project) => project.toLowerCase() === repoFilter);

    for (const [index, row] of usageRows.entries()) {
      if (runIdFilter && row.runId !== runIdFilter) continue;
      if (agentFilter && row.agent !== agentFilter) continue;
      if (modelFilter && (!row.model || !row.model.toLowerCase().includes(modelFilter))) continue;
      const project = projects[index];
      if (repoFilter) {
        const matches = exactProjectFilter
          ? project.toLowerCase() === repoFilter
          : row.repoSearch.toLowerCase().includes(repoFilter) || project.toLowerCase().includes(repoFilter);
        if (!matches) continue;
      }

      const { inputTokens, outputTokens, cachedTokens } = row;
      const totalTokens = totalTokensFor(row.agent, { inputTokens, outputTokens, cachedTokens });
      const calculatedCost = row.legacy
        ? row.reportedCost
        : computeSessionCost({
            model: row.model,
            cachedInInput: cachedInInputFor(row.agent),
            reportedCost: row.reportedCost,
            usage: { inputTokens, outputTokens, cachedTokens },
          });
      const cost = row.id && unknownOpenCostSessionIds.has(row.id) ? null : calculatedCost;

      totals.sessionCount++;
      if (row.status && isActiveStatus(row.status as SessionStatus)) totals.activeSessionCount++;
      if (row.status === "completed") totals.completedSessionCount++;
      if (row.status === "failed") totals.failedSessionCount++;
      totals.inputTokens += inputTokens;
      totals.outputTokens += outputTokens;
      totals.cachedTokens += cachedTokens;
      totals.totalTokens += totalTokens;
      if (cost === null) {
        totals.costComplete = false;
        totals.sessionsWithoutCost++;
      } else {
        totals.costUsd += cost;
      }

      const d = new Date(row.timestamp);
      const dayKey = String(d.getFullYear()) + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      accumulate(byDayMap, dayKey, inputTokens, outputTokens, cachedTokens, totalTokens, cost);
      accumulate(byHourMap, dayKey + " " + String(d.getHours()).padStart(2, "0"), inputTokens, outputTokens, cachedTokens, totalTokens, cost);
      accumulate(byRepoMap, project, inputTokens, outputTokens, cachedTokens, totalTokens, cost);
      accumulate(byModelMap, row.model || "unknown", inputTokens, outputTokens, cachedTokens, totalTokens, cost);
      accumulate(byAgentMap, row.agent, inputTokens, outputTokens, cachedTokens, totalTokens, cost);
      if (row.runId) {
        accumulate(
          byRunMap,
          row.runId,
          inputTokens,
          outputTokens,
          cachedTokens,
          totalTokens,
          cost,
          row.name ? row.name + " (" + row.runId.slice(0, 8) + ")" : row.runId.slice(0, 8),
        );
      }
      accumulate(byOriginMap, row.origin, inputTokens, outputTokens, cachedTokens, totalTokens, cost);
    }

    const sortDescending = (a: UsageMetricBucket, b: UsageMetricBucket) => {
      if (b.costUsd !== a.costUsd) return b.costUsd - a.costUsd;
      return b.totalTokens - a.totalTokens;
    };

    const byDay = [...byDayMap.values()].sort((a, b) => a.key.localeCompare(b.key));
    const byHour = [...byHourMap.values()].sort((a, b) => a.key.localeCompare(b.key));
    const byRepository = [...byRepoMap.values()].sort(sortDescending);
    const byModel = [...byModelMap.values()].sort(sortDescending);
    const byAgent = [...byAgentMap.values()].sort(sortDescending);
    const byRun = [...byRunMap.values()].sort(sortDescending);
    const byOrigin = [...byOriginMap.values()].sort(sortDescending);

    return {
      range: {
        period: params.period,
        since,
        until,
      },
      totals,
      byDay,
      byHour,
      byRepository,
      byModel,
      byAgent,
      byRun,
      byOrigin,
    };
  }
}

export function resolveUsageDateRange(params: UsageQueryParams = {}): { since: string; until: string } {
  const now = new Date();
  let sinceDate: Date;
  let untilDate: Date;
  if (params.until) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(params.until)) {
      untilDate = new Date(`${params.until}T23:59:59.999Z`);
    } else {
      untilDate = new Date(params.until);
    }
  } else {
    untilDate = now;
  }

  if (params.since) {
    sinceDate = new Date(params.since);
  } else if (params.period === "today") {
    sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  } else if (params.period === "3d") {
    sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 0, 0, 0, 0);
  } else if (params.period === "7d") {
    sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
  } else if (params.period === "30d") {
    sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 0, 0, 0, 0);
  } else if (params.period === "all") {
    sinceDate = new Date(0);
  } else {
    // Default to today
    sinceDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  }

  return {
    since: sinceDate.toISOString(),
    until: untilDate.toISOString(),
  };
}

// A loop, not /\/+$/: an end-anchored quantifier retries from every slash,
// which is quadratic on a long run of them.
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

// Worktrees live under <CODEDECK_DIR>/worktrees/<repo-hash>/<session>. That
// root says nothing about the project, and its "codedeck" would match a
// configured "codedeck" alias for every worktree run, so drop it and keep the
// <repo-hash>/<session> tail (a repo hash can itself be an alias pattern). The
// default root is matched too, for rows written before CODEDECK_DIR changed.
const DEFAULT_WORKTREE_ROOT = ".codedeck/worktrees/";

export function worktreeRoots(): string[] {
  const configured = `${stripTrailingSlashes(getPaths().worktreesDir.replaceAll("\\", "/"))}/`;
  return [configured, DEFAULT_WORKTREE_ROOT];
}

/** The <repo-hash>/<session> tail of a path under a worktree root, or null. */
export function worktreeTail(value: string, roots: string[]): string | null {
  const normalized = value.replaceAll("\\", "/");
  for (const root of roots) {
    const index = normalized.indexOf(root);
    if (index !== -1) return normalized.slice(index + root.length);
  }
  return null;
}

export type UsageRowPaths = { repository?: string | null; cwd?: string | null; worktree?: string | null };

/**
 * The git remote project (`owner/repo`) of a usage row: the first of its
 * repository, cwd and worktree that `remoteProjects` resolves.
 */
export function remoteProjectOf(
  row: UsageRowPaths,
  remoteProjects: ReadonlyMap<string, string | null> | undefined,
): string | null {
  if (!remoteProjects) return null;
  for (const value of [row.repository, row.cwd, row.worktree]) {
    const project = value ? remoteProjects.get(value) : undefined;
    if (project) return project;
  }
  return null;
}

/**
 * The project a usage row is counted under. `aliases` (config
 * `projectAliases`) are tried first, in order: the first with a pattern that
 * occurs in the row's repository, cwd, worktree or remote project wins. Each
 * field is checked on its own, with "/" separators on both sides, so a pattern
 * cannot span two fields and `acme/` also matches a Windows `C:\src\acme\web`.
 * With none matching, the row's git remote (`owner/repo`, from
 * `remoteProjects`) names it, so a main checkout and all its worktrees count
 * as one project. Without a remote, the name comes from the repository, then
 * the cwd.
 */
export function normalizeProjectName(
  row: UsageRowPaths,
  aliases: readonly ProjectAlias[] = [],
  remoteProjects?: ReadonlyMap<string, string | null>,
): string {
  const roots = worktreeRoots();
  const remote = remoteProjectOf(row, remoteProjects);
  if (aliases.length > 0) {
    const fields = [row.repository, row.cwd, row.worktree]
      .filter((value): value is string => Boolean(value))
      .map((value) => worktreeTail(value, roots) ?? value.replaceAll("\\", "/"));
    if (remote) fields.push(remote);
    for (const alias of aliases) {
      const hit = alias.match.some((pattern) => {
        const needle = pattern.replaceAll("\\", "/");
        return fields.some((field) => field.includes(needle));
      });
      if (hit) return alias.name;
    }
  }
  if (remote) return remote;

  // Windows paths arrive with backslashes; the matching below speaks "/".
  const repository = row.repository?.replaceAll("\\", "/");

  // If explicit repository exists and is not a worktree folder
  if (repository && worktreeTail(repository, roots) === null) {
    const clean = stripTrailingSlashes(repository);
    const parts = clean.split("/");
    return parts[parts.length - 1] || clean;
  }

  const cwd = (row.cwd || "").replaceAll("\\", "/");
  // Only a worktree path to go on (a run started inside another session's
  // worktree): its <repo-hash> segment is the one stable per-repo name; the
  // basename would be a session id.
  for (const value of [repository, cwd]) {
    const repoHash = value ? worktreeTail(value, roots)?.split("/")[0] : undefined;
    if (repoHash) return repoHash;
  }
  const wtMatch = cwd.match(/(.*?)(?:\.worktrees|-wt)(?:\/.*)?$/);
  if (wtMatch && wtMatch[1]) {
    const parts = stripTrailingSlashes(wtMatch[1]).split("/");
    return parts[parts.length - 1] || wtMatch[1];
  }

  const cleanCwd = stripTrailingSlashes(cwd);
  const parts = cleanCwd.split("/");
  return parts[parts.length - 1] || "other";
}
