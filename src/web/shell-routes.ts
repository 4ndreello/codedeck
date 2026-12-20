import type { ServerResponse } from "node:http";
import { readHarnessQuotas, type HarnessQuota } from "../core/quota.js";
import { IpcClient } from "../daemon/ipc.js";
import { Database } from "../store/database.js";
import { CooldownStore, type HarnessCooldown } from "../store/cooldowns.js";
import type { NowSnapshot } from "./now-routes.js";
import type { WebRoute } from "./server.js";

/** claude, codex, opencode, omp, antigravity, grok. */
export const SUPPORTED_HARNESSES = 6;
/**
 * Detection spawns every harness binary, so the sidebar reuses one answer for
 * ten minutes: a harness is rarely installed or removed while a console is open.
 */
export const DETECTION_TTL_MS = 600_000;
/**
 * The sidebar counts tolerate a few seconds: on the Now and Runs pages the
 * page's own 2 s poll keeps a snapshot this young, so the sidebar reads nothing.
 */
export const SHELL_NOW_MAX_AGE_MS = 5_000;

export interface ShellStatus {
  needsYou: number;
  runningRuns: number;
  /** Null until the first detection of this console has answered. */
  harnesses: { detected: number; total: number } | null;
  /** Quota windows and cooldowns of detected harnesses. */
  quota: HarnessQuota[];
}

export interface HarnessDetection {
  detected: number;
  harnesses?: readonly string[];
}

export interface ShellRoutesOptions {
  /** The shared Now loader; `maxAgeMs` lets it answer with a snapshot that young. */
  loadNow: (maxAgeMs?: number) => Promise<NowSnapshot>;
  /** How many harnesses (or which ones) are installed on this machine. */
  detectHarnesses?: () => Promise<number | readonly string[] | HarnessDetection>;
  /** Quota snapshots plus active cooldowns; read-only and best effort. */
  loadQuota?: () => Promise<HarnessQuota[]> | HarnessQuota[];
  now?: () => number;
}

async function ipcDetectHarnesses(): Promise<HarnessDetection> {
  const result = await new IpcClient().request<{ agents?: Record<string, { installed?: boolean }> }>("doctor", {});
  const harnesses = Object.entries(result.agents ?? {})
    .filter(([, agent]) => agent?.installed === true)
    .map(([id]) => id);
  return { detected: harnesses.length, harnesses };
}

function normalizeDetection(result: number | readonly string[] | HarnessDetection): {
  detected: number;
  harnesses: readonly string[] | null;
} {
  if (typeof result === "number") return { detected: result, harnesses: null };
  if (Array.isArray(result)) return { detected: result.length, harnesses: result };
  const detection = result as HarnessDetection;
  const harnesses = Array.isArray(detection.harnesses) ? detection.harnesses : null;
  return {
    detected: typeof detection.detected === "number" ? detection.detected : (harnesses?.length ?? 0),
    harnesses,
  };
}

function readActiveCooldowns(nowMs: number): HarnessCooldown[] {
  try {
    const database = new Database(undefined, { readOnly: true });
    try {
      return new CooldownStore(database.getHandle()).listActive(new Date(nowMs));
    } finally {
      database.close();
    }
  } catch {
    return [];
  }
}

function defaultLoadQuota(nowMs: number): HarnessQuota[] {
  return readHarnessQuotas({ cooldowns: readActiveCooldowns(nowMs), now: nowMs });
}

export function createShellRoutes(options: ShellRoutesOptions): WebRoute[] {
  const detectHarnesses = options.detectHarnesses ?? ipcDetectHarnesses;
  const clock = options.now ?? Date.now;
  const loadQuota = options.loadQuota ?? (() => defaultLoadQuota(clock()));
  let detection: { at: number; detected: number; harnesses: readonly string[] | null } | undefined;

  let detecting: Promise<void> | undefined;

  // Detection takes seconds and keeps the daemon busy meanwhile, so the
  // answer never waits for it: it carries the last count, a stale one
  // included, and a fresh detection starts only once the answer is out.
  function refreshDetection(): void {
    const at = clock();
    if (detecting || (detection && at - detection.at < DETECTION_TTL_MS)) return;
    detecting = Promise.resolve(detectHarnesses())
      .then((result) => { detection = { at: clock(), ...normalizeDetection(result) }; })
      .catch(() => {})
      .finally(() => { detecting = undefined; });
  }

  return [{
    path: "/api/shell",
    kind: "api",
    handler: async (request, response) => {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "method not allowed" });
        return;
      }
      try {
        const snapshot = await options.loadNow(SHELL_NOW_MAX_AGE_MS);
        const count = detection ? detection.detected : null;
        const detected = detection?.harnesses ?? null;
        let quota: HarnessQuota[] = [];
        if (detected && detected.length > 0) {
          try {
            const allowed = new Set(detected);
            const loaded = await loadQuota();
            quota = loaded.filter((entry) =>
              allowed.has(entry.harness)
              && Boolean(entry.windows?.fiveHour || entry.windows?.weekly || entry.cooldown));
          } catch {
            quota = [];
          }
        }
        writeJson(response, 200, {
          needsYou: snapshot.needsYou.length + snapshot.more,
          runningRuns: snapshot.running.length,
          harnesses: count === null ? null : { detected: count, total: SUPPORTED_HARNESSES },
          quota,
        } satisfies ShellStatus);
        refreshDetection();
      } catch (error) {
        writeJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    },
  }];
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}
