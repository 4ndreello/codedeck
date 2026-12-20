import { describe, expect, it, vi } from "vitest";
import { synthesizeTerminalEvent } from "../src/drivers/terminal.js";

// A reattached runtime learns of a death by polling the pid, so it never
// sees an exit code. A turn.completed as the last frame is the harness's
// own word that the turn finished; without it, unknown stays failed.
const base = { sessionId: "s1", harness: "codex", hasTerminal: false, hasMessage: true, stderr: "" };

describe("synthesizeTerminalEvent with an unobserved exit", () => {
  it("completes when the log ended on turn.completed", () => {
    const ev = synthesizeTerminalEvent({ ...base, exitCode: null, signal: null, endedOnTurnCompleted: true });
    expect(ev).toMatchObject({ type: "session.completed", reason: "turn completed; exit not observed" });
  });

  it("stays failed when the log did not end on turn.completed", () => {
    const ev = synthesizeTerminalEvent({ ...base, exitCode: null, signal: null, endedOnTurnCompleted: false });
    expect(ev).toMatchObject({ type: "session.failed", error: "codex exited without reporting a terminal event" });
  });

  it("stays failed on a fatal signal even after turn.completed", () => {
    const ev = synthesizeTerminalEvent({ ...base, exitCode: null, signal: "SIGSEGV", endedOnTurnCompleted: true });
    expect(ev?.type).toBe("session.failed");
  });

  it("stays failed on an observed non-zero exit even after turn.completed", () => {
    const ev = synthesizeTerminalEvent({ ...base, exitCode: 1, signal: null, endedOnTurnCompleted: true });
    expect(ev?.type).toBe("session.failed");
  });

  it("stays failed when stderr carries a crash signature", () => {
    const ev = synthesizeTerminalEvent({ ...base, exitCode: null, signal: null, endedOnTurnCompleted: true, stderr: "Unhandled promise rejection: EPIPE" });
    expect(ev).toMatchObject({ type: "session.failed", failure: { code: "HARNESS_CRASH" } });
  });

  it("classifies antigravity usage-limit stderr with resetsAt from the synthesis timestamp", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
      const stderr = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m10s.";

      const nonZero = synthesizeTerminalEvent({
        ...base,
        harness: "antigravity",
        exitCode: 1,
        hasMessage: false,
        stderr,
      });
      expect(nonZero).toMatchObject({
        type: "session.failed",
        timestamp: "2026-12-19T10:00:00.000Z",
        failure: {
          code: "USAGE_LIMIT",
          blame: "infra",
          retryable: true,
          resetsAt: "2026-12-19T11:57:10.000Z",
        },
      });

      const zeroNoOutput = synthesizeTerminalEvent({
        ...base,
        harness: "antigravity",
        exitCode: 0,
        hasMessage: false,
        stderr,
      });
      expect(zeroNoOutput).toMatchObject({
        type: "session.failed",
        timestamp: "2026-12-19T10:00:00.000Z",
        failure: {
          code: "USAGE_LIMIT",
          blame: "infra",
          retryable: true,
          resetsAt: "2026-12-19T11:57:10.000Z",
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

// TIER-01 edge case: a task's own output can quote a limit message. When the
// harness exited 0 after producing output, that text is the task's, not the
// harness's: it must not become a USAGE_LIMIT fallback.
describe("synthesizeTerminalEvent with limit text from the task", () => {
  it("completes an exit-0 run that printed a limit pattern on stderr", () => {
    const ev = synthesizeTerminalEvent({
      ...base,
      harness: "claude",
      exitCode: 0,
      hasMessage: true,
      stderr: "You've hit your usage limit. Read the log for details.",
    });
    expect(ev).toMatchObject({ type: "session.completed", reason: "exit 0" });
    expect((ev as { failure?: unknown }).failure).toBeUndefined();
  });

  it("completes an exit-0 run when stderr is only the task's own limit text and output exists", () => {
    const ev = synthesizeTerminalEvent({
      ...base,
      harness: "claude",
      exitCode: 0,
      hasMessage: true,
      stderr: "Usage limit reached for the upstream API the task called.",
    });
    expect(ev).toMatchObject({ type: "session.completed" });
  });

  it("still reports a limit when the harness failed with no output at all", () => {
    const ev = synthesizeTerminalEvent({
      ...base,
      harness: "claude",
      exitCode: 1,
      hasMessage: false,
      stderr: "You've hit your usage limit. Resets in 2h.",
    });
    expect(ev).toMatchObject({ type: "session.failed", failure: { code: "USAGE_LIMIT" } });
  });

  // A harness echoes the task's tool output on its own stderr. A limit line
  // buried far above the end of a long log is stale text from the task, not
  // why the harness died; classification reads the tail where its own errors
  // land, so an old quote cannot fake a USAGE_LIMIT fallback.
  it("ignores a limit pattern buried above the stderr tail", () => {
    const stale = "You've hit your usage limit.\n" + "tool output line\n".repeat(2000);
    const ev = synthesizeTerminalEvent({
      ...base,
      harness: "claude",
      exitCode: 1,
      hasMessage: false,
      stderr: stale,
    });
    expect((ev as { failure?: { code?: string } }).failure?.code).not.toBe("USAGE_LIMIT");
  });

  it("still classifies a limit that is at the stderr tail", () => {
    const tail = "tool output line\n".repeat(2000) + "You've hit your usage limit. Resets in 2h.\n";
    const ev = synthesizeTerminalEvent({
      ...base,
      harness: "claude",
      exitCode: 1,
      hasMessage: false,
      stderr: tail,
    });
    expect(ev).toMatchObject({ type: "session.failed", failure: { code: "USAGE_LIMIT" } });
  });
});
