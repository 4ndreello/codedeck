// Pins event schema v1: the normalized event format, the failure object and
// the exit codes that agents calling codedeck branch on. A failure here means
// the contract changed. The pinned lists are inline snapshots: never update
// them with `vitest -u` without reading docs/events.md first. If the change is
// additive (a new event type, failure code or optional field), update the
// pinned list and docs/events.md. If it
// removes, renames or changes the meaning of anything, it is a breaking change:
// raise EVENT_SCHEMA_VERSION instead of editing v1.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  AGENT_EVENT_TYPES,
  BASE_EVENT_REQUIRED_FIELDS,
  EVENT_REQUIRED_FIELDS,
  EVENT_SCHEMA_VERSION,
  withSchemaVersion,
  type AgentEvent,
} from "../src/core/events.js";
import {
  EXIT_CODES,
  FAILURE_BLAMES,
  FAILURE_CODES,
  classifyFailure,
  exitCodeForOutcome,
  type FailureInfo,
} from "../src/core/errors.js";
import { Daemon } from "../src/daemon/daemon.js";
import { parseClaudeLine } from "../src/drivers/claude/parser.js";
import { parseCodexLine } from "../src/drivers/codex/parser.js";
import { parseOpencodeLine } from "../src/drivers/opencode/parser.js";
import { parseOmpLine } from "../src/drivers/omp/driver.js";
import { parseAntigravityLine } from "../src/drivers/antigravity/parser.js";
import {
  fakeSocket,
  makeDaemonTestContext,
  registerDaemonTestHooks,
  seam,
  seed,
} from "./helpers/daemon-seam.js";

describe("event schema v1", () => {
  it("is version 1", () => {
    expect(EVENT_SCHEMA_VERSION).toBe(1);
  });

  it("has exactly these event types", () => {
    expect([...AGENT_EVENT_TYPES]).toMatchInlineSnapshot(`
      [
        "session.started",
        "turn.started",
        "text.delta",
        "message",
        "message.queued",
        "tool.started",
        "tool.completed",
        "file.changed",
        "permission.requested",
        "permission.resolved",
        "usage.updated",
        "turn.completed",
        "session.completed",
        "session.failed",
        "session.fallback",
        "session.waiting",
        "error",
      ]
    `);
  });

  it("requires these fields on every event", () => {
    expect([...BASE_EVENT_REQUIRED_FIELDS]).toEqual(["type", "sessionId", "timestamp"]);
  });

  it("requires these fields per event type", () => {
    expect(EVENT_REQUIRED_FIELDS).toMatchInlineSnapshot(`
      {
        "error": [
          "error",
        ],
        "file.changed": [
          "path",
          "change",
        ],
        "message": [
          "role",
          "content",
        ],
        "message.queued": [
          "prompt",
          "pendingAt",
        ],
        "permission.requested": [],
        "permission.resolved": [
          "approved",
        ],
        "session.completed": [],
        "session.failed": [
          "error",
        ],
        "session.fallback": [
          "from",
          "to",
          "reason",
          "tier",
        ],
        "session.started": [],
        "session.waiting": [
          "reason",
          "until",
          "attempt",
          "since",
        ],
        "text.delta": [
          "delta",
        ],
        "tool.completed": [
          "tool",
        ],
        "tool.started": [
          "tool",
        ],
        "turn.completed": [],
        "turn.started": [],
        "usage.updated": [
          "usage",
        ],
      }
    `);
  });

  it("stamps the version without overwriting one already set", () => {
    const event: AgentEvent = { type: "turn.completed", sessionId: "s", timestamp: "2026-01-01T00:00:00.000Z" };
    expect(withSchemaVersion(event)).toEqual({ ...event, schemaVersion: 1 });
    expect(event).not.toHaveProperty("schemaVersion");
    expect(withSchemaVersion({ ...event, schemaVersion: 2 }).schemaVersion).toBe(2);
  });
});

describe("failure contract v1", () => {
  it("has exactly these blames and codes", () => {
    expect([...FAILURE_BLAMES]).toEqual(["harness", "task", "infra"]);
    expect([...FAILURE_CODES]).toMatchInlineSnapshot(`
      [
        "HARNESS_CRASH",
        "TASK_ERROR",
        "SPAWN_FAILED",
        "TIMEOUT",
        "SHUTDOWN",
        "STORE_BUSY",
        "USAGE_LIMIT",
        "UNKNOWN",
      ]
    `);
  });

  it("classifies each kind of failure with a fixed code, blame and retryable", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const pick = ({ code, blame, retryable }: FailureInfo) => ({ code, blame, retryable });
    expect(pick(classifyFailure("Error: EPIPE: broken pipe, write"))).toEqual({ code: "HARNESS_CRASH", blame: "harness", retryable: true });
    expect(pick(classifyFailure("", null, "SIGSEGV"))).toEqual({ code: "HARNESS_CRASH", blame: "harness", retryable: true });
    expect(pick(classifyFailure("tests failed", 1))).toEqual({ code: "TASK_ERROR", blame: "task", retryable: false });
    expect(pick(classifyFailure("database is locked"))).toEqual({ code: "STORE_BUSY", blame: "infra", retryable: true });
    expect(pick(classifyFailure("stream ended"))).toEqual({ code: "UNKNOWN", blame: "harness", retryable: true });
    expect(classifyFailure("You've hit your usage limit. Resets in 2h 5m", 1, null, { now })).toEqual({
      code: "USAGE_LIMIT",
      blame: "infra",
      retryable: true,
      detail: "You've hit your usage limit. Resets in 2h 5m",
      resetsAt: "2026-01-01T02:05:00.000Z",
    });
  });
});

