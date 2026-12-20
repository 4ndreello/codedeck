import type { DatabaseSync } from "node:sqlite";
import {
  checkRef,
  checkSpecSize,
  normalizeNote,
  normalizeTitle,
  parseStage,
  type CardStage,
} from "../core/board.js";
import { CodedeckError } from "../core/errors.js";

export interface Card {
  id: number;
  project: string;
  title: string;
  stage: CardStage;
  ref: string | null;
  revision: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CardEventType =
  | "created"
  | "title_changed"
  | "ref_changed"
  | "stage_changed"
  | "spec_revised"
  | "note"
  | "session_linked"
  | "archived"
  | "unarchived";

export interface CardEvent {
  seq: number;
  cardId: number;
  type: CardEventType;
  author: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface CardRevision {
  cardId: number;
  revision: number;
  body: string;
  author: string;
  createdAt: string;
}

interface CardRow {
  id: number;
  project: string;
  title: string;
  stage: string;
  ref: string | null;
  revision: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

interface CardEventRow {
  id: number;
  card_id: number;
  type: string;
  author: string;
  created_at: string;
  data: string;
}

interface CardRevisionRow {
  card_id: number;
  revision: number;
  body: string;
  author: string;
  created_at: string;
}

export class CardNotFoundError extends CodedeckError {
  constructor(cardId: number) {
    super(`Card "${cardId}" not found`, "CARD_NOT_FOUND", { cardId });
  }
}

export class InvalidEditError extends CodedeckError {
  constructor() {
    super("Edit requires a title or ref value", "INVALID_EDIT");
  }
}

export class RevisionNotFoundError extends CodedeckError {
  constructor(cardId: number, revision: number) {
    super(`Card "${cardId}" has no revision ${revision}`, "REVISION_NOT_FOUND", {
      cardId,
      revision,
    });
  }
}

export class CardArchivedError extends CodedeckError {
  constructor(cardId: number) {
    super(`Card "${cardId}" is archived`, "CARD_ARCHIVED", { cardId });
  }
}

export class CardHasActiveSessionsError extends CodedeckError {
  constructor(cardId: number) {
    super(`Card "${cardId}" has active sessions`, "CARD_HAS_ACTIVE_SESSIONS", { cardId });
  }
}

function rowToCard(row: CardRow): Card {
  return {
    id: Number(row.id),
    project: row.project,
    title: row.title,
    stage: row.stage as CardStage,
    ref: row.ref,
    revision: Number(row.revision),
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToEvent(row: CardEventRow): CardEvent {
  return {
    seq: Number(row.id),
    cardId: Number(row.card_id),
    type: row.type as CardEventType,
    author: row.author,
    createdAt: row.created_at,
    data: JSON.parse(row.data) as Record<string, unknown>,
  };
}

function rowToRevision(row: CardRevisionRow): CardRevision {
  return {
    cardId: Number(row.card_id),
    revision: Number(row.revision),
    body: row.body,
    author: row.author,
    createdAt: row.created_at,
  };
}

export class BoardStore {
  constructor(private db: DatabaseSync) {}

  add(input: { project: string; title: string; ref?: string | null; spec?: string; author: string }): Card {
    return this.withOperation(() => {
      const title = normalizeTitle(input.title);
      const ref = input.ref == null ? null : checkRef(input.ref);
      if (input.spec !== undefined) checkSpecSize(input.spec);
      const now = new Date().toISOString();
      const result = this.db.prepare(`
        INSERT INTO cards (project, title, stage, ref, revision, archived, created_at, updated_at)
        VALUES (?, ?, 'backlog', ?, ?, 0, ?, ?)
      `).run(input.project, title, ref, input.spec === undefined ? 0 : 1, now, now);
      const cardId = Number(result.lastInsertRowid);
      this.appendEvent(cardId, "created", input.author, now, {});
      if (input.spec !== undefined) {
        this.insertRevision(cardId, 1, input.spec, input.author, now);
        this.appendEvent(cardId, "spec_revised", input.author, now, { revision: 1 });
      }
      return this.read(cardId);
    });
  }

  get(cardId: number): Card {
    return this.read(cardId);
  }

  list(project: string, opts: { archived?: boolean } = {}): Card[] {
    const rows = opts.archived
      ? this.db.prepare(`SELECT * FROM cards WHERE project = ? ORDER BY id`).all(project)
      : this.db.prepare(`SELECT * FROM cards WHERE project = ? AND archived = 0 ORDER BY id`).all(project);
    return (rows as unknown as CardRow[]).map(rowToCard);
  }

  projects(): Array<{ project: string; cards: number; updatedAt: string }> {
    const rows = this.db.prepare(`
      SELECT project, COUNT(*) AS cards, MAX(updated_at) AS updated_at
      FROM cards
      GROUP BY project
      ORDER BY updated_at DESC, project ASC
    `).all() as Array<{ project: string; cards: number; updated_at: string }>;
    return rows.map((row) => ({
      project: row.project,
      cards: Number(row.cards),
      updatedAt: row.updated_at,
    }));
  }

  edit(
    cardId: number,
    patch: { title?: string; ref?: string | null },
    author: string,
  ): Card {
    if (patch.title === undefined && patch.ref === undefined) throw new InvalidEditError();
    return this.withOperation(() => {
      const card = this.read(cardId);
      if (card.archived) throw new CardArchivedError(cardId);
      const nextTitle = patch.title === undefined ? card.title : normalizeTitle(patch.title);
      const nextRef = patch.ref === undefined ? card.ref : checkRef(patch.ref ?? "");
      const changes: Array<{ type: CardEventType; data: Record<string, unknown> }> = [];
      if (nextTitle !== card.title) {
        changes.push({ type: "title_changed", data: { from: card.title, to: nextTitle } });
      }
      if (nextRef !== card.ref) {
        changes.push({ type: "ref_changed", data: { from: card.ref, to: nextRef } });
      }
      if (changes.length === 0) return card;

      const now = new Date().toISOString();
      this.db.prepare(`UPDATE cards SET title = ?, ref = ?, updated_at = ? WHERE id = ?`)
        .run(nextTitle, nextRef, now, cardId);
      for (const change of changes) {
        this.appendEvent(cardId, change.type, author, now, change.data);
      }
      return this.read(cardId);
    });
  }

  move(cardId: number, stage: string, author: string): Card {
    const nextStage = parseStage(stage);
    return this.withOperation(() => {
      const card = this.read(cardId);
      if (card.archived) throw new CardArchivedError(cardId);
      if (card.stage === nextStage) return card;

      const now = new Date().toISOString();
      this.db.prepare(`UPDATE cards SET stage = ?, updated_at = ? WHERE id = ?`)
        .run(nextStage, now, cardId);
      this.appendEvent(cardId, "stage_changed", author, now, { from: card.stage, to: nextStage });
      return this.read(cardId);
    });
  }

  writeSpec(
    cardId: number,
    body: string,
    author: string,
  ): { card: Card; revision: number; changed: boolean } {
    checkSpecSize(body);
    return this.withOperation(() => {
      const card = this.read(cardId);
      if (card.archived) throw new CardArchivedError(cardId);
      const current = card.revision === 0 ? null : this.readRevision(cardId, card.revision);
      if (current && current.body === body) {
        return { card, revision: card.revision, changed: false };
      }

      const revision = card.revision + 1;
      const now = new Date().toISOString();
      this.insertRevision(cardId, revision, body, author, now);
      this.db.prepare(`UPDATE cards SET revision = ?, updated_at = ? WHERE id = ?`)
        .run(revision, now, cardId);
      this.appendEvent(cardId, "spec_revised", author, now, { revision });
      return { card: this.read(cardId), revision, changed: true };
    });
  }

  revision(cardId: number, n?: number): CardRevision | null {
    const card = this.read(cardId);
    const revision = n ?? card.revision;
    if (revision === 0) {
      if (n !== undefined) throw new RevisionNotFoundError(cardId, n);
      return null;
    }
    const row = this.readRevision(cardId, revision);
    if (!row) {
      if (n === undefined) return null;
      throw new RevisionNotFoundError(cardId, n);
    }
    return row;
  }

  revisions(cardId: number): Array<Omit<CardRevision, "body">> {
    this.read(cardId);
    const rows = this.db.prepare(
      `SELECT * FROM card_revisions WHERE card_id = ? ORDER BY revision`,
    ).all(cardId) as unknown as CardRevisionRow[];
    return rows.map((row) => {
      const { body: _body, ...rest } = rowToRevision(row);
      return rest;
    });
  }

  note(cardId: number, text: string, author: string): CardEvent {
    const note = normalizeNote(text);
    return this.withOperation(() => {
      const card = this.read(cardId);
      if (card.archived) throw new CardArchivedError(cardId);
      const now = new Date().toISOString();
      this.db.prepare(`UPDATE cards SET updated_at = ? WHERE id = ?`).run(now, cardId);
      return this.appendEvent(cardId, "note", author, now, { text: note });
    });
  }

  setArchived(
    cardId: number,
    archived: boolean,
    author: string,
    hasActiveSessions: boolean,
  ): Card {
    return this.withOperation(() => {
      const card = this.read(cardId);
      if (card.archived === archived) return card;
      if (archived && hasActiveSessions) throw new CardHasActiveSessionsError(cardId);

      const now = new Date().toISOString();
      this.db.prepare(`UPDATE cards SET archived = ?, updated_at = ? WHERE id = ?`)
        .run(archived ? 1 : 0, now, cardId);
      this.appendEvent(cardId, archived ? "archived" : "unarchived", author, now, {});
      return this.read(cardId);
    });
  }

  // One transaction: the column on the session row, the session_linked event
  // and the backlog to doing move, all authored by `system` because the
  // daemon writes them, not a person. No archived check on purpose: the link
  // is part of the record, and archive is already refused while a session is
  // active, so the only window left is a session that does not exist yet.
  linkSession(cardId: number, sessionId: string): Card {
    return this.withOperation(() => {
      const card = this.read(cardId);
      const now = new Date().toISOString();
      this.db.prepare(`UPDATE sessions SET card_id = ? WHERE id = ?`).run(cardId, sessionId);
      this.db.prepare(`UPDATE cards SET updated_at = ? WHERE id = ?`).run(now, cardId);
      this.appendEvent(cardId, "session_linked", "system", now, { sessionId });
      if (card.stage === "backlog") {
        this.db.prepare(`UPDATE cards SET stage = 'doing' WHERE id = ?`).run(cardId);
        this.appendEvent(cardId, "stage_changed", "system", now, { from: "backlog", to: "doing" });
      }
      return this.read(cardId);
    });
  }

  log(cardId: number): CardEvent[] {
    this.read(cardId);
    const rows = this.db.prepare(
      `SELECT * FROM card_events WHERE card_id = ? ORDER BY id`,
    ).all(cardId) as unknown as CardEventRow[];
    return rows.map(rowToEvent);
  }

  private read(cardId: number): Card {
    const row = this.db.prepare(`SELECT * FROM cards WHERE id = ?`).get(cardId) as
      | CardRow
      | undefined;
    if (!row) throw new CardNotFoundError(cardId);
    return rowToCard(row);
  }

  private readRevision(cardId: number, revision: number): CardRevision | null {
    const row = this.db.prepare(
      `SELECT * FROM card_revisions WHERE card_id = ? AND revision = ?`,
    ).get(cardId, revision) as CardRevisionRow | undefined;
    return row ? rowToRevision(row) : null;
  }

  private insertRevision(
    cardId: number,
    revision: number,
    body: string,
    author: string,
    createdAt: string,
  ): void {
    this.db.prepare(`
      INSERT INTO card_revisions (card_id, revision, body, author, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(cardId, revision, body, author, createdAt);
  }

  private appendEvent(
    cardId: number,
    type: CardEventType,
    author: string,
    createdAt: string,
    data: Record<string, unknown>,
  ): CardEvent {
    const result = this.db.prepare(`
      INSERT INTO card_events (card_id, type, author, created_at, data)
      VALUES (?, ?, ?, ?, ?)
    `).run(cardId, type, author, createdAt, JSON.stringify(data));
    const row = this.db.prepare(`SELECT * FROM card_events WHERE id = ?`).get(
      Number(result.lastInsertRowid),
    ) as unknown as CardEventRow;
    return rowToEvent(row);
  }

  private withOperation<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }
}
