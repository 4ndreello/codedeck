import type { DatabaseSync } from "node:sqlite";

export type NightOutcome = "deadline" | "stopped";

/** One `codedeck night`: an orchestrator the daemon keeps waking until `until`. */
export interface Night {
  /** The orchestrator's session. */
  sessionId: string;
  project: string;
  cardId: number;
  goal?: string;
  until: string;
  startedAt: string;
  /** When the last turn the daemon opened began. */
  turnAt: string;
  turns: number;
  /** Turns in a row that led to nothing: they failed, or no worker of theirs got anywhere. */
  idleTurns: number;
  /** When the closing turn was opened. */
  closingAt?: string;
  endedAt?: string;
  outcome?: NightOutcome;
}

interface NightRow {
  session_id: string;
  project: string;
  card_id: number;
  goal: string | null;
  until: string;
  started_at: string;
  turn_at: string;
  turns: number;
  idle_turns: number;
  closing_at: string | null;
  ended_at: string | null;
  outcome: string | null;
}

function rowToNight(row: NightRow): Night {
  return {
    sessionId: row.session_id,
    project: row.project,
    cardId: Number(row.card_id),
    ...(row.goal !== null ? { goal: row.goal } : {}),
    until: row.until,
    startedAt: row.started_at,
    turnAt: row.turn_at,
    turns: Number(row.turns),
    idleTurns: Number(row.idle_turns),
    ...(row.closing_at !== null ? { closingAt: row.closing_at } : {}),
    ...(row.ended_at !== null ? { endedAt: row.ended_at } : {}),
    ...(row.outcome !== null ? { outcome: row.outcome as NightOutcome } : {}),
  };
}

export class NightStore {
  constructor(private db: DatabaseSync) {}

  create(night: Pick<Night, "sessionId" | "project" | "cardId" | "goal" | "until">, now: Date): Night {
    const at = now.toISOString();
    this.db.prepare(`
      INSERT INTO nights (session_id, project, card_id, goal, until, started_at, turn_at, turns)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `).run(night.sessionId, night.project, night.cardId, night.goal ?? null, night.until, at, at);
    return this.get(night.sessionId)!;
  }

  get(sessionId: string): Night | undefined {
    const row = this.db.prepare(`SELECT * FROM nights WHERE session_id = ?`).get(sessionId);
    return row ? rowToNight(row as unknown as NightRow) : undefined;
  }

  isRunning(sessionId: string): boolean {
    const night = this.get(sessionId);
    return night !== undefined && night.endedAt === undefined;
  }

  listRunning(): Night[] {
    const rows = this.db.prepare(`SELECT * FROM nights WHERE ended_at IS NULL ORDER BY started_at`).all();
    return (rows as unknown as NightRow[]).map(rowToNight);
  }

  latest(project: string): Night | undefined {
    const row = this.db.prepare(
      `SELECT * FROM nights WHERE project = ? ORDER BY ended_at IS NULL DESC, started_at DESC LIMIT 1`,
    ).get(project);
    return row ? rowToNight(row as unknown as NightRow) : undefined;
  }

  recordTurn(sessionId: string, turn: { at: Date; idleTurns: number; closing: boolean }): void {
    const at = turn.at.toISOString();
    this.db.prepare(`
      UPDATE nights SET turn_at = ?, turns = turns + 1, idle_turns = ?,
        closing_at = CASE WHEN ? THEN ? ELSE closing_at END
      WHERE session_id = ?
    `).run(at, turn.idleTurns, turn.closing ? 1 : 0, at, sessionId);
  }

  setUntil(sessionId: string, until: Date): void {
    this.db.prepare(`UPDATE nights SET until = ? WHERE session_id = ?`).run(until.toISOString(), sessionId);
  }

  finish(sessionId: string, outcome: NightOutcome, now: Date): void {
    this.db.prepare(`UPDATE nights SET ended_at = ?, outcome = ? WHERE session_id = ?`)
      .run(now.toISOString(), outcome, sessionId);
  }

  /** Cards of the project that changed since `since`, the oldest change first. */
  touchedCards(project: string, since: string): number[] {
    const rows = this.db.prepare(`
      SELECT cards.id AS id, MIN(card_events.id) AS first FROM card_events
      INNER JOIN cards ON cards.id = card_events.card_id
      WHERE cards.project = ? AND card_events.created_at >= ?
      GROUP BY cards.id ORDER BY first
    `).all(project, since) as Array<{ id: number }>;
    return rows.map((row) => Number(row.id));
  }
}
