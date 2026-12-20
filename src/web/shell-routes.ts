import type { ServerResponse } from "node:http";
import { IpcClient } from "../daemon/ipc.js";
import type { NowSnapshot } from "./now-routes.js";
import type { WebRoute } from "./server.js";

/** claude, codex, opencode, omp, antigravity, grok. */
export const SUPPORTED_HARNESSES = 6;
/** Detection spawns every harness binary, so the sidebar reuses one answer for a minute. */
export const DETECTION_TTL_MS = 60_000;

export interface ShellStatus {
  needsYou: number;
  runningRuns: number;
  /** Null until the first detection of this console has answered. */
  harnesses: { detected: number; total: number } | null;
}

export interface ShellRoutesOptions {
  loadNow: () => Promise<NowSnapshot>;
  /** How many harnesses are installed on this machine. */
  detectHarnesses?: () => Promise<number>;
  now?: () => number;
}

async function ipcDetectHarnesses(): Promise<number> {
  const result = await new IpcClient().request<{ agents?: Record<string, { installed?: boolean }> }>("doctor", {});
  return Object.values(result.agents ?? {}).filter((agent) => agent?.installed === true).length;
}

export function createShellRoutes(options: ShellRoutesOptions): WebRoute[] {
  const detectHarnesses = options.detectHarnesses ?? ipcDetectHarnesses;
  const clock = options.now ?? Date.now;
  let detection: { at: number; detected: number } | undefined;

  let detecting: Promise<void> | undefined;

  // Detection takes seconds and keeps the daemon busy meanwhile, so the
  // answer never waits for it: it carries the last count, a stale one
  // included, and a fresh detection starts only once the answer is out.
  function refreshDetection(): void {
    const at = clock();
    if (detecting || (detection && at - detection.at < DETECTION_TTL_MS)) return;
    detecting = detectHarnesses()
      .then((count) => { detection = { at: clock(), detected: count }; })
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
        const snapshot = await options.loadNow();
        const count = detection ? detection.detected : null;
        writeJson(response, 200, {
          needsYou: snapshot.needsYou.length + snapshot.more,
          runningRuns: snapshot.running.length,
          harnesses: count === null ? null : { detected: count, total: SUPPORTED_HARNESSES },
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
