import { cardColumn } from "../core/board.js";
import { CodedeckError } from "../core/errors.js";
import { isActiveStatus, type LiveSessionStatus, type Session, type SessionStatus } from "../core/session.js";
import type { BoardStore, Card, CardEvent } from "../store/board.js";
import type { BoardCardView, IpcResponse } from "./protocol.js";

export type BoardSession = Session & { cardId?: number };

export interface BoardHandlerDeps {
  board: BoardStore;
  // Sessions linked to the requested cards. A lookup, not the store, so the
  // handler never reaches across the board's boundary and tests can inject.
  sessions: { listByCards(cardIds: number[]): BoardSession[] };
  // Served status for a stored session (a corpse is `dead`).
  liveStatus: (session: Session) => LiveSessionStatus;
}

type Params = Record<string, unknown>;

class InvalidBoardRequestError extends CodedeckError {
  constructor(field: string) {
    super(`${field} is required`, "INVALID_REQUEST");
  }
}

// The CLI always resolves both before sending, but the socket is a public
// boundary: a missing or empty field must be refused here instead of becoming
// the literal "undefined" or a card under the empty project.
function requiredString(params: Params, field: string): string {
  const value = params[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidBoardRequestError(field);
  }
  return value;
}

function decorate(card: Card, sessions: BoardSession[], deps: BoardHandlerDeps): BoardCardView {
  const views = sessions.map((session) => ({
    id: session.id,
    role: session.role ?? null,
    agent: session.agent as string,
    status: deps.liveStatus(session) as string,
    createdAt: session.createdAt.toISOString(),
  }));
  const { column, attention } = cardColumn(
    card.stage,
    views.map((session) => session.status as LiveSessionStatus),
  );
  return { ...card, column, attention, sessions: views };
}

function decorateOne(card: Card, deps: BoardHandlerDeps): BoardCardView {
  return decorate(card, deps.sessions.listByCards([card.id]), deps);
}

function decorateMany(cards: Card[], deps: BoardHandlerDeps): BoardCardView[] {
  if (cards.length === 0) return [];
  const byCard = new Map<number, BoardSession[]>();
  for (const session of deps.sessions.listByCards(cards.map((card) => card.id))) {
    if (session.cardId === undefined) continue;
    const list = byCard.get(session.cardId) ?? [];
    list.push(session);
    byCard.set(session.cardId, list);
  }
  return cards.map((card) => decorate(card, byCard.get(card.id) ?? [], deps));
}

export function handleBoardRequest(
  method: string,
  params: Params,
  deps: BoardHandlerDeps,
  send: (response: Omit<IpcResponse, "id">) => void,
): void {
  try {
    switch (method) {
      case "board.add": {
        const card = deps.board.add({
          project: requiredString(params, "project"),
          title: typeof params.title === "string" ? params.title : "",
          ref: typeof params.ref === "string" ? params.ref : undefined,
          spec: typeof params.spec === "string" ? params.spec : undefined,
          author: requiredString(params, "author"),
        });
        send({ result: { card: decorateOne(card, deps) } });
        return;
      }

      case "board.list": {
        const cards = deps.board.list(
          requiredString(params, "project"),
          { archived: params.archived === true },
        );
        send({ result: { cards: decorateMany(cards, deps) } });
        return;
      }

      case "board.projects": {
        send({ result: { projects: deps.board.projects() } });
        return;
      }

      case "board.get": {
        const card = deps.board.get(Number(params.cardId));
        const spec = deps.board.revision(
          card.id,
          params.revision === undefined ? undefined : Number(params.revision),
        );
        const result: {
          card: ReturnType<typeof decorateOne>;
          spec: string | null;
          revisions?: ReturnType<BoardStore["revisions"]>;
          log?: CardEvent[];
        } = { card: decorateOne(card, deps), spec: spec?.body ?? null };
        if (params.revisions === true) result.revisions = deps.board.revisions(card.id);
        if (params.log === true) result.log = deps.board.log(card.id);
        send({ result });
        return;
      }

      case "board.edit": {
        const card = deps.board.edit(
          Number(params.cardId),
          {
            title: typeof params.title === "string" ? params.title : undefined,
            ref: typeof params.ref === "string" ? params.ref : undefined,
          },
          requiredString(params, "author"),
        );
        send({ result: { card: decorateOne(card, deps) } });
        return;
      }

      case "board.move": {
        const card = deps.board.move(
          Number(params.cardId),
          String(params.stage),
          requiredString(params, "author"),
        );
        send({ result: { card: decorateOne(card, deps) } });
        return;
      }

      case "board.spec": {
        const written = deps.board.writeSpec(
          Number(params.cardId),
          typeof params.body === "string" ? params.body : "",
          requiredString(params, "author"),
        );
        send({
          result: {
            card: decorateOne(written.card, deps),
            revision: written.revision,
            changed: written.changed,
          },
        });
        return;
      }

      case "board.note": {
        const event = deps.board.note(
          Number(params.cardId),
          typeof params.text === "string" ? params.text : "",
          requiredString(params, "author"),
        );
        send({ result: { event } });
        return;
      }

      case "board.archive": {
        const cardId = Number(params.cardId);
        const author = requiredString(params, "author");
        const hasActiveSessions = deps.sessions
          .listByCards([cardId])
          .some((session) => isActiveStatus(deps.liveStatus(session) as SessionStatus));
        const card = deps.board.setArchived(
          cardId,
          params.archived === true,
          author,
          hasActiveSessions,
        );
        send({ result: { card: decorateOne(card, deps) } });
        return;
      }

      case "board.log": {
        const log: CardEvent[] = deps.board.log(Number(params.cardId));
        send({ result: { log } });
        return;
      }

      default:
        send({ error: { code: "UNKNOWN_METHOD", message: `Unknown method ${method}` } });
    }
  } catch (error) {
    if (error instanceof CodedeckError) {
      send({ error: { code: error.code, message: error.message, details: error.details } });
      return;
    }
    throw error;
  }
}
