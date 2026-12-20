import type { DatabaseSync } from "node:sqlite";
import { withSchemaVersion, type AgentEvent, type SessionFallbackEvent } from "../core/events.js";
import type { AgentId } from "../core/session.js";

export interface EventRow {
  id: number;
  session_id: string;
  sequence: number;
  type: string;
  timestamp: string;
  normalized_payload: string;
  raw_payload: string | null;
  source_key: string | null;
}

export class EventStore {
  constructor(private db: DatabaseSync) {}

  append(sessionId: string, event: AgentEvent, raw?: unknown): number {
    if (event.sourceKey) {
      const existing = this.db.prepare(
        `SELECT sequence FROM events WHERE session_id = ? AND source_key = ? LIMIT 1`,
      ).get(sessionId, event.sourceKey) as { sequence: number } | undefined;
      if (existing) return 0;
    }
    // Get next sequence
    const row = this.db.prepare(`SELECT COALESCE(MAX(sequence), 0) as maxSeq FROM events WHERE session_id = ?`).get(sessionId) as { maxSeq: number };
    const nextSeq = (row?.maxSeq ?? 0) + 1;
    const normalized = JSON.stringify(withSchemaVersion(event));
    const rawStr = raw !== undefined ? JSON.stringify(raw) : event.raw !== undefined ? JSON.stringify(event.raw) : null;

    const stmt = this.db.prepare(`
      INSERT INTO events (session_id, sequence, type, timestamp, normalized_payload, raw_payload, source_key)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(sessionId, nextSeq, event.type, event.timestamp, normalized, rawStr, event.sourceKey ?? null);
    // Update session last_event and updatedAt?
    // Let daemon do it
    return nextSeq;
  }

  list(sessionId: string, limit = 200, offset = 0): AgentEvent[] {
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE session_id = ? ORDER BY sequence ASC LIMIT ? OFFSET ?`,
    ).all(sessionId, limit, offset) as unknown as EventRow[];
    return rows.map((r) => parseStoredEvent(r.normalized_payload));
  }

  // The last `limit` events of every type, in sequence order. Unlike
  // listRecent it keeps text deltas and usage ticks, so it suits a log view
  // that must end at the newest event (and its terminal frame).
  listTail(sessionId: string, limit: number): AgentEvent[] {
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE session_id = ? ORDER BY sequence DESC LIMIT ?`,
    ).all(sessionId, limit) as unknown as EventRow[];
    return rows.reverse().map((r) => JSON.parse(r.normalized_payload) as AgentEvent);
  }

  listAll(sessionId: string): AgentEvent[] {
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE session_id = ? ORDER BY sequence ASC`,
    ).all(sessionId) as unknown as EventRow[];
    return rows.map((r) => parseStoredEvent(r.normalized_payload));
  }

  listByType(sessionId: string, type: AgentEvent["type"]): AgentEvent[] {
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE session_id = ? AND type = ? ORDER BY sequence ASC`,
    ).all(sessionId, type) as unknown as EventRow[];
    return rows.map((r) => parseStoredEvent(r.normalized_payload));
  }

  listFirstFallbackBySession(
    sessionIds: readonly string[],
  ): Map<string, { from: { harness: AgentId; model: string } }> {
    const result = new Map<string, { from: { harness: AgentId; model: string } }>();
    if (sessionIds.length === 0) return result;
    const placeholders = sessionIds.map(() => "?").join(", ");
    const rows = this.db.prepare(
      `SELECT session_id, normalized_payload FROM (
         SELECT session_id, normalized_payload,
                ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY sequence ASC) AS rn
         FROM events
         WHERE type = 'session.fallback' AND session_id IN (${placeholders})
       ) WHERE rn = 1`,
    ).all(...sessionIds) as unknown as Array<{ session_id: string; normalized_payload: string }>;
    for (const row of rows) {
      const event = parseStoredEvent(row.normalized_payload) as SessionFallbackEvent;
      result.set(row.session_id, { from: event.from });
    }
    return result;
  }

  // The last `limit` events in sequence order. Streaming noise (text deltas,
  // usage ticks) is skipped so a short window still reaches the latest tool
  // call or message.
  listRecent(sessionId: string, limit: number): AgentEvent[] {
    const rows = this.db.prepare(
      `SELECT * FROM events WHERE session_id = ? AND type NOT IN ('text.delta', 'usage.updated')
       ORDER BY sequence DESC LIMIT ?`,
    ).all(sessionId, limit) as unknown as EventRow[];
    return rows.reverse().map((r) => parseStoredEvent(r.normalized_payload));
  }

  listRaw(sessionId: string): EventRow[] {
    return this.db.prepare(`SELECT * FROM events WHERE session_id = ? ORDER BY sequence ASC`).all(sessionId) as unknown as EventRow[];
  }

  count(sessionId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) as c FROM events WHERE session_id = ?`).get(sessionId) as { c: number };
    return row.c;
  }

  last(sessionId: string): AgentEvent | null {
    const row = this.db.prepare(`SELECT * FROM events WHERE session_id = ? ORDER BY sequence DESC LIMIT 1`).get(sessionId) as EventRow | undefined;
    if (!row) return null;
    return parseStoredEvent(row.normalized_payload);
  }
}

// Rows written before event schema versioning carry no schemaVersion; they are
// v1 events, so they read back stamped like the ones written since.
function parseStoredEvent(payload: string): AgentEvent {
  return withSchemaVersion(JSON.parse(payload) as AgentEvent);
}
