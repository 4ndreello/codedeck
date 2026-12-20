import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";

function withStore(fn: (store: BoardStore) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-spec-"));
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

describe("BoardStore spec revisions", () => {
  it("numbers revisions from 1 with no gaps and logs each one with its number", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const first = store.writeSpec(card.id, "First spec", "session-a");
      const second = store.writeSpec(card.id, "Second spec", "session-b");

      expect(first).toMatchObject({ revision: 1, changed: true });
      expect(first.card.revision).toBe(1);
      expect(second).toMatchObject({ revision: 2, changed: true });
      expect(second.card.revision).toBe(2);
      expect(store.revisions(card.id).map((revision) => revision.revision)).toEqual([1, 2]);

      const log = store.log(card.id);
      expect(log.map((event) => event.type)).toEqual(["created", "spec_revised", "spec_revised"]);
      expect(log[1]).toMatchObject({ type: "spec_revised", author: "session-a", data: { revision: 1 } });
      expect(log[2]).toMatchObject({ type: "spec_revised", author: "session-b", data: { revision: 2 } });
    });
  });

  it("returns changed false, keeps the number and logs nothing for a byte-identical write", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.writeSpec(card.id, "Same text\n", "human");

      const again = store.writeSpec(card.id, "Same text\n", "human");

      expect(again).toMatchObject({ revision: 1, changed: false });
      expect(again.card.revision).toBe(1);
      expect(store.revisions(card.id)).toHaveLength(1);
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created", "spec_revised"]);
    });
  });

  it("keeps two writes from two connections as consecutive revisions", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-spec-"));
    const dbPath = path.join(dir, "shared.db");
    const first = new Database(dbPath);
    const second = new Database(dbPath);
    try {
      const firstStore = new BoardStore(first.getHandle());
      const secondStore = new BoardStore(second.getHandle());
      const card = firstStore.add({ project: "/repo", title: "Login flow", author: "human" });

      firstStore.writeSpec(card.id, "From the first connection", "session-a");
      secondStore.writeSpec(card.id, "From the second connection", "session-b");

      expect(secondStore.revisions(card.id).map((revision) => revision.revision)).toEqual([1, 2]);
      expect(secondStore.revision(card.id)?.body).toBe("From the second connection");
      expect(firstStore.revision(card.id, 1)?.body).toBe("From the first connection");
    } finally {
      first.close();
      second.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws REVISION_NOT_FOUND for a revision number the card does not have", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.revision(card.id, 1), "REVISION_NOT_FOUND");
      store.writeSpec(card.id, "First spec", "human");
      expectCode(() => store.revision(card.id, 2), "REVISION_NOT_FOUND");
      expect(store.revision(card.id, 1)?.body).toBe("First spec");
    });
  });

  it("returns the current revision with no number and null when the card has no spec", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      expect(store.revision(card.id)).toBeNull();

      store.writeSpec(card.id, "First spec", "session-a");
      const current = store.revision(card.id);
      expect(current).toMatchObject({
        cardId: card.id,
        revision: 1,
        body: "First spec",
        author: "session-a",
      });
      expect(current?.createdAt).toBe(new Date(current!.createdAt).toISOString());
    });
  });

  it("stores an empty spec as a revision", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      const result = store.writeSpec(card.id, "", "human");

      expect(result).toMatchObject({ revision: 1, changed: true });
      expect(store.revision(card.id)?.body).toBe("");
      expect(store.log(card.id).map((event) => event.type)).toEqual(["created", "spec_revised"]);
    });
  });

  it("adds a card with an initial spec and logs created and spec_revised", () => {
    withStore((store) => {
      const card = store.add({
        project: "/repo",
        title: "Login flow",
        spec: "Initial spec",
        author: "session-a",
      });

      expect(card.revision).toBe(1);
      expect(store.revision(card.id)).toMatchObject({
        cardId: card.id,
        revision: 1,
        body: "Initial spec",
        author: "session-a",
      });
      const log = store.log(card.id);
      expect(log.map((event) => event.type)).toEqual(["created", "spec_revised"]);
      expect(log[1]).toMatchObject({ author: "session-a", data: { revision: 1 } });
    });
  });

  it("treats an unknown card as CARD_NOT_FOUND on every spec read and write", () => {
    withStore((store) => {
      expectCode(() => store.writeSpec(999, "text", "human"), "CARD_NOT_FOUND");
      expectCode(() => store.revision(999), "CARD_NOT_FOUND");
      expectCode(() => store.revisions(999), "CARD_NOT_FOUND");
    });
  });
});
