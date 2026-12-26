import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { Database } from "../store/database.js";
import { AmbiguousSessionIdError, SessionStore } from "../store/sessions.js";
import { EventStore } from "../store/events.js";
import { ClaimsStore } from "../store/claims.js";
import { BoardStore, CardArchivedError } from "../store/board.js";
import { handleBoardRequest } from "./board-handlers.js";
import { CooldownStore, cooldownProvider } from "../store/cooldowns.js";
import { NightStore, type Night, type NightOutcome } from "../store/nights.js";
import { NightRunner, type NightWorker } from "./night.js";
import { handleNightRequest } from "./night-handlers.js";
import { checkNight, dropNightGuard, nightGuardEnv } from "./night-guard.js";
import { getPaths, ensureDirs } from "../config/paths.js";
import { createIpcServer } from "./ipc.js";
import { acquireInstanceLock, type InstanceLock } from "./instance-lock.js";
import type { IpcRequest, IpcResponse, UsageQueryParams, WebEnsureParams, WebEnsureResult } from "./protocol.js";
import { WebEnsureError, WebSupervisor, type WebSupervisorOptions } from "./web-supervisor.js";
import { getRegistry } from "../drivers/registry.js";
import { isActiveStatus, isTerminalStatus, isWaitingOnLimit, liveStatus, normalizeAgentId, type AgentId, type Session, type SessionStatus } from "../core/session.js";
import { parseSandbox, type AgentDriver, type CodexSandbox, type DriverSession } from "../core/driver.js";
import { generateSessionId } from "../core/session.js";
import { getGitInfo } from "../git/repository.js";
import { RemoteProjectResolver } from "../git/remote-project.js";
import { queryUsageByProject } from "../store/usage-projects.js";
import { createWorktree } from "../git/worktree.js";
import { getDiff } from "../git/diff.js";
import {
  killTree,
  pidIdentity,
  predatesBoot,
  processAlive,
  processStartTime,
  shutdownIsSignaled,
  sleep,
  startTimeSupported,
  type PidIdentity,
} from "../utils/process.js";
import { execFileAsync } from "../utils/exec.js";
import {
  forgetSessionProcess,
  readSessionProcessMetadata,
  rotateSessionLogs,
  type SessionProcessMetadata,
} from "../drivers/session-runtime.js";
import { withSchemaVersion, type AgentEvent, type SessionFallbackEvent, type SessionWaitingEvent } from "../core/events.js";
import {
  loadConfig,
  resolveCooldownMinutes,
  resolveDefaultSandbox,
  resolveLimitRetry,
  resolveProjectAliases,
  resolveRoleTiers,
  type CodedeckConfig,
  type RoleTier,
} from "../config/config.js";
import { buildAutoResumePrompt, isAutoResumeEligible } from "./auto-resume.js";
import {
  buildFallbackPrompt,
  deriveTierProgress,
  extractTaskPrompt,
  exhaustedTierFailure,
  findPendingBootFallback,
  nextFallbackTier,
  pickStartingTier,
  rawPromptOf,
  resolveTierStart,
  type NextFallbackTierPlan,
  type PendingBootFallback,
  type SkippedTier,
} from "./fallback.js";
import {
  CONTINUATION_RAW,
  LimitRetryScheduler,
  buildLimitRetryPrompt,
  isOverdue,
  ownReset,
  planLimitWait,
  planLimitWake,
  readLimitStreak,
  waitingEvent,
  type LimitWait,
} from "./limit-retry.js";
import { invalidWebHostMessage, resolveWebHost } from "../config/web-host.js";
import { invalidWebPortMessage, resolveWebPort } from "../config/web-port.js";
import { classifyFailure, errorMessage, isStoreBusy, CodedeckError, type FailureInfo } from "../core/errors.js";
import { parseRole, resolvePluginDir, resolveRolePrompt } from "../core/roles.js";
import { getCachedOrDiscoverModels, type HarnessModels } from "../core/models.js";
import { readCodexQuota, spentWindowReset } from "../core/quota.js";
import { aggregateRunUsage } from "../core/run-usage.js";
import { UsageLedger } from "../store/usage-ledger.js";
import { openSourceKey, workerSourceKey } from "../core/usage-source.js";
import { NativeLinkStore } from "../store/native-links.js";
import {
  consumeTranscriptChunk,
  findTranscript,
  readTranscriptUsage,
  TRANSCRIPT_CHUNK_LIMIT_BYTES,
  type IncrementalTranscriptState,
} from "../core/claude-transcript.js";

// Daemon's view of power readiness for the doctor IPC result (field names
// fixed by cross-worker contract; the CLI falls back to local detection
// when the daemon is unreachable).
function powerServiceInstalled(): boolean {
  try {
    return fs.existsSync(path.join(os.homedir(), ".config", "systemd", "user", "codedeck.service"));
  } catch {
    return false;
  }
}

function resolveRequestSandbox(value: unknown): CodexSandbox | undefined {
  try {
    return typeof value === "string" ? parseSandbox(value) : undefined;
  } catch {
    return undefined;
  }
}

/** Rows `session.list` returns: 100 unless the caller asks for 1 to 1000. */
export function sessionListLimit(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? Math.min(value, 1000) : 100;
}

// Read-boundary liveness: serve a corpse as "dead" (same rule `ps` shows)
// instead of the stale stored "working". Returns the same object when no
// correction applies, so callers can skip copies; never mutates the store.
function withLiveStatus(s: Session): Session {
  if (s.pid == null) return s;
  const status = liveStatus(s.status, s.pid, processAlive(s.pid));
  return status === s.status ? s : { ...s, status: status as Session["status"] };
}

// Send-queue cap: bytes, matching MAX_SEND_BODY_BYTES on the web route.
const MAX_SEND_MESSAGE_BYTES = 64 * 1024;
// How long a harness may take to exit after the end of its turn before the
// daemon, wanting the next one, ends it.
const EXIT_GRACE_MS = 10_000;
// session.logs returns the newest events: a long session must show its end
// (and its terminal frame, which `run` looks for), not its first page.
const LOGS_TAIL_LIMIT = 1000;

interface LiveTranscriptCursor extends IncrementalTranscriptState {
  byteOffset: number;
  device: number;
  inode: number;
}

function validateSendMessage(raw: unknown): { message: string } | { code: string; error: string } {
  if (typeof raw !== "string") return { code: "INVALID", error: "message required" };
  const message = raw.trim();
  if (!message) return { code: "INVALID", error: "message required" };
  if (Buffer.byteLength(message, "utf8") > MAX_SEND_MESSAGE_BYTES) {
    return { code: "INVALID", error: "message too large" };
  }
  return { message };
}

function sessionPidIdentity(s: Session): PidIdentity {
  // Through the imported bindings, so a test spying on them steers this too.
  const identity = pidIdentity(s.pid, s.pidStartTime, { alive: processAlive, startTime: processStartTime });
  return identity === "unknown" && rebootedSince(s) ? "gone" : identity;
}

// Where start times cannot be read, a reboot is the one thing that still
// proves a live PID is not the recorded process. Linux compares start times.
function rebootedSince(s: Session): boolean {
  return !startTimeSupported() && predatesBoot(s.updatedAt);
}

// A driver start that rejects before any harness output is a spawn failure:
// the binary is missing, not executable, or not found on the path. Without
// this the generic classifier reports UNKNOWN/harness, and an agent retries
// the prompt instead of fixing the environment. E2BIG is the kernel refusing
// the argv (Linux caps one argument at 128 KiB, and prompts travel as argv):
// spawn throws it synchronously, and the same prompt fails the same way again.
// ENAMETOOLONG is the same refusal on Windows (32 KiB for the command line).
const SPAWN_ERROR_CODES = new Set(["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ENOEXEC", "E2BIG", "ENAMETOOLONG"]);
const NON_RETRYABLE_SPAWN_CODES = new Set(["ENOENT", "E2BIG", "ENAMETOOLONG"]);

export function classifyStartFailure(error: unknown): FailureInfo {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code !== undefined && SPAWN_ERROR_CODES.has(code)) {
    return {
      code: "SPAWN_FAILED",
      blame: "infra",
      retryable: !NON_RETRYABLE_SPAWN_CODES.has(code),
      detail: errorMessage(error).slice(0, 300),
    };
  }
  return classifyFailure(errorMessage(error));
}

// Whether the recorded PID may still be this session's harness. A recycled
// PID must not block a legitimate resume. Where the platform cannot read
// start times (Windows, macOS) a live PID is "unknown". It counts as live
// only while the session could still own it: an active or orphaned row
// whose exit this daemon has not seen. Blocking a resume there is
// recoverable, a second harness on the same session is not. A finished row
// keeps its pid, and Windows hands PIDs out again within minutes, so
// trusting "unknown" there would queue every follow-up behind a stranger.
// Killing is gated separately, never on "unknown".
export function livePidIdentity(s: Session, exitObserved = false): boolean {
  const identity = sessionPidIdentity(s);
  if (identity === "match") return true;
  if (identity !== "unknown" || exitObserved) return false;
  return isActiveStatus(s.status) || s.status === "orphaned";
}

export interface WebHost {
  ensure(params: WebEnsureParams): Promise<WebEnsureResult>;
  close(): void;
}

export interface DaemonOptions {
  webSupervisor?: WebHost;
  /** Spawn used by the default supervisor; tests replace the real child process. */
  spawnWebChild?: WebSupervisorOptions["spawnChild"];
}

// Backoff for a busy store in the event loop; capped, never given up while
// the daemon runs (see persistDriverEvent).
const STORE_BUSY_RETRY_BASE_MS = 25;
const STORE_BUSY_RETRY_MAX_MS = 2000;
// How far a frame's own date may be past the last write of its log.
const LOG_CLOCK_SLACK_MS = 1000;

function firstTurnHasRawPrompt(events: readonly AgentEvent[]): boolean {
  return rawPromptOf(events.find((event) => event.type === "turn.started")) !== undefined;
}

function recordedIdentity(left: SessionProcessMetadata): PidIdentity {
  return pidIdentity(left.pid, left.pidStartTime, { alive: processAlive, startTime: processStartTime });
}

function lastWriteOf(files: readonly string[]): Date {
  const times = files.map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  return new Date(Math.max(...times));
}

// The tiers a session may move to on its own; none without a role.
function roleTiersOf(session: Session, config: CodedeckConfig): RoleTier[] {
  return session.role ? resolveRoleTiers(parseRole(session.role), config) : [];
}

