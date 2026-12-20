import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleBoardRequest, type BoardHandlerDeps } from "../src/daemon/board-handlers.js";
import type { IpcResponse } from "../src/daemon/protocol.js";
import { BoardStore } from "../src/store/board.js";
import { Database } from "../src/store/database.js";
import { SessionStore } from "../src/store/sessions.js";
import type { Session, SessionStatus } from "../src/core/session.js";

let dir: string;
let db: Database;
let store: BoardStore;
let sessions: SessionStore;
let deps: BoardHandlerDeps;

function makeSession(
  id: string,
  status: SessionStatus,
  extra: Partial<Session> = {},
): Session {
  const now = new Date("2026-12-19T12:00:00.000Z");
  return {
    id,
    agent: "claude",
    role: "general",
    status,
    cwd: "/tmp",
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function request(
  method: string,
  params: Record<string, unknown> = {},
  handlerDeps: BoardHandlerDeps = deps,
): Record<string, any> {
  let response: Record<string, any> | undefined;
  handleBoardRequest(method, params, handlerDeps, (value: Omit<IpcResponse, "id">) => {
    response = value as Record<string, any>;
  });
  if (!response) throw new Error(`handleBoardRequest(${method}) sent no response`);
  return response;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-handlers-"));
  db = new Database(path.join(dir, "test.db"));
  store = new BoardStore(db.getHandle());
  sessions = new SessionStore(db.getHandle());
  deps = {
    board: store,
    sessions: { listByCards: () => [] },
    liveStatus: (session) => session.status,
  };
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("handleBoardRequest cards", () => {
  it("answers board.add with a decorated card", () => {
    const response = request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const card = response.result.card;
    expect(card).toMatchObject({
      id: 1,
      project: "/repo",
      title: "Login flow",
      stage: "backlog",
      column: "backlog",
      attention: false,
      ref: null,
      revision: 0,
      archived: false,
      sessions: [],
    });
    expect(store.log(1)[0]).toMatchObject({ type: "created", author: "human" });
  });

  it("answers board.list with the project's cards, each decorated", () => {
    request("board.add", { project: "/repo", title: "One", author: "human" });
    request("board.add", { project: "/repo", title: "Two", author: "human" });
    request("board.add", { project: "/other", title: "Elsewhere", author: "human" });

    const response = request("board.list", { project: "/repo" });

    expect(response.result.cards.map((card: any) => card.title)).toEqual(["One", "Two"]);
    for (const card of response.result.cards) {
      expect(card).toMatchObject({ column: "backlog", attention: false, sessions: [] });
    }
  });

  it("answers board.projects with the projects that have cards", () => {
    request("board.add", { project: "/repo", title: "One", author: "human" });

    const response = request("board.projects");

    expect(response.result.projects).toEqual([
      { project: "/repo", cards: 1, updatedAt: expect.any(String) },
    ]);
  });

  it("answers board.get with the card and a null spec at revision 0", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.get", { cardId: 1 });

    expect(response.result.card).toMatchObject({ id: 1, revision: 0, column: "backlog" });
    expect(response.result.spec).toBeNull();
  });

  it("answers board.edit and board.move with the updated card", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const edited = request("board.edit", { cardId: 1, title: "Login v2", author: "human" });
    expect(edited.result.card.title).toBe("Login v2");

    const moved = request("board.move", { cardId: 1, stage: "review", author: "human" });
    expect(moved.result.card).toMatchObject({ stage: "review", column: "review" });
  });

  it("answers board.log with the card's events in order", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    request("board.move", { cardId: 1, stage: "doing", author: "session-a" });

    const response = request("board.log", { cardId: 1 });

    expect(response.result.log.map((event: any) => event.type)).toEqual([
      "created",
      "stage_changed",
    ]);
    expect(response.result.log[1].author).toBe("session-a");
    expect(response.result.log[1].data).toEqual({ from: "backlog", to: "doing" });
  });
});

