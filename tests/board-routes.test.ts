import { BoardStore } from "../src/store/board.js";
import { handleBoardRequest } from "../src/daemon/board-handlers.js";
import { Database } from "../src/store/database.js";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardCardView } from "../src/daemon/protocol.js";
import { startWebServer, type WebServerHandle } from "../src/web/server.js";
import { createBoardRoutes } from "../src/web/board-routes.js";
import { sessionFetch } from "./helpers/web-session.js";

const T = "2026-12-19T12:00:00.000Z";

const card: BoardCardView = {
  id: 7,
  project: "/repo",
  title: "Login flow",
  stage: "backlog",
  ref: null,
  revision: 1,
  archived: false,
  createdAt: T,
  updatedAt: T,
  column: "backlog",
  attention: false,
  sessions: [
    { id: "session-a", role: "general", agent: "claude", status: "working", createdAt: T },
  ],
};

const projects = [
  { project: "/repo", cards: 1, updatedAt: "2026-12-19T12:00:00.000Z" },
  { project: "/other", cards: 2, updatedAt: "2026-12-18T09:00:00.000Z" },
];

const handles: WebServerHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

type Handler = (method: string, params: unknown) => Promise<unknown>;

async function start(handler: Handler) {
  const request = vi.fn(handler);
  const handle = await startWebServer({
    routes: createBoardRoutes({ request }),
    port: 0,
    initialPath: "/",
    open: false,
    log: vi.fn(),
    signalTarget: new EventEmitter(),
    exit: vi.fn(),
  });
  handles.push(handle);
  return { handle, request };
}

describe("GET /api/board", () => {
  it("returns the projects and the most recently changed project's cards", async () => {
    const { handle, request } = await start(async (method) => {
      if (method === "board.projects") return { projects };
      if (method === "board.list") return { cards: [card] };
      throw new Error(`unexpected ${method}`);
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ projects, project: "/repo", cards: [card] });
    expect(request).toHaveBeenCalledWith("board.projects", {});
    expect(request).toHaveBeenCalledWith("board.list", { project: "/repo" });
  });

  it("selects the project given by the project parameter", async () => {
    const { handle, request } = await start(async (method, params) => {
      if (method === "board.projects") return { projects };
      expect(params).toEqual({ project: "/other" });
      return { cards: [] };
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board?project=%2Fother`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ projects, project: "/other", cards: [] });
  });

  it("answers 500 when a board call fails", async () => {
    const { handle } = await start(async () => {
      throw new Error("no daemon");
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "no daemon" });
  });
});

describe("GET /api/board/card", () => {
  const revisions = [{ cardId: 7, revision: 1, author: "human", createdAt: T }];
  const log = [{ seq: 1, cardId: 7, type: "created", author: "human", createdAt: T, data: {} }];

  it("returns the card, its current spec, its revisions and its log", async () => {
    const { handle, request } = await start(async () => ({
      card,
      spec: "Current spec",
      revisions,
      log,
    }));

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=7`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ card, spec: "Current spec", revisions, log });
    expect(request).toHaveBeenCalledWith("board.get", {
      cardId: 7,
      revisions: true,
      log: true,
    });
  });

  it.each(["  Current spec\n\n", "", null])("returns spec %j unchanged", async (spec) => {
    const current = { ...card, revision: spec === null ? 0 : 1 };
    const currentRevisions = spec === null ? [] : revisions;
    const { handle } = await start(async () => ({
      card: current, spec, revisions: currentRevisions, log,
    }));

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=7`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      card: current, spec, revisions: currentRevisions, log,
    });
  });

  it("returns the text of the revision asked for", async () => {
    const { handle, request } = await start(async () => ({
      card,
      spec: "First spec",
      revisions,
      log,
    }));

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=7&revision=1`);

    expect(response.status).toBe(200);
    expect((await response.json()).spec).toBe("First spec");
    expect(request).toHaveBeenCalledWith("board.get", {
      cardId: 7,
      revision: 1,
      revisions: true,
      log: true,
    });
  });

  it("answers 404 for an unknown card", async () => {
    const { handle } = await start(async () => {
      throw Object.assign(new Error('Card "99" not found'), { code: "CARD_NOT_FOUND" });
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=99`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Card "99" not found' });
  });

  it("answers 404 for an unknown revision", async () => {
    const { handle } = await start(async () => {
      throw Object.assign(new Error('Card "7" has no revision 3'), { code: "REVISION_NOT_FOUND" });
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=7&revision=3`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Card "7" has no revision 3' });
  });

  it("answers 500 when the board call fails", async () => {
    const { handle } = await start(async () => {
      throw new Error("no daemon");
    });

    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=7`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "no daemon" });
  });
});
it("preserves stored specs and answers 404 for revision zero through the real board handler", async () => {
  const db = new Database(":memory:");
  try {
    const board = new BoardStore(db.getHandle());
    const card = board.add({ project: "/repo", title: "Card", spec: "Spec", author: "human" });
    const emptyCard = board.add({ project: "/repo", title: "No revision", author: "human" });
    const { handle } = await start((method, params) => new Promise((resolve, reject) => {
      handleBoardRequest(method, params as Record<string, unknown>, {
        board, sessions: { listByCards: () => [] }, liveStatus: session => session.status,
      }, response => {
        if (response.error) reject(Object.assign(new Error(response.error.message), response.error));
        else resolve(response.result);
      });
    }));
    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/board/card?id=${card.id}&revision=0`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: `Card "${card.id}" has no revision 0` });
    const fetch = sessionFetch(handle);
    for (const body of ["  Spec\n\n", ""]) {
      board.writeSpec(card.id, body, "human");
      expect(board.revision(card.id)?.body).toBe(body);
      const current = await fetch(`${handle.baseUrl}/api/board/card?id=${card.id}`);
      expect(current.status).toBe(200);
      expect((await current.json()).spec).toBe(body);
    }
    const withoutRevision = await fetch(`${handle.baseUrl}/api/board/card?id=${emptyCard.id}`);
    expect(withoutRevision.status).toBe(200);
    expect((await withoutRevision.json()).spec).toBeNull();
  } finally {
    db.close();
  }
});