describe("exit codes v1", () => {
  it("are 0 ok, 1 task, 2 harness, 3 infra", () => {
    expect(EXIT_CODES).toEqual({ ok: 0, task: 1, harness: 2, infra: 3 });
  });

  it.each([
    ["completed", undefined, 0],
    ["stopped", undefined, 0],
    ["failed", { code: "TASK_ERROR", blame: "task", retryable: false }, 1],
    ["failed", undefined, 1],
    ["failed", { code: "HARNESS_CRASH", blame: "harness", retryable: true }, 2],
    ["orphaned", { code: "UNKNOWN", blame: "harness", retryable: true }, 2],
    ["failed", { code: "USAGE_LIMIT", blame: "infra", retryable: true }, 3],
    ["interrupted", { code: "SHUTDOWN", blame: "infra", retryable: true }, 3],
    ["interrupted", undefined, 0],
  ] as const)("maps %s with %o to %i", (status, failure, code) => {
    expect(exitCodeForOutcome({ status, failure: failure as FailureInfo | undefined })).toBe(code);
  });
});

// Every parser's output on real captured samples must be a v1 event: a known
// type with every required field present.
describe("harness parsers emit v1 events", () => {
  const samples: Array<[string, string, (line: string, sessionId: string) => AgentEvent[]]> = [
    ["claude", "tests/fixtures/claude/stream.jsonl", parseClaudeLine],
    ["codex", "tests/fixtures/codex/thread.jsonl", parseCodexLine],
    ["codex", "tests/fixtures/codex/error-turn-failed.jsonl", parseCodexLine],
    ["codex", "tests/fixtures/codex/reconnect-completed.jsonl", parseCodexLine],
    ["opencode", "tests/fixtures/opencode/usage-limit.jsonl", parseOpencodeLine],
    ["omp", "tests/fixtures/omp/rpc.jsonl", parseOmpLine],
    ["antigravity", "tests/fixtures/antigravity/usage-limit.jsonl", parseAntigravityLine],
  ];

  it.each(samples)("%s %s", (_harness, file, parse) => {
    const lines = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split("\n").filter((line) => line.trim());
    const events = lines.flatMap((line) => parse(line, "contract-session"));
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(AGENT_EVENT_TYPES).toContain(event.type);
      const required = [...BASE_EVENT_REQUIRED_FIELDS, ...EVENT_REQUIRED_FIELDS[event.type]];
      for (const field of required) {
        expect(event, `${event.type} is missing ${field}`).toHaveProperty(field);
        expect((event as unknown as Record<string, unknown>)[field], `${event.type}.${field}`).not.toBeUndefined();
      }
      if (event.type === "session.failed" && event.failure) {
        expect(FAILURE_CODES).toContain(event.failure.code);
        expect(FAILURE_BLAMES).toContain(event.failure.blame);
        expect(typeof event.failure.retryable).toBe("boolean");
      }
    }
  });
});

let daemon: Daemon | undefined;
const testContext = makeDaemonTestContext("event-contract-");
registerDaemonTestHooks(testContext, () => daemon, () => { daemon = undefined; });

describe("events leave the daemon stamped with the schema version", () => {
  it("persists the version, and reads rows stored before versioning as v1", async () => {
    daemon = new Daemon();
    seed(daemon, "contract-stored", "completed");
    const { events, db } = seam(daemon);
    events.append("contract-stored", { type: "turn.started", sessionId: "contract-stored", timestamp: "2026-01-01T00:00:00.000Z" });
    db.getHandle().prepare(
      `INSERT INTO events (session_id, sequence, type, timestamp, normalized_payload, raw_payload, source_key)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
      "contract-stored",
      2,
      "session.completed",
      "2026-01-01T00:00:01.000Z",
      JSON.stringify({ type: "session.completed", sessionId: "contract-stored", timestamp: "2026-01-01T00:00:01.000Z" }),
    );

    const stored = db.getHandle().prepare(
      `SELECT normalized_payload FROM events WHERE session_id = ? AND sequence = 1`,
    ).get("contract-stored") as { normalized_payload: string };
    expect(JSON.parse(stored.normalized_payload).schemaVersion).toBe(1);
    expect(events.listAll("contract-stored").map((event) => event.schemaVersion)).toEqual([1, 1]);

    // A late subscriber gets the terminal event replayed from the store.
    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest({ id: "sub", method: "session.subscribe", params: { id: "contract-stored" } }, socket);
    const replayed = writes.map((line) => JSON.parse(line)).find((frame) => frame.type === "event");
    expect(replayed.event).toMatchObject({ type: "session.completed", schemaVersion: 1 });
  });

  it("stamps live events streamed to subscribers", () => {
    daemon = new Daemon();
    const { writes, socket } = fakeSocket();
    const live = daemon as unknown as {
      subscribers: Map<string, Set<unknown>>;
      broadcast(sessionId: string, event: AgentEvent): void;
    };
    live.subscribers.set("contract-live", new Set([socket]));
    live.broadcast("contract-live", { type: "turn.started", sessionId: "contract-live", timestamp: "2026-01-01T00:00:00.000Z" });
    expect(JSON.parse(writes[0])).toMatchObject({ type: "event", id: "contract-live", event: { type: "turn.started", schemaVersion: 1 } });
  });
});