describe("handleBoardRequest decoration", () => {
  it("attaches the live sessions of the card with their live status", () => {
    sessions.create(makeSession("session-a", "working"));
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const linked = request("board.get", { cardId: 1 }, {
      ...deps,
      sessions: { listByCards: () => [makeSession("session-a", "working", {
        updatedAt: new Date("2026-12-19T13:00:00.000Z"),
      })] },
      liveStatus: (session) => (session.id === "session-a" ? "failed" : session.status),
    });

    expect(linked.result.card.sessions).toEqual([
      {
        id: "session-a",
        role: "general",
        agent: "claude",
        status: "failed",
        createdAt: "2026-12-19T12:00:00.000Z",
      },
    ]);
    expect(linked.result.card).toMatchObject({ column: "attention", attention: true });
  });

  it("groups listed sessions and attention by their own card", () => {
    const first = store.add({ project: "/repo", title: "One", author: "human" });
    const second = store.add({ project: "/repo", title: "Two", author: "human" });
    sessions.create(makeSession("failed-a", "failed"));
    sessions.create(makeSession("working-b", "working"));
    sessions.create(makeSession("completed-b", "completed"));
    store.linkSession(first.id, "failed-a");
    store.linkSession(second.id, "working-b");
    store.linkSession(second.id, "completed-b");

    const response = request("board.list", { project: "/repo" }, { ...deps, sessions });

    expect(response.result.cards).toMatchObject([
      { id: first.id, column: "attention", attention: true },
      { id: second.id, column: "doing", attention: false },
    ]);
    const [a, b] = response.result.cards;
    expect(a.sessions.map((session: any) => [session.id, session.status])).toEqual([
      ["failed-a", "failed"],
    ]);
    expect(b.sessions.map((session: any) => [session.id, session.status])).toEqual([
      ["completed-b", "completed"],
      ["working-b", "working"],
    ]);
    expect(a.sessions).toHaveLength(1);
    expect(b.sessions).toHaveLength(2);
  });

  it("asks the lookup for exactly the listed cards", () => {
    request("board.add", { project: "/repo", title: "One", author: "human" });
    request("board.add", { project: "/repo", title: "Two", author: "human" });
    const listByCards = vi.fn(() => []);
    request("board.list", { project: "/repo" }, { ...deps, sessions: { listByCards } });

    expect(listByCards).toHaveBeenCalledWith([1, 2]);
  });
});

describe("handleBoardRequest spec", () => {
  it("answers board.spec with the new revision and logs it", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.spec", { cardId: 1, body: "Spec text", author: "session-a" });

    expect(response.result).toMatchObject({ revision: 1, changed: true });
    expect(response.result.card).toMatchObject({ id: 1, revision: 1 });
    expect(store.revision(1)?.body).toBe("Spec text");
    expect(store.log(1).map((event) => event.type)).toEqual(["created", "spec_revised"]);
  });

  it("stores and returns spec text exactly, including an empty revision", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const body = "  Spec\n\n";

    expect(request("board.get", { cardId: 1 }).result.spec).toBeNull();
    request("board.spec", { cardId: 1, body, author: "human" });
    expect(store.revision(1)?.body).toBe(body);
    expect(request("board.get", { cardId: 1 }).result.spec).toBe(body);

    request("board.spec", { cardId: 1, body: "", author: "human" });
    expect(store.revision(1)?.body).toBe("");
    expect(request("board.get", { cardId: 1 }).result.spec).toBe("");
    expect(request("board.get", { cardId: 1, revision: 1 }).result.spec).toBe(body);
  });

  it("answers SPEC_TOO_LARGE for a body over 262144 UTF-8 bytes and stores nothing", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const body = "é".repeat(131073); // 262146 bytes

    const response = request("board.spec", { cardId: 1, body, author: "human" });

    expect(response.error).toEqual({
      code: "SPEC_TOO_LARGE",
      message: "Spec must be at most 262144 bytes",
    });
    expect(store.get(1).revision).toBe(0);
    expect(store.log(1).map((event) => event.type)).toEqual(["created"]);
  });

  it("answers board.get with the current text and with the revision asked for", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    request("board.spec", { cardId: 1, body: "First", author: "human" });
    request("board.spec", { cardId: 1, body: "Second", author: "human" });

    expect(request("board.get", { cardId: 1 }).result.spec).toBe("Second");
    expect(request("board.get", { cardId: 1, revision: 1 }).result.spec).toBe("First");
  });

  it("answers REVISION_NOT_FOUND for a revision the card does not have", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    request("board.spec", { cardId: 1, body: "First", author: "human" });

    const response = request("board.get", { cardId: 1, revision: 2 });

    expect(response.error.code).toBe("REVISION_NOT_FOUND");
  });

  it("answers the revision list and the log when board.get is asked for them", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    request("board.spec", { cardId: 1, body: "First", author: "session-a" });

    const response = request("board.get", { cardId: 1, revisions: true, log: true });

    expect(response.result.revisions).toEqual([
      {
        cardId: 1,
        revision: 1,
        author: "session-a",
        createdAt: expect.any(String),
      },
    ]);
    expect(response.result.revisions[0]).not.toHaveProperty("body");
    expect(response.result.log.map((event: any) => event.type)).toEqual(["created", "spec_revised"]);
  });

  it("creates revision 1 and logs it through board.add with an empty spec", () => {
    const response = request("board.add", {
      project: "/repo", title: "Login flow", spec: "", author: "human",
    });

    expect(response.result.card.revision).toBe(1);
    expect(store.revision(1)?.body).toBe("");
    expect(store.log(1).map(({ type, data }) => ({ type, data }))).toEqual([
      { type: "created", data: {} },
      { type: "spec_revised", data: { revision: 1 } },
    ]);
  });

  it("answers board.add with a spec as revision 1 in one card", () => {
    const response = request("board.add", {
      project: "/repo",
      title: "Login flow",
      spec: "Initial",
      author: "session-a",
    });

    expect(response.result.card.revision).toBe(1);
    expect(store.revision(1)?.body).toBe("Initial");
    expect(store.log(1).map((event) => event.type)).toEqual(["created", "spec_revised"]);
  });
});

