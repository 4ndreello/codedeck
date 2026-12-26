import fs from "node:fs";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { AgentEvent } from "../core/events.js";
import { getPaths } from "../config/paths.js";
import path from "node:path";
import { FileTailer } from "./tailer.js";
import { spawnDetached } from "./helpers.js";
import { killTree, processAlive, processGroupAlive, processStartTime, sleep } from "../utils/process.js";
import type { FailureInfo } from "../core/errors.js";

export interface LineContext {
  sessionId: string;
  push: (ev: AgentEvent) => void;
  // Record a harness-native session id discovered on a line (or inside an
  // event's raw payload) so `send`/resume keeps working across restarts.
  setNativeId: (id: string) => void;
  isStderr: boolean;
}

export interface RuntimeHooks {
  // Driver-specific parse of one log line. Stderr lines are also delivered
  // here (isStderr=true) — codex parses ERROR frames out of them; other
  // drivers just ignore them (the runtime keeps the text for classification).
  onLine: (line: string, ctx: LineContext) => void;
  // Terminal synthesis when the process exits without emitting a terminal
  // frame. exitCode is null when death was learned by polling (signal death
  // or daemon restarted and only the pid is known).
  synthesizeTerminal: (ctx: {
    sessionId: string;
    exitCode: number | null;
    signal: string | null;
    hasTerminal: boolean;
    hasMessage: boolean;
    stderr: string;
    // Last non-usage event is turn.completed (see synthesizeTerminalEvent).
    endedOnTurnCompleted: boolean;
    // The process ended together with the daemon (see ReattachRequest).
    lostToShutdown: boolean;
  }) => AgentEvent[];
}

// One log-file pair per codedeck session; resume turns (send) APPEND to the
// same files so a session's raw history stays in one place.
export interface SessionLogPaths {
  stdoutPath: string;
  stderrPath: string;
  metadataPath: string;
}

export function sessionLogPaths(sessionId: string): SessionLogPaths {
  const { logsDir } = getPaths();
  return {
    stdoutPath: path.join(logsDir, `${sessionId}.ndjson`),
    stderrPath: path.join(logsDir, `${sessionId}.stderr.log`),
    metadataPath: path.join(logsDir, `${sessionId}.process.json`),
  };
}

