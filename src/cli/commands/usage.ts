import fs from "node:fs";
import type { Command } from "commander";
import { IpcClient } from "../../daemon/ipc.js";
import type { RunUsageSummary } from "../../core/run-usage.js";
import { buildUsageQueryParams } from "../../core/usage-query.js";
import type { UsageQueryParams, UsageQueryResult } from "../../daemon/protocol.js";
import { getPaths } from "../../config/paths.js";
import { SESSION_ID_PATTERN } from "../../open/session-id.js";
import { renderSnapshot } from "../usage/snapshot.js";
import type { DashboardFetcher } from "../usage/dashboard.js";
import type { backfillUsage } from "./usage-backfill.js";
import type { launchWebPage } from "../web-launch.js";
import type { RemoteProjectResolver } from "../../git/remote-project.js";

export interface UsageCommandOptions {
  json?: boolean;
  plain?: boolean;
  today?: boolean;
  days?: string;
  since?: string;
  until?: string;
  all?: boolean;
  repo?: string;
  current?: boolean;
  model?: string;
  agent?: string;
  run?: string;
  by?: "day" | "repo" | "model" | "agent" | "run" | "origin";
  tui?: boolean;
  watch?: boolean;
  interval?: string;
  observe?: string;
  transcript?: string;
  backfill?: boolean;
  web?: boolean;
  port?: string;
  open?: boolean;
}

export interface UsageCommandDependencies {
  fetchUsageQuery?: typeof fetchUsageQuery;
  backfillUsage?: typeof backfillUsage;
  launch?: typeof launchWebPage;
}

function parseUsageObservation(value: string | undefined): { nativeId: string; costUsd: number } | undefined {
  if (value === undefined) return undefined;
  const separator = value.lastIndexOf("=");
  if (separator <= 0 || separator === value.length - 1) return undefined;

  const nativeId = value.slice(0, separator);
  const costUsd = Number(value.slice(separator + 1));
  if (!SESSION_ID_PATTERN.test(nativeId) || !Number.isFinite(costUsd) || costUsd < 0) return undefined;
  return { nativeId, costUsd };
}

function parseTranscriptObservation(value: string | undefined): { nativeId: string; path: string } | undefined {
  if (value === undefined) return undefined;
  const separator = value.indexOf("=");
  if (separator <= 0 || separator === value.length - 1) return undefined;

  const nativeId = value.slice(0, separator);
  const path = value.slice(separator + 1);
  if (!SESSION_ID_PATTERN.test(nativeId)) return undefined;
  return { nativeId, path };
}

export function formatUsageSummary(summary: RunUsageSummary): string {
  const cost = `$${summary.costUsd.toFixed(2)}${summary.costComplete ? "" : "?"}`;
  return `Run ${summary.runId}: ${summary.sessionCount} sessions, ${summary.inputTokens} input / ${summary.outputTokens} output / ${summary.cachedTokens} cached tokens, cost ${cost}`;
}

function renderUsageSnapshot(
  result: UsageQueryResult,
  options: { plain: boolean; by: UsageCommandOptions["by"] },
): string {
  const { plain, by } = options;
  if (by !== "origin") return renderSnapshot(result, { plain, by });
  const rows = result.byOrigin.map((bucket) => {
    const cost = `$${bucket.costUsd.toFixed(2)}${bucket.costComplete ? "" : "?"}`;
    return `${bucket.key}: ${bucket.sessionCount} sessions, ${bucket.inputTokens} input / ${bucket.outputTokens} output / ${bucket.cachedTokens} cached tokens, cost ${cost}`;
  });
  return ["Usage by origin", ...rows].join("\n");
}

// One per process, created on the first SQLite fallback, so the ticks of
// `usage --watch` reuse its cached remotes instead of spawning git each time.
let fallbackResolver: RemoteProjectResolver | undefined;