describe("handleBoardRequest notes and archive", () => {
  it("answers board.note with the event it appended", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.note", {
      cardId: 1,
      text: "  Waiting on design  ",
      author: "session-a",
    });

    expect(response.result.event).toMatchObject({
      cardId: 1,
      type: "note",
      author: "session-a",
      data: { text: "Waiting on design" },
    });
    expect(store.log(1).map((event) => event.type)).toEqual(["created", "note"]);
  });

  it("answers INVALID_NOTE for an empty note and appends nothing", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.note", { cardId: 1, text: "   ", author: "human" });

    expect(response.error).toEqual({
      code: "INVALID_NOTE",
      message: "Note must be between 1 and 16384 bytes",
    });
    expect(store.log(1)).toHaveLength(1);
  });

  it("asks the sessions lookup for the card's sessions before archiving", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const listByCards = vi.fn(() => []);

    const response = request(
      "board.archive",
      { cardId: 1, archived: true, author: "human" },
      { ...deps, sessions: { listByCards } },
    );

    expect(listByCards).toHaveBeenCalledWith([1]);
    expect(response.result.card.archived).toBe(true);
    expect(store.log(1).map((event) => event.type)).toEqual(["created", "archived"]);
  });

  it("answers CARD_HAS_ACTIVE_SESSIONS when a linked session is active and changes nothing", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const linked = { ...deps, sessions: { listByCards: () => [makeSession("session-a", "working")] } };

    const response = request(
      "board.archive",
      { cardId: 1, archived: true, author: "human" },
      linked,
    );

    expect(response.error).toEqual({
      code: "CARD_HAS_ACTIVE_SESSIONS",
      message: 'Card "1" has active sessions',
      details: { cardId: 1 },
    });
    expect(store.get(1).archived).toBe(false);
    expect(store.log(1).map((event) => event.type)).toEqual(["created"]);
  });

  it("archives a card whose linked session is finished", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const finished = {
      ...deps,
      sessions: { listByCards: () => [makeSession("session-a", "completed")] },
    };

    const response = request(
      "board.archive",
      { cardId: 1, archived: true, author: "human" },
      finished,
    );

    expect(response.result.card.archived).toBe(true);
  });

  it("restores a card with archived false", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    request("board.archive", { cardId: 1, archived: true, author: "human" });

    const response = request("board.archive", { cardId: 1, archived: false, author: "human" });

    expect(response.result.card.archived).toBe(false);
    expect(store.log(1).map((event) => event.type)).toEqual([
      "created",
      "archived",
      "unarchived",
    ]);
  });

  it("answers board.list with archived true including archived cards, marked", () => {
    request("board.add", { project: "/repo", title: "Visible", author: "human" });
    request("board.add", { project: "/repo", title: "Hidden", author: "human" });
    request("board.archive", { cardId: 2, archived: true, author: "human" });

    expect(request("board.list", { project: "/repo" }).result.cards.map((card: any) => card.id))
      .toEqual([1]);

    const all = request("board.list", { project: "/repo", archived: true }).result.cards;
    expect(all.map((card: any) => [card.id, card.archived])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});

describe("handleBoardRequest required fields", () => {
  it("answers INVALID_REQUEST for board.add and board.list without a project and writes nothing", () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["board.add", { title: "No project", author: "human" }],
      ["board.add", { project: "", title: "Empty project", author: "human" }],
      ["board.add", { project: "   ", title: "Blank project", author: "human" }],
      ["board.list", {}],
      ["board.list", { project: "" }],
      ["board.list", { project: "   " }],
    ];

    for (const [method, params] of calls) {
      expect(request(method, params).error).toEqual({
        code: "INVALID_REQUEST",
        message: "project is required",
      });
    }

    expect(store.projects()).toEqual([]);
    expect(store.list("/repo", { archived: true })).toEqual([]);
  });

  it("answers INVALID_REQUEST for every board write without an author and changes nothing", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });
    const before = store.get(1);
    const logBefore = store.log(1);

    const calls: Array<[string, Record<string, unknown>]> = [
      ["board.add", { project: "/repo", title: "No author" }],
      ["board.add", { project: "/repo", title: "Empty author", author: "" }],
      ["board.add", { project: "/repo", title: "Blank author", author: "   " }],
      ["board.edit", { cardId: 1, title: "Renamed" }],
      ["board.edit", { cardId: 1, title: "Renamed", author: "" }],
      ["board.move", { cardId: 1, stage: "done" }],
      ["board.spec", { cardId: 1, body: "Spec" }],
      ["board.note", { cardId: 1, text: "Note" }],
      ["board.archive", { cardId: 1, archived: true }],
    ];

    for (const [method, params] of calls) {
      expect(request(method, params).error).toEqual({
        code: "INVALID_REQUEST",
        message: "author is required",
      });
    }

    expect(store.get(1)).toEqual(before);
    expect(store.log(1)).toEqual(logBefore);
    expect(store.list("/repo", { archived: true })).toEqual([before]);
  });
});

