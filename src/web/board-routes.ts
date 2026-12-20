import type { ServerResponse } from "node:http";
import { IpcClient } from "../daemon/ipc.js";
import type {
  BoardCardView,
  GetCardResult,
  ListCardsResult,
  ListProjectsResult,
} from "../daemon/protocol.js";
import { renderBoardPage } from "./board-page.js";
import type { WebPageLink } from "./brand.js";
import type { WebRoute } from "./server.js";

export interface BoardRoutesOptions {
  /** Sends one `board.*` request to the daemon; injected so tests drive it without a socket. */
  request?: (method: string, params: unknown) => Promise<unknown>;
  pages?: WebPageLink[];
}

export interface BoardSnapshot {
  projects: ListProjectsResult["projects"];
  project: string | null;
  cards: BoardCardView[];
}

export interface BoardCardSnapshot {
  card: BoardCardView;
  spec: string | null;
  revisions: GetCardResult["revisions"];
  log: GetCardResult["log"];
}

function ipcRequest(method: string, params: unknown): Promise<unknown> {
  return new IpcClient().request(method, params);
}

function searchParams(request: { url?: string }): URLSearchParams {
  return new URL(request.url ?? "/", "http://127.0.0.1").searchParams;
}

/** The `project` parameter, else the one whose card changed most recently. */
export function selectProject(
  projects: ListProjectsResult["projects"],
  requested: string | null,
): string | null {
  if (requested) return requested;
  return projects[0]?.project ?? null;
}

export async function loadBoardSnapshot(
  request: (method: string, params: unknown) => Promise<unknown>,
  project: string | null,
): Promise<BoardSnapshot> {
  const { projects } = (await request("board.projects", {})) as ListProjectsResult;
  const selected = selectProject(projects, project);
  if (selected === null) return { projects, project: null, cards: [] };
  const { cards } = (await request("board.list", { project: selected })) as ListCardsResult;
  return { projects, project: selected, cards };
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "CARD_NOT_FOUND" || code === "REVISION_NOT_FOUND";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createBoardRoutes(options: BoardRoutesOptions = {}): WebRoute[] {
  const request = options.request ?? ipcRequest;
  return [
    {
      path: "/board",
      kind: "page",
      label: "Board",
      handler: (_incoming, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(renderBoardPage({ pages: options.pages }));
      },
    },
    {
      path: "/api/board",
      kind: "api",
      handler: async (incoming, response) => {
        if (incoming.method !== "GET") {
          writeJson(response, 405, { error: "method not allowed" });
          return;
        }
        try {
          const project = searchParams(incoming).get("project");
          writeJson(response, 200, await loadBoardSnapshot(request, project));
        } catch (error) {
          writeJson(response, 500, { error: messageOf(error) });
        }
      },
    },
    {
      path: "/api/board/card",
      kind: "api",
      handler: async (incoming, response) => {
        if (incoming.method !== "GET") {
          writeJson(response, 405, { error: "method not allowed" });
          return;
        }
        try {
          const params = searchParams(incoming);
          const cardId = Number(params.get("id"));
          const rawRevision = params.get("revision");
          const revision = rawRevision === null ? undefined : Number(rawRevision);
          const result = (await request("board.get", {
            cardId,
            ...(revision === undefined ? {} : { revision }),
            revisions: true,
            log: true,
          })) as GetCardResult;
          writeJson(response, 200, {
            card: result.card,
            spec: result.spec ?? null,
            revisions: result.revisions ?? [],
            log: result.log ?? [],
          });
        } catch (error) {
          if (isNotFound(error)) {
            writeJson(response, 404, { error: messageOf(error) });
            return;
          }
          writeJson(response, 500, { error: messageOf(error) });
        }
      },
    },
  ];
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}