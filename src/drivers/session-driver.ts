import type { AgentCapabilities } from "../core/capabilities.js";
import type {
  AgentDriver,
  AgentInstallation,
  DriverSession,
  ReattachRequest,
  StartOptions,
} from "../core/driver.js";
import type { AgentEvent } from "../core/events.js";
import type { AgentId } from "../core/session.js";
import { killTree } from "../utils/process.js";
import { safeJsonParse } from "./helpers.js";
import { SessionRuntime, nativeIdFrom, type RuntimeHooks } from "./session-runtime.js";
import { synthesizeTerminalEvent } from "./terminal.js";

export interface SessionDriverHookOptions {
  parse: (line: string, sessionId: string) => AgentEvent[];
  nativeKeys: readonly string[];
  harness: string;
  parseStderr?: (line: string, sessionId: string) => AgentEvent | null;
  plainTextFallback?: boolean;
}

export function createRuntimeHooks(options: SessionDriverHookOptions): RuntimeHooks {
  return {
    onLine: (line, { sessionId, push, setNativeId, isStderr }) => {
      if (isStderr) {
        const event = options.parseStderr?.(line, sessionId);
        if (event) push(event);
        return;
      }

      const parsedEvents = options.parse(line, sessionId);
      for (const event of parsedEvents) {
        const native =
          (event as any).nativeSessionId || nativeIdFrom(event.raw, options.nativeKeys);
        if (native) setNativeId(native);
        push(event);
      }

      if (
        options.plainTextFallback &&
        parsedEvents.length === 0 &&
        line.trim() &&
        line.trim() !== "null" &&
        safeJsonParse(line) === null
      ) {
        push({
          type: "text.delta",
          sessionId,
          timestamp: new Date().toISOString(),
          delta: `${line}\n`,
          raw: line,
        } as AgentEvent);
      }

      const native = nativeIdFrom(safeJsonParse(line), options.nativeKeys);
      if (native) setNativeId(native);
    },
    synthesizeTerminal: (ctx) => {
      const event = synthesizeTerminalEvent({ ...ctx, harness: options.harness });
      return event ? [event] : [];
    },
  };
}

// What the daemon still reads from a turn's runtime once the turn ended and
// every event was persisted: exit facts, the native id and the final offsets.
// It stands in for the SessionRuntime so the process handle, tailers and
// emitter can be collected, and answers like a finished, drained runtime.
export class ReleasedRuntime {
  readonly done = true;
  readonly drained = true;

  constructor(
    readonly sessionId: string,
    readonly pid: number,
    readonly exitCode: number | null,
    readonly nativeSessionId: string | undefined,
    readonly offsets: { log: number; stderr: number },
  ) {}

  async stop(): Promise<void> {}

  prepareForShutdown(): void {}

  async drainForShutdown(): Promise<void> {}

  async *events(): AsyncGenerator<AgentEvent> {}
}

export abstract class SessionDriver implements AgentDriver {
  abstract readonly id: AgentId;
  protected abstract readonly hooks: RuntimeHooks;
  protected abstract readonly resumeError: string;

  private readonly handles = new Map<string, SessionRuntime | ReleasedRuntime>();

  protected abstract buildArgs(options: StartOptions): string[];

  abstract capabilities(): AgentCapabilities;

  abstract detect(): Promise<AgentInstallation>;

  protected getCommand(): string {
    return this.id;
  }

  protected getEnv?(_options: StartOptions): NodeJS.ProcessEnv | undefined;

  async start(options: StartOptions): Promise<DriverSession> {
    const env = this.getEnv?.(options) ?? {};
    const runtime = SessionRuntime.spawn({
      sessionId: options.sessionId,
      cmd: this.getCommand(),
      args: this.buildArgs(options),
      cwd: options.cwd,
      nativeSessionId: options.resumeSessionId,
      logGeneration: options.logGeneration,
      hooks: this.hooks,
      env: {
        ...env,
        ...options.env,
        CODEDECK_RUN_ID: options.runId && options.runId.length > 0 ? options.runId : undefined,
      },
    });
    this.handles.set(options.sessionId, runtime);

    return {
      id: options.sessionId,
      runId: options.runId,
      nativeSessionId: runtime.nativeSessionId,
      logGeneration: options.logGeneration,
      pid: runtime.pid,
      cwd: options.cwd,
      model: options.model,
      effort: options.effort,
      fast: options.fast,
      sandbox: options.sandbox,
      dangerouslyBypassApprovalsAndSandbox: options.dangerouslyBypassApprovalsAndSandbox,
      handle: runtime,
    };
  }

  async attach(req: ReattachRequest): Promise<void> {
    if (!req.pid) return;
    const runtime = SessionRuntime.reattach({
      sessionId: req.sessionId,
      pid: req.pid,
      pidStartTime: req.pidStartTime,
      nativeSessionId: req.nativeSessionId,
      logOffset: req.logOffset,
      stderrOffset: req.stderrOffset,
      logGeneration: req.logGeneration,
      lostToShutdown: req.lostToShutdown,
      hooks: this.hooks,
    });
    this.handles.set(req.sessionId, runtime);
  }

  async send(session: DriverSession, message: string): Promise<void> {
    const runtime = this.handles.get(session.id);
    const nativeId = session.nativeSessionId || runtime?.nativeSessionId;
    if (!nativeId) throw new Error(this.resumeError);
    const newSession = await this.start({
      sessionId: session.id,
      prompt: message,
      cwd: session.cwd,
      runId: session.runId,
      model: session.model,
      effort: session.effort,
      fast: session.fast,
      sandbox: session.sandbox,
      dangerouslyBypassApprovalsAndSandbox: session.dangerouslyBypassApprovalsAndSandbox,
      resumeSessionId: nativeId,
      // The turn runs on the tier the session is on now; an earlier tier may
      // have written at the same byte offsets before the logs were rotated.
      logGeneration: session.logGeneration,
      env: session.env,
    });
    session.pid = newSession.pid;
    session.handle = newSession.handle;
    session.nativeSessionId = newSession.nativeSessionId || nativeId;
  }

  async stop(session: DriverSession): Promise<void> {
    const runtime = this.handles.get(session.id);
    if (runtime) {
      await runtime.stop();
      return;
    }
    if (!session.pid) return;
    if (!session.pidStartTime) throw new Error(`Cannot safely stop session ${session.id}: PID identity is unavailable`);
    await killTree(session.pid, 3000, session.pidStartTime);
  }

  async *events(session: DriverSession): AsyncIterable<AgentEvent> {
    const runtime = this.handles.get(session.id);
    if (!runtime) return;
    yield* runtime.events();
  }

  getHandle(sessionId: string): SessionRuntime | ReleasedRuntime | undefined {
    return this.handles.get(sessionId);
  }

  // Swap a finished runtime whose events were all consumed for a
  // ReleasedRuntime. A runtime still running or still holding unconsumed
  // events (a newer turn, for instance) is left alone.
  release(sessionId: string): void {
    const runtime = this.handles.get(sessionId);
    if (!(runtime instanceof SessionRuntime) || !runtime.drained) return;
    this.handles.set(
      sessionId,
      new ReleasedRuntime(runtime.sessionId, runtime.pid, runtime.exitCode, runtime.nativeSessionId, runtime.offsets),
    );
  }

  getOffsets(sessionId: string): { log: number; stderr: number } | undefined {
    return this.handles.get(sessionId)?.offsets;
  }
}