describe("handleBoardRequest refs", () => {
  it("stores and returns the ref given to board.add", () => {
    const response = request("board.add", {
      project: "/repo",
      title: "Login flow",
      ref: "  LINEAR-7  ",
      author: "human",
    });

    expect(response.result.card.ref).toBe("LINEAR-7");
    expect(store.get(1).ref).toBe("LINEAR-7");
    expect(request("board.list", { project: "/repo" }).result.cards[0].ref).toBe("LINEAR-7");
    expect(store.log(1).map((event) => event.type)).toEqual(["created"]);
  });

  it("stores and returns the ref given to board.edit and logs the change", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.edit", {
      cardId: 1,
      ref: "LINEAR-8",
      author: "session-a",
    });

    expect(response.result.card.ref).toBe("LINEAR-8");
    expect(store.get(1).ref).toBe("LINEAR-8");
    expect(store.log(1).map((event) => event.type)).toEqual(["created", "ref_changed"]);
    expect(store.log(1).at(-1)).toMatchObject({
      type: "ref_changed",
      author: "session-a",
      data: { from: null, to: "LINEAR-8" },
    });
  });
});

describe("handleBoardRequest errors", () => {
  it("maps a CodedeckError to the error envelope", () => {
    const response = request("board.get", { cardId: 99 });

    expect(response.error).toEqual({
      code: "CARD_NOT_FOUND",
      message: 'Card "99" not found',
      details: { cardId: 99 },
    });
  });

  it("maps an invalid stage to INVALID_STAGE and changes nothing", () => {
    request("board.add", { project: "/repo", title: "Login flow", author: "human" });

    const response = request("board.move", { cardId: 1, stage: "blocked", author: "human" });

    expect(response.error.code).toBe("INVALID_STAGE");
    expect(store.get(1).stage).toBe("backlog");
  });

  it("rethrows an error that is not a CodedeckError", () => {
    const failing = {
      ...deps,
      board: {
        ...store,
        add: () => {
          throw new Error("store exploded");
        },
      } as unknown as BoardStore,
    };

    expect(() =>
      request("board.add", { project: "/repo", title: "x", author: "human" }, failing),
    ).toThrow("store exploded");
  });

  it("answers an unknown board method with the daemon's unknown-method error", () => {
    const response = request("board.nonsense");

    expect(response.error).toEqual({
      code: "UNKNOWN_METHOD",
      message: "Unknown method board.nonsense",
    });
  });
});

it("distinguishes omitted edit values from clearing a ref", () => {
  request("board.add", { project: "/repo", title: "Original", ref: "R-1", author: "human" });
  const before = store.get(1);
  const log = store.log(1);
  expect(request("board.edit", { cardId: 1, author: "human" }).error).toMatchObject({
    code: "INVALID_EDIT", message: "Edit requires a title or ref value",
  });
  expect(store.get(1)).toEqual(before);
  expect(store.log(1)).toEqual(log);
  expect(request("board.edit", { cardId: 1, title: "New", author: "human" }).result.card.ref).toBe("R-1");
  expect(store.log(1).map(event => event.type)).toEqual(["created", "title_changed"]);
  expect(request("board.edit", { cardId: 1, ref: "", author: "human" }).result.card.ref).toBeNull();
  expect(store.log(1).at(-1)).toMatchObject({ type: "ref_changed", data: { from: "R-1", to: null } });
});

it("repeats archive even with a live linked session", () => {
  request("board.add", { project: "/repo", title: "Card", author: "human" });
  request("board.archive", { cardId: 1, archived: true, author: "human" });
  const linked = { ...deps, sessions: { listByCards: () => [makeSession("session-a", "working")] } };
  const before = request("board.get", { cardId: 1 }, linked).result.card;
  const log = store.log(1);
  expect(request("board.archive", { cardId: 1, archived: true, author: "human" }, linked).result.card).toEqual(before);
  expect(store.log(1)).toEqual(log);
});
