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
