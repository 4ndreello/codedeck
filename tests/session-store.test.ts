import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Database } from "../src/store/database.js";
import { SessionStore, PS_RECENT_WINDOW_MS } from "../src/store/sessions.js";
import type { Session } from "../src/core/session.js";
import { EventStore } from "../src/store/events.js";
import type { AgentEvent } from "../src/core/events.js";

// Covers the fields recovery relies on after the daemon process is gone.
describe("SessionStore restart metadata", () => {
  it("round-trips pid identity, log offsets, and failure classification", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const createdAt = new Date("2026-08-27T00:00:00.000Z");
    const session: Session = {
      id: "persist-test",
      runId: "run-a",
      agent: "omp",
      status: "working",
      cwd: dir,
      pid: 12345,
      pidStartTime: "987654",
      logOffset: 456,
      stderrOffset: 78,
      failure: {
        code: "HARNESS_CRASH",
        blame: "harness",
        retryable: true,
        reason: "EPIPE",
      },
      createdAt,
      updatedAt: createdAt,
    };

    store.create(session);
    const loaded = store.get(session.id);
    expect(loaded).toMatchObject({
      runId: "run-a",
      pid: 12345,
      pidStartTime: "987654",
      logOffset: 456,
      stderrOffset: 78,
      failure: session.failure,
    });
    const events = new EventStore(db.getHandle());
    const event: AgentEvent = {
      type: "message",
      sessionId: session.id,
      timestamp: createdAt.toISOString(),
      role: "assistant",
      content: "once",
      sourceKey: "log:42:0",
    };
    expect(events.append(session.id, event)).toBe(1);
    // A reattached runtime may replay the same raw line; it must be ignored.
    expect(events.append(session.id, event)).toBe(0);
    expect(events.count(session.id)).toBe(1);
    const nextTierEvent: AgentEvent = { ...event, sourceKey: "t1:log:42:0", content: "next tier" };
    expect(events.append(session.id, nextTierEvent)).toBe(2);
    expect(events.append(session.id, nextTierEvent)).toBe(0);
    expect(events.listAll(session.id)).toEqual([event, nextTierEvent].map((e) => ({ ...e, schemaVersion: 1 })));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("restores usage when only cached tokens are stored", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-cached-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const createdAt = new Date("2026-08-27T00:00:00.000Z");

    try {
      store.create({
        id: "cached-only",
        agent: "omp",
        status: "completed",
        cwd: dir,
        usage: { cachedTokens: 512 },
        createdAt,
        updatedAt: createdAt,
      });

      const loaded = store.get("cached-only");
      expect(loaded?.usage).toBeDefined();
      expect(loaded?.usage?.cachedTokens).toBe(512);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns only the sessions stored for the requested run", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-run-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const createdAt = new Date("2026-08-27T00:00:00.000Z");
    const makeSession = (id: string, runId: string): Session => ({
      id,
      runId,
      agent: "omp",
      status: "working",
      cwd: dir,
      createdAt,
      updatedAt: createdAt,
    });

    try {
      store.create(makeSession("run-a-1", "run-a"));
      store.create(makeSession("run-a-2", "run-a"));
      store.create(makeSession("run-b-1", "run-b"));

      expect(store.get("run-a-1")?.runId).toBe("run-a");
      expect(store.getByRunId("run-a").map((session) => session.id).sort()).toEqual([
        "run-a-1",
        "run-a-2",
      ]);
      expect(store.getByRunId("run-b").map((session) => session.id)).toEqual(["run-b-1"]);
      expect(store.getByRunId("missing")).toEqual([]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates a legacy sessions table with a run index without losing rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-migration-"));
    const file = path.join(dir, "legacy.db");
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        name TEXT,
        agent TEXT NOT NULL,
        native_session_id TEXT,
        model TEXT,
        status TEXT NOT NULL,
        repository TEXT,
        cwd TEXT NOT NULL,
        worktree TEXT,
        branch TEXT,
        base_commit TEXT,
        pid INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        usage_input_tokens INTEGER,
        usage_output_tokens INTEGER,
        usage_cached_tokens INTEGER,
        usage_cost REAL,
        last_event TEXT
      );
    `);
    legacy.prepare(
      `INSERT INTO sessions (id, agent, status, cwd, created_at, updated_at)
       VALUES ('legacy-1', 'claude', 'completed', '/work', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run();
    legacy.close();

    const db = new Database(file);
    try {
      const columns = (db.getHandle().prepare("PRAGMA table_info(sessions)").all() as any[])
        .map((column) => column.name);
      const indexes = (db.getHandle().prepare("PRAGMA index_list(sessions)").all() as any[])
        .map((index) => index.name);

      expect(columns).toContain("run_id");
      expect(indexes).toContain("idx_sessions_run_id");
      expect(new SessionStore(db.getHandle()).get("legacy-1")).toMatchObject({
        id: "legacy-1",
        agent: "claude",
      });
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Default `ps` view: actives of any age plus sessions touched in the last 24h.
describe("SessionStore ps 24h window", () => {
  function makeSession(id: string, status: Session["status"], updatedAt: Date): Session {
    return {
      id,
      agent: "omp",
      status,
      cwd: "/tmp",
      createdAt: new Date(updatedAt.getTime() - 60_000),
      updatedAt,
    };
  }

  function withStore(fn: (store: SessionStore) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-ps-window-"));
    const db = new Database(path.join(dir, "test.db"));
    try {
      fn(new SessionStore(db.getHandle()));
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("keeps an old active session in the default view", () => {
    withStore((store) => {
      const ancient = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      store.create(makeSession("old-active", "working", ancient));
      const ids = store.list(50, false).map((s) => s.id);
      expect(ids).toContain("old-active");
    });
  });

  it("hides an old terminated session by default but shows it with includeAll", () => {
    withStore((store) => {
      const old = new Date(Date.now() - PS_RECENT_WINDOW_MS - 60_000);
      store.create(makeSession("old-done", "completed", old));
      expect(store.list(50, false).map((s) => s.id)).not.toContain("old-done");
      expect(store.list(50, true).map((s) => s.id)).toContain("old-done");
    });
  });

  it("keeps a recently terminated session in the default view", () => {
    withStore((store) => {
      const recent = new Date(Date.now() - 60 * 60 * 1000);
      store.create(makeSession("recent-done", "failed", recent));
      expect(store.list(50, false).map((s) => s.id)).toContain("recent-done");
    });
  });

  it("orders by updatedAt DESC in both modes", () => {
    withStore((store) => {
      const now = Date.now();
      store.create(makeSession("s-old", "completed", new Date(now - 3 * 60 * 60 * 1000)));
      store.create(makeSession("s-new", "completed", new Date(now - 60 * 60 * 1000)));
      store.create(makeSession("s-mid", "completed", new Date(now - 2 * 60 * 60 * 1000)));
      expect(store.list(50, false).map((s) => s.id)).toEqual(["s-new", "s-mid", "s-old"]);
      expect(store.list(50, true).map((s) => s.id)).toEqual(["s-new", "s-mid", "s-old"]);
    });
  });

  it("countHiddenByWindow counts only rows excluded by the window", () => {
    withStore((store) => {
      const old = new Date(Date.now() - PS_RECENT_WINDOW_MS - 60_000);
      store.create(makeSession("count-old", "completed", old));
      store.create(makeSession("count-new", "working", new Date()));
      store.create(makeSession("count-recent", "failed", new Date()));
      expect(store.countHiddenByWindow()).toBe(1);
    });
  });

  it("countHiddenByWindow ignores LIMIT truncation", () => {
    withStore((store) => {
      const old = new Date(Date.now() - PS_RECENT_WINDOW_MS - 60_000);
      store.create(makeSession("trunc-old", "completed", old));
      store.create(makeSession("trunc-a", "completed", new Date()));
      store.create(makeSession("trunc-b", "completed", new Date()));
      // Only 2 of 3 visible rows fit, but hidden counts just the window-excluded one.
      expect(store.list(2, false)).toHaveLength(2);
      expect(store.countHiddenByWindow()).toBe(1);
    });
  });
});

describe("EventStore.listRecent", () => {
  it("returns the last n events in order, skipping deltas and usage ticks", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "event-recent-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const now = new Date("2026-12-18T00:00:00.000Z");
    store.create({ id: "s1", agent: "codex", status: "working", cwd: dir, createdAt: now, updatedAt: now });
    const events = new EventStore(db.getHandle());
    const base = { sessionId: "s1", timestamp: now.toISOString() };
    events.append("s1", { ...base, type: "turn.started" } as AgentEvent);
    events.append("s1", { ...base, type: "tool.started", tool: { name: "Read" } } as AgentEvent);
    events.append("s1", { ...base, type: "tool.started", tool: { name: "Edit" } } as AgentEvent);
    events.append("s1", { ...base, type: "text.delta", text: "x" } as unknown as AgentEvent);
    events.append("s1", { ...base, type: "usage.updated", usage: {} } as AgentEvent);

    const recent = events.listRecent("s1", 2);
    expect(recent.map((event) => event.type === "tool.started" ? event.tool.name : event.type)).toEqual(["Read", "Edit"]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("SessionStore dismissedAt", () => {
  function open(dir: string) {
    const db = new Database(path.join(dir, "test.db"));
    return { db, store: new SessionStore(db.getHandle()) };
  }

  function seed(store: SessionStore, id: string, dir: string) {
    const at = new Date("2026-12-19T10:00:00.000Z");
    store.create({ id, runId: id, agent: "claude", status: "completed", cwd: dir, createdAt: at, updatedAt: at });
  }

  it("is undefined on a new session, persists when set and clears with null", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-dismiss-"));
    const { store } = open(dir);
    seed(store, "s1", dir);
    expect(store.get("s1")?.dismissedAt).toBeUndefined();

    store.update("s1", { dismissedAt: "2026-12-19T11:00:00.000Z" });
    expect(store.get("s1")?.dismissedAt).toBe("2026-12-19T11:00:00.000Z");

    store.update("s1", { dismissedAt: null });
    expect(store.get("s1")?.dismissedAt).toBeUndefined();
  });

  it("adds the column to a database created before it existed and keeps the rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-dismiss-"));
    const first = open(dir);
    seed(first.store, "old", dir);
    first.db.getHandle().exec("ALTER TABLE sessions DROP COLUMN dismissed_at");
    const columns = () => (new DatabaseSync(path.join(dir, "test.db")).prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map((c) => c.name);
    expect(columns()).not.toContain("dismissed_at");
    first.db.close();

    const second = open(dir);
    expect(columns()).toContain("dismissed_at");
    expect(second.store.get("old")?.status).toBe("completed");
    second.store.update("old", { dismissedAt: "2026-12-19T12:00:00.000Z" });
    expect(second.store.get("old")?.dismissedAt).toBe("2026-12-19T12:00:00.000Z");
  });
});

describe("SessionStore clearing nativeSessionId and effort", () => {
  it("persists NULL and reads back undefined when nativeSessionId and effort are set to null", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-clear-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const at = new Date("2026-12-19T10:00:00.000Z");

    try {
      store.create({
        id: "s-clear",
        agent: "claude",
        nativeSessionId: "native-123",
        effort: "high",
        status: "starting",
        cwd: dir,
        createdAt: at,
        updatedAt: at,
      });
      expect(store.get("s-clear")?.nativeSessionId).toBe("native-123");
      expect(store.get("s-clear")?.effort).toBe("high");

      store.update("s-clear", { nativeSessionId: null, effort: null });

      const raw = db
        .getHandle()
        .prepare("SELECT native_session_id, effort FROM sessions WHERE id = ?")
        .get("s-clear") as { native_session_id: string | null; effort: string | null };
      expect(raw).toEqual({ native_session_id: null, effort: null });

      const loaded = store.get("s-clear");
      expect(loaded?.nativeSessionId).toBeUndefined();
      expect(loaded?.effort).toBeUndefined();
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SessionStore usage limit waits", () => {
  const retryAt = "2026-12-20T04:00:01.000Z";

  function withStore(run: (store: SessionStore, add: (id: string, extra?: Partial<Session>) => void) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-store-wait-"));
    const db = new Database(path.join(dir, "test.db"));
    const store = new SessionStore(db.getHandle());
    const at = new Date("2026-12-20T00:00:00.000Z");
    try {
      run(store, (id, extra = {}) => store.create({
        id, agent: "antigravity", status: "idle", cwd: dir, createdAt: at, updatedAt: at, ...extra,
      }));
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("round-trips retryAt through create and update", () => {
    withStore((store, add) => {
      add("a", { retryAt });
      add("b");
      expect(store.get("a")?.retryAt).toBe(retryAt);
      expect(store.get("b")?.retryAt).toBeUndefined();
      store.update("b", { retryAt });
      store.update("a", { retryAt: null });
      expect(store.get("a")?.retryAt).toBeUndefined();
      expect(store.get("b")?.retryAt).toBe(retryAt);
    });
  });

  it.each(["completed", "failed", "stopped", "orphaned", "interrupted"] as const)(
    "drops retryAt when the session ends %s",
    (status) => withStore((store, add) => {
      add("a", { retryAt });
      store.setStatus("a", status);
      expect(store.get("a")?.retryAt).toBeUndefined();
    }),
  );

  it("keeps retryAt while the retry is starting", () => {
    withStore((store, add) => {
      add("a", { retryAt });
      store.setStatus("a", "working");
      expect(store.get("a")?.retryAt).toBe(retryAt);
    });
  });

  it("finds the due waits, oldest first, and the next one to come", () => {
    withStore((store, add) => {
      expect(store.nextRetryAt()).toBeUndefined();
      add("late", { retryAt: "2026-12-20T05:00:00.000Z" });
      add("second", { retryAt });
      add("first", { retryAt: "2026-12-20T03:00:00.000Z" });
      add("over", { retryAt: "2026-12-20T01:00:00.000Z", status: "failed" });
      add("plain-idle");
      expect(store.nextRetryAt()).toBe(Date.parse("2026-12-20T03:00:00.000Z"));
      expect(store.listRetryDue(new Date(retryAt)).map((s) => s.id)).toEqual(["first", "second"]);
      expect(store.listRetryDue(new Date("2026-12-20T02:59:59.999Z"))).toEqual([]);
    });
  });

  it.each(["starting", "working"] as const)("still finds a retry that a busy store left %s", (status) => {
    withStore((store, add) => {
      add("stuck", { retryAt, status });
      expect(store.nextRetryAt()).toBe(Date.parse(retryAt));
      expect(store.listRetryDue(new Date(retryAt)).map((s) => s.id)).toEqual(["stuck"]);
    });
  });
});
