import type { DatabaseSync } from "node:sqlite";
import type { AgentId } from "../core/session.js";

export interface HarnessCooldown {
  harness: AgentId;
  /** Set when only this provider of the harness is limited; absent for the whole harness. */
  provider?: string;
  until: string;
  reason?: string;
  updatedAt: string;
}

interface CooldownRow {
  harness: string;
  provider: string;
  until: string;
  reason: string | null;
  updated_at: string;
}

function rowToCooldown(row: CooldownRow): HarnessCooldown {
  return {
    harness: row.harness as AgentId,
    ...(row.provider !== "" ? { provider: row.provider } : {}),
    until: row.until,
    ...(row.reason !== null ? { reason: row.reason } : {}),
    updatedAt: row.updated_at,
  };
}

/**
 * Which account a run spends. Opencode joins providers with separate accounts
 * and names the provider before the first slash of the model; every other
 * harness runs on one account, so its limit covers the whole harness.
 */
export function cooldownProvider(harness: AgentId, model: string | undefined): string | undefined {
  if (harness !== "opencode" || !model) return undefined;
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash) : undefined;
}

/** Whether a cooldown keeps a run on this harness and model from starting. */
export function cooldownCovers(
  cooldown: Pick<HarnessCooldown, "harness" | "provider">,
  harness: AgentId,
  model: string | undefined,
): boolean {
  if (cooldown.harness !== harness) return false;
  return cooldown.provider === undefined || cooldown.provider === cooldownProvider(harness, model);
}

/** The end (ms) of the latest cooldown still covering this harness and model, if any. */
export function cooldownEnd(
  cooldowns: readonly Pick<HarnessCooldown, "harness" | "provider" | "until">[],
  harness: AgentId,
  model: string | undefined,
  nowMs: number,
): number | undefined {
  const ends = cooldowns
    .filter((cooldown) => cooldownCovers(cooldown, harness, model))
    .map((cooldown) => Date.parse(cooldown.until))
    .filter((end) => end > nowMs);
  return ends.length > 0 ? Math.max(...ends) : undefined;
}

/** `opencode (opencode-go)` for a provider cooldown, `codex` for a harness one. */
export function cooldownLabel(cooldown: Pick<HarnessCooldown, "harness" | "provider">): string {
  return cooldown.provider === undefined ? cooldown.harness : `${cooldown.harness} (${cooldown.provider})`;
}

export class CooldownStore {
  constructor(private db: DatabaseSync) {}

  set(harness: AgentId, until: Date, reason?: string, provider?: string): void {
    const updatedAt = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO provider_cooldowns (harness, provider, until, reason, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(harness, provider) DO UPDATE SET
        until = CASE WHEN excluded.until > provider_cooldowns.until THEN excluded.until ELSE provider_cooldowns.until END,
        reason = CASE WHEN excluded.until >= provider_cooldowns.until THEN excluded.reason ELSE provider_cooldowns.reason END,
        updated_at = excluded.updated_at
    `).run(harness, provider ?? "", until.toISOString(), reason ?? null, updatedAt);
  }

  listActive(now: Date = new Date()): HarnessCooldown[] {
    const rows = this.db.prepare(`
      SELECT harness, provider, until, reason, updated_at
      FROM provider_cooldowns
      WHERE until > ?
      ORDER BY harness ASC, provider ASC
    `).all(now.toISOString()) as unknown as CooldownRow[];
    return rows.map(rowToCooldown);
  }

  /**
   * Drop the cooldowns a run on this harness and provider just disproved: its
   * own, and one recorded for the whole harness.
   */
  clear(harness: AgentId, provider?: string): void {
    this.db.prepare(`DELETE FROM provider_cooldowns WHERE harness = ? AND provider IN ('', ?)`)
      .run(harness, provider ?? "");
  }
}
