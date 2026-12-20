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
      sessions: { listByCards: () => [makeSession("session-a", "working")] },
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

  it("asks the lookup for exactly the listed cards", () => {
    request("board.add", { project: "/repo", title: "One", author: "human" });
    request("board.add", { project: "/repo", title: "Two", author: "human" });
    const listByCards = vi.fn(() => []);
    request("board.list", { project: "/repo" }, { ...deps, sessions: { listByCards } });

    expect(listByCards).toHaveBeenCalledWith([1, 2]);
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
