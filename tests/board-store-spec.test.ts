import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";
import { expectCode, withStore } from "./helpers/board-store.js";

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

  it("creates and logs revisions for whitespace-only text changes", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      const bodies = ["Same text", "Same text\n", " Same text\n"];

      for (const [index, body] of bodies.entries()) {
        expect(store.writeSpec(card.id, body, "session-a")).toMatchObject({
          revision: index + 1, changed: true,
        });
        expect(store.revision(card.id, index + 1)?.body).toBe(body);
      }
      expect(store.writeSpec(card.id, bodies[2]!, "session-a")).toMatchObject({
        revision: 3, changed: false,
      });
      expect(store.log(card.id).slice(1).map(({ type, author, data }) => ({ type, author, data }))).toEqual(
        bodies.map((_body, index) => ({
          type: "spec_revised", author: "session-a", data: { revision: index + 1 },
        })),
      );
      expect(store.revisions(card.id)).toHaveLength(3);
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

  it("waits for an overlapping writer and lands as the next revision", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-spec-"));
    const dbPath = path.join(dir, "shared.db");
    const setup = new Database(dbPath);
    let cardId: number;
    try {
      const store = new BoardStore(setup.getHandle());
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });
      store.writeSpec(card.id, "First", "session-a");
      cardId = card.id;
    } finally {
      setup.close();
    }

    // The first writer holds BEGIN IMMEDIATE while its revision 2 is
    // uncommitted; the second writer's writeSpec starts against the same file.
    const holder = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(workerData.dbPath);
      db.exec("PRAGMA busy_timeout = 5000");
      const now = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      db.prepare("INSERT INTO card_revisions (card_id, revision, body, author, created_at) VALUES (?, 2, ?, ?, ?)")
        .run(workerData.cardId, "Written by the holder", "session-a", now);
      db.prepare("UPDATE cards SET revision = 2, updated_at = ? WHERE id = ?")
        .run(now, workerData.cardId);
      parentPort.postMessage("locked");
      setTimeout(() => {
        db.exec("COMMIT");
        db.close();
        parentPort.postMessage("committed");
      }, 250);
    `, { eval: true, workerData: { dbPath, cardId } });

    const second = new Database(dbPath);
    try {
      const secondStore = new BoardStore(second.getHandle());
      await new Promise<void>((resolve, reject) => {
        holder.once("message", (message) => {
          if (message === "locked") resolve();
          else reject(new Error(`unexpected holder message ${String(message)}`));
        });
        holder.once("error", reject);
      });

      const written = secondStore.writeSpec(cardId, "Written by the contender", "session-b");

      expect(written).toMatchObject({ revision: 3, changed: true });
      await new Promise<void>((resolve, reject) => {
        holder.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`holder exited ${code}`)));
        holder.once("error", reject);
      });
      expect(secondStore.revisions(cardId).map((revision) => revision.revision)).toEqual([1, 2, 3]);
      expect(secondStore.revision(cardId, 1)?.body).toBe("First");
      expect(secondStore.revision(cardId, 2)?.body).toBe("Written by the holder");
      expect(secondStore.revision(cardId, 3)?.body).toBe("Written by the contender");
      expect(secondStore.revision(cardId)?.revision).toBe(3);
    } finally {
      await holder.terminate().catch(() => {});
      second.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws REVISION_NOT_FOUND for a revision number the card does not have", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", author: "human" });

      expectCode(() => store.revision(card.id, 0), "REVISION_NOT_FOUND");
      expectCode(() => store.revision(card.id, 1), "REVISION_NOT_FOUND");
      store.writeSpec(card.id, "First spec", "human");
      expectCode(() => store.revision(card.id, 0), "REVISION_NOT_FOUND");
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

  it("creates revision 1 and logs it for an empty initial spec", () => {
    withStore((store) => {
      const card = store.add({ project: "/repo", title: "Login flow", spec: "", author: "human" });

      expect(card.revision).toBe(1);
      expect(store.revision(card.id)?.body).toBe("");
      expect(store.log(card.id).map(({ type, data }) => ({ type, data }))).toEqual([
        { type: "created", data: {} },
        { type: "spec_revised", data: { revision: 1 } },
      ]);
    });
  });

  it("rolls back the card and its events if the initial revision insert fails", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-store-spec-"));
    const db = new Database(path.join(dir, "test.db"));
    try {
      const handle = db.getHandle();
      const store = new BoardStore(handle);
      handle.exec(`
        CREATE TRIGGER reject_revision BEFORE INSERT ON card_revisions
        BEGIN SELECT RAISE(ABORT, 'revision rejected'); END;
      `);

      expect(() => store.add({
        project: "/repo", title: "Login flow", spec: "Initial spec", author: "human",
      })).toThrow("revision rejected");

      expect(handle.prepare("SELECT * FROM cards").all()).toEqual([]);
      expect(handle.prepare("SELECT * FROM card_events").all()).toEqual([]);
      expect(handle.prepare("SELECT * FROM card_revisions").all()).toEqual([]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an initial spec over 262144 bytes with SPEC_TOO_LARGE and creates no card", () => {
    withStore((store) => {
      const body = "é".repeat(131073); // 262146 bytes

      expectCode(
        () => store.add({ project: "/repo", title: "Login flow", spec: body, author: "human" }),
        "SPEC_TOO_LARGE",
      );

      expect(store.list("/repo", { archived: true })).toEqual([]);
      expect(store.projects()).toEqual([]);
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