export function rotateSessionLogs(sessionId: string, archiveIndex: number): void {
  const { logsDir } = getPaths();
  const entries: Array<[string, string]> = [
    [path.join(logsDir, `${sessionId}.ndjson`), path.join(logsDir, `${sessionId}.tier-${archiveIndex}.ndjson`)],
    [path.join(logsDir, `${sessionId}.stderr.log`), path.join(logsDir, `${sessionId}.tier-${archiveIndex}.stderr.log`)],
    [path.join(logsDir, `${sessionId}.process.json`), path.join(logsDir, `${sessionId}.tier-${archiveIndex}.process.json`)],
  ];
  for (const [from, to] of entries) {
    try {
      fs.renameSync(from, to);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}

export interface SessionProcessMetadata {
  pid: number;
  pidStartTime?: string;
  /** When the process was spawned, give or take the write. */
  recordedAt: Date;
}

export function readSessionProcessMetadata(sessionId: string): SessionProcessMetadata | undefined {
  try {
    const { metadataPath } = sessionLogPaths(sessionId);
    const value = JSON.parse(fs.readFileSync(metadataPath, "utf8")) as {
      pid?: unknown;
      pidStartTime?: unknown;
    };
    if (typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0) return undefined;
    return {
      pid: value.pid,
      pidStartTime: typeof value.pidStartTime === "string" ? value.pidStartTime : undefined,
      recordedAt: fs.statSync(metadataPath).mtime,
    };
  } catch {
    return undefined;
  }
}

/**
 * Drop the record of a process this daemon saw exit, so a later daemon does
 * not mistake whoever holds its PID by then for the harness.
 */
export function forgetSessionProcess(sessionId: string, pid: number | undefined): void {
  if (pid === undefined || readSessionProcessMetadata(sessionId)?.pid !== pid) return;
  try { fs.rmSync(sessionLogPaths(sessionId).metadataPath, { force: true }); } catch {}
}

type StreamName = "log" | "stderr";
interface EventBoundary {
  stream: StreamName;
  offset: number;
  last: boolean;
}
interface PendingNoEvent {
  beforeEventCount: number;
  offset: number;
}

// Shared session wire-up for all drivers: detached spawn with file output
// (or reattach to files of a process that outlived the daemon), incremental
// parse into normalized events, terminal synthesis on silent death, and the
// queue+emitter event loop drivers expose through `events()`.
export class SessionRuntime {
  pid!: number;
  readonly emitter = new EventEmitter();
  // Events not yet yielded by events(), from `queueHead` on. A yielded event
  // is dropped here so a finished runtime does not keep every raw payload of
  // its turn alive; the daemon already persisted it.
  private readonly queue: (AgentEvent | undefined)[] = [];
  private queueHead = 0;
  private pushedEvents = 0;
  // What terminal synthesis needs from the whole turn, tracked as events are
  // pushed instead of scanning a buffer that no longer holds them.
  private sawTerminal = false;
  private sawMessage = false;
  private lastFrameType: AgentEvent["type"] | undefined;
  done = false;
  exitCode: number | null = null;
  nativeSessionId?: string;
  proc?: ChildProcess;

  private tailer!: FileTailer;
  private stderrTailer!: FileTailer;
  private stderrBuf = "";
  private exitWatch: NodeJS.Timeout | null = null;
  private expectedStartTime?: string;
  private lostToShutdown = false;
  private stopRequested = false;
  private shutdownRequested = false;
  private safeLogOffset = 0;
  private safeStderrOffset = 0;
  private yieldedEvents = 0;
  private consumedEvents = 0;
  // A raw line can normalize to several events (e.g. opencode message emits
  // message + text.delta). Keep the safe offset behind the line until the
  // final event from that line has been yielded to the daemon. A line that
  // normalizes to no event gets the same treatment: read-ahead must never
  // move the cursor past an earlier buffered event.
  private readonly eventBoundaries = new WeakMap<AgentEvent, EventBoundary>();
  private pendingNoEvent: Record<StreamName, PendingNoEvent | null> = { log: null, stderr: null };
  private eventConsumerStarted = false;
  private shutdownDrainPromise: Promise<void> | null = null;
  private shutdownDrainResolve: (() => void) | null = null;

  private constructor(
    readonly sessionId: string,
    private readonly hooks: RuntimeHooks,
    private readonly logGeneration = 0,
  ) {}

  static spawn(opts: {
    sessionId: string;
    cmd: string;
    args: string[];
    cwd: string;
    // The harness-native session id a resume turn continues (from the
    // sessions table); discovered ids refine it as lines are parsed.
    nativeSessionId?: string;
    logGeneration?: number;
    hooks: RuntimeHooks;
    env?: NodeJS.ProcessEnv;
  }): SessionRuntime {
    const rt = new SessionRuntime(opts.sessionId, opts.hooks, opts.logGeneration ?? 0);
    if (opts.nativeSessionId) rt.nativeSessionId = opts.nativeSessionId;
    const paths = sessionLogPaths(opts.sessionId);
    const { proc, stdoutOffset, stderrOffset } = spawnDetached({
      cmd: opts.cmd,
      args: opts.args,
      cwd: opts.cwd,
      env: { CODEDECK_SESSION_ID: opts.sessionId, ...opts.env },
      stdoutPath: paths.stdoutPath,
      stderrPath: paths.stderrPath,
      // Names the sibling scope in systemd-cgls/oomd logs; caps come from
      // CODEDECK_WORKER_MEMORY_MAX/_SWAP_MAX (defaults 4G/0).
      scope: { description: `codedeck worker ${opts.sessionId}` },
    });
    rt.proc = proc;
    rt.pid = proc.pid!;
    rt.expectedStartTime = processStartTime(rt.pid);
    try {
      // Sidecar closes the tiny spawn→SQLite-update window. Rename makes the
      // record all-or-nothing if the daemon dies during serialization.
      const tempPath = `${paths.metadataPath}.tmp-${process.pid}`;
      fs.writeFileSync(tempPath, JSON.stringify({ pid: rt.pid, pidStartTime: rt.expectedStartTime }) + "\n", "utf8");
      fs.renameSync(tempPath, paths.metadataPath);
    } catch {}
    rt.wire(paths, stdoutOffset, stderrOffset);

    // Spawn-level failure (ENOENT = binary missing): infra, not task.
    proc.on("error", (err: NodeJS.ErrnoException) => {
      const failure: FailureInfo = {
        code: "SPAWN_FAILED",
        blame: "infra",
        retryable: err.code !== "ENOENT",
        detail: err.message,
      };
      rt.push({
        type: "session.failed",
        sessionId: opts.sessionId,
        timestamp: new Date().toISOString(),
        error: err.message,
        failure,
        raw: err,
      } as AgentEvent);
      rt.finish(null, null);
    });
    return rt;
  }

  // Rebuild the event feed for a session whose detached process outlived a
  // daemon restart: tail the log files from the persisted offsets. Nothing
  // is spawned; if the pid is already dead, the runtime drains the files and
  // classifies the death like any other exit.
  static reattach(opts: {
    sessionId: string;
    pid: number;
    pidStartTime?: string;
    nativeSessionId?: string;
    logOffset?: number;
    stderrOffset?: number;
    logGeneration?: number;
    lostToShutdown?: boolean;
    hooks: RuntimeHooks;
  }): SessionRuntime {
    const rt = new SessionRuntime(opts.sessionId, opts.hooks, opts.logGeneration ?? 0);
    rt.pid = opts.pid;
    rt.expectedStartTime = opts.pidStartTime;
    rt.lostToShutdown = opts.lostToShutdown === true;
    if (opts.nativeSessionId) rt.nativeSessionId = opts.nativeSessionId;
    const paths = sessionLogPaths(opts.sessionId);
    rt.wire(paths, opts.logOffset ?? 0, opts.stderrOffset ?? 0);
    return rt;
  }

  private wire(paths: { stdoutPath: string; stderrPath: string }, stdoutOffset: number, stderrOffset: number): void {
    this.safeLogOffset = stdoutOffset;
    this.safeStderrOffset = stderrOffset;
    this.stderrTailer = new FileTailer(paths.stderrPath, {
      startOffset: stderrOffset,
      onLine: (line, offset) => {
        this.stderrBuf = (this.stderrBuf + line + "\n").slice(-65536);
        this.handleLine("stderr", line, offset);
      },
    });
    this.tailer = new FileTailer(paths.stdoutPath, {
      startOffset: stdoutOffset,
      onLine: (line, offset) => this.handleLine("log", line, offset),
    });

    if (this.proc) {
      // Same-lifetime case: the ChildProcess observes the pid directly.
      this.proc.on("exit", (code, signal) => this.finish(code, signal));
    } else {
      // Cross-restart case: no ChildProcess — poll the pid until it is gone,
      // or until its start identity changes (PID reuse), then drain the files.
      this.exitWatch = setInterval(() => {
        if (this.done) {
          if (this.exitWatch) clearInterval(this.exitWatch);
          this.exitWatch = null;
          return;
        }
        if (this.processMatches()) return;
        if (this.exitWatch) clearInterval(this.exitWatch);
        this.exitWatch = null;
        // Grace so the harness finishes its final write before we drain.
        void sleep(300).then(() => this.finish(null, null));
      }, 500);
    }
    this.tailer.start();
    this.stderrTailer.start();
  }

  private processMatches(): boolean {
    if (this.lostToShutdown) return false;
    if (!processAlive(this.pid)) return processGroupAlive(this.pid);
    if (this.expectedStartTime === undefined) return true;
    const current = processStartTime(this.pid);
    return current !== undefined && current === this.expectedStartTime;
  }

  // Events pushed so far, including those already yielded.
  get eventCount(): number {
    return this.pushedEvents;
  }

  private handleLine(stream: StreamName, line: string, offset: number): void {
    const before = this.pushedEvents;
    try {
      this.hooks.onLine(line, this.lineCtx(stream === "stderr"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A malformed/unexpected frame must not crash the daemon or strand the
      // detached harness. Surface it as a normal event and keep tailing.
      this.push({
        type: "error",
        sessionId: this.sessionId,
        timestamp: new Date().toISOString(),
        error: `failed to parse ${stream} line: ${message}`,
        raw: line,
      } as AgentEvent);
    }
    const added = this.pushedEvents - before;
    if (added === 0) {
      // Do not advance immediately if earlier events are still buffered: this
      // line may have been read ahead before the daemon persisted them.
      this.pendingNoEvent[stream] = { beforeEventCount: this.pushedEvents, offset };
      this.flushPendingOffsets();
      return;
    }
    const prefix = this.logGeneration > 0 ? `t${this.logGeneration}:` : "";
    // events() only runs between lines, so this line's events are still the
    // last `added` entries of the queue.
    const first = this.queue.length - added;
    for (let index = 0; index < added; index += 1) {
      const event = this.queue[first + index]!;
      event.sourceKey = `${prefix}${stream}:${offset}:${index}`;
      this.eventBoundaries.set(event, { stream, offset, last: index === added - 1 });
    }
  }

  private lineCtx(isStderr: boolean): LineContext {
    return {
      sessionId: this.sessionId,
      push: this.push,
      setNativeId: this.setNativeId,
      isStderr,
    };
  }

  private push = (ev: AgentEvent): void => {
    ev.sessionId = this.sessionId;
    if (ev.type === "session.completed" || ev.type === "session.failed") this.sawTerminal = true;
    if (ev.type === "message" || ev.type === "text.delta") this.sawMessage = true;
    if (ev.type !== "usage.updated") this.lastFrameType = ev.type;
    this.queue.push(ev);
    this.pushedEvents += 1;
    this.emitter.emit("event", ev);
  };

  private setNativeId = (id: string): void => {
    if (id && !this.nativeSessionId) this.nativeSessionId = id;
  };

  private markSafeOffset(stream: StreamName, offset: number): void {
    if (stream === "log") this.safeLogOffset = Math.max(this.safeLogOffset, offset);
    else this.safeStderrOffset = Math.max(this.safeStderrOffset, offset);
  }

  private flushPendingOffsets(): void {
    for (const stream of ["log", "stderr"] as const) {
      const pending = this.pendingNoEvent[stream];
      if (pending && pending.beforeEventCount <= this.yieldedEvents) {
        this.markSafeOffset(stream, pending.offset);
        this.pendingNoEvent[stream] = null;
      }
    }
  }

  private markEventYielded(event: AgentEvent): void {
    const boundary = this.eventBoundaries.get(event);
    if (boundary?.last) this.markSafeOffset(boundary.stream, boundary.offset);
    this.flushPendingOffsets();
  }

  private finish(exitCode: number | null, signal: string | null): void {
    if (this.done) return;
    // Final drain so lines written just before exit are parsed before any
    // terminal synthesis looks at what was pushed. A power drain drops an
    // unterminated write instead of classifying it as harness failure.
    if (this.shutdownRequested) {
      this.tailer.drainForShutdown();
      this.stderrTailer.drainForShutdown();
    } else {
      this.tailer.flush();
      this.stderrTailer.flush();
    }
    this.exitCode = exitCode;
    this.done = true;
    const hasTerminal = this.sawTerminal;
    if (!hasTerminal && !this.stopRequested && !this.shutdownRequested) {
      for (const ev of this.hooks.synthesizeTerminal({
        sessionId: this.sessionId,
        exitCode,
        signal,
        hasTerminal,
        hasMessage: this.sawMessage,
        stderr: this.stderrBuf,
        endedOnTurnCompleted: this.lastFrameType === "turn.completed",
        lostToShutdown: this.lostToShutdown,
      })) {
        this.push(ev);
      }
    }
    // Only terminal synthesis reads the stderr tail, and no line arrives
    // after this point.
    this.stderrBuf = "";
    this.emitter.emit("done");
    this.tailer.stop();
    this.resolveShutdownDrain();
    this.stderrTailer.stop();
  }

  // Byte offsets of the last fully yielded line in each file — persisted by
  // the daemon so a reattaching runtime does not replay stored events.
  get offsets(): { log: number; stderr: number } {
    return { log: this.safeLogOffset, stderr: this.safeStderrOffset };
  }
  get drained(): boolean {
    return this.done && this.consumedEvents >= this.pushedEvents;
  }
  private resolveShutdownDrain(): void {
    const resolve = this.shutdownDrainResolve;
    if (!resolve || (this.eventConsumerStarted && !this.drained)) return;
    this.shutdownDrainResolve = null;
    resolve();
  }
  async stop(graceMs = 3000): Promise<void> {
    // The exit was already observed, so this PID may belong to someone else
    // by now. Without a start time to check (Windows, macOS) processMatches
    // would trust any live process under it, and killTree would take it down.
    if (this.done) {
      this.stopRequested = true;
      return;
    }
    if (!this.processMatches()) {
      // The process raced us to exit (or changed identity). Close this runtime
      // without synthesizing a conflicting harness failure; the daemon owns
      // the single explicit stopped terminal event.
      this.stopRequested = true;
      this.finish(null, "SIGTERM");
      return;
    }
    this.stopRequested = true;
    // Deliberately does NOT cancel the pid-death watcher: killing the process
    // is how the runtime learns it died (exit event or poll) and concludes the
    // event stream. If polling has not fired by the time killTree returns,
    // finish synchronously once the pid is gone.
    await killTree(this.pid, graceMs, this.expectedStartTime);
    if (!processAlive(this.pid) && !processGroupAlive(this.pid)) this.finish(null, "SIGTERM");
  }
  prepareForShutdown(): void {
    this.shutdownRequested = true;
  }
  // Drain both log streams at shutdown without turning an unterminated write
  // into a synthetic event. The daemon calls this after killing the harness
  // and before its final WAL checkpoint.
  async drainForShutdown(): Promise<void> {
    if (this.shutdownDrainPromise) return this.shutdownDrainPromise;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.shutdownDrainPromise = promise;
    this.shutdownDrainResolve = resolve;

    if (!this.done) {
      this.tailer.drainForShutdown();
      this.stderrTailer.drainForShutdown();
      this.done = true;
      this.exitCode = null;
      this.stderrBuf = "";
      this.tailer.stop();
      this.stderrTailer.stop();
      this.emitter.emit("done");
    }
    this.resolveShutdownDrain();
    return promise;
  }


  private takeNext(): AgentEvent {
    const event = this.queue[this.queueHead]!;
    this.queue[this.queueHead] = undefined;
    this.queueHead += 1;
    if (this.queueHead === this.queue.length) {
      this.queue.length = 0;
      this.queueHead = 0;
    } else if (this.queueHead >= 1024 && this.queueHead * 2 >= this.queue.length) {
      // A consumer that never catches up still releases the yielded prefix.
      this.queue.splice(0, this.queueHead);
      this.queueHead = 0;
    }
    return event;
  }

  // Single consumer: each event is yielded once, in push order, and dropped
  // from the queue as it is yielded.
  async *events(): AsyncGenerator<AgentEvent> {
    this.eventConsumerStarted = true;
    this.resolveShutdownDrain();
    while (true) {
      while (this.queueHead < this.queue.length) {
        const event = this.takeNext();
        this.yieldedEvents += 1;
        this.markEventYielded(event);
        yield event;
        this.consumedEvents += 1;
        this.resolveShutdownDrain();
      }
      if (this.done && this.queueHead >= this.queue.length) break;
      const { promise, resolve } = Promise.withResolvers<void>();
      const onEvent = () => {
        this.emitter.off("event", onEvent);
        this.emitter.off("done", onDone);
        resolve();
      };
      const onDone = () => {
        this.emitter.off("event", onEvent);
        this.emitter.off("done", onDone);
        resolve();
      };
      this.emitter.once("event", onEvent);
      this.emitter.once("done", onDone);
      await promise;
    }
  }
}

// Shared helper for driver hooks: pull a native session id out of a line's
// parsed event or raw JSON without duplicating try/catch in every driver.
export function nativeIdFrom(obj: unknown, keys: readonly string[]): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const record = obj as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}
