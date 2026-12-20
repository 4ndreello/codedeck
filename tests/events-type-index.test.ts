import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/store/database.js";

function withTempDb(fn: (file: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "events-type-index-"));
  const file = path.join(dir, "test.db");
  try {
    fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function eventIndexes(db: Database): string[] {
  return (db.getHandle().prepare(`PRAGMA index_list(events)`).all() as Array<{ name: string }>)
    .map((row) => row.name);
}

function queryPlan(db: Database, sql: string, ...params: Array<string | number>): string {
  return (db.getHandle().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
    .map((row) => row.detail)
    .join("\n");
}

describe("events (session_id, type, sequence) index", () => {
  it("exists on a fresh database", () => {
    withTempDb((file) => {
      const db = new Database(file);
      try {
        expect(eventIndexes(db)).toContain("idx_events_session_type_seq");
      } finally {
        db.close();
      }
    });
  });

  it("is added when an existing database is reopened", () => {
    withTempDb((file) => {
      const first = new Database(file);
      first.getHandle().exec(`DROP INDEX idx_events_session_type_seq`);
      expect(eventIndexes(first)).not.toContain("idx_events_session_type_seq");
      first.close();

      const reopened = new Database(file);
      try {
        expect(eventIndexes(reopened)).toContain("idx_events_session_type_seq");
      } finally {
        reopened.close();
      }
    });
  });

  it("serves the per-type session lookups", () => {
    withTempDb((file) => {
      const db = new Database(file);
      try {
        // The usage.updated ordinal count and EventStore.listFirstFallbackBySession.
        expect(queryPlan(
          db,
          `SELECT COUNT(*) AS count FROM events WHERE session_id = ? AND type = 'session.started' AND sequence <= ?`,
          "s1", 10,
        )).toContain("idx_events_session_type_seq");
        expect(queryPlan(
          db,
          `SELECT session_id FROM events WHERE type = 'session.fallback' AND session_id IN (?, ?)`,
          "s1", "s2",
        )).toContain("idx_events_session_type_seq");
      } finally {
        db.close();
      }
    });
  });
});
