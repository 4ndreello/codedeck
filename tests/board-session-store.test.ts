import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Database } from "../src/store/database.js";
import { SessionStore } from "../src/store/sessions.js";
import type { Session } from "../src/core/session.js";

function withStore(fn: (sessions: SessionStore) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-session-store-"));
  const db = new Database(path.join(dir, "test.db"));
  try {
    fn(new SessionStore(db.getHandle()));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeSession(id: string, extra: Partial<Session> = {}): Session {
  const now = new Date("2026-12-19T12:00:00.000Z");
  return { id, agent: "claude", status: "working", cwd: "/tmp", createdAt: now, updatedAt: now, ...extra };
}

describe("SessionStore card linkage", () => {
  it("stores the card a session works on and reads it back", () => {
    withStore((sessions) => {
      sessions.create(makeSession("session-a", { cardId: 4 }));

      expect(sessions.get("session-a")?.cardId).toBe(4);
      expect(sessions.getExact("session-a")?.cardId).toBe(4);
    });
  });

  it("reads back no card for a session created without one", () => {
    withStore((sessions) => {
      sessions.create(makeSession("session-a"));

      expect(sessions.get("session-a")?.cardId).toBeUndefined();
    });
  });

  it("lists every session of the given cards regardless of age", () => {
    withStore((sessions) => {
      const old = new Date("2025-11-01T00:00:00.000Z");
      sessions.create(makeSession("old-on-card", {
        cardId: 4,
        status: "completed",
        createdAt: old,
        updatedAt: old,
      }));
      sessions.create(makeSession("new-on-card", { cardId: 4 }));
      sessions.create(makeSession("on-other-card", { cardId: 5 }));
      sessions.create(makeSession("on-no-card"));

      expect(sessions.listByCards([4]).map((session) => session.id)).toEqual([
        "old-on-card",
        "new-on-card",
      ]);
      expect(sessions.listByCards([4, 5]).map((session) => session.id).sort()).toEqual([
        "new-on-card",
        "old-on-card",
        "on-other-card",
      ]);
    });
  });

  it("lists nothing for an empty list of cards", () => {
    withStore((sessions) => {
      sessions.create(makeSession("session-a", { cardId: 4 }));

      expect(sessions.listByCards([])).toEqual([]);
    });
  });
});
