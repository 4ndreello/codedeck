import type { AgentEvent } from "../core/events.js";
import { classifyFailure } from "../core/errors.js";

// Classification reads the end of stderr: that is where a harness writes its
// own death. A long log can still quote a task's tool output far above it, and
// a stale "usage limit" line there must not fake a fallback.
const STDERR_CLASSIFY_TAIL = 8192;

function classifyStderr(stderr: string, exitCode: number | null, signal: string | null, now: Date) {
  const tail = stderr.length > STDERR_CLASSIFY_TAIL ? stderr.slice(-STDERR_CLASSIFY_TAIL) : stderr;
  return classifyFailure(tail, exitCode, signal, { now });
}

// Pure so the exit-handler decision is testable without spawning a harness.
// When a harness dies it often does so WITHOUT emitting a terminal frame —
// the EPIPE/signal class of crash. This decides what the driver reports
// instead. A ghost "completed" is the one outcome it refuses to produce: an
// agent that sees completed proceeds on missing work, while a false "failed"
// only costs one retry of a retryable session.
export function synthesizeTerminalEvent(input: {
  sessionId: string;
  harness: string;
  exitCode: number | null;
  signal?: string | null;
  hasTerminal: boolean;
  hasMessage: boolean;
  stderr: string;
  // The last frame (usage aside) was turn.completed.
  endedOnTurnCompleted?: boolean;
  // The process ended together with the daemon (see ReattachRequest).
  lostToShutdown?: boolean;
}): AgentEvent | null {
  if (input.hasTerminal) return null;
  const ts = new Date().toISOString();
  // No exit code and no signal: the death was learned by polling the pid
  // after a reattach. A harness that writes no terminal frame (codex) still
  // said its turn finished; a crash signature in stderr overrides that.
  if (
    input.exitCode === null &&
    !input.signal &&
    input.endedOnTurnCompleted &&
    classifyStderr(input.stderr, null, null, new Date(ts)).code !== "HARNESS_CRASH"
  ) {
    return {
      type: "session.completed",
      sessionId: input.sessionId,
      timestamp: ts,
      reason: "turn completed; exit not observed",
      raw: { stderr: input.stderr.slice(0, 2000) },
    } as AgentEvent;
  }
  if (input.exitCode === 0) {
    // Exit 0 with produced output is completion. Exit 0 with NO output but
    // stderr content is how "exit 0 anyway" crashes look — treat as failure.
    if (!input.hasMessage && input.stderr.trim()) {
      return {
        type: "session.failed",
        sessionId: input.sessionId,
        timestamp: ts,
        error: input.stderr.slice(0, 2000),
        exitCode: 0,
        failure: classifyStderr(input.stderr, 0, input.signal ?? null, new Date(ts)),
        raw: { stderr: input.stderr.slice(0, 2000) },
      } as AgentEvent;
    }
    return {
      type: "session.completed",
      sessionId: input.sessionId,
      timestamp: ts,
      reason: "exit 0",
      exitCode: 0,
      raw: { stderr: input.stderr.slice(0, 2000) },
    } as AgentEvent;
  }
  const failure = classifyStderr(input.stderr, input.exitCode, input.signal ?? null, new Date(ts));
  // Nobody saw it end and stderr explains nothing: the machine or the user's
  // session went down under it. Same outcome the shutdown drain records.
  if (input.lostToShutdown && failure.code === "UNKNOWN") {
    const detail = "interrupted by logoff or shutdown";
    return {
      type: "session.failed",
      sessionId: input.sessionId,
      timestamp: ts,
      error: detail,
      failure: { code: "SHUTDOWN", blame: "infra", retryable: true, detail },
      raw: { stderr: input.stderr.slice(0, 2000) },
    } as AgentEvent;
  }
  // exitCode null (signal death, or daemon was restarted and only learned of
  // the death by polling the pid): there is no exit code to report — say so
  // instead of inventing one.
  const errorText = input.stderr.trim()
    ? input.stderr.slice(0, 2000)
    : input.exitCode != null
      ? `${input.harness} exited with code ${input.exitCode}`
      : `${input.harness} exited without reporting a terminal event`;
  return {
    type: "session.failed",
    sessionId: input.sessionId,
    timestamp: ts,
    error: errorText,
    exitCode: input.exitCode ?? 1,
    failure,
    raw: { stderr: input.stderr.slice(0, 2000) },
  } as AgentEvent;
}
