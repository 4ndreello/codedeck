import { describe, it, expect } from "vitest";
import { classifyFailure, exitCodeForOutcome } from "../src/core/errors.js";
import { parseClaudeLine } from "../src/drivers/claude/parser.js";

describe("classifyFailure", () => {
  it("reads EPIPE / unhandled rejection as a retryable harness crash", () => {
    // The exact crash shape from the field: omp died inside a sub-agent.
    const f = classifyFailure("Unhandled rejection: EPIPE: broken pipe, write\nreason: unhandled_rejection\nkind: fatal");
    expect(f).toMatchObject({ code: "HARNESS_CRASH", blame: "harness", retryable: true, reason: "unhandled_rejection" });
  });

  it("matches EPIPE on its own", () => {
    expect(classifyFailure("EPIPE: broken pipe, write")).toMatchObject({
      code: "HARNESS_CRASH",
      blame: "harness",
      retryable: true,
    });
  });

  it("reads fatal signals (name or 128+N exit code) as harness crash", () => {
    expect(classifyFailure("", null, "SIGSEGV")).toMatchObject({ blame: "harness", signal: "SIGSEGV" });
    expect(classifyFailure("", 139)).toMatchObject({ blame: "harness", signal: "SIGSEGV" });
  });

  it("defaults an unknown non-zero exit to a non-retryable task error", () => {
    expect(classifyFailure("tests failed", 1)).toMatchObject({
      code: "TASK_ERROR",
      blame: "task",
      retryable: false,
    });
  });

  it("treats a signature-less stream loss as harness (retryable)", () => {
    expect(classifyFailure("")).toMatchObject({ code: "UNKNOWN", blame: "harness", retryable: true });
  });

  it("classifies real codex, antigravity and opencode usage limits as infra retryable", () => {
    const samples = [
      "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage",
      "Usage limit reached",
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m10s.",
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 36m17s.",
      "OpenCode Go weekly usage limit reached. Switch to a free model, or turn on Extra Usage on the Go page in OpenCode Console to keep going.",
    ];
    for (const sample of samples) {
      expect(classifyFailure(sample)).toMatchObject({
        code: "USAGE_LIMIT",
        blame: "infra",
        retryable: true,
      });
    }
  });

  it("computes resetsAt ISO timestamp from options.now and omits it when absent", () => {
    const now = new Date("2026-12-19T10:00:00.000Z");

    const hms = classifyFailure(
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m10s.",
      null,
      null,
      { now },
    );
    expect(hms.code).toBe("USAGE_LIMIT");
    expect(hms.resetsAt).toBe("2026-12-19T11:57:10.000Z");

    const ms = classifyFailure(
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 36m17s.",
      null,
      null,
      { now },
    );
    expect(ms.resetsAt).toBe("2026-12-19T10:36:17.000Z");

    const noReset = classifyFailure("Usage limit reached", null, null, { now });
    expect(noReset.code).toBe("USAGE_LIMIT");
    expect("resetsAt" in noReset).toBe(false);

    const emptyReset = classifyFailure("Usage limit reached. Resets in ", null, null, { now });
    expect(emptyReset.code).toBe("USAGE_LIMIT");
    expect("resetsAt" in emptyReset).toBe(false);

    const zeroReset = classifyFailure("Usage limit reached. Resets in 0s", null, null, { now });
    expect(zeroReset.code).toBe("USAGE_LIMIT");
    expect("resetsAt" in zeroReset).toBe(false);
  });

  it("prefers STORE_BUSY over USAGE_LIMIT when both match", () => {
    const f = classifyFailure("database is locked: Usage limit reached");
    expect(f).toMatchObject({
      code: "STORE_BUSY",
      blame: "infra",
      retryable: true,
    });
    expect("resetsAt" in f).toBe(false);
  });

  it("does not invent USAGE_LIMIT patterns for harnesses without real samples", () => {
    expect(classifyFailure("rate limit exceeded from unknown provider", 1)).toMatchObject({
      code: "TASK_ERROR",
      blame: "task",
      retryable: false,
    });
    expect(classifyFailure("Claude quota exceeded", 1)).toMatchObject({
      code: "TASK_ERROR",
      blame: "task",
      retryable: false,
    });
  });
});

describe("exitCodeForOutcome", () => {
  it("maps 0 completed / 1 task / 2 harness / 3 infra", () => {
    expect(exitCodeForOutcome({ status: "completed" })).toBe(0);
    expect(exitCodeForOutcome({ status: "stopped" })).toBe(0);
    expect(exitCodeForOutcome({ status: "failed", failure: { code: "TASK_ERROR", blame: "task", retryable: false } })).toBe(1);
    expect(exitCodeForOutcome({ status: "failed", failure: { code: "HARNESS_CRASH", blame: "harness", retryable: true } })).toBe(2);
    expect(exitCodeForOutcome({ status: "failed", failure: { code: "SPAWN_FAILED", blame: "infra", retryable: false } })).toBe(3);
    expect(exitCodeForOutcome({ status: "failed", failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true } })).toBe(3);
    // No failure info on a failed session: assume task (1), never 0.
    expect(exitCodeForOutcome({ status: "failed" })).toBe(1);
  });
});

describe("parseClaudeLine error results", () => {
  it("populates structured failure on is_error results using exit_code and timestamp", () => {
    const events = parseClaudeLine(
      JSON.stringify({
        type: "result",
        is_error: true,
        exit_code: 1,
        timestamp: "2026-12-19T10:00:00.000Z",
        result: "Claude hit a limit",
      }),
      "s1",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "session.failed",
      error: "Claude hit a limit",
      exitCode: 1,
      failure: {
        code: "TASK_ERROR",
        blame: "task",
        retryable: false,
      },
    });
  });

  it("populates failure for crash signatures and passes event timestamp", () => {
    const events = parseClaudeLine(
      JSON.stringify({
        type: "result",
        is_error: true,
        timestamp: "2026-12-19T10:00:00.000Z",
        error: "Unhandled rejection: EPIPE",
      }),
      "s1",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "session.failed",
      failure: {
        code: "HARNESS_CRASH",
        blame: "harness",
        retryable: true,
        reason: "unhandled_rejection",
      },
    });
  });
});
