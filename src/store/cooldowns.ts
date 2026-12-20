import type { DatabaseSync } from "node:sqlite";
import type { AgentId } from "../core/session.js";

export interface HarnessCooldown {
  harness: AgentId;
  until: string;
  reason?: string;
  updatedAt: string;
}

interface HarnessCooldownRow {
  harness: string;
  until: string;
  reason: string | null;
  updated_at: string;
}

function rowToCooldown(row: HarnessCooldownRow): HarnessCooldown {
  return {
    harness: row.harness as AgentId,
    until: row.until,
    ...(row.reason !== null ? { reason: row.reason } : {}),
    updatedAt: row.updated_at,
  };
}

export class CooldownStore {
  constructor(private db: DatabaseSync) {}

  set(harness: AgentId, until: Date, reason?: string): void {
    const updatedAt = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO harness_cooldowns (harness, until, reason, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(harness) DO UPDATE SET
        until = CASE WHEN excluded.until > harness_cooldowns.until THEN excluded.until ELSE harness_cooldowns.until END,
        reason = CASE WHEN excluded.until >= harness_cooldowns.until THEN excluded.reason ELSE harness_cooldowns.reason END,
        updated_at = excluded.updated_at
    `).run(harness, until.toISOString(), reason ?? null, updatedAt);
  }

  listActive(now: Date = new Date()): HarnessCooldown[] {
    const rows = this.db.prepare(`
      SELECT harness, until, reason, updated_at
      FROM harness_cooldowns
      WHERE until > ?
      ORDER BY harness ASC
    `).all(now.toISOString()) as unknown as HarnessCooldownRow[];
    return rows.map(rowToCooldown);
  }

  clear(harness: AgentId): void {
    this.db.prepare(`DELETE FROM harness_cooldowns WHERE harness = ?`).run(harness);
  }
}
