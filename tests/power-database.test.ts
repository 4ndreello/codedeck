import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Database } from "../src/store/database.js";

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "power-db-"));
  const db = new Database(path.join(dir, "test.db"));
  return { dir, db };
}

describe("power sqlite wal handling", () => {
  it("applies busy_timeout, synchronous, and wal_autocheckpoint pragmas on open", () => {
    const { db } = openTempDb();
    try {
      const handle = db.getHandle();
      const busy = handle.prepare("PRAGMA busy_timeout").get() as Record<string, number>;
      expect(Object.values(busy)[0]).toBe(5000);
      const sync = handle.prepare("PRAGMA synchronous").get() as Record<string, number>;
      expect(Object.values(sync)[0]).toBe(1);
      const checkpoint = handle.prepare("PRAGMA wal_autocheckpoint").get() as Record<string, number>;
      expect(Object.values(checkpoint)[0]).toBe(1000);
    } finally {
      db.close();
    }
  });

  it("checkpoints best-effort on close without throwing", () => {
    const { dir, db } = openTempDb();
    expect(() => db.close()).not.toThrow();
    // Reopen proves the close (and checkpoint) left a usable database.
    const reopened = new Database(path.join(dir, "test.db"));
    expect(() => reopened.close()).not.toThrow();
  });

  it("creates harness_cooldowns idempotently on fresh and existing databases", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "power-db-cooldowns-"));
    const dbPath = path.join(dir, "existing.db");
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        model TEXT,
        status TEXT NOT NULL,
        repository TEXT,
        cwd TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        normalized_payload TEXT NOT NULL
      );
    `);
    legacy.close();

    const db = new Database(dbPath);
    try {
      const columns = db
        .getHandle()
        .prepare("PRAGMA table_info(harness_cooldowns)")
        .all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
      expect(columns.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
        ["harness", "TEXT", 0, 1],
        ["until", "TEXT", 1, 0],
        ["reason", "TEXT", 0, 0],
        ["updated_at", "TEXT", 1, 0],
      ]);
      db.getHandle()
        .prepare(
          "INSERT INTO harness_cooldowns (harness, until, reason, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("codex", "2026-12-20T00:00:00.000Z", "USAGE_LIMIT", "2026-12-19T23:00:00.000Z");
    } finally {
      db.close();
    }

    const reopened = new Database(dbPath);
    try {
      const row = reopened
        .getHandle()
        .prepare("SELECT harness, provider, until, reason, updated_at FROM provider_cooldowns WHERE harness = ?")
        .get("codex") as Record<string, unknown>;
      // Opening moves the row to its successor, as a whole-harness cooldown.
      expect(row).toEqual({
        harness: "codex",
        provider: "",
        until: "2026-12-20T00:00:00.000Z",
        reason: "USAGE_LIMIT",
        updated_at: "2026-12-19T23:00:00.000Z",
      });
    } finally {
      reopened.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const fresh = openTempDb();
    try {
      const freshTable = fresh.db
        .getHandle()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'harness_cooldowns'")
        .get() as { name: string } | undefined;
      expect(freshTable?.name).toBe("harness_cooldowns");
    } finally {
      fresh.db.close();
      fs.rmSync(fresh.dir, { recursive: true, force: true });
    }
  });
});
