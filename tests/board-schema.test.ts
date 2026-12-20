import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Database } from "../src/store/database.js";

let dir: string;

function openDatabase(): Database {
  return new Database(path.join(dir, "codedeck.db"));
}

function tableNames(db: Database): string[] {
  return (db.getHandle().prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
  ).all() as Array<{ name: string }>).map((row) => row.name);
}

function columnNames(db: Database, table: string): string[] {
  return (db.getHandle().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .map((column) => column.name);
}

function insertCard(db: Database, id: number): void {
  db.getHandle().prepare(
    `INSERT INTO cards (id, project, title, stage, ref, revision, archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, "/repo", `card ${id}`, "backlog", null, 0, 0, "2026-12-19T00:00:00.000Z", "2026-12-19T00:00:00.000Z");
}

function expectAppendOnly(fn: () => unknown): void {
  try {
    fn();
    throw new Error("expected the append-only trigger to abort the statement");
  } catch (error) {
    expect((error as Error).message).toContain("board history is append-only");
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-schema-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("board schema", () => {
  it("creates the board tables and the sessions card column on a new database", () => {
    const db = openDatabase();
    try {
      const tables = tableNames(db);
      expect(tables).toEqual(expect.arrayContaining(["card_events", "card_revisions", "cards"]));
      expect(columnNames(db, "sessions")).toContain("card_id");

      const cards = columnNames(db, "cards");
      expect(cards).toEqual([
        "id",
        "project",
        "title",
        "stage",
        "ref",
        "revision",
        "archived",
        "created_at",
        "updated_at",
      ]);
      expect(columnNames(db, "card_revisions")).toEqual([
        "card_id",
        "revision",
        "body",
        "author",
        "created_at",
      ]);
      expect(columnNames(db, "card_events")).toEqual([
        "id",
        "card_id",
        "type",
        "author",
        "created_at",
        "data",
      ]);
    } finally {
      db.close();
    }
  });

  it("adds the board to a database created before it, without touching its sessions", () => {
    const dbPath = path.join(dir, "codedeck.db");
    // Build a current database, then strip the board from it, which yields
    // the same file a pre-board release would have left behind.
    const legacy = new Database(dbPath);
    legacy.getHandle().exec(`
      DROP INDEX IF EXISTS idx_sessions_card;
      ALTER TABLE sessions DROP COLUMN card_id;
      DROP TABLE IF EXISTS card_events;
      DROP TABLE IF EXISTS card_revisions;
      DROP TABLE IF EXISTS cards;
    `);
    legacy.getHandle().prepare(
      `INSERT INTO sessions (id, agent, status, cwd, created_at, updated_at)
       VALUES ('legacy-session', 'claude', 'completed', '/repo', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run();
    legacy.close();

    const db = openDatabase();
    try {
      expect(tableNames(db)).toEqual(
        expect.arrayContaining(["card_events", "card_revisions", "cards"]),
      );
      expect(columnNames(db, "sessions")).toContain("card_id");
      const row = db.getHandle().prepare(
        `SELECT id, agent, status, cwd, card_id FROM sessions WHERE id = 'legacy-session'`,
      ).get() as { id: string; agent: string; status: string; cwd: string; card_id: null };
      expect(row).toEqual({
        id: "legacy-session",
        agent: "claude",
        status: "completed",
        cwd: "/repo",
        card_id: null,
      });
    } finally {
      db.close();
    }
  });

  it("aborts updates and deletes of card events and revisions", () => {
    const db = openDatabase();
    try {
      insertCard(db, 1);
      db.getHandle().prepare(
        `INSERT INTO card_revisions (card_id, revision, body, author, created_at)
         VALUES (1, 1, 'text', 'human', '2026-12-19T00:00:00.000Z')`,
      ).run();
      db.getHandle().prepare(
        `INSERT INTO card_events (card_id, type, author, created_at, data)
         VALUES (1, 'created', 'human', '2026-12-19T00:00:00.000Z', '{}')`,
      ).run();

      expectAppendOnly(() => db.getHandle().exec(`UPDATE card_events SET author = 'someone'`));
      expectAppendOnly(() => db.getHandle().exec(`DELETE FROM card_events`));
      expectAppendOnly(() => db.getHandle().exec(`UPDATE card_revisions SET body = 'other'`));
      expectAppendOnly(() => db.getHandle().exec(`DELETE FROM card_revisions`));
      expectAppendOnly(() => db.getHandle().exec(`DELETE FROM cards`));

      const events = db.getHandle().prepare(`SELECT COUNT(*) AS count FROM card_events`).get() as {
        count: number;
      };
      const revisions = db.getHandle().prepare(
        `SELECT COUNT(*) AS count FROM card_revisions`,
      ).get() as { count: number };
      const cards = db.getHandle().prepare(`SELECT COUNT(*) AS count FROM cards`).get() as {
        count: number;
      };
      expect(events.count).toBe(1);
      expect(revisions.count).toBe(1);
      expect(cards.count).toBe(1);
    } finally {
      db.close();
    }
  });

  it("still allows inserting events after an aborted update", () => {
    const db = openDatabase();
    try {
      insertCard(db, 1);
      db.getHandle().prepare(
        `INSERT INTO card_events (card_id, type, author, created_at, data)
         VALUES (1, 'created', 'human', '2026-12-19T00:00:00.000Z', '{}')`,
      ).run();
      expectAppendOnly(() => db.getHandle().exec(`DELETE FROM card_events`));
      db.getHandle().prepare(
        `INSERT INTO card_events (card_id, type, author, created_at, data)
         VALUES (1, 'note', 'human', '2026-12-19T00:01:00.000Z', '{"text":"later"}')`,
      ).run();

      const ids = (db.getHandle().prepare(`SELECT id FROM card_events ORDER BY id`).all() as Array<{
        id: number;
      }>).map((row) => row.id);
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBeGreaterThan(ids[0]!);
    } finally {
      db.close();
    }
  });
});