export async function fetchUsageQuery(params: UsageQueryParams): Promise<UsageQueryResult> {
  const client = new IpcClient();
  try {
    return await client.request<UsageQueryResult>("usage.query", params);
  } catch {
    // If daemon is not running or IPC fails, fallback to direct SQLite read-only mode!
    const paths = getPaths();
    const { SessionStore, resolveUsageDateRange } = await import("../../store/sessions.js");
    if (!fs.existsSync(paths.db)) {
      const { since, until } = resolveUsageDateRange(params);
      return {
        range: { period: params.period, since, until },
        totals: {
          sessionCount: 0,
          activeSessionCount: 0,
          completedSessionCount: 0,
          failedSessionCount: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          costComplete: true,
          sessionsWithoutCost: 0,
        },
        byDay: [],
        byRepository: [],
        byModel: [],
        byAgent: [],
        byRun: [],
        byOrigin: [],
      };
    }

    const { Database } = await import("../../store/database.js");
    const { loadConfig, resolveProjectAliases } = await import("../../config/config.js");
    const { queryUsageByProject } = await import("../../store/usage-projects.js");
    if (!fallbackResolver) {
      const { RemoteProjectResolver } = await import("../../git/remote-project.js");
      fallbackResolver = new RemoteProjectResolver();
    }
    const projectAliases = resolveProjectAliases(loadConfig());
    const db = new Database(paths.db, { readOnly: true });
    try {
      const store = new SessionStore(db.getHandle());
      return await queryUsageByProject(store, params, { projectAliases, resolver: fallbackResolver });
    } finally {
      db.close();
    }
  }
}

/**
 * The repository filter for `--current`: the project the cwd's sessions are
 * grouped under, its git remote's `owner/repo` (or the alias that files it),
 * so a run from any worktree also counts the main checkout and every other
 * worktree. A cwd without a remote keeps filtering by its path.
 */
export async function resolveCurrentRepository(cwd: string): Promise<string> {
  const { readRemoteProject } = await import("../../git/remote-project.js");
  const remote = await readRemoteProject(cwd);
  if (!remote) return cwd;
  const [{ loadConfig, resolveProjectAliases }, { normalizeProjectName }] = await Promise.all([
    import("../../config/config.js"),
    import("../../store/sessions.js"),
  ]);
  return normalizeProjectName(
    { repository: cwd, cwd },
    resolveProjectAliases(loadConfig()),
    new Map([[cwd, remote]]),
  );
}

