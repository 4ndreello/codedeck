import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";
import { SessionStore } from "../src/store/sessions.js";
import type { Session } from "../src/core/session.js";

function withStore(
  fn: (store: BoardStore, sessions: SessionStore, db: Database) => void,
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-link-"));
  const db = new Database(path.join(dir, "test.db"));
  try {
    fn(new BoardStore(db.getHandle()), new SessionStore(db.getHandle()), db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeSession(id: string): Session {
  const now = new Date("2026-12-19T12:00:00.000Z");
  return { id, agent: "claude", status: "working", cwd: "/tmp", createdAt: now, updatedAt: now };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error(`expected code ${code}, but nothing was thrown`);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
  }
}

describe("BoardStore linkSession", () => {
  it("writes the session's card and appends a session_linked event by system", () => {
    withStore((store, sessions) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      sessions.create(makeSession("session-a"));

      store.linkSession(card.id, "session-a");

      expect(sessions.get("session-a")?.cardId).toBe(card.id);
      expect(store.log(card.id).map((event) => event.type)).toEqual([
        "created",
        "session_linked",
        "stage_changed",
      ]);
      expect(store.log(card.id)[1]).toMatchObject({
        cardId: card.id,
        type: "session_linked",
        author: "system",
        data: { sessionId: "session-a" },
      });
    });
  });

  it("rolls the column write back when the event cannot be appended", () => {
    withStore((store, sessions, db) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      sessions.create(makeSession("session-a"));
      db.getHandle().exec(`
        CREATE TRIGGER fail_session_linked
          BEFORE INSERT ON card_events
          BEGIN
            SELECT RAISE(ABORT, 'event store unavailable');
          END;
      `);

      expect(() => store.linkSession(card.id, "session-a")).toThrow("event store unavailable");

      expect(sessions.get("session-a")?.cardId).toBeUndefined();
      expect(store.get(card.id).stage).toBe("backlog");
    });
  });
});

describe("BoardStore linkSession stage move", () => {
  it("moves a backlog card to doing with a stage_changed event by system", () => {
    withStore((store, sessions) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
        const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:01.000Z"));
        sessions.create(makeSession("session-a"));

        const linked = store.linkSession(card.id, "session-a");

        expect(linked.stage).toBe("doing");
        expect(linked.updatedAt).toBe("2026-12-19T10:00:01.000Z");
        const moved = store.log(card.id).at(-1)!;
        expect(moved).toMatchObject({
          type: "stage_changed",
          author: "system",
          data: { from: "backlog", to: "doing" },
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("does not move a card in any other stage", () => {
    withStore((store, sessions) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
        const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
        store.move(card.id, "review", "human");
        vi.setSystemTime(new Date("2026-12-19T10:00:01.000Z"));
        sessions.create(makeSession("session-a"));

        const linked = store.linkSession(card.id, "session-a");

        expect(linked.stage).toBe("review");
        expect(linked.updatedAt).toBe("2026-12-19T10:00:01.000Z");
        expect(store.log(card.id).map((event) => event.type)).toEqual([
          "created",
          "stage_changed",
          "session_linked",
        ]);
        expect(store.log(card.id).at(-1)?.createdAt).toBe("2026-12-19T10:00:01.000Z");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("moves the card again when it is sent back to backlog before the next link", () => {
    withStore((store, sessions) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      sessions.create(makeSession("session-a"));
      sessions.create(makeSession("session-b"));
      store.linkSession(card.id, "session-a");
      store.move(card.id, "backlog", "human");

      const relinked = store.linkSession(card.id, "session-b");

      expect(relinked.stage).toBe("doing");
      const log = store.log(card.id);
      expect(log.map((event) => event.type)).toEqual([
        "created",
        "session_linked",
        "stage_changed",
        "stage_changed",
        "session_linked",
        "stage_changed",
      ]);
      expect(log.at(-1)).toMatchObject({
        type: "stage_changed",
        author: "system",
        data: { from: "backlog", to: "doing" },
      });
    });
  });
});

describe("BoardStore linkSession guards", () => {
  it("throws CARD_NOT_FOUND for an unknown card and links nothing", () => {
    withStore((store, sessions) => {
      sessions.create(makeSession("session-a"));

      expectCode(() => store.linkSession(999, "session-a"), "CARD_NOT_FOUND");

      expect(sessions.get("session-a")?.cardId).toBeUndefined();
    });
  });

  it("records the link even when the card is archived", () => {
    withStore((store, sessions) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.move(card.id, "review", "human");
      store.setArchived(card.id, true, "human", false);
      sessions.create(makeSession("session-a"));

      store.linkSession(card.id, "session-a");

      expect(sessions.get("session-a")?.cardId).toBe(card.id);
      expect(store.get(card.id).archived).toBe(true);
      expect(store.log(card.id).map((event) => event.type)).toEqual([
        "created",
        "stage_changed",
        "archived",
        "session_linked",
      ]);
    });
  });
});
