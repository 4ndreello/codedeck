import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { Session } from "../../src/core/session.js";
import { BoardStore } from "../../src/store/board.js";
import { Database } from "../../src/store/database.js";
import { SessionStore } from "../../src/store/sessions.js";

/** Runs `fn` against a board store on a fresh database file, removed afterwards. */
export function withStore(fn: (store: BoardStore, sessions: SessionStore, db: Database) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-"));
  const db = new Database(path.join(dir, "test.db"));
  try {
    const handle = db.getHandle();
    fn(new BoardStore(handle), new SessionStore(handle), db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function makeSession(id: string): Session {
  const now = new Date("2026-12-19T12:00:00.000Z");
  return { id, agent: "claude", status: "working", cwd: "/tmp", createdAt: now, updatedAt: now };
}

export function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error(`expected code ${code}, but nothing was thrown`);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
  }
}