export function registerUsageCommand(program: Command, dependencies: UsageCommandDependencies = {}): void {
  const queryUsage = dependencies.fetchUsageQuery ?? fetchUsageQuery;
  // The statusline runs this command every two seconds, so what only some
  // branches need (backfill, the web console, the TUI, SQLite) loads there.
  const runBackfill = dependencies.backfillUsage ?? (async () => (await import("./usage-backfill.js")).backfillUsage());

  program
    .command("usage")
    .description("Show token usage, costs, and analytics across sessions or for a run")
    .argument("[run-id]", "run id to inspect (legacy single-run mode)")
    .option("--run <id>", "run id to inspect")
    .option("-t, --today", "filter usage from start of today")
    .option("-d, --days <days>", "filter usage for the last N days (e.g. 3, 7, 30)")
    .option("--since <date>", "start date (YYYY-MM-DD or ISO)")
    .option("--until <date>", "end date (YYYY-MM-DD or ISO)")
    .option("--all", "include all historical usage")
    .option("-r, --repo <repo>", "filter by project (owner/repo), repository or working directory")
    .option("-c, --current", "filter by the current directory's project (its git remote)")
    .option("-m, --model <model>", "filter by model name")
    .option("-a, --agent <agent>", "filter by agent harness (e.g. codex, claude)")
    .option("--by <dimension>", "group by dimension: day, repo, model, agent, run, origin")
    .option("--observe <nativeId=cost>", "report live orchestrator cost")
    .option("--transcript <nativeId=path>", "report live orchestrator transcript tokens")
    .option("--backfill", "import historical orchestrator usage")
    .option("--web", "open aggregate usage in the browser")
    .option("--port <n>", "port for a new console (default: web.port from config, else 7777)")
    .option("--no-open", "print the usage URL without opening a browser")
    .option("-i, --tui", "open interactive full-screen TUI dashboard")
    .option("-w, --watch", "watch usage in real time with live updates")
    .option("--interval <seconds>", "refresh interval for --watch (default: 2) or --web (default: 30)")
    .option("--plain", "output plain text table without ANSI colors")
    .option("--json", "output usage data as JSON")
    .action(async (runId: string | undefined, opts: UsageCommandOptions) => {
      if (opts.backfill) {
        try {
          const summary = await runBackfill();
          if (opts.json) console.log(JSON.stringify(summary));
          else console.log(`Usage backfill: imported ${summary.imported}, skipped ${summary.skipped}`);
        } catch (error) {
          console.error(`Failed to backfill usage: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 3;
        }
        return;
      }

      if (opts.web && opts.tui) {
        console.error("Options --web and --tui cannot be used together.");
        process.exitCode = 2;
        return;
      }

      const targetRunId = opts.run ?? runId;

      // 1. Single-Run Branch (100% Backwards Compatible with statusline.sh)
      if (targetRunId) {
        const client = new IpcClient();
        try {
          await client.ensureDaemonStarted();
        } catch (error) {
          console.error(`Failed to start daemon: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 3;
          return;
        }

        let summary: RunUsageSummary;
        try {
          const observe = parseUsageObservation(opts.observe);
          const transcript = parseTranscriptObservation(opts.transcript);
          summary = await client.request<RunUsageSummary>("usage.get", {
            runId: targetRunId,
            ...(observe ? { observe } : {}),
            ...(transcript ? { transcript } : {}),
          });
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 3;
          return;
        }

        if (opts.json) console.log(JSON.stringify(summary));
        else console.log(formatUsageSummary(summary));
        return;
      }

      // 2. Aggregate Analytics Branch
      const cwd = process.cwd();
      const queryParams = buildUsageQueryParams(opts, cwd, new Date());
      if (opts.current) queryParams.repository = await resolveCurrentRepository(cwd);

      if (opts.web) {
        const [{ parseOptionalWebPort }, { launchWebPage }] = await Promise.all([
          import("../../web/server.js"),
          import("../web-launch.js"),
        ]);
        let port: number | undefined;
        try {
          port = parseOptionalWebPort(opts.port);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
          return;
        }

        // The shared server has its own cwd, so the page gets filters already resolved here.
        const query = Object.fromEntries(Object.entries({
          period: queryParams.period,
          repo: queryParams.repository,
          model: queryParams.model,
          agent: queryParams.agent,
          since: queryParams.since,
          until: queryParams.until,
          by: opts.by,
          interval: opts.interval,
        }).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
        const code = await (dependencies.launch ?? launchWebPage)({
          path: "/usage",
          query,
          title: "CodeDeck usage",
          port,
          open: opts.open !== false,
        });
        if (code !== 0) process.exitCode = code;
        return;
      }

      // Interactive TUI Mode
      if (opts.tui) {
        if (!process.stdout.isTTY || !process.stdin.isTTY) {
          console.error("Interactive TUI requires a TTY terminal.");
          process.exitCode = 1;
          return;
        }
        const fetcher: DashboardFetcher = {
          fetch: async (p) => queryUsage({ ...queryParams, period: p }),
        };
        const { runDashboard } = await import("../usage/dashboard.js");
        await runDashboard(fetcher, { input: process.stdin, output: process.stdout });
        return;
      }

      // Live Watch Mode
      if (opts.watch) {
        const intervalSec = Math.max(1, Number(opts.interval) || 2);
        const printLive = async () => {
          const res = await queryUsage(queryParams);
          const snap = renderUsageSnapshot(res, { plain: false, by: opts.by });
          process.stdout.write(`\x1b[H\x1b[2J${snap}\n\n  \x1b[2mUpdating every ${intervalSec}s... (Ctrl+C to quit)\x1b[0m\n`);
        };
        await printLive();
        const timer = setInterval(() => { void printLive(); }, intervalSec * 1000);
        process.on("SIGINT", () => {
          clearInterval(timer);
          process.exit(0);
        });
        return;
      }

      // Standard Fetch
      let result: UsageQueryResult;
      try {
        result = await queryUsage(queryParams);
      } catch (error) {
        console.error(`Failed to fetch usage: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 3;
        return;
      }

      // Output formats
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        const isPlain = opts.plain ?? !process.stdout.isTTY;
        console.log(renderUsageSnapshot(result, { plain: isPlain, by: opts.by }));
      }
    });
}
