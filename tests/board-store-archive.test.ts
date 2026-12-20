import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";

function withStore(fn: (store: BoardStore) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-archive-"));
  const db = new Database(path.join(dir, "test.db"));
  try {
    fn(new BoardStore(db.getHandle()));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error(`expected code ${code}, but nothing was thrown`);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
  }
}

describe("BoardStore notes", () => {
  it("stores a note trimmed and logs it with its author", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const event = store.note(card.id, "  Waiting on design  ", "session-a");

      expect(event).toMatchObject({
        cardId: card.id,
        type: "note",
        author: "session-a",
        data: { text: "Waiting on design" },
      });
      expect(store.log(card.id).at(-1)).toEqual(event);
    });
  });

  it("rejects an empty note and one over 16384 UTF-8 bytes with INVALID_NOTE", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.note(card.id, "   \n", "human"), "INVALID_NOTE");
      expectCode(() => store.note(card.id, "é".repeat(8193), "human"), "INVALID_NOTE");
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created"]);
    });
  });
});

describe("BoardStore archive", () => {
  it("hides an archived card from list while get and log keep working", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const archived = store.setArchived(card.id, true, "human", false);

      expect(archived.archived).toBe(true);
      expect(store.list("/repo")).toEqual([]);
      expect(store.get(card.id).archived).toBe(true);
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created", "archived"]);

      const restored = store.setArchived(card.id, false, "human", false);
      expect(restored.archived).toBe(false);
      expect(store.list("/repo").map((entry) => entry.id)).toEqual([card.id]);
      expect(store.log(card.id).map((event) => event.type)).toEqual([
        "created",
        "archived",
        "unarchived",
      ]);
    });
  });

  it("succeeds without a change or a log entry when the state repeats", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.setArchived(card.id, true, "human", false);

      const again = store.setArchived(card.id, true, "human", false);
      const never = store.setArchived(store.add({
        project: "/repo",
        title: "Other",
        author: "human",
      }).id, false, "human", false);

      expect(again.archived).toBe(true);
      expect(never.archived).toBe(false);
      expect(store.log(card.id)).toHaveLength(2);
      expect(store.log(never.id)).toHaveLength(1);
    });
  });

  it("refuses to archive while a linked session is active", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.setArchived(card.id, true, "human", true), "CARD_HAS_ACTIVE_SESSIONS");
      expect(store.get(card.id).archived).toBe(false);
      expect(store.log(card.id)).toHaveLength(1);
    });
  });

  it("includes archived cards, marked, when list is asked for them", () => {
    withStore((store) => {
      const visible = store.add({ project: "/repo", title: "Visible", author: "human" });
      const hidden = store.add({ project: "/repo", title: "Hidden", author: "human" });
      store.setArchived(hidden.id, true, "human", false);

      const all = store.list("/repo", { archived: true });

      expect(all.map((card) => card.id)).toEqual([visible.id, hidden.id]);
      expect(all.map((card) => card.archived)).toEqual([false, true]);
    });
  });

  it("rejects edit, move, spec and note on an archived card with CARD_ARCHIVED", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.setArchived(card.id, true, "human", false);

      expectCode(() => store.edit(card.id, { title: "Renamed" }, "human"), "CARD_ARCHIVED");
      expectCode(() => store.move(card.id, "doing", "human"), "CARD_ARCHIVED");
      expectCode(() => store.writeSpec(card.id, "Spec", "human"), "CARD_ARCHIVED");
      expectCode(() => store.note(card.id, "Note", "human"), "CARD_ARCHIVED");

      const unchanged = store.get(card.id);
      expect(unchanged.title).toBe("Login flow");
      expect(unchanged.stage).toBe("backlog");
      expect(unchanged.revision).toBe(0);
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created", "archived"]);
    });
  });
});

describe("BoardStore ref", () => {
  it("rejects a ref over 500 characters with INVALID_REF and changes nothing", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.edit(card.id, { ref: "x".repeat(501) }, "human"), "INVALID_REF");
      expectCode(
        () => store.add({ project: "/repo", title: "Other", ref: "x".repeat(501), author: "human" }),
        "INVALID_REF",
      );
      expect(store.get(card.id).ref).toBeNull();
      expect(store.list("/repo").map((entry) => entry.title)).toEqual(["Login flow"]);
    });
  });

  it("clears an empty ref and logs ref_changed", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", ref: "LINEAR-1", author: "human" });

      const cleared = store.edit(card.id, { ref: "  " }, "session-a");

      expect(cleared.ref).toBeNull();
      expect(store.log(card.id).at(-1)).toMatchObject({
        type: "ref_changed",
        author: "session-a",
        data: { from: "LINEAR-1", to: null },
      });
    });
  });
});

it("allows unchanged move, edit and spec on an archived card", () => {
  withStore((store) => {
    const card = store.add({ project: "/repo", title: "Card", ref: "R-1", spec: "Spec", author: "human" });
    const archived = store.setArchived(card.id, true, "human", false);
    const log = store.log(card.id);
    const revisions = store.revisions(card.id);
    expect(store.move(card.id, "backlog", "other")).toEqual(archived);
    expect(store.edit(card.id, { title: "Card", ref: "R-1" }, "other")).toEqual(archived);
    expect(store.writeSpec(card.id, "Spec", "other")).toEqual({ card: archived, revision: 1, changed: false });
    expect(store.get(card.id)).toEqual(archived);
    expect(store.log(card.id)).toEqual(log);
    expect(store.revisions(card.id)).toEqual(revisions);
  });
});
