import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

  it("orders projects by the most recent card change, notes included", () => {
    vi.useFakeTimers();
    try {
      withStore((store) => {
        vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
        store.add({ project: "/a", title: "A1", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:01.000Z"));
        store.add({ project: "/b", title: "B1", author: "human" });
        expect(store.projects().map((project) => project.project)).toEqual(["/b", "/a"]);

        vi.setSystemTime(new Date("2026-12-19T10:00:02.000Z"));
        const cardA = store.list("/a")[0]!;
        const event = store.note(cardA.id, "Progress", "human");

        expect(event.createdAt).toBe("2026-12-19T10:00:02.000Z");
        expect(store.get(cardA.id).updatedAt).toBe("2026-12-19T10:00:02.000Z");
        expect(store.projects()).toEqual([
          { project: "/a", cards: 1, updatedAt: "2026-12-19T10:00:02.000Z" },
          { project: "/b", cards: 1, updatedAt: "2026-12-19T10:00:01.000Z" },
        ]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["move", (store: BoardStore, id: number) => store.move(id, "doing", "human")],
    ["spec", (store: BoardStore, id: number) => store.writeSpec(id, "Spec", "human")],
    ["edit", (store: BoardStore, id: number) => store.edit(id, { title: "Changed" }, "human")],
    ["archive", (store: BoardStore, id: number) => store.setArchived(id, true, "human", false)],
  ] as const)("orders projects by the latest %s", (_operation, change) => {
    vi.useFakeTimers();
    try {
      withStore((store) => {
        vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
        const older = store.add({ project: "/a", title: "A1", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:01.000Z"));
        store.add({ project: "/b", title: "B1", author: "human" });
        expect(store.projects().map((project) => project.project)).toEqual(["/b", "/a"]);

        vi.setSystemTime(new Date("2026-12-19T10:00:02.000Z"));
        change(store, older.id);
        expect(store.projects()).toEqual([
          { project: "/a", cards: 1, updatedAt: "2026-12-19T10:00:02.000Z" },
          { project: "/b", cards: 1, updatedAt: "2026-12-19T10:00:01.000Z" },
        ]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ranks three projects by their newest card rather than their oldest", () => {
    vi.useFakeTimers();
    try {
      withStore((store) => {
        vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
        store.add({ project: "/a", title: "A1", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:01.000Z"));
        store.add({ project: "/b", title: "B1", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:02.000Z"));
        store.add({ project: "/c", title: "C1", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T10:00:03.000Z"));
        store.add({ project: "/a", title: "A2", author: "human" });

        expect(store.projects()).toEqual([
          { project: "/a", cards: 2, updatedAt: "2026-12-19T10:00:03.000Z" },
          { project: "/c", cards: 1, updatedAt: "2026-12-19T10:00:02.000Z" },
          { project: "/b", cards: 1, updatedAt: "2026-12-19T10:00:01.000Z" },
        ]);
      });
    } finally {
      vi.useRealTimers();
    }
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

  it.each([
    ["title", "Login flow", "login flow", "title_changed"],
    ["ref", "R-1", "r-1", "ref_changed"],
  ] as const)("logs a case-only change to the %s", (field, from, to, type) => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", ref: "R-1", author: "human" });

      const edited = store.edit(card.id, { [field]: to }, "session-a");

      expect(edited[field]).toBe(to);
      expect(store.get(card.id)[field]).toBe(to);
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created", type]);
      expect(store.log(card.id)[1]).toMatchObject({ type, author: "session-a", data: { from, to } });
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

describe("BoardStore title validation", () => {
  it("rejects an empty or over-200-character title through add and creates no card", () => {
    withStore((store) => {
      expectCode(
        () => store.add({ project: "/repo", title: "   ", author: "human" }),
        "INVALID_TITLE",
      );
      expectCode(
        () => store.add({ project: "/repo", title: "x".repeat(201), author: "human" }),
        "INVALID_TITLE",
      );

      expect(store.list("/repo", { archived: true })).toEqual([]);
      expect(store.projects()).toEqual([]);
    });
  });

  it("accepts a 200-emoji title as 200 code points through add", () => {
    withStore((store) => {
      const title = "🚀".repeat(200);

      const card = store.add({ project: "/repo", title, author: "human" });

      expect(card.title).toBe(title);
      expectCode(
        () => store.add({ project: "/repo", title: "🚀".repeat(201), author: "human" }),
        "INVALID_TITLE",
      );
      expect(store.list("/repo").map((entry) => entry.title)).toEqual([title]);
    });
  });

  it("rejects an empty or over-200-character title through edit and keeps the stored one", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.edit(card.id, { title: "" }, "human"), "INVALID_TITLE");
      expectCode(() => store.edit(card.id, { title: "x".repeat(201) }, "human"), "INVALID_TITLE");

      expect(store.get(card.id).title).toBe("Login flow");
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
  it("stamps every log entry type with an ISO 8601 UTC time", () => {
    vi.useFakeTimers();
    try {
      withStore((store, sessions) => {
        vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));
        const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
        vi.setSystemTime(new Date("2026-12-19T12:00:01.000Z"));
        store.edit(card.id, { title: "Login v2", ref: "LINEAR-1" }, "human");
        vi.setSystemTime(new Date("2026-12-19T12:00:02.000Z"));
        store.move(card.id, "review", "human");
        vi.setSystemTime(new Date("2026-12-19T12:00:03.000Z"));
        store.writeSpec(card.id, "Spec text", "human");
        vi.setSystemTime(new Date("2026-12-19T12:00:04.000Z"));
        store.note(card.id, "A note", "human");
        vi.setSystemTime(new Date("2026-12-19T12:00:05.000Z"));
        sessions.create(makeSession("session-a"));
        store.linkSession(card.id, "session-a");
        vi.setSystemTime(new Date("2026-12-19T12:00:06.000Z"));
        store.setArchived(card.id, true, "human", false);
        vi.setSystemTime(new Date("2026-12-19T12:00:07.000Z"));
        store.setArchived(card.id, false, "human", false);

        const log = store.log(card.id);
        expect(log.map((event) => event.type)).toEqual([
          "created",
          "title_changed",
          "ref_changed",
          "stage_changed",
          "spec_revised",
          "note",
          "session_linked",
          "archived",
          "unarchived",
        ]);
        expect(log.map((event) => event.createdAt)).toEqual([
          "2026-12-19T12:00:00.000Z",
          "2026-12-19T12:00:01.000Z",
          "2026-12-19T12:00:01.000Z",
          "2026-12-19T12:00:02.000Z",
          "2026-12-19T12:00:03.000Z",
          "2026-12-19T12:00:04.000Z",
          "2026-12-19T12:00:05.000Z",
          "2026-12-19T12:00:06.000Z",
          "2026-12-19T12:00:07.000Z",
        ]);
        for (const event of log) {
          expect(event.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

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