function appendDaemonLog(line: string): void {
  try {
    fs.appendFileSync(getPaths().daemonLog, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

class Daemon {
  private db: Database;
  private sessions: SessionStore;
  private events: EventStore;
  private claims: ClaimsStore;
  private board: BoardStore;
  private cooldowns: CooldownStore;
  private nights: NightStore;
  private usageLedger: UsageLedger;
  private nativeLinks: NativeLinkStore;
  // Git remote of each path the usage query groups by, cached for the
  // daemon's life (10 min per answer) because the Usage page polls it.
  private remoteProjects = new RemoteProjectResolver();
  private registry = getRegistry();
  private server?: net.Server;
  private boundPaths?: { sock: string; pid: string };
  private subscribers = new Map<string, Set<net.Socket>>(); // sessionId -> sockets
  private startTime = Date.now();
  private startupReconcilePromise: Promise<void> = Promise.resolve();
  private sessionLocks = new Set<string>();
  private autoResumeStarted = false;
  // Logs recover() is still draining for harnesses that are already gone.
  private readonly recoveryDrains: Promise<void>[] = [];
  private reservedSessionIds = new Set<string>();
  // Sessions recover() revived from a store-busy failure: the sequence the
  // drain starts after, and the log mtime when the harness is already dead.
  private healing = new Map<string, { fromSequence: number; endedAt?: Date }>();
  // Sessions whose harness died while no daemon ran, with the last time it
  // wrote: what recovery reads from that log happened then, not now.
  private deadLogEnds = new Map<string, Date>();
  // Due sessions already reported as held back by their old harness.
  private heldRetries = new Set<string>();
  // Usage limit retries between taking the session lock and letting go of it.
  // `cancelled` calls off one whose harness has not started yet.
  private limitRetries = new Map<string, { cancelled: boolean; settled: Promise<void> }>();
  // Sessions currently switching harness tiers on USAGE_LIMIT. Tracked
  // separately from sessionLocks so session.stop can cancel an in-flight switch.
  private fallbackInFlight = new Set<string>();
  private cancellingFallback = new Set<string>();
  private pendingDriverStarts = new Set<Promise<void>>();
  // Wakes the sessions waiting out a usage limit. Who waits, and until when,
  // is on the session rows, so nothing here needs saving or cancelling.
  private readonly limitRetry = new LimitRetryScheduler({
    nextDueAt: () => this.shuttingDown ? undefined : this.sessions.nextRetryAt(),
    fireDue: (now) => {
      if (this.shuttingDown) return;
      for (const session of this.sessions.listRetryDue(now)) void this.retryAfterLimit(session.id);
    },
    onError: (error) => appendDaemonLog(`usage limit retry check failed: ${errorMessage(error)}`),
  });
  // Keeps the orchestrator of every `codedeck night` going until its time.
  private readonly nightRunner = new NightRunner({
    running: () => this.nights.listRunning(),
    session: (id) => this.sessions.getExact(id),
    workers: (id, all) => this.nightWorkers(id, all),
    wake: (id, message, restart) => this.wakeSession(id, message, restart),
    // Insists: a turn left unrecorded would be opened again.
    recordTurn: async (id, turn) => { await this.writeWhenFree(() => this.nights.recordTurn(id, turn)); },
    stop: async (id) => {
      const s = this.sessions.getExact(id);
      if (s && isTerminalStatus(s.status)) await this.endLimitedTurn(s);
      else await this.requestSelf("session.stop", { id });
    },
    finish: (night, outcome, summary) => this.finishNight(night, outcome, summary),
    log: appendDaemonLog,
  });
  // Power-shutdown state. `shuttingDown` is set synchronously by the signal
  // handler so concurrent handleRequest calls are refused during the drain.
  private shuttingDown = false;
  // Exactly-once drain: concurrent handleShutdown callers share one promise.
  private shutdownPromise: Promise<void> | null = null;
  // Supervisor of the web console child, created on the first web.ensure.
  private web?: WebHost;
  private readonly spawnWebChild?: WebSupervisorOptions["spawnChild"];
  private inFlightModels = new Map<string, Promise<HarnessModels[]>>();
  private inFlightOpenUsageReconciliations = new Map<string, Promise<boolean>>();
  private liveTranscriptCursors = new Map<string, LiveTranscriptCursor>();
  private liveTranscriptQueues = new Map<string, Promise<void>>();

  private async withLiveTranscriptLock<T>(nativeId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.liveTranscriptQueues.get(nativeId) ?? Promise.resolve();
    let unlock!: () => void;
    const current = new Promise<void>((resolve) => { unlock = resolve; });
    this.liveTranscriptQueues.set(nativeId, current);

    await previous;
    try {
      return await operation();
    } finally {
      unlock();
      if (this.liveTranscriptQueues.get(nativeId) === current) {
        this.liveTranscriptQueues.delete(nativeId);
      }
    }
  }

  private async ingestLiveTranscript(
    sessionId: string,
    nativeId: string,
    suppliedPath: string,
  ): Promise<string[]> {
    return this.withLiveTranscriptLock(nativeId, async () => {
      const isActiveClaudeOpenRow = () => {
        const session = this.sessions.get(sessionId);
        return session?.origin === "open" && session.agent === "claude" && isActiveStatus(session.status);
      };
      if (!isActiveClaudeOpenRow()) return [];

      let resolvedPath: string;
      let stat: fs.Stats;
      try {
        const projectsRoot = await fs.promises.realpath(path.join(os.homedir(), ".claude", "projects"));
        resolvedPath = await fs.promises.realpath(suppliedPath);
        const relativePath = path.relative(projectsRoot, resolvedPath);
        if (
          relativePath === "" ||
          relativePath === ".." ||
          relativePath.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relativePath) ||
          path.basename(resolvedPath) !== `${nativeId}.jsonl`
        ) return [];

        stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) return [];
      } catch {
        return [];
      }

      let file: fs.promises.FileHandle;
      try {
        file = await fs.promises.open(resolvedPath, "r");
      } catch {
        return [];
      }

      try {
        if (!isActiveClaudeOpenRow()) return [];

        let previous: string[] = [];
        try {
          previous = this.nativeLinks.link(sessionId, nativeId).previous;

          const saved = this.liveTranscriptCursors.get(nativeId);
          const reset = saved !== undefined &&
            (saved.device !== stat.dev || saved.inode !== stat.ino || stat.size < saved.byteOffset);
          const state: IncrementalTranscriptState = {
            pendingLine: reset ? new Uint8Array() : saved?.pendingLine ?? new Uint8Array(),
            discardUntilNewline: reset ? false : saved?.discardUntilNewline ?? false,
            inputTokens: saved?.inputTokens ?? 0,
            outputTokens: saved?.outputTokens ?? 0,
            cachedTokens: saved?.cachedTokens ?? 0,
            seenMessageKeys: saved?.seenMessageKeys ?? new Set<string>(),
          };
          const byteOffset = reset ? 0 : saved?.byteOffset ?? 0;
          const bytesToRead = Math.min(TRANSCRIPT_CHUNK_LIMIT_BYTES, Math.max(0, stat.size - byteOffset));
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = bytesToRead === 0
            ? { bytesRead: 0 }
            : await file.read(buffer, 0, bytesToRead, byteOffset);
          const nextState = consumeTranscriptChunk(state, buffer.subarray(0, bytesRead));
          if (!isActiveClaudeOpenRow()) return previous;

          const db = this.db.getHandle();
          db.exec("BEGIN");
          try {
            this.usageLedger.observe(sessionId, openSourceKey(nativeId), {
              inputTokens: nextState.inputTokens,
              outputTokens: nextState.outputTokens,
              cachedTokens: nextState.cachedTokens,
            });
            db.exec("COMMIT");
          } catch {
            try { db.exec("ROLLBACK"); } catch {}
            return previous;
          }
          this.liveTranscriptCursors.set(nativeId, {
            ...nextState,
            byteOffset: byteOffset + bytesRead,
            device: stat.dev,
            inode: stat.ino,
          });
          return previous;
        } catch { return previous; }
      } finally {
        await file.close().catch(() => {});
      }
    });
  }

  private queueOpenUsageReconciliation(sessionId: string, nativeIds: readonly string[]): void {
    const uniqueIds = [...new Set(nativeIds)];
    const keyFor = (nativeId: string) => JSON.stringify([sessionId, nativeId]);
    const pendingIds = uniqueIds.filter((nativeId) =>
      !this.inFlightOpenUsageReconciliations.has(keyFor(nativeId)));
    if (pendingIds.length === 0) return;

    const keys = pendingIds.map(keyFor);
    const reconciliation = Promise.resolve().then(() =>
      this.reconcileOpenUsageSafely(sessionId, pendingIds));
    for (const key of keys) this.inFlightOpenUsageReconciliations.set(key, reconciliation);

    const clearInFlight = () => {
      for (const key of keys) {
        if (this.inFlightOpenUsageReconciliations.get(key) === reconciliation) {
          this.inFlightOpenUsageReconciliations.delete(key);
        }
      }
    };
    void reconciliation.then(clearInFlight, clearInFlight);
  }

  private async cleanupReleasedTranscriptCursors(sessionId: string): Promise<void> {
    const nativeIds = new Set(this.nativeLinks.linksFor([sessionId]).map((link) => link.nativeId));
    await Promise.all([...nativeIds].map((nativeId) => this.withLiveTranscriptLock(nativeId, async () => {
      const activeClaudeOpenIds = this.sessions.listActive()
        .filter((session) => session.origin === "open" && session.agent === "claude")
        .map((session) => session.id);
      const stillActive = this.nativeLinks.linksFor(activeClaudeOpenIds)
        .some((link) => link.nativeId === nativeId);
      if (!stillActive) this.liveTranscriptCursors.delete(nativeId);
    })));
  }

  private queueReleasedTranscriptCursorCleanup(sessionId: string): void {
    queueMicrotask(() => {
      void this.cleanupReleasedTranscriptCursors(sessionId).catch((error) => {
        const detail = errorMessage(error);
        try {
          fs.appendFileSync(
            getPaths().daemonLog,
            `[${new Date().toISOString()}] usage cursor cleanup failed session=${sessionId}: ${detail}\n`,
          );
        } catch {}
      });
    });
  }

  private async fetchModels(agent?: AgentId, refresh?: boolean): Promise<HarnessModels[]> {
    const key = `${agent || "all"}:${Boolean(refresh)}`;
    const existing = this.inFlightModels.get(key);
    if (existing) return existing;

    const promise = getCachedOrDiscoverModels(this.registry, { agent, refresh }).finally(() => {
      this.inFlightModels.delete(key);
    });

    this.inFlightModels.set(key, promise);
    return promise;
  }

  constructor(options: DaemonOptions = {}) {
    // A worker of a night may be what brings the next daemon up.
    dropNightGuard(process.env);
    this.web = options.webSupervisor;
    this.spawnWebChild = options.spawnWebChild;
    ensureDirs();
    this.db = new Database();
    const handle = this.db.getHandle();
    this.sessions = new SessionStore(handle);
    this.events = new EventStore(handle);
    this.claims = new ClaimsStore(handle);
    this.board = new BoardStore(handle);
    this.cooldowns = new CooldownStore(handle);
    this.nights = new NightStore(handle);
    this.usageLedger = new UsageLedger(handle);
    this.nativeLinks = new NativeLinkStore(handle);
  }

  async start(): Promise<void> {
    const paths = getPaths();
    const isDead = (session: Session) => !this.pidMayBeLive(session);
    // Recover orphaned sessions
    await this.recover();
    const staleSessionIds = new Set(
      this.nativeLinks.staleOpenRows(isDead).map((session) => session.id),
    );
    const retryableRows = this.db.getHandle().prepare(`
      SELECT DISTINCT sessions.id
      FROM sessions
      INNER JOIN session_native_links ON session_native_links.session_id = sessions.id
      WHERE sessions.origin = 'open'
        AND sessions.agent = 'claude'
        AND sessions.status IN ('completed', 'failed')
        AND session_native_links.reconciled_at IS NULL
    `).all() as Array<{ id: string }>;
    for (const row of retryableRows) staleSessionIds.add(row.id);
    this.startupReconcilePromise = Promise.all(
      [...staleSessionIds].map((sessionId) => this.reconcileOpenUsageSafely(sessionId)),
    ).then(() => {});

    this.server = createIpcServer(async (req, socket) => {
      try {
        await this.handleRequest(req, socket);
      } catch (e) {
        const res: IpcResponse = { id: req.id, error: { code: "INTERNAL", message: errorMessage(e) } };
        try { socket.write(JSON.stringify(res) + "\n"); } catch {}
      }
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.listen(paths.daemonSock, () => resolve());
      this.server!.on("error", reject);
    });
    this.boundPaths = {
      sock: paths.daemonSock,
      pid: paths.daemonPid,
    };

    // Write pid file
    try { fs.writeFileSync(paths.daemonPid, String(process.pid), "utf-8"); } catch {}

    // Graceful power shutdown: exactly-once drain on power signals. SIGHUP
    // covers logout/session teardown. Keep listeners installed so a
    // repeated signal reaches the synchronous shuttingDown guard.
    //
    // No systemd-inhibit delay lock: one only helps a holder that reacts to
    // logind's PrepareForShutdown and then releases it. The drain starts on
    // SIGTERM, which arrives after the delay expires, so the lock stalled
    // every poweroff and suspend for the full InhibitDelayMaxSec for nothing.
    process.on("SIGTERM", () => this.onSignal("SIGTERM"));
    process.on("SIGINT", () => this.onSignal("SIGINT"));
    process.on("SIGHUP", () => this.onSignal("SIGHUP"));

    console.log(`[daemon] listening on ${paths.daemonSock} pid=${process.pid}`);

    // Keep alive
    // Write log
    try {
      fs.appendFileSync(paths.daemonLog, `[${new Date().toISOString()}] daemon started pid=${process.pid}\n`);
    } catch {}

    this.startAutoResume();
    this.limitRetry.arm();
    this.nightRunner.arm();
  }

  private startAutoResume(): void {
    if (this.autoResumeStarted) return;
    this.autoResumeStarted = true;
    const config = loadConfig().autoResume;
    if (config?.enabled !== true) return;
    const maxAgeHours = typeof config.maxAgeHours === "number" && Number.isFinite(config.maxAgeHours)
      ? config.maxAgeHours
      : 24;
    // A session lost to a shutdown nobody signaled turns `interrupted` only
    // once its log is drained, so scan after that.
    void Promise.allSettled(this.recoveryDrains)
      .then(() => this.autoResumeInterruptedSessions(maxAgeHours))
      .catch((error: unknown) => {
        appendDaemonLog(`auto-resume boot scan failed: ${errorMessage(error)}`);
      });
  }

  private nightIsOver(orchestratorId: string | null | undefined): boolean {
    const night = orchestratorId ? this.nights.get(orchestratorId) : undefined;
    return !!night && (night.endedAt !== undefined || Date.now() >= Date.parse(night.until));
  }

  private async autoResumeInterruptedSessions(maxAgeHours: number): Promise<void> {
    const ids = this.db.getHandle().prepare(
      "SELECT id FROM sessions WHERE status = 'interrupted' ORDER BY updated_at ASC",
    ).all() as Array<{ id: string }>;
    for (const { id } of ids) {
      if (this.shuttingDown) break;
      const session = this.sessions.getExact(id);
      // A night opens its own turns, and neither it nor its workers get one once its time has come.
      if (!session || this.nights.get(id) || this.nightIsOver(session.parentId)) continue;
      let driver: AgentDriver;
      try {
        driver = this.registry.get(session.agent);
      } catch (error) {
        appendDaemonLog(`auto-resume failed for ${session.id}: ${errorMessage(error)}`);
        continue;
      }
      if (!isAutoResumeEligible(session, {
        now: new Date(),
        maxAgeHours,
        canResume: driver.capabilities().resume,
        liveIdentity: this.pidMayBeLive(session),
      })) continue;
      if (this.sessionLocks.has(session.id)) continue;

      const workingDirectory = session.worktree || session.cwd;
      if (!fs.existsSync(workingDirectory)) {
        appendDaemonLog(`auto-resume skipped ${session.id}: working directory missing (${workingDirectory})`);
        continue;
      }

      this.sessionLocks.add(session.id);
      const pendingMessage = session.pendingMessage;
      const pendingAt = session.pendingAt;
      try {
        try { this.sessions.update(session.id, { pendingMessage: null, pendingAt: null }); } catch {}
        await this.runResumeTurn(
          session,
          buildAutoResumePrompt(pendingMessage),
          pendingMessage ? { rawPrompt: pendingMessage } : CONTINUATION_RAW,
        );
        appendDaemonLog(`auto-resume started session ${session.id}`);
      } catch (error) {
        try {
          if (pendingMessage) {
            this.sessions.update(session.id, {
              pendingMessage,
              pendingAt: pendingAt ?? new Date().toISOString(),
            });
          }
        } catch {}
        if (this.shuttingDown || (error as NodeJS.ErrnoException)?.code === "SERVICE_UNAVAILABLE") {
          appendDaemonLog(`auto-resume paused for ${session.id}: daemon is shutting down`);
          break;
        }
        const message = errorMessage(error);
        const failure = classifyFailure(message);
        const failedEvent: AgentEvent = {
          type: "session.failed",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          error: message,
          failure,
        };
        try { this.events.append(session.id, failedEvent); } catch {}
        this.broadcast(session.id, failedEvent);
        try { this.sessions.setStatus(session.id, "failed", { lastEvent: message.slice(0, 200), failure }); } catch {}
        appendDaemonLog(`auto-resume failed for ${session.id}: ${errorMessage(error)}`);
      } finally {
        if (!this.shuttingDown) this.sessionLocks.delete(session.id);
      }
    }
  }

  // Sessions whose detached process outlived the daemon are RE-ATTACHED, not
  // orphaned: the process is independent (own process group, output in log
  // files), so a daemon restart is invisible to it. A live process keeps
  // streaming; a dead one is drained and classified from its log tail.
  private async recover(): Promise<void> {
    const paths = getPaths();
    this.restoreLimitWaits();
    this.reviveStoreBusyFailures(paths.logsDir);
    const pendingFallbacks = this.revivePendingFallbacks();
    const actives = this.sessions.listActive();
    for (const s of actives) {
      // Sessions whose fallback start is already queued must not be reattached
      // or marked failed by the stale-PID loop below.
      if (pendingFallbacks.has(s.id)) continue;
      // Has no process by design; the scheduler starts it when it is due.
      if (isWaitingOnLimit(s)) continue;
      // Power-shutdown rows are terminal: never reattach, never flip. A
      // harness that survived the kill stays an untracked orphan by design
      // (no hunt). Defensive: listActive() already returns only
      // starting|working|needs_input|idle.
      if (s.status === "interrupted") continue;

      if (s.origin === "open") {
        if (s.pid == null) {
          this.sessions.setStatus(s.id, "failed", { lastEvent: "open session terminated before patch" });
          continue;
        }
        const identity = sessionPidIdentity(s);
        const currentStart = identity === "reused" ? processStartTime(s.pid) : undefined;

        if (identity === "match" || identity === "unknown") {
          // Head process still running interactively; remain working, no driver
          // to attach. "unknown" is a live PID on a platform without start
          // times: failing it would end a session the user still has open.
          continue;
        } else if (identity === "gone") {
          // Closed normally while daemon was away
          const ev: AgentEvent = {
            type: "session.completed",
            sessionId: s.id,
            timestamp: new Date().toISOString(),
            reason: "closed while daemon was stopped",
          };
          this.events.append(s.id, ev);
          this.sessions.setStatus(s.id, "completed", { lastEvent: "closed while daemon was stopped" });
          continue;
        } else {
          // PID recycled: alive, but provably not the recorded process
          const failure: FailureInfo = {
            code: "HARNESS_CRASH",
            blame: "harness",
            retryable: false,
            reason: "pid_reused",
            detail: `PID ${s.pid} no longer identifies the head session`,
          };
          const detail = failure.detail ?? `PID ${s.pid} no longer identifies the head session`;
          const event: AgentEvent = {
            type: "session.failed",
            sessionId: s.id,
            timestamp: new Date().toISOString(),
            error: detail,
            failure,
            raw: { pid: s.pid, expectedStartTime: s.pidStartTime, currentStart },
          };
          this.events.append(s.id, event);
          this.sessions.setStatus(s.id, "failed", { lastEvent: detail, failure });
          continue;
        }
      }

      const driver = this.registry.get(s.agent);
      const metadata = readSessionProcessMetadata(s.id);
      const pid = metadata?.pid ?? s.pid;
      const recordedStart = metadata?.pidStartTime ?? s.pidStartTime;
      const rebooted = rebootedSince(s);
      const processPresent = pid != null && processAlive(pid) && !rebooted;
      const currentStart = pid != null ? processStartTime(pid) : undefined;
      const pidReused =
        processPresent &&
        recordedStart !== undefined &&
        currentStart !== undefined &&
        currentStart !== recordedStart;

      // Never attach to or signal a PID whose identity changed while the
      // daemon was away. The original harness is gone; the replacement is
      // somebody else's process.
      // A revived row died long ago: its PID may be anyone's by now, but its
      // log is still its own, so drain it as dead instead of failing it.
      const healing = this.healing.has(s.id);
      if (pidReused && !healing) {
        const failure: FailureInfo = {
          code: "HARNESS_CRASH",
          blame: "harness",
          retryable: true,
          reason: "pid_reused",
          detail: `PID ${pid} no longer identifies the launched harness`,
        };
        const detail = failure.detail ?? `PID ${pid} no longer identifies the launched harness`;
        const event: AgentEvent = {
          type: "session.failed",
          sessionId: s.id,
          timestamp: new Date().toISOString(),
          error: detail,
          failure,
          raw: { pid, expectedStartTime: recordedStart, currentStart },
        };
        this.events.append(s.id, event);
        this.sessions.setStatus(s.id, "failed", { lastEvent: detail, failure });
        continue;
      }

      // Only a healing row reaches here with a reused PID; it counts as dead.
      const alive = processPresent && !pidReused;
      const stdoutPath = path.join(paths.logsDir, `${s.id}.ndjson`);
      const stderrPath = path.join(paths.logsDir, `${s.id}.stderr.log`);
      const hasDetachedLogs = fs.existsSync(stdoutPath) || fs.existsSync(stderrPath);
      // A live PID without a recorded identity is unsafe to attach: it may be
      // a recycled process. A dead PID is safe to drain from its own log.
      const identityVerified = !alive || (recordedStart !== undefined && currentStart === recordedStart);

      if (typeof driver.attach === "function" && pid != null && hasDetachedLogs && identityVerified) {
        const logGeneration = deriveTierProgress(
          this.events.listByType(s.id, "session.fallback"),
        ).usageLimitFallbacks;
        try {
          await driver.attach({
            sessionId: s.id,
            pid,
            pidStartTime: recordedStart,
            nativeSessionId: s.nativeSessionId,
            logOffset: s.logOffset,
            stderrOffset: s.stderrOffset,
            ...(logGeneration > 0 ? { logGeneration } : {}),
            lostToShutdown: !healing && !alive && (rebooted || !shutdownIsSignaled()),
          });
        } catch (e) {
          // Corrupt log / fs failure: fall back to the legacy marking.
          this.sessions.setStatus(s.id, alive ? "orphaned" : "failed", {
            lastEvent: e instanceof Error ? e.message.slice(0, 200) : "reattach failed",
          });
          continue;
        }
        if (!s.pid || !s.pidStartTime) {
          this.sessions.update(s.id, { pid, pidStartTime: recordedStart ?? currentStart } as any);
        }
        const drvSession = {
          id: s.id,
          nativeSessionId: s.nativeSessionId,
          pid,
          pidStartTime: recordedStart,
          cwd: s.worktree || s.cwd,
          model: s.model,
        };
        if (alive) {
          this.sessions.setStatus(s.id, "working", { lastEvent: "reattached after daemon restart" });
        }
        if (!alive) this.deadLogEnds.set(s.id, this.healing.get(s.id)?.endedAt ?? lastWriteOf([stdoutPath, stderrPath]));
        const drained = this.attachDriverEvents(s.id, driver, drvSession)
          .finally(() => this.deadLogEnds.delete(s.id));
        if (!alive) this.recoveryDrains.push(drained);
        continue;
      }

      // Sessions created before file transport have no reattachable log, and
      // live sessions without a PID identity are not safe to trust.
      if (pid) {
        this.sessions.setStatus(s.id, alive ? "orphaned" : "failed");
      } else {
        this.sessions.setStatus(s.id, "failed");
      }
    }
  }

  // The daemon died after a usage limit wait ended and before the new process
  // was on record. Wait again: the scheduler finds it due and starts over.
  private restoreLimitWaits(): void {
    for (const s of this.sessions.listActive()) {
      if (s.retryAt && !isWaitingOnLimit(s)) this.returnToLimitWait(s.id);
    }
  }

  private returnToLimitWait(sessionId: string): void {
    this.sessions.update(sessionId, { status: "idle", pid: null, pidStartTime: null });
  }

  /**
   * A retry hit a busy store before its process started. While the row still
   * has its time the scheduler tries again, whatever status it was left in, so
   * going back to `idle` is only cosmetic. Returns false when it is not a wait.
   */
  private keepLimitWait(sessionId: string): boolean {
    let waits = false;
    try {
      waits = this.sessions.getExact(sessionId)?.retryAt !== undefined;
      if (waits) this.returnToLimitWait(sessionId);
    } catch {}
    if (waits) appendDaemonLog(`usage limit retry of ${sessionId} hit a busy store; trying again`);
    return waits;
  }

  // A session the old event loop failed on "database is locked" was never
  // over: the harness kept writing its log past the persisted offset. Flip
  // such rows back to working so the reattach loop below drains the log
  // (dead harness) or keeps tailing it (live one), exactly as after a restart.
  private reviveStoreBusyFailures(logsDir: string): void {
    for (const s of this.sessions.listStoreBusyFailures()) {
      if (s.origin === "open") continue;
      const logs = [path.join(logsDir, `${s.id}.ndjson`), path.join(logsDir, `${s.id}.stderr.log`)]
        .filter((file) => fs.existsSync(file));
      const metadata = readSessionProcessMetadata(s.id);
      const pid = metadata?.pid ?? s.pid;
      if (logs.length === 0 || pid == null) continue;
      const recordedStart = metadata?.pidStartTime ?? s.pidStartTime;
      const alive = processAlive(pid) && (recordedStart === undefined || processStartTime(pid) === recordedStart);
      // Parsers stamp events with read time. For a dead harness the last log
      // write is the best bound on when the backlog really happened.
      const endedAt = alive
        ? undefined
        : lastWriteOf(logs);
      const last = this.db.getHandle().prepare(
        `SELECT COALESCE(MAX(sequence), 0) AS seq FROM events WHERE session_id = ?`,
      ).get(s.id) as { seq: number };
      this.healing.set(s.id, { fromSequence: last.seq, endedAt });
      this.sessions.setStatus(s.id, "working", {
        failure: null,
        completedAt: null,
        lastEvent: "healing after a store-busy failure",
      });
      appendDaemonLog(`healing ${s.id} from store-busy failure (${alive ? "live" : "dead"} harness)`);
    }
  }

  private revivePendingFallbacks(): Set<string> {
    const queued = new Set<string>();
    const cfg = loadConfig();
    const policy = resolveLimitRetry(cfg);
    const candidates = new Map<string, Session>();

    // Case A: failed with USAGE_LIMIT before fallback started.
    const failedRows = this.db.getHandle().prepare(
      `SELECT id FROM sessions WHERE status = 'failed' AND origin IS NOT 'open' AND role IS NOT NULL`,
    ).all() as Array<{ id: string }>;
    for (const row of failedRows) {
      const s = this.sessions.getExact(row.id);
      if (s?.failure?.code === "USAGE_LIMIT") candidates.set(s.id, s);
    }

    // Case B: active session with no live PID whose last meaningful event is session.fallback.
    for (const s of this.sessions.listActive()) {
      if (s.origin === "open" || !s.role || isWaitingOnLimit(s)) continue;
      if (this.pidMayBeLive(s)) continue;
      candidates.set(s.id, s);
    }

    for (const s of candidates.values()) {
      const role = parseRole(s.role ?? undefined);
      const tiers = resolveRoleTiers(role, cfg);
      const allEvents = this.events.listAll(s.id);
      // A switch on record counts from the switch: the limit may be hours older.
      const owed = allEvents.findLast((event) => event.type === "session.failed" || event.type === "session.fallback");
      const plan = owed && isOverdue(owed.timestamp, Date.now(), policy)
        ? null
        : findPendingBootFallback(s, allEvents, tiers, readSessionProcessMetadata(s.id) !== undefined);
      if (!plan) {
        // The failure was durable, but it is too old to go on by itself, or
        // configuration removed every remaining tier before recovery.
        const last = allEvents.findLast((event) => event.type !== "usage.updated");
        if ((s.status === "starting" || s.status === "working") &&
          last?.type === "session.failed" && last.failure?.code === "USAGE_LIMIT") {
          this.sessions.setStatus(s.id, "failed", {
            lastEvent: last.error.slice(0, 200),
            failure: exhaustedTierFailure(last.failure, allEvents),
          });
        }
        continue;
      }

      // Mark non-terminal synchronously so recover() skips it and IPC never
      // sees a stale terminal row before the async start finishes.
      this.sessions.setStatus(s.id, "starting", {
        failure: null,
        completedAt: null,
        lastEvent: `fallback: ${plan.to.harness}/${plan.to.model}`.slice(0, 200),
      });
      queued.add(s.id);
      appendDaemonLog(`reviving pending fallback for ${s.id} (${plan.mode} tier=${plan.index} -> ${plan.to.harness}/${plan.to.model})`);
      void this.executeFallback(s.id, plan, async () => { await this.endLimitedProcess(s.id); });
    }

    return queued;
  }

  // Once a revived session's stream ends, pin the drained backlog and the
  // terminal time to the log mtime instead of the replay time.
  private finishHeal(sessionId: string): void {
    const heal = this.healing.get(sessionId);
    if (!heal) return;
    this.healing.delete(sessionId);
    if (!heal.endedAt) return;
    const endedAt = heal.endedAt.toISOString();
    try {
      this.db.getHandle().prepare(`
        UPDATE events
        SET timestamp = ?, normalized_payload = json_set(normalized_payload, '$.timestamp', ?)
        WHERE session_id = ? AND sequence > ? AND timestamp > ?
      `).run(endedAt, endedAt, sessionId, heal.fromSequence, endedAt);
      const s = this.sessions.get(sessionId);
      if (s && isTerminalStatus(s.status)) this.sessions.update(sessionId, { completedAt: heal.endedAt });
    } catch (error) {
      appendDaemonLog(`heal timestamps for ${sessionId} failed: ${errorMessage(error)}`);
    }
  }

  private async reconcileOpenUsage(sessionId: string, nativeIds?: readonly string[]): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.origin !== "open" || session.agent !== "claude") return;
    const selectedIds = nativeIds === undefined ? undefined : new Set(nativeIds);
    const links = nativeIds === undefined
      ? this.nativeLinks.linksFor([sessionId])
      : this.nativeLinks.unreconciled(sessionId);

    for (const link of links) {
      if (selectedIds && !selectedIds.has(link.nativeId)) continue;
      const transcript = findTranscript(link.nativeId);
      if (!transcript) {
        // A transcript that vanished after a successful read keeps its known state.
        if (link.state === null || link.state === "missing") {
          this.nativeLinks.markReconciled(sessionId, link.nativeId, "missing");
        }
        continue;
      }

      const usage = await readTranscriptUsage(transcript);
      const db = this.db.getHandle();
      db.exec("BEGIN");
      try {
        this.usageLedger.observe(sessionId, openSourceKey(link.nativeId), {
          cost: usage.cost,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: usage.cachedTokens,
          model: usage.model,
        });
        this.nativeLinks.markReconciled(sessionId, link.nativeId, usage.state);
        db.exec("COMMIT");
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        throw error;
      }
    }
  }

  private async reconcileOpenUsageSafely(sessionId: string, nativeIds?: readonly string[]): Promise<boolean> {
    try {
      await this.reconcileOpenUsage(sessionId, nativeIds);
      return true;
    } catch (error) {
      const detail = errorMessage(error);
      try {
        fs.appendFileSync(
          getPaths().daemonLog,
          `[${new Date().toISOString()}] usage reconcile failed session=${sessionId}: ${detail}\n`,
        );
      } catch {}
      return false;
    }
  }

  private nextSessionId(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      const sessionId = generateSessionId();
      if (!this.sessions.getExact(sessionId) && !this.reservedSessionIds.has(sessionId)) {
        this.reservedSessionIds.add(sessionId);
        return sessionId;
      }
    }
    throw new Error("Unable to generate a unique session ID after 100 attempts");
  }

  private releaseSessionId(sessionId: string): void {
    this.reservedSessionIds.delete(sessionId);
  }

  private resolveRegisteredAgent(rawAgent: unknown): { agent: AgentId; registered: boolean } {
    const agent = (normalizeAgentId(rawAgent) ?? rawAgent) as AgentId;
    return { agent, registered: this.registry.has(agent) };
  }

  private handleClaimRequest<T>(
    requestedSessionId: string,
    operation: (sessionId: string) => T,
    result: (value: T) => Omit<IpcResponse, "id">,
    send: (response: Omit<IpcResponse, "id">) => void,
  ): void {
    try {
      const sessionId = this.sessions.get(requestedSessionId)?.id ?? requestedSessionId;
      send(result(operation(sessionId)));
    } catch (error) {
      if (error instanceof CodedeckError) {
        send({ error: { code: error.code, message: error.message, details: error.details } });
        return;
      }
      throw error;
    }
  }

  private async handleRequest(req: IpcRequest, socket: net.Socket): Promise<void> {
    const { id, method, params } = req;
    const send = (res: Omit<IpcResponse, "id">) => {
      try { socket.write(JSON.stringify({ id, ...res }) + "\n"); } catch {}
    };
    const sendSessionNotFound = (sessionId: string) =>
      send({ error: { code: "SESSION_NOT_FOUND", message: `Session ${sessionId} not found` } });
    const sendShuttingDown = () =>
      send({ error: { code: "SERVICE_UNAVAILABLE", message: "daemon is shutting down" } });

    // Power-shutdown guard: while draining, refuse new work so a send/stop
    // cannot race the interrupted persist. daemon.stop is the shutdown
    // trigger itself, so it stays admitted (idempotent via handleShutdown).
    if (this.shuttingDown && method !== "daemon.stop") {
      sendShuttingDown();
      return;
    }

    try {
      if (method.startsWith("night.")) {
        try {
          send({ result: await this.answerNightRequest(method, (params || {}) as Record<string, unknown>) });
        } catch (error) {
          if (!(error instanceof CodedeckError)) throw error;
          send({ error: { code: error.code, message: error.message, details: error.details } });
        }
        return;
      }
      // Board methods live in their own module; this branch only routes them.
      // The sessions lookup and the served status come from the daemon, so a
      // card's column is computed from live session status (BOARD-56).
      if (method.startsWith("board.")) {
        handleBoardRequest(
          method,
          (params || {}) as Record<string, unknown>,
          {
            board: this.board,
            sessions: { listByCards: (cardIds) => this.sessions.listByCards(cardIds) },
            liveStatus: (session) => withLiveStatus(session).status,
          },
          send,
        );
        return;
      }

      switch (method) {
      case "session.create": {
        const p = params as any;
        const prompt: string = p.prompt;
        if (!prompt) { send({ error: { code: "INVALID", message: "prompt required" } }); return; }
        const cwdIn = p.cwd || process.cwd();
        const cfg = loadConfig();
        const role = typeof p.role === "string" ? parseRole(p.role) : undefined;
        const tiers = role ? resolveRoleTiers(role, cfg) : [];
        const now = new Date();
        const startingTier = tiers.length > 0
          ? pickStartingTier(tiers, this.cooldowns.listActive(now), now)
          : undefined;
        const skippedTiers: SkippedTier[] = startingTier && startingTier.index > 0 ? startingTier.skipped : [];
        const rawAgent = startingTier && startingTier.index > 0
          ? startingTier.tier.harness
          : p.agent || cfg.defaultAgent || "claude";
        const { agent, registered } = this.resolveRegisteredAgent(rawAgent);
        if (!registered) { send({ error: { code: "AGENT_NOT_FOUND", message: `Unknown agent ${agent}` } }); return; }
        const cooldownStart = startingTier && startingTier.index > 0
          ? resolveTierStart(startingTier.tier, p.effort)
          : undefined;
        const model = cooldownStart ? cooldownStart.model : p.model;
        const effort = cooldownStart ? cooldownStart.effort : p.effort;
        if (cooldownStart?.warning) appendDaemonLog(`cooldown start ${cooldownStart.warning}`);
        const fast = startingTier && startingTier.index > 0 && agent === "claude" ? false : !!p.fast;
        const requestSandbox = resolveRequestSandbox(p.sandbox);
        const configuredSandbox = resolveDefaultSandbox(cfg);
        const sandbox = agent === "codex" ? requestSandbox ?? configuredSandbox : undefined;
        const dangerouslyBypassApprovalsAndSandbox = agent === "codex"
          ? !!p.dangerouslyBypassApprovalsAndSandbox
          : false;

        let cwd = path.resolve(cwdIn);
        // Only record an edge to a session the store knows: a stale or foreign
        // CODEDECK_SESSION_ID must not invent a parent the tree cannot draw.
        const parent = typeof p.parentId === "string" && p.parentId.length > 0
          ? this.sessions.getExact(p.parentId)
          : null;
        // The card is resolved and validated before getGitInfo and
        // createWorktree, so a bad --card leaves no worktree, no row and no
        // process behind (BOARD-27). A child inherits its parent's card
        // (BOARD-26); linkSession itself never re-checks `archived`, because
        // the link is part of the record.
        const requestedCardId = p.cardId === undefined || p.cardId === null
          ? undefined
          : Number(p.cardId);
        const cardId = requestedCardId ?? parent?.cardId;
        // Only a card named with --card is refused. An inherited one is the
        // parent's own record: a parent resumed on an archived card still
        // dispatches, and its child is linked and logged like any other.
        if (requestedCardId !== undefined) {
          try {
            if (this.board.get(requestedCardId).archived) throw new CardArchivedError(requestedCardId);
          } catch (error) {
            if (error instanceof CodedeckError) {
              send({ error: { code: error.code, message: error.message, details: error.details } });
              return;
            }
            throw error;
          }
        }
        const sessionId = this.nextSessionId();
        let worktree: string | undefined;
        let branch: string | undefined;
        let repository: string | undefined;
        let baseCommit: string | null | undefined;

        let gitInfo: Awaited<ReturnType<typeof getGitInfo>>;
        try {
          gitInfo = await getGitInfo(cwd);
        } catch (error) {
          this.releaseSessionId(sessionId);
          throw error;
        }
        if (this.shuttingDown) {
          this.releaseSessionId(sessionId);
          sendShuttingDown();
          return;
        }
        if (gitInfo) repository = gitInfo.root;

        const wantsWorktree = p.worktree === true || (p.worktree === undefined && cfg.worktree === true);
        const wantsNoWorktree = p.noWorktree === true || p.worktree === false;

        if (wantsWorktree && gitInfo) {
          try {
            const wt = await createWorktree({ repoRoot: gitInfo.root, sessionId, prompt, name: p.name });
            if (this.shuttingDown) {
              this.releaseSessionId(sessionId);
              sendShuttingDown();
              return;
            }
            worktree = wt.path;
            branch = wt.branch;
            baseCommit = wt.baseCommit;
            cwd = worktree;
          } catch (e) {
            this.releaseSessionId(sessionId);
            send({ error: { code: "WORKTREE_FAILED", message: errorMessage(e) } });
            return;
          }
        } else if (gitInfo) {
          baseCommit = gitInfo.head;
        }

        const session: any = {
          id: sessionId,
          runId: typeof p.runId === "string" ? p.runId : parent?.runId ?? undefined,
          parentId: parent?.id,
          role,
          name: p.name,
          agent,
          model,
          effort,
          fast,
          sandbox,
          dangerouslyBypassApprovalsAndSandbox: startingTier && startingTier.index > 0
            ? dangerouslyBypassApprovalsAndSandbox
            : !!p.dangerouslyBypassApprovalsAndSandbox,
          status: "starting",
          repository,
          cwd,
          worktree,
          branch,
          baseCommit: baseCommit || undefined,
          pid: undefined,
          createdAt: now,
          updatedAt: now,
        };

        try {
          this.sessions.create(session);
        } finally {
          this.releaseSessionId(sessionId);
        }

        // The link (sessions.card_id, the session_linked event and the
        // backlog -> doing move) is one transaction, written after the row
        // exists and before the driver starts. send() never calls this, so a
        // resumed session adds no event and moves no stage (BOARD-50).
        if (cardId !== undefined) {
          this.board.linkSession(cardId, sessionId);
          session.cardId = cardId;
        }

        if (startingTier && startingTier.index > 0) {
          const fallbackEvent: SessionFallbackEvent = {
            type: "session.fallback",
            sessionId,
            timestamp: now.toISOString(),
            from: { harness: tiers[0].harness, model: tiers[0].model },
            to: { harness: startingTier.tier.harness, model: startingTier.tier.model },
            reason: "COOLDOWN",
            tier: startingTier.index,
          };
          this.emit(sessionId, fallbackEvent);
        }

        // Start driver async (don't block response too long)
        send({ result: skippedTiers.length > 0 ? { session, skippedTiers } : { session } });

        // Now start driver in background
        const rawPrompt = typeof p.rawPrompt === "string" && p.rawPrompt.length > 0 ? p.rawPrompt : undefined;
        this.startDriverForSession(sessionId, prompt, model, { rawPrompt, opensNight: p.opensNight === true }).catch((e) => {
          if (this.shuttingDown) return;
          const msg = errorMessage(e);
          const failure = classifyStartFailure(e);
          const failEv: AgentEvent = {
            type: "session.failed",
            sessionId,
            timestamp: new Date().toISOString(),
            error: msg,
            failure,
            raw: e,
          };
          try { this.events.append(sessionId, failEv); } catch {}
          try { this.sessions.setStatus(sessionId, "failed", { lastEvent: msg.slice(0, 200), failure }); } catch {}
          this.broadcast(sessionId, failEv);
        });

        break;
      }

      case "session.adopt": {
        const p = params as any;
        const cwdIn = p.cwd || process.cwd();
        const rawAgent = p.agent || "claude";
        const { agent, registered } = this.resolveRegisteredAgent(rawAgent);
        if (!registered) {
          send({ error: { code: "AGENT_NOT_FOUND", message: `Unknown agent ${agent}` } });
          return;
        }

        const cwd = path.resolve(cwdIn);
        let repository: string | undefined;
        let baseCommit = p.baseCommit;

        const gitInfo = await getGitInfo(cwd);
        if (this.shuttingDown) {
          sendShuttingDown();
          return;
        }

        const matchingSession = typeof p.resume === "string" && p.resume.length > 0
          ? this.sessions.listOpenByNativeId(p.resume).find((session) => session.agent === agent)
          : undefined;
        if (
          matchingSession &&
          (isTerminalStatus(matchingSession.status) || !this.pidMayBeLive(matchingSession))
        ) {
          const now = new Date();
          this.sessions.setStatus(matchingSession.id, "working", {
            ...(p.model !== undefined ? { model: p.model } : {}),
            ...(p.effort !== undefined ? { effort: p.effort } : {}),
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.cwd !== undefined ? { cwd } : {}),
            pid: null,
            pidStartTime: null,
            completedAt: null,
            lastEvent: null,
            failure: null,
            updatedAt: now,
          });
          const revived = this.sessions.get(matchingSession.id)!;
          const event: AgentEvent = {
            type: "session.started",
            sessionId: revived.id,
            timestamp: now.toISOString(),
            agent,
            nativeSessionId: p.resume,
          };
          this.emit(revived.id, event);
          send({ result: { session: revived } });
          break;
        }

        const sessionId = this.nextSessionId();

        if (gitInfo) {
          repository = gitInfo.root;
          if (!baseCommit) baseCommit = gitInfo.head;
        }

        const now = new Date();
        const session: Session = {
          id: sessionId,
          runId: sessionId,
          origin: "open",
          role: typeof p.role === "string" ? parseRole(p.role) : undefined,
          name: p.name,
          agent,
          model: p.model,
          effort: p.effort,
          status: "working",
          repository,
          cwd,
          worktree: p.worktree,
          branch: p.branch,
          baseCommit: baseCommit || undefined,
          createdAt: now,
          updatedAt: now,
        };

        try {
          this.sessions.create(session);
        } finally {
          this.releaseSessionId(sessionId);
        }
        send({ result: { session } });
        break;
      }

      case "session.patch": {
        const p = params as any;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }

        let pidStartTime = p.pidStartTime;
        if (p.pid !== undefined && pidStartTime === undefined) {
          pidStartTime = processStartTime(p.pid);
        }

        const updates: Partial<Session> = {};
        if (p.pid !== undefined) updates.pid = p.pid;
        if (pidStartTime !== undefined) updates.pidStartTime = pidStartTime;
        if (p.worktree !== undefined) updates.worktree = p.worktree;
        if (p.branch !== undefined) updates.branch = p.branch;
        if (p.baseCommit !== undefined) updates.baseCommit = p.baseCommit;
        if (p.cwd !== undefined) updates.cwd = p.cwd;

        this.sessions.update(s.id, updates);
        const updated = this.sessions.get(s.id)!;
        send({ result: { session: updated } });
        break;
      }

      case "session.linkNative": {
        const p = (params || {}) as { id?: unknown; nativeId?: unknown };
        if (typeof p.id !== "string" || typeof p.nativeId !== "string" || p.nativeId.length === 0) {
          send({ error: { code: "INVALID", message: "id and nativeId required" } });
          return;
        }
        const session = this.sessions.get(p.id);
        if (!session) { sendSessionNotFound(p.id); return; }
        if (session.origin !== "open") {
          send({ result: { created: false } });
          return;
        }
        const { created, previous } = this.nativeLinks.link(session.id, p.nativeId);
        if (previous.length > 0) await this.reconcileOpenUsageSafely(session.id, previous);
        send({ result: { created } });
        break;
      }

      case "session.release": {
        const p = params as any;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        // Release owns the terminal outcome: a queued message must not
        // survive as a phantom "na fila" on every exit, including the
        // terminal early return below.
        this.clearPending(s.id);
        // Interrupted is an archival terminal: a power-shutdown row stays
        // actionable and release may finalize it to completed/failed — unless
        // its process is still alive under the same identity, which keeps
        // the send path's stop-first guard instead of orphaning it.
        if (s.status === "interrupted" && this.pidMayBeLive(s)) {
          send({ error: { code: "SESSION_BUSY", message: `Session ${s.id} is still running (stop it first)` } });
          return;
        }
        if (isTerminalStatus(s.status) && s.status !== "interrupted") {
          send({ result: { session: this.sessions.get(s.id)! } });
          return;
        }

        const targetStatus: SessionStatus = p.status === "failed" ? "failed" : "completed";
        const extra: Partial<Session> = {};
        if (p.nativeSessionId !== undefined) {
          extra.nativeSessionId = p.nativeSessionId;
        }
        if (targetStatus === "failed") {
          extra.lastEvent = (p.error || "failed").slice(0, 200);
        } else {
          extra.lastEvent = "released";
        }
        this.sessions.setStatus(s.id, targetStatus, extra);
        if (s.origin === "open" && s.agent === "claude") {
          if (typeof p.nativeSessionId === "string" && p.nativeSessionId.length > 0) {
            this.nativeLinks.link(s.id, p.nativeSessionId);
          }
          const reconciled = await this.reconcileOpenUsageSafely(s.id);
          if (reconciled) this.queueReleasedTranscriptCursorCleanup(s.id);
        }

        const ev: AgentEvent = targetStatus === "failed"
          ? {
              type: "session.failed",
              sessionId: s.id,
              timestamp: new Date().toISOString(),
              error: p.error || "session failed",
            }
          : {
              type: "session.completed",
              sessionId: s.id,
              timestamp: new Date().toISOString(),
              reason: "released",
            };
        this.emit(s.id, ev);

        const updated = this.sessions.get(s.id)!;
        send({ result: { session: updated } });
        break;
      }

      case "session.list": {
        const p = params as any;
        const all = p?.all;
        const rawList = this.sessions.list(sessionListLimit(p?.limit), all).map(withLiveStatus);
        const origins = this.events.listFirstFallbackBySession(rawList.map((s) => s.id));
        const list = rawList.map((s) => {
          const origin = origins.get(s.id);
          return origin ? { ...s, originAgent: origin.from.harness } : s;
        });
        const hidden = all ? 0 : this.sessions.countHiddenByWindow();
        send({ result: { sessions: list, hidden } });
        break;
      }

      case "session.get": {
        const p = params as any;
        const stored = this.sessions.get(p.id);
        if (!stored) { sendSessionNotFound(p.id); return; }
        const s = withLiveStatus(stored);
        const evCount = this.events.count(s.id);
        const tail = Number(p.recent);
        const recent = Number.isInteger(tail) && tail > 0
          ? this.events.listRecent(s.id, Math.min(tail, 200))
          : this.events.list(s.id, 10);
        const fallbacks = this.events.listByType(s.id, "session.fallback");
        send({
          result: {
            session: s,
            events: recent,
            eventCount: evCount,
            ...(fallbacks.length > 0 ? { fallbacks } : {}),
          },
        });
        break;
      }

      case "session.rename": {
        const p = params as { id: string; name: string };
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        if (!p.name || !p.name.trim()) { send({ error: { code: "INVALID", message: "name required" } }); return; }
        this.sessions.update(s.id, { name: p.name });
        send({ result: { ok: true } });
        break;
      }

      case "session.send": {
        const p = params as { id: string; message: string };
        const validated = validateSendMessage(p.message);
        if ("code" in validated) {
          send({ error: { code: validated.code, message: validated.error } });
          return;
        }
        const message = validated.message;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        if (s.origin === "open") {
          send({ error: { code: "CAPABILITY_NOT_SUPPORTED", message: `Session ${s.id} is an interactive head session and does not support headless prompt turns` } });
          return;
        }
        const driver = this.registry.get(s.agent);
        if (!driver.capabilities().resume) {
          send({ error: { code: "CAPABILITY_NOT_SUPPORTED", message: `Agent ${s.agent} does not support resume` } });
          return;
        }
        if (s.status === "interrupted" && !s.nativeSessionId) {
          send({ error: { code: "CAPABILITY_NOT_SUPPORTED", message: `Session ${s.id} cannot resume (no native session id or agent ${s.agent} does not support resume)` } });
          return;
        }
        // Power-interrupted sessions with a live process keep the old rule:
        // stop first, never queue behind a running harness.
        if (s.status === "interrupted" && this.pidMayBeLive(s)) {
          send({ error: { code: "SESSION_BUSY", message: `Session ${s.id} is still running (stop it first)` } });
          return;
        }
        // A lifecycle operation owns the session: retry instead of queueing,
        // so a send racing stop cannot strand a phantom slot with no stream
        // tail left to consume it (stop cancels the queue on exit). A usage
        // limit retry does leave one: the queue goes out after its turn. A
        // tier switch that was stopped does not, until it lets go.
        if ((this.sessionLocks.has(s.id) && !this.limitRetries.has(s.id)) || this.cancellingFallback.has(s.id)) {
          send({ error: { code: "SESSION_BUSY", message: `Session ${s.id} has another lifecycle operation in progress` } });
          return;
        }
        // Do not start a second harness while the current one is still live:
        // both runtimes would tail the same per-session file and duplicate
        // every event from the follow-up turn. Queue behind a live turn only.
        const busyHandle = driver.getHandle?.(s.id);
        const busyState = busyHandle && typeof busyHandle === "object"
          ? busyHandle as { done?: boolean; drained?: boolean }
          : undefined;
        const runtimeBusy = busyHandle !== undefined && (busyState?.done !== true || busyState?.drained !== true);
        // A tier fallback owns the session until its new harness is attached:
        // the row is starting with no pid and no runtime, so the checks above
        // cannot see it. Starting a send turn there launches a second harness
        // on the same session id.
        // One waiting out a usage limit takes the message after its retry.
        const busy =
          this.fallbackInFlight.has(s.id) || this.limitRetries.has(s.id) || s.status === "starting" || isWaitingOnLimit(s) ||
          runtimeBusy || this.pidMayBeLive(s);
        if (busy) {
          // One-slot queue, last-wins: persist without holding the lifecycle
          // lock, then converge — the turn may have ended between the busy
          // read and this persist, in which case tryDispatch starts now.
          const pendingAt = new Date().toISOString();
          try {
            this.sessions.update(s.id, { pendingMessage: message, pendingAt });
          } catch (e) {
            send({ error: { code: "SEND_FAILED", message: errorMessage(e) } });
            return;
          }
          const queuedEvent: AgentEvent = {
            type: "message.queued",
            sessionId: s.id,
            timestamp: pendingAt,
            prompt: message,
            pendingAt,
          };
          try { this.events.append(s.id, queuedEvent); } catch {}
          this.broadcast(s.id, queuedEvent);
          try { this.sessions.update(s.id, { lastEvent: `queued: ${message.slice(0, 80)}` }); } catch {}
          void this.tryDispatch(s.id);
          send({ result: { ok: true, queued: true } });
          return;
        }


        // Resumable now (terminal completed/failed/stopped/orphaned, or
        // interrupted without a live process): a stale queued slot loses to
        // the new message, which starts immediately.
        this.sessionLocks.add(s.id);
        try {
          try { this.sessions.update(s.id, { pendingMessage: null, pendingAt: null }); } catch {}
          await this.runResumeTurn(s, message);
          send({ result: { ok: true, queued: false } });
        } catch (e) {
          const errText = errorMessage(e);
          const code = e instanceof Error && (e as NodeJS.ErrnoException).code === "SERVICE_UNAVAILABLE"
            ? "SERVICE_UNAVAILABLE"
            : this.shuttingDown ? "SERVICE_UNAVAILABLE" : "SEND_FAILED";
          if (code === "SERVICE_UNAVAILABLE") {
            send({ error: { code, message: errText } });
            return;
          }
          // The turn may already be on record (turn.started), so the failure
          // has to be too, with a classified failure: without one `run`/`wait`
          // read a harness or spawn error as a task failure (exit 1).
          const failure = classifyStartFailure(e);
          const failEv: AgentEvent = {
            type: "session.failed",
            sessionId: s.id,
            timestamp: new Date().toISOString(),
            error: errText,
            failure,
            raw: e,
          };
          try { this.events.append(s.id, failEv); } catch {}
          try { this.sessions.setStatus(s.id, "failed", { lastEvent: errText.slice(0, 200), failure }); } catch {}
          this.broadcast(s.id, failEv);
          send({ error: { code: "SEND_FAILED", message: errText } });
        } finally {
          if (!this.shuttingDown) this.sessionLocks.delete(s.id);
        }
        break;
      }

      case "session.stop": {
        const p = params as { id: string };
        const found = this.sessions.get(p.id);
        // A usage limit retry about to start gives way to the stop, instead of
        // answering SESSION_BUSY and then resuming what the user asked to end.
        // Only then: any await here lets a tier switch get ahead of the stop.
        const retry = found && this.limitRetries.get(found.id);
        if (retry) {
          retry.cancelled = true;
          await retry.settled;
        }
        const s = found && this.sessions.getExact(found.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        if (this.shuttingDown) {
          sendShuttingDown();
          return;
        }
        // Stop cancels a queued message on every exit (explicit cancel),
        // including the BUSY/NOT_RUNNING/UNSAFE early returns below.
        this.clearPending(s.id);
        if (this.fallbackInFlight.has(s.id)) {
          this.cancellingFallback.add(s.id);
          this.sessions.setStatus(s.id, "stopped", { lastEvent: "stopped during tier fallback" });
          try {
            const fallbackDriver = this.registry.get(s.agent);
            const fallbackHandle = fallbackDriver.getHandle?.(s.id);
            if (fallbackHandle !== undefined) {
              await fallbackDriver.stop({
                id: s.id,
                nativeSessionId: s.nativeSessionId,
                cwd: s.worktree || s.cwd,
                pid: s.pid,
                pidStartTime: s.pidStartTime,
              });
            }
          } catch {}
          if (this.shuttingDown) {
            sendShuttingDown();
            return;
          }
          const ev: AgentEvent = {
            type: "session.completed",
            sessionId: s.id,
            timestamp: new Date().toISOString(),
            reason: "stopped",
            exitCode: 130,
          };
          this.emit(s.id, ev);
          this.clearPending(s.id);
          send({ result: { ok: true } });
          break;
        }
        const driver = this.registry.get(s.agent);
        if (this.sessionLocks.has(s.id)) {
          send({ error: { code: "SESSION_BUSY", message: `Session ${s.id} has another lifecycle operation in progress` } });
          return;
        }
        if (isTerminalStatus(s.status) && this.nights.isRunning(s.id)) {
          // Its last turn is over, but the night would open the next one.
          this.sessions.setStatus(s.id, "stopped", { lastEvent: "stopped" });
          send({ result: { ok: true } });
          break;
        }
        const handle = driver.getHandle?.(s.id);
        const hasRuntime = handle !== undefined;
        const liveIdentity = this.pidMayBeLive(s);
        if (isTerminalStatus(s.status) && !hasRuntime && !liveIdentity) {
          send({ error: { code: "SESSION_NOT_RUNNING", message: `Session ${s.id} is ${s.status}` } });
          return;
        }
        if (s.pid != null && !hasRuntime && !s.pidStartTime) {
          send({ error: { code: "STOP_UNSAFE", message: `Cannot safely stop session ${s.id}: PID identity is unavailable` } });
          return;
        }

        this.sessionLocks.add(s.id);
        const previousStatus = s.status;
        const hadTerminalStatus = isTerminalStatus(s.status);
        const eventsBeforeStop = this.events.count(s.id);
        try {
          // Mark active sessions first so an attached event loop that ends
          // during stop cannot synthesize a failure or overwrite the outcome.
          if (!hadTerminalStatus) this.sessions.setStatus(s.id, "stopped");
          await driver.stop({
            id: s.id,
            nativeSessionId: s.nativeSessionId,
            cwd: s.worktree || s.cwd,
            pid: s.pid,
            pidStartTime: s.pidStartTime,
            // A waiting row has no PID, but its harness may never have exited.
            ...(s.retryAt && !hasRuntime ? this.limitedProcess(s.id) : {}),
          });
          if (this.shuttingDown) {
            sendShuttingDown();
            return;
          }

          const last = this.events.last(s.id);
          const terminalArrivedDuringStop =
            this.events.count(s.id) > eventsBeforeStop &&
            (last?.type === "session.completed" || last?.type === "session.failed");
          if (terminalArrivedDuringStop) {
            if (last.type === "session.completed") {
              this.sessions.setStatus(s.id, "completed", { lastEvent: last.reason || "completed" });
            } else {
              this.sessions.setStatus(s.id, "failed", { lastEvent: last.error.slice(0, 200), failure: last.failure });
            }
          } else if (!hadTerminalStatus) {
            const ev: AgentEvent = {
              type: "session.completed",
              sessionId: s.id,
              timestamp: new Date().toISOString(),
              reason: "stopped",
              exitCode: 130,
            };
            this.emit(s.id, ev);
          }
          // A send may have persisted a slot after the entry clear (it saw a
          // live turn before this stop took the lock): stop wins, clear again.
          this.clearPending(s.id);
          // The wait is over either way; only the process needs the user.
          const left = s.retryAt && !hasRuntime ? this.unprovenProcess(s.id) : undefined;
          if (left !== undefined) {
            send({ error: { code: "STOP_UNSAFE", message: `Session ${s.id} is stopped and will not resume, but PID ${left} may be its old harness still running: end it yourself if it is` } });
            return;
          }
          send({ result: { ok: true } });
        } catch (e) {
          if (this.shuttingDown) {
            sendShuttingDown();
            return;
          }
          try {
            // A wait the stop could not end is still on: without its time the
            // session would sit idle for good.
            this.sessions.setStatus(s.id, previousStatus, s.retryAt ? { retryAt: s.retryAt } : undefined);
            if (s.retryAt) this.limitRetry.arm();
          } catch {}
          send({ error: { code: "STOP_FAILED", message: errorMessage(e) } });
        } finally {
          if (!this.shuttingDown) this.sessionLocks.delete(s.id);
        }
        break;
      }


      case "session.logs": {
        const p = params as any;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        if (p.follow) {
          // For follow, we upgrade to subscribe behavior? But spec says logs --follow streams
          // We'll handle by keeping socket open and streaming
          // Send existing events as result then keep streaming live
          const all = this.events.listTail(s.id, LOGS_TAIL_LIMIT);
          send({ result: { session: s, events: all } });
          // Then subscribe
          this.addSubscriber(s.id, socket);
          // Don't close socket
          return;
        } else {
          const all = this.events.listTail(s.id, LOGS_TAIL_LIMIT);
          send({ result: { session: s, events: all } });
        }
        break;
      }

      case "session.subscribe": {
        const p = params as any;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }

        // A late subscriber must not wait forever for a broadcast that already
        // happened. Replay the terminal event when available, then close the
        // stream just like a live terminal broadcast.
        if (isTerminalStatus(s.status)) {
          const last = this.events.last(s.id);
          if (last?.type === "session.completed" || last?.type === "session.failed") {
            try { socket.write(JSON.stringify({ type: "event", event: last, id: s.id }) + "\n"); } catch {}
          }
          try { socket.write(JSON.stringify({ type: "done", id: s.id }) + "\n"); } catch {}
          return;
        }

        this.addSubscriber(s.id, socket);
        return;
      }

      case "session.dismiss": {
        const p = params as { id: string };
        const s = this.sessions.get(p?.id);
        if (!s) { sendSessionNotFound(p?.id); return; }
        // Keep updated_at: dismissing is not session activity, and the
        // console orders and windows sessions by it.
        this.sessions.update(s.id, { dismissedAt: new Date().toISOString(), updatedAt: s.updatedAt });
        send({ result: { ok: true } });
        break;
      }

      case "session.diff": {
        const p = params as any;
        const s = this.sessions.get(p.id);
        if (!s) { sendSessionNotFound(p.id); return; }
        const diff = await getDiff({
          cwd: s.cwd,
          worktree: s.worktree,
          baseCommit: s.baseCommit,
          repository: s.repository,
          filesOnly: p.filesOnly === true,
        });
        send({ result: diff });
        break;
      }

      case "claims.add": {
        const p = params as { sessionId: string; pathGlob: string; reason: string };
        this.handleClaimRequest(p.sessionId, (sessionId) => this.claims.add(sessionId, p.pathGlob, p.reason),
          (claim) => ({ result: { claim } }), send);
        break;
      }

      case "claims.query": {
        const p = params as { sessionId: string; path?: string };
        this.handleClaimRequest(p.sessionId, (sessionId) => this.claims.query(sessionId, p.path),
          (claims) => ({ result: { claims } }), send);
        break;
      }

      case "claims.release": {
        const p = params as { sessionId: string; claimId: number };
        this.handleClaimRequest(p.sessionId, (sessionId) => this.claims.release(sessionId, p.claimId),
          (claim) => ({ result: { claim } }), send);
        break;
      }

      case "doctor": {
        const nodeVersion = process.version;
        let gitInstalled = false;
        let gitVersion: string | undefined;
        try {
          const { stdout } = await execFileAsync("git", ["--version"], { timeout: 3000 });
          gitInstalled = true;
          gitVersion = stdout.trim();
        } catch { gitInstalled = false; }
        const agents = await this.registry.detectAll();
        const caps: Record<string, any> = {};
        for (const [k, drv] of (this.registry as any).drivers.entries()) {
          caps[k] = drv.capabilities();
        }
        const agentsWithCaps: Record<string, any> = {};
        for (const [k, v] of Object.entries(agents)) {
          agentsWithCaps[k] = { ...v, capabilities: caps[k] };
        }
        const paths = getPaths();
        const dbExists = fs.existsSync(paths.db);
        send({
          result: {
            node: { version: nodeVersion },
            git: { installed: gitInstalled, version: gitVersion },
            agents: agentsWithCaps,
            daemon: { running: true, pid: process.pid, uptime: Date.now() - this.startTime },
            database: { path: paths.db, exists: dbExists },
            // Power readiness from the daemon's view (field names fixed by
            // cross-worker contract; CLI falls back to local detection).
            power: {
              serviceInstalled: powerServiceInstalled(),
            },
            cooldowns: this.cooldowns.listActive(),
          },
        });
        break;
      }

      case "models.list": {
        const p = (params || {}) as { agent?: AgentId; refresh?: boolean };
        if (p.agent && !this.registry.has(p.agent)) {
          send({ error: { code: "AGENT_NOT_FOUND", message: `Unknown agent ${p.agent}` } });
          return;
        }
        const agents = await this.fetchModels(p.agent, p.refresh);
        send({ result: { agents } });
        break;
      }

      case "usage.get": {
        const p = (params || {}) as {
          runId?: unknown;
          observe?: unknown;
          transcript?: unknown;
        };
        if (typeof p.runId !== "string" || p.runId.length === 0) {
          send({ error: { code: "INVALID", message: "runId required" } });
          return;
        }
        const runId = p.runId;
        const resolvedRunId = this.sessions.getByRunId(runId).length > 0
          ? runId
          : this.sessions.get(runId)?.id ?? runId;

        let observation: { nativeId: string; costUsd: number } | undefined;
        if (p.observe !== undefined) {
          const raw = p.observe;
          const nativeId = typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? (raw as { nativeId?: unknown }).nativeId
            : undefined;
          const costUsd = typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? (raw as { costUsd?: unknown }).costUsd
            : undefined;
          if (
            typeof nativeId !== "string" ||
            nativeId.length === 0 ||
            typeof costUsd !== "number" ||
            !Number.isFinite(costUsd) ||
            costUsd < 0
          ) {
            send({ error: { code: "INVALID", message: "observe requires nativeId and a finite non-negative costUsd" } });
            return;
          }
          observation = { nativeId, costUsd };
        }

        const session = this.sessions.getByRunId(resolvedRunId)
          .find((candidate) => candidate.id === resolvedRunId && candidate.origin === "open");
        const earlierNativeIds = new Set<string>();
        if (session && observation) {
          const db = this.db.getHandle();
          db.exec("BEGIN");
          try {
            const { previous } = this.nativeLinks.link(session.id, observation.nativeId);
            previous.forEach((nativeId) => earlierNativeIds.add(nativeId));
            this.usageLedger.observe(session.id, openSourceKey(observation.nativeId), { cost: observation.costUsd });
            db.exec("COMMIT");
          } catch (error) {
            try { db.exec("ROLLBACK"); } catch {}
            throw error;
          }
        }

        const rawTranscript = p.transcript;
        const transcript = typeof rawTranscript === "object" && rawTranscript !== null && !Array.isArray(rawTranscript)
          ? rawTranscript as { nativeId?: unknown; path?: unknown }
          : undefined;
        if (
          session &&
          session.agent === "claude" &&
          isActiveStatus(session.status) &&
          transcript &&
          typeof transcript.nativeId === "string" &&
          transcript.nativeId.length > 0 &&
          typeof transcript.path === "string" &&
          transcript.path.length > 0 &&
          (!observation || observation.nativeId === transcript.nativeId)
        ) {
          const previous = await this.ingestLiveTranscript(session.id, transcript.nativeId, transcript.path);
          previous.forEach((nativeId) => earlierNativeIds.add(nativeId));
        }

        const sessions = this.sessions.getByRunId(resolvedRunId);
        const sessionIds = sessions.map((session) => session.id);
        const attributions = this.usageLedger.attributionsFor(sessionIds);
        const linkStates = this.nativeLinks.linksFor(sessionIds).map(({ sessionId, state }) => ({ sessionId, state }));
        send({ result: aggregateRunUsage(resolvedRunId, sessions, attributions, linkStates) });
        if (session && earlierNativeIds.size > 0) {
          this.queueOpenUsageReconciliation(session.id, [...earlierNativeIds]);
        }
        break;
      }

      case "usage.query": {
        const p = (params || {}) as UsageQueryParams;
        try {
          const projectAliases = resolveProjectAliases(loadConfig());
          const result = await queryUsageByProject(this.sessions, p, {
            projectAliases,
            resolver: this.remoteProjects,
          });
          send({ result });
        } catch (error) {
          send({ error: { code: "USAGE_QUERY_ERROR", message: errorMessage(error) } });
        }
        break;
      }

      case "web.ensure": {
        const p = (params || {}) as WebEnsureParams;
        try {
          send({ result: await this.webHost().ensure(p) });
        } catch (error) {
          if (error instanceof WebEnsureError) {
            send({ error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } });
          } else {
            send({ error: { code: "WEB_START_FAILED", message: errorMessage(error) } });
          }
        }
        break;
      }

      case "daemon.stop": {
        send({ result: { ok: true } });
        void this.handleShutdown("daemon.stop").finally(() => process.exit(0));
        break;
      }

      default:
        send({ error: { code: "UNKNOWN_METHOD", message: `Unknown method ${method}` } });
      }
    } catch (error) {
      if (error instanceof AmbiguousSessionIdError) {
        send({ error: { code: error.code, message: error.message } });
        return;
      }
      throw error;
    }
  }

  private addSubscriber(sessionId: string, socket: net.Socket): void {
    if (!this.subscribers.has(sessionId)) this.subscribers.set(sessionId, new Set());
    this.subscribers.get(sessionId)!.add(socket);
    const drop = () => {
      const subs = this.subscribers.get(sessionId);
      if (!subs) return;
      subs.delete(socket);
      if (subs.size === 0) this.subscribers.delete(sessionId);
    };
    socket.on("close", drop);
    socket.on("error", drop);
  }

  private broadcast(sessionId: string, event: AgentEvent): void {
    const subs = this.subscribers.get(sessionId);
    if (!subs) return;
    const msg = JSON.stringify({ type: "event", event: withSchemaVersion(event), id: sessionId }) + "\n";
    for (const s of subs) {
      try { s.write(msg); } catch {}
    }
    // If terminal, also send done
    if (event.type === "session.completed" || event.type === "session.failed") {
      const doneMsg = JSON.stringify({ type: "done", id: sessionId }) + "\n";
      for (const s of subs) {
        try { s.write(doneMsg); } catch {}
        // keep socket open a moment then?
      }
    }
  }

  private emit(sessionId: string, event: AgentEvent): void {
    this.events.append(sessionId, event);
    this.broadcast(sessionId, event);
  }

  private webHost(): WebHost {
    this.web ??= new WebSupervisor({ log: appendDaemonLog, spawnChild: this.spawnWebChild });
    return this.web;
  }

  /**
   * Start the web console with the daemon so its address answers without a
   * prior web command. Not awaited: IPC never waits on the web stack.
   */
  autostartWeb(): void {
    const config = loadConfig();
    const { port, invalid } = resolveWebPort(config);
    const { host, invalid: invalidHost } = resolveWebHost(config);
    if (invalid !== undefined) appendDaemonLog(invalidWebPortMessage(invalid));
    if (invalidHost !== undefined) appendDaemonLog(invalidWebHostMessage(invalidHost));
    this.webHost()
      .ensure({ preferredPort: port, preferredHost: host })
      .catch((error: unknown) => appendDaemonLog(`web autostart failed: ${errorMessage(error)}`));
  }

  private async startDriverForSession(
    sessionId: string,
    prompt: string,
    model?: string,
    options?: {
      rawPrompt?: string;
      logGeneration?: number;
      isFallbackStart?: boolean;
      onStarted?: () => void;
      /** The first turn of a night, which is not on record yet. */
      opensNight?: boolean;
    },
  ): Promise<void> {
    const cancelled = () =>
      this.shuttingDown || (options?.isFallbackStart === true && this.cancellingFallback.has(sessionId));
    const session = this.sessions.get(sessionId);
    if (cancelled()) return;
    if (!session) throw new Error("Session not found for driver start");

    const driver = this.registry.get(session.agent);
    if (cancelled()) return;
    const turnEvent: AgentEvent = {
      type: "turn.started",
      sessionId,
      timestamp: new Date().toISOString(),
      prompt,
      ...(options?.rawPrompt !== undefined ? { raw: { rawPrompt: options.rawPrompt } } : {}),
      ...(options?.isFallbackStart ? { raw: CONTINUATION_RAW } : {}),
    };
    const recorded = await this.writeWhenFree(() => this.inTransaction(() => {
      this.sessions.update(sessionId, { status: "working" });
      this.events.append(sessionId, turnEvent);
    }), cancelled);
    if (!recorded) return;
    this.broadcast(sessionId, turnEvent);

    const pendingStart = Promise.withResolvers<void>();
    this.pendingDriverStarts.add(pendingStart.promise);
    let drvSession: DriverSession;
    try {
      drvSession = await driver.start({
        sessionId,
        prompt,
        cwd: session.worktree || session.cwd,
        runId: session.runId ?? undefined,
        model: model || session.model,
        // Read back from the session rather than the request so a follow-up turn
        // from send() runs with the same effort/tier the session was started with.
        effort: session.effort,
        fast: session.fast,
        sandbox: session.sandbox,
        dangerouslyBypassApprovalsAndSandbox: session.dangerouslyBypassApprovalsAndSandbox,
        ...(options?.logGeneration !== undefined ? { logGeneration: options.logGeneration } : {}),
        env: options?.opensNight || this.inRunningNight(session) ? nightGuardEnv(resolvePluginDir()) : undefined,
      });
      if (cancelled()) {
        try { await driver.stop(drvSession); } catch {}
        return;
      }

      // Update pid and native id when available
      const started = drvSession;
      if (started.pid || session.retryAt) {
        await this.writeWhenFree(() => this.sessions.update(sessionId, {
          ...(started.pid ? { pid: started.pid, pidStartTime: processStartTime(started.pid) } : {}),
          // A usage limit retry counts as waiting until its process is on record.
          retryAt: null,
        }));
      }
      // Poll native id shortly
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 200));
        if (cancelled()) {
          try { await driver.stop(drvSession); } catch {}
          return;
        }
        const handle = driver.getHandle?.(sessionId);
        if (
          handle &&
          typeof handle === "object" &&
          "nativeSessionId" in handle &&
          typeof handle.nativeSessionId === "string" &&
          handle.nativeSessionId !== session.nativeSessionId
        ) {
          const { nativeSessionId } = handle;
          await this.writeWhenFree(() => this.sessions.update(sessionId, { nativeSessionId }));
          session.nativeSessionId = nativeSessionId;
          break;
        }
        if (drvSession.nativeSessionId) {
          await this.writeWhenFree(() => this.sessions.update(sessionId, { nativeSessionId: started.nativeSessionId }));
          break;
        }
      }

      if (cancelled()) {
        try { await driver.stop(drvSession); } catch {}
        return;
      }
    } finally {
      pendingStart.resolve();
      this.pendingDriverStarts.delete(pendingStart.promise);
    }
    options?.onStarted?.();
    // Attach events
    await this.attachDriverEvents(sessionId, driver, drvSession);
  }

  /** `endOld` ends the harness of the tier being left. */
  private async executeFallback(
    sessionId: string,
    plan: PendingBootFallback,
    endOld?: () => Promise<void>,
  ): Promise<void> {
    if (this.fallbackInFlight.has(sessionId)) return;
    this.fallbackInFlight.add(sessionId);
    // Let go once only. This call lasts as long as the turn it starts, and a
    // limit in that turn has the next switch claim the session meanwhile.
    let claimed = true;
    const releaseClaim = () => {
      if (!claimed) return;
      claimed = false;
      this.fallbackInFlight.delete(sessionId);
      this.cancellingFallback.delete(sessionId);
    };
    try {
      if (this.shuttingDown || this.cancellingFallback.has(sessionId)) return;
      const current = this.sessions.get(sessionId);
      if (!current || isTerminalStatus(current.status) || current.origin === "open") return;
      // "restart" runs the tier the session is already on from the top.
      const restart = plan.mode === "restart";
      if (!current.role && !restart) return;

      const cancelled = () => this.shuttingDown || this.cancellingFallback.has(sessionId);
      // One that reported its limit and stayed would edit the same directory
      // as the next tier, and the log rotation below drops the record of it.
      try {
        await endOld?.();
      } catch (error) {
        appendDaemonLog(`could not end the limited harness of ${sessionId}: ${errorMessage(error)}`);
      }
      const allEventsBefore = this.events.listAll(sessionId);
      if (cancelled()) return;

      const cfg = loadConfig();
      const tierStart = restart
        ? { model: current.model, effort: current.effort }
        : resolveTierStart(plan.to, current.effort);
      if ("warning" in tierStart && tierStart.warning) appendDaemonLog(`fallback ${sessionId} ${tierStart.warning}`);
      const nextEffort = tierStart.effort;
      const nextModel = tierStart.model;
      const nextSandbox = plan.to.harness === "codex"
        ? current.sandbox ?? resolveDefaultSandbox(cfg)
        : undefined;
      const nextBypass = plan.to.harness === "codex"
        ? current.dangerouslyBypassApprovalsAndSandbox
        : false;
      const nextFast = plan.to.harness === "claude" && !restart ? false : current.fast;

      const withNotice = buildFallbackPrompt(extractTaskPrompt(allEventsBefore) ?? "");
      // With no role this still puts back the run section the first start had.
      const nextPrompt = firstTurnHasRawPrompt(allEventsBefore)
        ? resolveRolePrompt(resolvePluginDir(), current.role ?? undefined, withNotice)
        : withNotice;

      // Everything below is the switch itself and must be all-or-nothing: a
      // cancellation raised while the prompt was composed leaves the row
      // claiming a tier that never runs, and the event log recording it.
      if (cancelled()) return;

      let fallbackEvent: SessionFallbackEvent | undefined;
      if (plan.mode === "emit_and_start") {
        const from = plan.from ?? {
          harness: current.agent,
          model: current.model ?? "",
        };
        fallbackEvent = {
          type: "session.fallback",
          sessionId,
          timestamp: new Date().toISOString(),
          from: { harness: from.harness, model: from.model },
          to: { harness: plan.to.harness, model: nextModel ?? "" },
          reason: "USAGE_LIMIT",
          tier: plan.index,
        };
      }

      // One transaction, so a busy store leaves no switch on record that the
      // row does not show, and a retry does not record it twice.
      const switched = await this.writeWhenFree(() => this.inTransaction(() => {
        if (fallbackEvent) this.events.append(sessionId, fallbackEvent);
        this.sessions.update(sessionId, {
          agent: plan.to.harness,
          model: nextModel,
          effort: nextEffort ?? null,
          sandbox: (nextSandbox ?? null) as unknown as CodexSandbox | undefined,
          dangerouslyBypassApprovalsAndSandbox: nextBypass,
          fast: nextFast,
          nativeSessionId: null,
          pid: null,
          pidStartTime: null,
          ...(restart ? {} : { logOffset: 0, stderrOffset: 0 }),
          status: "starting",
          failure: null,
          lastEvent: `${restart ? "restart" : "fallback"}: ${plan.to.harness}/${nextModel}`.slice(0, 200),
          updatedAt: new Date(),
        });
      }), cancelled);
      if (!switched) return;
      if (fallbackEvent) this.broadcast(sessionId, fallbackEvent);

      // A restart appends to the logs of the generation it is already on.
      if (!restart) rotateSessionLogs(sessionId, Math.max(0, plan.logGeneration - 1));

      await this.startDriverForSession(sessionId, nextPrompt, nextModel, {
        logGeneration: plan.logGeneration,
        isFallbackStart: true,
        onStarted: releaseClaim,
      });
    } catch (e) {
      if (this.shuttingDown || this.cancellingFallback.has(sessionId)) return;
      if (isStoreBusy(e) && this.keepLimitWait(sessionId)) return;
      await this.recordStartFailure(sessionId, e);
    } finally {
      releaseClaim();
    }
  }

  /** A turn the daemon tried to start by itself and could not. */
  private async recordStartFailure(sessionId: string, error: unknown): Promise<void> {
    const msg = errorMessage(error);
    const failure = classifyStartFailure(error);
    const failEv: AgentEvent = {
      type: "session.failed",
      sessionId,
      timestamp: new Date().toISOString(),
      error: msg,
      failure,
      raw: error,
    };
    // Insists on a busy store: an unrecorded failure leaves a row that looks
    // active with nothing behind it.
    try {
      const recorded = await this.writeWhenFree(() => this.inTransaction(() => {
        this.events.append(sessionId, failEv);
        this.sessions.setStatus(sessionId, "failed", { lastEvent: msg.slice(0, 200), failure });
      }));
      if (!recorded) return;
    } catch (writeError) {
      appendDaemonLog(`could not record the failure of ${sessionId}: ${errorMessage(writeError)}`);
    }
    this.broadcast(sessionId, failEv);
  }

  /**
   * When a session that just hit its usage limit goes on, or undefined when it
   * fails instead: the retry is off, or the reset is past the longest wait.
   */
  private planWaitAfterLimit(session: Session): LimitWait | undefined {
    if (session.origin === "open" || isTerminalStatus(session.status)) return undefined;
    // A switch, a stop or a shutdown already owns what happens next.
    if (this.shuttingDown || this.fallbackInFlight.has(session.id)) return undefined;
    const cfg = loadConfig();
    const policy = resolveLimitRetry(cfg);
    const limitedAt = this.limitedAt(session.id);
    const events = this.events.listAll(session.id);
    const wait = planLimitWait({
      nowMs: limitedAt.getTime(),
      tiers: [
        {
          harness: session.agent,
          model: session.model,
          resetsAtMs: ownReset(events, limitedAt.getTime(), resolveCooldownMinutes(cfg) * 60_000),
        },
        ...roleTiersOf(session, cfg),
      ],
      cooldowns: this.cooldowns.listActive(limitedAt),
      streak: readLimitStreak(events),
      policy,
    });
    return wait && !isOverdue(wait.retryAt, Date.now(), policy) ? wait : undefined;
  }

  /** When a limit being recorded now was hit: long ago, if recovery found it in the log of a dead harness. */
  private limitedAt(sessionId: string): Date {
    return this.deadLogEnds.get(sessionId) ?? new Date();
  }

  /** Whether a limit was hit too long ago for any tier to go on by itself. */
  private limitIsStale(sessionId: string, cfg: CodedeckConfig): boolean {
    return isOverdue(this.limitedAt(sessionId).toISOString(), Date.now(), resolveLimitRetry(cfg));
  }

  /** Puts the session to wait. The caller owns the transaction and calls announceLimitWait. */
  private recordLimitWait(session: Session, wait: LimitWait): SessionWaitingEvent {
    const event = waitingEvent(session.id, wait, new Date());
    this.events.append(session.id, event);
    this.sessions.setStatus(session.id, "idle", {
      retryAt: wait.retryAt,
      nativeSessionId: session.nativeSessionId ?? this.runtimeNativeId(session),
      // The process is over or about to be; a dead PID would show as "dead".
      pid: null,
      pidStartTime: null,
      failure: null,
      completedAt: null,
      lastEvent: `usage limit, retry at ${wait.retryAt}`,
    });
    return event;
  }

  private announceLimitWait(event: SessionWaitingEvent): void {
    appendDaemonLog(`${event.sessionId} waits out the usage limit until ${event.until} (attempt ${event.attempt})`);
    this.broadcast(event.sessionId, event);
    this.limitRetry.arm();
  }

  private runtimeNativeId(session: Session): string | undefined {
    return this.handleNativeId(this.registry.get(session.agent), session.id);
  }

  private handleNativeId(driver: AgentDriver, sessionId: string): string | undefined {
    const handle = driver.getHandle?.(sessionId) as { nativeSessionId?: unknown } | undefined;
    return typeof handle?.nativeSessionId === "string" ? handle.nativeSessionId : undefined;
  }

  // A harness that reported the end of its turn but never exited would share
  // the native conversation and the log files with the next one. Returns false
  // while the old turn may still be going; the caller asks again later.
  private async endLimitedTurn(s: Session): Promise<boolean> {
    const runtime = this.runtimeOf(s) as { done?: boolean; drained?: boolean } | undefined;
    if (runtime) {
      if (runtime.done !== true) {
        await this.registry.get(s.agent).stop({ id: s.id, nativeSessionId: s.nativeSessionId, cwd: s.worktree || s.cwd });
      }
      return runtime.done === true && runtime.drained === true;
    }
    // A daemon that restarted meanwhile knows the process only by its metadata,
    // which is gone if the harness was seen to exit. Only one proven to be ours
    // is stopped. Where that cannot be proven (Windows, macOS) the retry holds:
    // it can be late, but two harnesses on one conversation cannot be undone.
    return await this.endLimitedProcess(s.id) || this.unprovenProcess(s.id) === undefined;
  }

  /** A live PID that may be the harness of a limited turn, where the platform cannot tell. */
  private unprovenProcess(sessionId: string): number | undefined {
    const left = readSessionProcessMetadata(sessionId);
    return left && recordedIdentity(left) === "unknown" && !predatesBoot(left.recordedAt) ? left.pid : undefined;
  }

  /** The harness of a limited turn that is still alive and proven to be ours. */
  private limitedProcess(sessionId: string): { pid: number; pidStartTime?: string } | undefined {
    const left = readSessionProcessMetadata(sessionId);
    if (!left || recordedIdentity(left) !== "match") return undefined;
    return { pid: left.pid, pidStartTime: left.pidStartTime };
  }

  private async endLimitedProcess(sessionId: string): Promise<boolean> {
    const proven = this.limitedProcess(sessionId);
    if (proven) await killTree(proven.pid, 3000, proven.pidStartTime);
    return proven !== undefined;
  }

  /**
   * Opens a turn the daemon decided on by itself, for a session that is not
   * running. `restart` leaves the conversation behind and starts over from the
   * task. Returns false when it cannot take one right now. A turn that cannot
   * start ends the session `failed`, like one that crashed.
   */
  private async wakeSession(sessionId: string, message: string, restart: boolean): Promise<boolean> {
    const s = this.sessions.getExact(sessionId);
    if (!s || this.shuttingDown || !isTerminalStatus(s.status)) return false;
    if (this.sessionLocks.has(sessionId) || this.fallbackInFlight.has(sessionId)) return false;
    const runtime = this.runtimeOf(s) as { done?: boolean; drained?: boolean } | undefined;
    const exited = runtime ? runtime.done === true && runtime.drained === true : !this.pidMayBeLive(s);
    if (!exited && Date.now() - (s.completedAt ?? s.updatedAt).getTime() < EXIT_GRACE_MS) return false;
    this.sessionLocks.add(sessionId);
    const resumes = !!s.nativeSessionId && !restart;
    try {
      if ((!exited && !(await this.endLimitedTurn(s))) || this.shuttingDown) return false;
      if (resumes) await this.runResumeTurn(s, message, CONTINUATION_RAW);
      else this.sessions.setStatus(sessionId, "starting", { failure: null, completedAt: null });
    } catch (e) {
      if (this.shuttingDown) return false;
      await this.recordStartFailure(sessionId, e);
    } finally {
      if (!this.shuttingDown) this.sessionLocks.delete(sessionId);
    }
    if (!resumes) {
      const progress = deriveTierProgress(this.events.listByType(sessionId, "session.fallback"));
      void this.executeFallback(sessionId, {
        mode: "restart",
        index: progress.currentTierIndex,
        to: { harness: s.agent, model: s.model ?? "" },
        logGeneration: progress.usageLimitFallbacks,
      });
    }
    return true;
  }

  /** Whether the session is the orchestrator of a night in progress, or anywhere under it. */
  private inRunningNight(session: Session): boolean {
    const seen = new Set<string>();
    for (let s: Session | null = session; s && !seen.has(s.id); s = s.parentId ? this.sessions.getExact(s.parentId) : null) {
      if (this.nights.isRunning(s.id)) return true;
      seen.add(s.id);
    }
    return false;
  }

  private nightWorkers(sessionId: string, all = false): NightWorker[] {
    return this.sessions.listDescendants(sessionId)
      .filter((s) => all || s.parentId === sessionId)
      .map((s) => ({
        id: s.id,
        ...(s.role ? { role: s.role } : {}),
        ...(s.cardId !== undefined ? { cardId: s.cardId } : {}),
        status: withLiveStatus(s).status,
        endedAtMs: (s.completedAt ?? s.updatedAt).getTime(),
      }));
  }

  private async finishNight(night: Night, outcome: NightOutcome, summary: string): Promise<void> {
    try {
      // The note last: a busy store has the whole step taken again.
      this.board.move(night.cardId, "review", "system");
      this.board.note(night.cardId, summary, "system");
    } catch (error) {
      if (isStoreBusy(error)) throw error;
      // Archived by hand meanwhile: the night still has to end.
      appendDaemonLog(`night ${night.sessionId}: no report on card ${night.cardId}: ${errorMessage(error)}`);
    }
    await this.writeWhenFree(() => this.nights.finish(night.sessionId, outcome, new Date()));
  }

  private async answerNightRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    return handleNightRequest(method, params, {
      nights: this.nights,
      board: this.board,
      pluginDir: resolvePluginDir(),
      tiers: () => resolveRoleTiers("orchestrator", loadConfig()),
      session: (id) => this.sessions.getExact(id),
      workers: (id) => this.nightWorkers(id, true),
      createSession: async (tier, { rawPrompt, ...params }) => {
        const { model, effort } = resolveTierStart(tier, undefined);
        const result = await this.requestSelf("session.create", {
          ...params,
          agent: tier.harness,
          model,
          effort,
          role: "orchestrator",
          rawPrompt,
          prompt: resolveRolePrompt(resolvePluginDir(), "orchestrator", rawPrompt),
          worktree: false,
          detach: true,
          opensNight: true,
        });
        return (result as { session: Session }).session;
      },
      arm: () => this.nightRunner.arm(),
      check: (cwd) => {
        const cfg = loadConfig();
        return checkNight({
          cwd,
          tiers: { orchestrator: resolveRoleTiers("orchestrator", cfg), general: resolveRoleTiers("general", cfg) },
          codexSandbox: resolveDefaultSandbox(cfg),
        });
      },
    });
  }

  /** A request the daemon makes to itself, with the checks any client gets. */
  private async requestSelf(method: IpcRequest["method"], params: unknown): Promise<unknown> {
    let reply: IpcResponse | undefined;
    const socket = { write: (line: string) => { reply ??= JSON.parse(line) as IpcResponse; return true; } };
    await this.handleRequest({ id: "daemon", method, params } as IpcRequest, socket as unknown as net.Socket);
    if (reply?.error) throw new CodedeckError(reply.error.message, reply.error.code);
    return reply?.result;
  }

  /** The wait of a session is over: go on, on whichever tier has quota. */
  private async retryAfterLimit(sessionId: string): Promise<void> {
    if (this.shuttingDown || this.sessionLocks.has(sessionId) || this.fallbackInFlight.has(sessionId)) return;
    this.sessionLocks.add(sessionId);
    const settled = Promise.withResolvers<void>();
    const retry = { cancelled: false, settled: settled.promise };
    this.limitRetries.set(sessionId, retry);
    let start: PendingBootFallback | undefined;
    try {
      const s = this.sessions.getExact(sessionId);
      if (!s?.retryAt || isTerminalStatus(s.status)) return;
      // A night whose time came ends this wait instead.
      if (this.nights.isRunning(sessionId) && Date.now() >= Date.parse(this.nights.get(sessionId)!.until)) return;
      const cfg = loadConfig();
      const policy = resolveLimitRetry(cfg);
      const ended = await this.endLimitedTurn(s);
      if (this.shuttingDown || retry.cancelled) return;
      // An old turn that never lets go holds the retry only so long.
      if (!ended && !isOverdue(s.retryAt, Date.now(), policy)) {
        if (!this.heldRetries.has(sessionId)) {
          this.heldRetries.add(sessionId);
          appendDaemonLog(`usage limit wait of ${sessionId} is over, but its old harness may still run; holding the retry`);
        }
        return;
      }
      this.heldRetries.delete(sessionId);

      const now = new Date();
      const events = this.events.listAll(sessionId);
      const progress = deriveTierProgress(events);
      const wake = planLimitWake({
        nowMs: now.getTime(),
        retryAt: s.retryAt,
        current: {
          harness: s.agent,
          model: s.model,
          resetsAtMs: ownReset(events, now.getTime(), resolveCooldownMinutes(cfg) * 60_000),
        },
        roleTiers: roleTiersOf(s, cfg),
        cooldowns: this.cooldowns.listActive(now),
        streak: readLimitStreak(events),
        policy,
      });
      appendDaemonLog(`usage limit wait of ${sessionId} is over: ${wake.action}`);

      if (wake.action === "wait") {
        this.announceLimitWait(this.inTransaction(() => this.recordLimitWait(s, wake.wait)));
      } else if (wake.action === "give_up") {
        this.giveUpOnLimit(s, events);
      } else if (wake.action === "switch") {
        start = {
          mode: "emit_and_start",
          index: wake.index,
          from: { harness: s.agent, model: s.model ?? "" },
          to: wake.to,
          logGeneration: progress.usageLimitFallbacks + 1,
        };
      } else {
        // Only the row's id: a runtime of this harness may be from an earlier tier.
        if (s.nativeSessionId && this.registry.get(s.agent).capabilities().resume) {
          await this.runResumeTurn(s, buildLimitRetryPrompt(events), CONTINUATION_RAW);
        } else {
          start = {
            mode: "restart",
            index: progress.currentTierIndex,
            to: { harness: s.agent, model: s.model ?? "" },
            logGeneration: progress.usageLimitFallbacks,
          };
        }
      }
    } catch (e) {
      // Shutting down: the row still waits, and the next boot picks it up.
      if (this.shuttingDown) return;
      if (isStoreBusy(e) && this.keepLimitWait(sessionId)) return;
      await this.recordStartFailure(sessionId, e);
    } finally {
      if (!this.shuttingDown) this.sessionLocks.delete(sessionId);
      this.limitRetries.delete(sessionId);
      settled.resolve();
    }
    // Claimed in this same tick, so a stop that waited above finds it in flight.
    if (start) await this.executeFallback(sessionId, start);
  }

  private giveUpOnLimit(s: Session, events: readonly AgentEvent[]): void {
    const last = events.findLast((event) => event.type === "session.failed");
    const error = last?.error ?? "usage limit reached";
    // The failure that began the wait already lists the tiers it went through.
    const failure = { ...(last?.failure ?? classifyFailure(error)) };
    // The queue was promised to go out after the retry, which will not happen.
    const unsent = this.sessions.getExact(s.id)?.pendingMessage;
    if (unsent) {
      failure.detail = `${failure.detail ? `${failure.detail} ` : ""}(queued message not sent: ${unsent.slice(0, 200)})`;
    }
    const event: AgentEvent = {
      type: "session.failed",
      sessionId: s.id,
      timestamp: new Date().toISOString(),
      error,
      failure,
    };
    this.inTransaction(() => {
      this.events.append(s.id, event);
      this.sessions.setStatus(s.id, "failed", { lastEvent: error.slice(0, 200), failure });
    });
    this.broadcast(s.id, event);
  }

  /**
   * Insists on a write until the store is free. Giving up on one about a
   * process that runs, or a switch half made, would strand the session.
   * Returns false when a shutdown, or whatever `cancelled` reads, came first.
   */
  private async writeWhenFree(write: () => void, cancelled: () => boolean = () => this.shuttingDown): Promise<boolean> {
    for (let attempt = 0; !cancelled(); attempt += 1) {
      try {
        write();
        return true;
      } catch (error) {
        if (!isStoreBusy(error)) throw error;
        await sleep(Math.min(STORE_BUSY_RETRY_BASE_MS * 2 ** attempt, STORE_BUSY_RETRY_MAX_MS));
      }
    }
    return false;
  }

  private inTransaction<T>(run: () => T): T {
    const db = this.db.getHandle();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  /** Best-effort queue cancel; stop/release own the terminal outcome. */
  private clearPending(sessionId: string): void {
    try { this.sessions.update(sessionId, { pendingMessage: null, pendingAt: null }); } catch {}
  }

  /**
   * Starts a resumed turn; caller MUST hold sessionLocks for the session.
   * Shared by session.send (immediate) and tryDispatch (queued) so both
   * paths emit the same frames in the same order.
   */
  private async runResumeTurn(s: Session, message: string, raw?: unknown): Promise<void> {
    const driver = this.registry.get(s.agent);
    if (this.shuttingDown) {
      const early = new Error("daemon is shutting down") as NodeJS.ErrnoException;
      early.code = "SERVICE_UNAVAILABLE";
      throw early;
    }
    // A new turn puts the session back in play: a later failure or question
    // must reach the console again, and the previous turn's failure and end
    // time no longer describe it.
    this.sessions.setStatus(s.id, "working", {
      lastEvent: `send: ${message.slice(0, 80)}`,
      dismissedAt: null,
      failure: null,
      completedAt: null,
    });
    const turnEvent: AgentEvent = {
      type: "turn.started",
      sessionId: s.id,
      timestamp: new Date().toISOString(),
      prompt: message,
      ...(raw !== undefined ? { raw } : {}),
    };
    this.emit(s.id, turnEvent);
    const drvSession: DriverSession = {
      id: s.id,
      runId: s.runId ?? undefined,
      nativeSessionId: s.nativeSessionId,
      // Keep the rotated-log namespace: this turn runs on the tier the
      // session is on, and an earlier tier may have written at these offsets.
      logGeneration: deriveTierProgress(this.events.listByType(s.id, "session.fallback")).usageLimitFallbacks,
      cwd: s.worktree || s.cwd,
      model: s.model,
      effort: s.effort,
      fast: s.fast,
      sandbox: s.sandbox,
      dangerouslyBypassApprovalsAndSandbox: s.dangerouslyBypassApprovalsAndSandbox,
      pid: s.pid,
      pidStartTime: s.pidStartTime,
      env: this.inRunningNight(s) ? nightGuardEnv(resolvePluginDir()) : undefined,
    };
    try {
      await driver.send(drvSession, message);
    } catch (e) {
      if (this.shuttingDown) { try { await driver.stop(drvSession); } catch {} }
      throw e;
    }
    const handle = driver.getHandle?.(s.id);
    const handleNativeId =
      handle &&
      typeof handle === "object" &&
      "nativeSessionId" in handle &&
      typeof handle.nativeSessionId === "string"
        ? handle.nativeSessionId
        : undefined;
    const newNative = handleNativeId || drvSession.nativeSessionId;
    // Until here a usage limit retry still counts as waiting: a daemon that
    // dies while starting it leaves a row the next boot tries again.
    const recorded = await this.writeWhenFree(() => this.sessions.update(s.id, {
      status: "working",
      retryAt: null,
      ...(newNative && newNative !== s.nativeSessionId ? { nativeSessionId: newNative } : {}),
      ...(drvSession.pid ? { pid: drvSession.pid, pidStartTime: processStartTime(drvSession.pid) } : {}),
    }));
    if (!recorded) {
      try { await driver.stop(drvSession); } catch {}
      const late = new Error("daemon is shutting down") as NodeJS.ErrnoException;
      late.code = "SERVICE_UNAVAILABLE";
      throw late;
    }
    // Attach event loop for new turn
    this.attachDriverEvents(s.id, driver, drvSession).catch(() => {});
  }

  /**
  +   * Starts the queued message as a new turn when the session is resumable.
  +   * Never blocks: returns false leaving the slot intact when busy,
  +   * unresumable, or shutting down. The stream tail calls this, and the
  +   * busy send path calls it to converge on races (enqueue landing as the
  +   * turn ends starts immediately instead of stranding).
  +   */
  private async tryDispatch(sessionId: string): Promise<boolean> {
    if (this.shuttingDown || this.sessionLocks.has(sessionId)) return false;
    // A tier switch goes first: the row still names the harness it is leaving,
    // and the message goes out after the turn of the next one.
    if (this.fallbackInFlight.has(sessionId)) return false;
    const queued = this.sessions.get(sessionId);
    // A session waiting out a usage limit takes its queue after the retry.
    if (!queued || !queued.pendingMessage || queued.origin === "open" || queued.retryAt) return false;
    this.sessionLocks.add(sessionId);
    let message: string | undefined;
    let pendingAt: string | null | undefined;
    try {
      const s = this.sessions.get(sessionId);
      if (!s || !s.pendingMessage || s.origin === "open") return false;
      const driver = this.registry.get(s.agent);
      if (!driver.capabilities().resume) return false;
      const handle = driver.getHandle?.(s.id);
      const hs = handle && typeof handle === "object"
        ? handle as { done?: boolean; drained?: boolean; nativeSessionId?: unknown }
        : undefined;
      // Same resolution as SessionDriver.send: without a native id the start
      // would only throw after emitting turn.started and flipping status, so
      // leave the slot quietly for a manual send instead.
      const nativeId = s.nativeSessionId
        || (typeof hs?.nativeSessionId === "string" ? hs.nativeSessionId : undefined);
      if (!nativeId) return false;
      if (s.status === "starting") return false;
      if (handle !== undefined && (hs?.done !== true || hs?.drained !== true)) return false;
      if (this.pidMayBeLive(s)) return false;
      message = s.pendingMessage;
      pendingAt = s.pendingAt;
      // Clear first so a crash mid-start cannot double-send; restored below
      // when the start fails.
      this.sessions.update(s.id, { pendingMessage: null, pendingAt: null });
      await this.runResumeTurn(s, message);
      return true;
    } catch (e) {
      const errText = errorMessage(e);
      const unavailable = (e as NodeJS.ErrnoException)?.code === "SERVICE_UNAVAILABLE" || this.shuttingDown;
      if (!unavailable) {
        const failure = classifyFailure(errText);
        const errEv: AgentEvent = {
          type: "session.failed",
          sessionId,
          timestamp: new Date().toISOString(),
          error: errText,
          failure,
        };
        try { this.events.append(sessionId, errEv); } catch {}
        this.broadcast(sessionId, errEv);
        try { this.sessions.setStatus(sessionId, "failed", { lastEvent: errText.slice(0, 200), failure }); } catch {}
      }
      // Restore the slot so a failed dispatch never vanishes silently; the
      // next manual send (or a future tail) retries it.
      try {
        if (message !== undefined) {
          this.sessions.update(sessionId, { pendingMessage: message, pendingAt: pendingAt ?? new Date().toISOString() });
        }
      } catch {}
      return false;
    } finally {
      if (!this.shuttingDown) this.sessionLocks.delete(sessionId);
    }
  }

  // Commits one event with its cursor. A busy store is the daemon's problem,
  // not the session's: the harness keeps running and its output stays in the
  // log file, so retry the same event until the store frees up instead of
  // failing a live session. Returns undefined when shutdown interrupts the
  // wait (the drain owns the outcome); any other error propagates.
  private async persistDriverEvent(
    sessionId: string,
    driver: AgentDriver,
    ev: AgentEvent,
  ): Promise<{
    inserted: number;
    fallbackPlan?: NextFallbackTierPlan;
    waiting?: SessionWaitingEvent;
    event: AgentEvent;
  } | undefined> {
    const db = this.db.getHandle();
    for (let attempt = 0; ; attempt += 1) {
      try {
        // IMMEDIATE takes the write lock up front, so busy_timeout applies.
        // A deferred BEGIN read first and then got SQLITE_BUSY_SNAPSHOT on
        // the upgrade, which no busy handler retries.
        db.exec("BEGIN IMMEDIATE");
        try {
          let fallbackPlan: NextFallbackTierPlan | undefined;
          let waiting: SessionWaitingEvent | undefined;
          let eventToPersist: AgentEvent = ev;
          let usageLimitCooldown: { harness: AgentId; provider?: string; until: Date } | undefined;
          if (ev.type === "session.failed" && ev.failure?.code === "USAGE_LIMIT") {
            const current = this.sessions.get(sessionId);
            if (current && current.status !== "stopped") {
              const cfg = loadConfig();
              const parsedReset = ev.failure.resetsAt ? Date.parse(ev.failure.resetsAt) : Number.NaN;
              const until = Number.isFinite(parsedReset)
                ? new Date(parsedReset)
                : new Date(this.limitedAt(sessionId).getTime() + resolveCooldownMinutes(cfg) * 60_000);
              usageLimitCooldown = {
                harness: current.agent,
                provider: cooldownProvider(current.agent, current.model),
                until,
              };
              if (this.limitIsStale(sessionId, cfg)) {
                // Dated by the log, so the next boot does not take it for news.
                eventToPersist = { ...ev, timestamp: this.limitedAt(sessionId).toISOString() };
              } else if (!this.fallbackInFlight.has(sessionId)) {
                const role = parseRole(current.role ?? undefined);
                const tiers = resolveRoleTiers(role, cfg);
                const allEvents = this.events.listAll(sessionId);
                const plan = nextFallbackTier({
                  session: current,
                  failure: ev.failure,
                  tiers,
                  events: allEvents,
                  shuttingDown: this.shuttingDown,
                  stopRequested: this.cancellingFallback.has(sessionId),
                });
                if (plan) {
                  fallbackPlan = plan;
                } else {
                  eventToPersist = { ...ev, failure: exhaustedTierFailure(ev.failure, allEvents) };
                }
              }
            }
          }
          const inserted = this.events.append(sessionId, eventToPersist, eventToPersist.raw);
          this.saveOffsets(sessionId, driver);
          if (inserted !== 0) {
            if (usageLimitCooldown) {
              this.cooldowns.set(
                usageLimitCooldown.harness,
                usageLimitCooldown.until,
                "USAGE_LIMIT",
                usageLimitCooldown.provider,
              );
            }
            if (fallbackPlan) {
              // Keep the session non-terminal while switching tiers.
              this.sessions.update(sessionId, { updatedAt: new Date() });
            } else {
              const limited = usageLimitCooldown && this.sessions.get(sessionId);
              const wait = limited ? this.planWaitAfterLimit(limited) : undefined;
              if (limited && wait) {
                waiting = this.recordLimitWait(limited, wait);
              } else {
                // Update session status based on event.
                this.updateSessionFromEvent(sessionId, eventToPersist, inserted);
              }
            }
          } else {
            fallbackPlan = undefined;
          }
          db.exec("COMMIT");
          return { inserted, fallbackPlan, waiting, event: eventToPersist };
        } catch (error) {
          try { db.exec("ROLLBACK"); } catch {}
          throw error;
        }
      } catch (error) {
        if (!isStoreBusy(error)) throw error;
        if (this.shuttingDown) return undefined;
        if (attempt === 0) appendDaemonLog(`store busy persisting ${ev.type} for ${sessionId}; retrying`);
        await sleep(Math.min(STORE_BUSY_RETRY_BASE_MS * 2 ** attempt, STORE_BUSY_RETRY_MAX_MS));
      }
    }
  }

  private saveOffsets(sessionId: string, driver: AgentDriver): void {
    const offsets = driver.getOffsets?.(sessionId);
    if (offsets) this.sessions.update(sessionId, { logOffset: offsets.log, stderrOffset: offsets.stderr });
  }

  // Codex names no reset time when it fails on a limit, but its rollout file
  // has just recorded which window ran out. Read before the transaction.
  private dateUsageLimit(sessionId: string, ev: AgentEvent): AgentEvent {
    if (ev.type !== "session.failed" || ev.failure?.code !== "USAGE_LIMIT") return ev;
    if (ev.failure.resetsAt) {
      // "Resets in 3h" in a frame with no date of its own counts from when it
      // was read, which for the log of a dead harness is this boot.
      const writtenAt = this.deadLogEnds.get(sessionId);
      const readAt = Date.parse(ev.timestamp);
      if (!writtenAt || readAt <= writtenAt.getTime() + LOG_CLOCK_SLACK_MS) return ev;
      const { resetsAt } = classifyFailure(ev.error, undefined, undefined, { now: writtenAt });
      if (!resetsAt) return ev;
      // Leaves alone a reset that did not come from the text.
      const shiftMs = Date.parse(ev.failure.resetsAt) - Date.parse(resetsAt);
      if (Math.abs(shiftMs - (readAt - writtenAt.getTime())) > LOG_CLOCK_SLACK_MS) return ev;
      return { ...ev, timestamp: writtenAt.toISOString(), failure: { ...ev.failure, resetsAt } };
    }
    if (this.sessions.get(sessionId)?.agent !== "codex") return ev;
    const now = Date.now();
    const resetsAt = spentWindowReset(readCodexQuota({ now }), now);
    return resetsAt === undefined ? ev : { ...ev, failure: { ...ev.failure, resetsAt } };
  }

  private async attachDriverEvents(sessionId: string, driver: AgentDriver, drvSession: DriverSession): Promise<void> {
    // This turn ended on a usage limit and the session waits for the retry.
    let waiting = false;
    // It ended on one and another tier took over: read to the end, so the
    // runtime can be released, but nothing it still says is about the session.
    let switched = false;
    let nativeIdMissing = !this.sessions.getExact(sessionId)?.nativeSessionId;
    try {
      for await (const ev of driver.events(drvSession)) {
        if (switched) continue;
        // A harness that takes longer to speak than the start waits for its id
        // still has to leave it on the row: a restarted daemon resumes from there.
        const nativeSessionId = nativeIdMissing ? this.handleNativeId(driver, sessionId) : undefined;
        if (nativeSessionId) {
          await this.writeWhenFree(() => this.sessions.update(sessionId, { nativeSessionId }));
          nativeIdMissing = false;
        }
        // A stop operation owns the terminal outcome. A terminal frame already
        // buffered by the harness must not race it into the event log. Codex
        // reports one limit in two frames: the second must not end the wait.
        // A completion after the limit is another matter: the harness got
        // through it by itself, so the turn is done and there is nothing to retry.
        const locked = this.sessionLocks.has(sessionId);
        if (ev.type === "session.completed" && !locked) waiting = false;
        if ((waiting || locked) && (ev.type === "session.completed" || ev.type === "session.failed")) {
          // Move the cursor past it all the same. A daemon that dies during the
          // next turn would read it again and end that turn with it.
          await this.writeWhenFree(() => this.saveOffsets(sessionId, driver));
          continue;
        }
        const persisted = await this.persistDriverEvent(sessionId, driver, this.dateUsageLimit(sessionId, ev));
        if (persisted === undefined) return;
        if (persisted.waiting) {
          // As with a fallback, the session.failed stays out of the live
          // stream: it would send `done` to a session that is not over.
          waiting = true;
          this.announceLimitWait(persisted.waiting);
          continue;
        }
        if (persisted.fallbackPlan) {
          // Do not broadcast the intermediate session.failed (would emit `done`
          // and terminate foreground `run` / `wait` callers mid-fallback).
          switched = true;
          void this.executeFallback(
            sessionId,
            { mode: "emit_and_start", ...persisted.fallbackPlan },
            () => driver.stop(drvSession),
          );
          continue;
        }
        // Broadcast only after the durable event+cursor commit, and never
        // broadcast a replay that was already in the event store.
        if (persisted.inserted !== 0) this.broadcast(sessionId, persisted.event);
      }
    } catch (e) {
      if (this.shuttingDown || waiting || switched) return;
      // A driver exception mid-stream is a harness/pipe failure, not task
      // output — classify so agents can retry instead of blaming the work.
      const msg = errorMessage(e);
      const failure = classifyFailure(msg);
      const errEv: AgentEvent = {
        type: "session.failed",
        sessionId,
        timestamp: new Date().toISOString(),
        error: msg,
        failure,
        raw: e,
      };
      this.emit(sessionId, errEv);
      this.sessions.setStatus(sessionId, "failed", { lastEvent: msg.slice(0, 200), failure });
      return;
    }

    if (this.shuttingDown) return;
    if (switched) {
      // Leaves the runtime of the new tier alone when it is the same harness.
      try { driver.release?.(sessionId); } catch {}
      return;
    }
    if (waiting) {
      this.finishHeal(sessionId);
      forgetSessionProcess(sessionId, drvSession.pid);
      try { driver.release?.(sessionId); } catch {}
      return;
    }
    // When events done, ensure terminal status if not already. Any terminal
    // status counts — including `interrupted`, which must survive the drain
    // instead of flipping to a synthesized `failed`.
    const sess = this.sessions.get(sessionId);
    if (sess && !isTerminalStatus(sess.status)) {
      // Check last event
      const last = this.events.last(sessionId);
      if (last?.type === "session.completed") {
        this.sessions.setStatus(sessionId, "completed", { lastEvent: last.reason || "completed" });
      } else if (last?.type === "session.failed") {
        const failure = last.failure ?? classifyFailure(last.error ?? "");
        this.sessions.setStatus(sessionId, "failed", { lastEvent: last.error?.slice(0, 200), failure });
      } else {
        // Stream ended with NO terminal event: the harness died without
        // reporting (the EPIPE class of crash). A false "completed" makes a
        // polling agent proceed on missing work; "failed" is the honest
        // default and matches what the dead process implies.
        const failure: FailureInfo = {
          code: "HARNESS_CRASH",
          blame: "harness",
          retryable: true,
          detail: "event stream ended without a terminal event",
        };
        const error = sess.lastEvent || "event stream ended without a terminal event";
        const errEv: AgentEvent = { type: "session.failed", sessionId, timestamp: new Date().toISOString(), error, failure } as AgentEvent;
        this.emit(sessionId, errEv);
        this.sessions.setStatus(sessionId, "failed", { lastEvent: error.slice(0, 200), failure });
      }
    }
    this.finishHeal(sessionId);
    // Every event of the turn is persisted: keep only what later lifecycle
    // checks read, not the runtime's process handle, tailers and emitter.
    try { driver.release?.(sessionId); } catch {}
    // A message queued while the turn ran starts now as the next turn.
    // tryDispatch rechecks resumability under the lifecycle lock; a stale
    // or unresumable slot stays put for a manual send.
    if (!this.shuttingDown) void this.tryDispatch(sessionId);
  }

  private previousUsageProcessOrdinal(
    sessionId: string,
    currentSequence: number,
    eventSequence?: number,
  ): number | undefined {
    const previousUsageEvent = this.db.getHandle().prepare(`
      SELECT sequence FROM events
      WHERE session_id = ? AND type = 'usage.updated' AND sequence <= ?
        AND (? IS NULL OR sequence <> ?)
        AND (
          json_extract(normalized_payload, '$.usage.cost') IS NOT NULL OR
          json_extract(normalized_payload, '$.usage.inputTokens') IS NOT NULL OR
          json_extract(normalized_payload, '$.usage.outputTokens') IS NOT NULL OR
          json_extract(normalized_payload, '$.usage.cachedTokens') IS NOT NULL
        )
      ORDER BY sequence DESC
      LIMIT 1
    `).get(
      sessionId,
      currentSequence,
      eventSequence ?? null,
      eventSequence ?? null,
    ) as { sequence: number } | undefined;
    if (!previousUsageEvent) return;

    return (this.db.getHandle().prepare(`
      SELECT COUNT(*) AS count FROM events
      WHERE session_id = ? AND type = 'session.started' AND sequence <= ?
    `).get(sessionId, previousUsageEvent.sequence) as { count: number }).count;
  }

  private updateSessionFromEvent(sessionId: string, ev: AgentEvent, sequence?: number): void {
    try {
      const current = this.sessions.get(sessionId);
      if (current?.status === "stopped" && (ev.type === "session.completed" || ev.type === "session.failed")) {
        return;
      }
      if (ev.type === "session.started") {
        if (ev.nativeSessionId) this.sessions.update(sessionId, { nativeSessionId: ev.nativeSessionId });
      } else if (ev.type === "session.completed") {
        this.sessions.setStatus(sessionId, "completed", { lastEvent: ev.reason || "completed" });
        if (current && ev.reason !== "stopped") {
          this.cooldowns.clear(current.agent, cooldownProvider(current.agent, current.model));
        }
      } else if (ev.type === "session.failed") {
        const status = ev.failure?.code === "SHUTDOWN" ? "interrupted" : "failed";
        this.sessions.setStatus(sessionId, status, { lastEvent: ev.error.slice(0, 200), failure: ev.failure });
      } else if (ev.type === "tool.started") {
        this.sessions.update(sessionId, { lastEvent: `tool: ${ev.tool.name}` });
      } else if (ev.type === "message.queued") {
        this.sessions.update(sessionId, { lastEvent: `queued: ${ev.prompt.slice(0, 80)}` });
      } else if (ev.type === "message") {
        this.sessions.update(sessionId, { lastEvent: ev.content.slice(0, 80) });
      } else if (ev.type === "usage.updated") {
        const sess = this.sessions.get(sessionId);
        if (sess) {
          const next = ev.usage || {};
          const currentSequence = sequence ?? (
            this.db.getHandle().prepare(
              `SELECT COALESCE(MAX(sequence), 0) AS sequence FROM events WHERE session_id = ?`,
            ).get(sessionId) as { sequence: number }
          ).sequence;
          const processOrdinal = this.db.getHandle().prepare(`
            SELECT COUNT(*) AS count FROM events
            WHERE session_id = ? AND type = 'session.started' AND sequence <= ?
          `).get(sessionId, currentSequence) as { count: number };
          const sourceKey = workerSourceKey(sess, processOrdinal.count);
          if (sourceKey && !ev.incremental) {
            const previousOrdinal = sourceKey.startsWith("claude:")
              ? this.previousUsageProcessOrdinal(sessionId, currentSequence, sequence)
              : undefined;
            const seedIntoIncoming = previousOrdinal === undefined || previousOrdinal === processOrdinal.count;
            this.usageLedger.observe(sessionId, sourceKey, next, seedIntoIncoming);
            if (next.model) this.sessions.update(sessionId, { model: next.model });
          } else if (ev.incremental) {
            const cur = sess.usage || {};
            const inputTokens = (cur.inputTokens ?? 0) + (next.inputTokens ?? 0);
            const outputTokens = (cur.outputTokens ?? 0) + (next.outputTokens ?? 0);
            const cachedTokens = (cur.cachedTokens ?? 0) + (next.cachedTokens ?? 0);
            const cost =
              cur.cost !== undefined || next.cost !== undefined
                ? (cur.cost ?? 0) + (next.cost ?? 0)
                : undefined;
            this.sessions.update(sessionId, {
              usage: {
                inputTokens,
                outputTokens,
                cachedTokens,
                cost,
              },
              ...(next.model ? { model: next.model } : {}),
            });
          } else {
            this.sessions.update(sessionId, {
              usage: {
                inputTokens: next.inputTokens ?? sess.usage?.inputTokens,
                outputTokens: next.outputTokens ?? sess.usage?.outputTokens,
                cachedTokens: next.cachedTokens ?? sess.usage?.cachedTokens,
                cost: next.cost ?? sess.usage?.cost,
              },
              ...(next.model ? { model: next.model } : {}),
            });
          }
        }
      }
      this.sessions.update(sessionId, { updatedAt: new Date() });
    } catch {}
  }

  private onSignal(reason: string): void {
    // A repeated signal while draining is ignored instead of restarting the
    // flush. This also covers cross-signal repeats like TERM-then-INT.
    if (this.shuttingDown) return;
    void this.handleShutdown(reason).finally(() => process.exit(0));
  }

  // Graceful power shutdown. Exposed as a method so tests can drive the
  // drain without signals/systemd: exactly-once (concurrent callers share
  // one drain), never throws, never exits — callers decide on exit.
  public handleShutdown(reason: string): Promise<void> {
    if (!this.shutdownPromise) {
      this.shuttingDown = true;
      this.limitRetry.stop();
      this.nightRunner.stop();
      this.shutdownPromise = this.runShutdown(reason).catch(() => {});
    }
    return this.shutdownPromise;
  }

  private async runShutdown(reason: string): Promise<void> {
    // SIGTERM only; the web child holds no state worth waiting for.
    try { this.web?.close(); } catch {}
    const handle = this.db.getHandle();
    // Never close mid-transaction: roll back a stale BEGIN (best-effort)
    // BEFORE persisting, so the interrupted writes below stay durable.
    try { handle.exec("ROLLBACK"); } catch {}
    // Incremental checkpoint first: protects the DB even if SIGKILL lands
    // mid-drain. Order: PASSIVE -> persist -> kill -> TRUNCATE -> close.
    try { handle.exec("PRAGMA wal_checkpoint(PASSIVE)"); } catch {}

    const actives = this.safeListActive();
    this.prepareLiveRuntimes(actives);
    for (const s of actives) {
      await this.markInterrupted(s, reason);
    }

    // A start may still be waiting for its process handle. Let its cancellation
    // path stop that process before the daemon exits and loses the handle.
    await Promise.all(this.pendingDriverStarts);

    // Bounded grace per session, in parallel so 5+ sessions fit the delay
    // budget. Identity-checked: a recycled PID is never signaled. A row with
    // no recorded start time (Windows, macOS, legacy rows) is signaled only
    // when this daemon spawned it and still holds its runtime; otherwise
    // killTree would have nothing to check and would signal whoever now owns
    // that PID.
    await Promise.allSettled(
      actives
        .filter((s) => s.pid != null && (s.pidStartTime != null || this.hasLiveRuntime(s)))
        .map((s) => killTree(s.pid as number, 1500, s.pidStartTime)),
    );
    // Force any live runtime to consume complete lines before the final WAL
    // checkpoint. Unterminated writes are deliberately discarded by the
    // runtime's shutdown drain.
    await this.drainLiveRuntimes(actives);

    try { handle.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {}

    if (this.boundPaths) {
      try { fs.unlinkSync(this.boundPaths.sock); } catch {}
      try { fs.unlinkSync(this.boundPaths.pid); } catch {}
    }
    try { this.server?.close(); } catch {}
    try { this.db.close(); } catch {}
  }

  private safeListActive(): Session[] {
    try {
      return this.sessions.listActive();
    } catch {
      // EROFS/EIO with the FS already gone: abort the flush, still close.
      return [];
    }
  }

  private runtimeOf(session: Session): { done?: boolean } | undefined {
    try {
      const runtime = this.registry.get(session.agent).getHandle?.(session.id);
      return typeof runtime === "object" && runtime !== null ? (runtime as { done?: boolean }) : undefined;
    } catch {
      return undefined;
    }
  }

  // A runtime this daemon spawned that has not yet seen its process exit.
  // Drivers keep finished runtimes around, so presence alone proves nothing.
  private hasLiveRuntime(session: Session): boolean {
    const runtime = this.runtimeOf(session);
    return runtime !== undefined && runtime.done !== true;
  }

  private pidMayBeLive(session: Session): boolean {
    return livePidIdentity(session, this.runtimeOf(session)?.done === true);
  }

  private prepareLiveRuntimes(sessions: Session[]): void {
    for (const session of sessions) {
      try {
        const runtime = this.registry.get(session.agent).getHandle?.(session.id);
        if (!runtime || typeof runtime !== "object") continue;
        if ("prepareForShutdown" in runtime && typeof runtime.prepareForShutdown === "function") {
          runtime.prepareForShutdown();
        }
      } catch {}
    }
  }

  private async drainLiveRuntimes(sessions: Session[]): Promise<void> {
    const drains: Promise<unknown>[] = [];
    for (const session of sessions) {
      try {
        const runtime = this.registry.get(session.agent).getHandle?.(session.id);
        if (!runtime || typeof runtime !== "object") continue;
        if ("drainForShutdown" in runtime && typeof runtime.drainForShutdown === "function") {
          drains.push(Promise.resolve(runtime.drainForShutdown()));
        }
      } catch {}
    }
    await Promise.allSettled(drains);
  }

  private async markInterrupted(s: Session, reason: string): Promise<void> {
    try {
      // Serialize against an in-flight send/stop owner (bounded: the drain
      // must fit before systemd's SIGKILL), then hold the lock so attached
      // event loops discard terminal frames instead of overwriting
      // `interrupted` (see attachDriverEvents).
      const deadline = Date.now() + 500;
      while (this.sessionLocks.has(s.id) && Date.now() < deadline) {
        await sleep(50);
      }
      this.sessionLocks.add(s.id);
      // Waiting out a usage limit is not interrupted work: the next daemon
      // goes on with it. Read again, since a retry may have just started.
      if (this.sessions.getExact(s.id)?.retryAt) {
        this.returnToLimitWait(s.id);
        return;
      }
      const detail = `interrupted by ${reason}`;
      const failure: FailureInfo = {
        code: "SHUTDOWN",
        blame: "infra",
        retryable: true,
        detail,
      };
      const event: AgentEvent = {
        type: "session.failed",
        sessionId: s.id,
        timestamp: new Date().toISOString(),
        error: detail,
        failure,
        raw: { reason },
      };
      this.emit(s.id, event);
      this.sessions.setStatus(s.id, "interrupted", { lastEvent: detail.slice(0, 200), failure });
    } catch {}
  }
}

// Held for the process lifetime (instance-lock keeps the connection alive
// against GC); the kernel drops it on exit, so shutdown does not release it.
let instanceLock: InstanceLock | null = null;

// Entry
if (process.argv.includes("--daemon")) {
  // Take the lock before opening codedeck.db: a losing daemon must not
  // migrate, recover or bind the socket. Exit 0 so the spawning CLI keeps
  // polling and connects to the daemon that already runs.
  instanceLock = acquireInstanceLock(getPaths().daemonLock);
  if (!instanceLock) {
    appendDaemonLog(`pid ${process.pid}: another daemon holds ${getPaths().daemonLock}; exiting`);
    process.exit(0);
  }
  const d = new Daemon();
  d.start().then(
    () => d.autostartWeb(),
    (e) => {
      console.error("[daemon] failed to start", e);
      process.exit(1);
    },
  );
}

export { Daemon };
