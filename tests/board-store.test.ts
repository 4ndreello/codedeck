import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";
import { SessionStore } from "../src/store/sessions.js";
import type { Session } from "../src/core/session.js";

function withStore(fn: (store: BoardStore, sessions: SessionStore) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-"));
  const db = new Database(path.join(dir, "test.db"));
  try {
    const handle = db.getHandle();
    fn(new BoardStore(handle), new SessionStore(handle));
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

describe("BoardStore cards", () => {
  it("adds a card in backlog with a created event", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "  Login flow  ", author: "human" });

      expect(card).toMatchObject({
        project: "/repo",
        title: "Login flow",
        stage: "backlog",
        ref: null,
        revision: 0,
        archived: false,
      });
      expect(card.createdAt).toBe(new Date(card.createdAt).toISOString());
      expect(card.updatedAt).toBe(card.createdAt);

      const log = store.log(card.id);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        cardId: card.id,
        type: "created",
        author: "human",
        data: {},
      });
    });
  });

  it("lists only the given project's cards, ordered by id", () => {
    withStore((store) => {
      const first = store.add({ project: "/a", title: "A1", author: "human" });
      store.add({ project: "/b", title: "B1", author: "human" });
      const third = store.add({ project: "/a", title: "A2", author: "human" });

      expect(store.list("/a").map((card) => card.id)).toEqual([first.id, third.id]);
      expect(store.list("/a").map((card) => card.title)).toEqual(["A1", "A2"]);
      expect(store.list("/empty")).toEqual([]);
    });
  });

  it("reports every project with its card count", () => {
    withStore((store) => {
      store.add({ project: "/a", title: "A1", author: "human" });
      store.add({ project: "/a", title: "A2", author: "human" });
      store.add({ project: "/b", title: "B1", author: "human" });

      const projects = store.projects().sort((left, right) => left.project.localeCompare(right.project));
      expect(projects).toEqual([
        { project: "/a", cards: 2, updatedAt: expect.any(String) },
        { project: "/b", cards: 1, updatedAt: expect.any(String) },
      ]);
      for (const project of projects) {
        expect(project.updatedAt).toBe(new Date(project.updatedAt).toISOString());
      }
    });
  });
});

describe("BoardStore move", () => {
  it("moves a card and logs the old and new stage", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const moved = store.move(card.id, "doing", "session-a");

      expect(moved.stage).toBe("doing");
      expect(moved.updatedAt).toBe(new Date(moved.updatedAt).toISOString());
      const log = store.log(card.id);
      expect(log.map((event) => event.type)).toEqual(["created", "stage_changed"]);
      expect(log[1]).toMatchObject({
        cardId: card.id,
        type: "stage_changed",
        author: "session-a",
        data: { from: "backlog", to: "doing" },
      });
    });
  });

  it("succeeds without a change or a log entry when the stage is already set", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const same = store.move(card.id, "backlog", "human");

      expect(same).toEqual(card);
      expect(store.log(card.id)).toHaveLength(1);
    });
  });

  it("keeps log entries in strictly increasing seq order", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.move(card.id, "doing", "human");
      store.move(card.id, "review", "human");
      store.move(card.id, "done", "human");

      const seqs = store.log(card.id).map((event) => event.seq);
      expect(seqs).toHaveLength(4);
      for (let index = 1; index < seqs.length; index += 1) {
        expect(seqs[index]!).toBeGreaterThan(seqs[index - 1]!);
      }
      expect(new Set(seqs).size).toBe(seqs.length);
    });
  });
});

describe("BoardStore edit", () => {
  it("edits the title and ref, logging one entry per change", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Old title", author: "human" });

      const edited = store.edit(card.id, { title: "  New title  ", ref: " LINEAR-42 " }, "session-a");

      expect(edited.title).toBe("New title");
      expect(edited.ref).toBe("LINEAR-42");
      const log = store.log(card.id).slice(1);
      expect(log).toHaveLength(2);
      expect(log[0]).toMatchObject({
        type: "title_changed",
        author: "session-a",
        data: { from: "Old title", to: "New title" },
      });
      expect(log[1]).toMatchObject({
        type: "ref_changed",
        author: "session-a",
        data: { from: null, to: "LINEAR-42" },
      });
    });
  });

  it("treats a value equal to the stored one as no change", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Same title", author: "human" });

      const same = store.edit(card.id, { title: "  Same title  ", ref: null }, "human");

      expect(same).toEqual(card);
      expect(store.log(card.id)).toHaveLength(1);
    });
  });

  it("rejects an edit with no field with INVALID_EDIT", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.edit(card.id, {}, "human"), "INVALID_EDIT");
      expect(store.log(card.id)).toHaveLength(1);
    });
  });
});

describe("BoardStore unknown cards", () => {
  it("rejects an unknown id with CARD_NOT_FOUND on every read and write", () => {
    withStore((store) => {
      expectCode(() => store.get(999), "CARD_NOT_FOUND");
      expectCode(() => store.edit(999, { title: "x" }, "human"), "CARD_NOT_FOUND");
      expectCode(() => store.move(999, "done", "human"), "CARD_NOT_FOUND");
      expectCode(() => store.log(999), "CARD_NOT_FOUND");
    });
  });
});

describe("BoardStore audit history", () => {
  it("keeps events readable after their authoring session is deleted", () => {
    withStore((store, sessions) => {
      sessions.create(makeSession("session-a"));
      const card = store.add({ project: "/repo", title: "Login flow", author: "session-a" });
      store.move(card.id, "doing", "session-a");

      sessions.delete("session-a");

      expect(store.log(card.id).map((event) => event.author)).toEqual(["session-a", "session-a"]);
    });
  });
});
