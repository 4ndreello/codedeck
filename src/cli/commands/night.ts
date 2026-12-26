import type { Command } from "commander";
import path from "node:path";
import { formatRetryAt, isWaitingOnLimit, shortSessionId } from "../../core/session.js";
import { IpcClient } from "../../daemon/ipc.js";
import type { NightView } from "../../daemon/protocol.js";
import { resolveProject } from "../../git/project.js";
import { getCliInvocation } from "../cli-name.js";
import { createErrorReporter } from "../command-errors.js";

const DEFAULT_UNTIL = "07:00";
const reportError = createErrorReporter("Night", "NIGHT_ERROR");

interface NightOptions {
  until?: string;
  cwd?: string;
  json?: boolean;
}

/** The next time the local clock shows `HH:MM`, or undefined when it never does. */
export function parseUntil(value: string, now: Date): Date | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [hours, minutes] = [Number(match[1]), Number(match[2])];
  if (hours > 23 || minutes > 59) return undefined;
  const until = new Date(now);
  until.setHours(hours, minutes, 0, 0);
  if (until.getTime() <= now.getTime()) until.setDate(until.getDate() + 1);
  return until;
}

function statusLine({ night }: NightView): string {
  if (night.endedAt) return `over since ${formatRetryAt(night.endedAt)} (${night.outcome})`;
  if (Date.parse(night.until) <= Date.now()) return "closing";
  return `going until ${formatRetryAt(night.until)}`;
}

export function formatNight(view: NightView): string {
  const { night, session, workers, cards, notes } = view;
  const counts = new Map<string, number>();
  for (const { status } of workers) counts.set(status, (counts.get(status) ?? 0) + 1);
  const orchestrator = session
    ? `${shortSessionId(session.id)} ${session.agent}${session.model ? ` / ${session.model}` : ""}, `
      + (isWaitingOnLimit(session) ? `waiting for quota until ${formatRetryAt(session.retryAt)}` : session.status)
    : "gone";
  return [
    `Night ${statusLine(view)}`,
    ...(night.goal ? [`Goal: ${night.goal}`] : []),
    `Orchestrator: ${orchestrator}`,
    `Turns: ${night.turns}`,
    `Workers: ${workers.length}${counts.size > 0 ? ` (${[...counts].map(([status, count]) => `${count} ${status}`).join(", ")})` : ""}`,
    ...(cards.length > 0 ? ["", "Cards:", ...cards.map((card) => `  #${card.id} ${card.stage.padEnd(7)} ${card.title}${card.ref ? ` (${card.ref})` : ""}`)] : []),
    ...(notes.length > 0 ? ["", `Report (card #${night.cardId}):`, ...notes.map((note) => `  ${formatRetryAt(note.at)}  ${note.text.replace(/\n/g, "\n         ")}`)] : []),
  ].join("\n");
}

async function request(method: "night.start" | "night.get" | "night.stop", options: NightOptions, extra: Record<string, unknown> = {}): Promise<NightView> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const project = await resolveProject(cwd);
  const client = new IpcClient();
  await client.ensureDaemonStarted();
  return client.request<NightView>(method, { project, ...(method === "night.start" ? { cwd } : {}), ...extra });
}

export function registerNightCommand(program: Command): void {
  const cli = getCliInvocation();
  const night = program
    .command("night")
    .description("Keep an orchestrator finding and delegating work until a given time")
    .argument("[goal]", "what to work on first (default: the project's board)")
    .option("--until <HH:MM>", "local time to stop at", DEFAULT_UNTIL)
    .option("--cwd <cwd>", "project directory (default: current directory)")
    .option("--json", "output JSON")
    .addHelpText("after", `
The daemon wakes the orchestrator whenever it stops. It takes the goal, then the
board, then looks for work in the repository, and delegates it to workers. What
is finished and reviewed arrives as a draft pull request; the rest stays on the
board. It may push its own branches and install what the lockfile pins. A guard
refuses it merges, releases, publishing, and pushes to any other branch.

Examples:
  $ ${cli} night
  $ ${cli} night "finish the export feature" --until 06:30
  $ ${cli} night status
  $ ${cli} night stop
`)
    .action(async (goal: string | undefined, options: NightOptions) => {
      const refuse = (message: string) =>
        reportError(Object.assign(new Error(message), { code: "INVALID_REQUEST" }), options.json === true);
      // A mistyped subcommand would otherwise be a night with that for a goal.
      if (goal !== undefined && !/\S\s+\S/.test(goal)) {
        refuse(`"${goal}" is not a command, and too short for a goal: describe it in a sentence`);
        return;
      }
      const until = parseUntil(options.until ?? DEFAULT_UNTIL, new Date());
      if (!until) {
        refuse(`Invalid --until "${options.until}": expected HH:MM`);
        return;
      }
      try {
        const view = await request("night.start", options, { until: until.toISOString(), goal });
        if (options.json) {
          console.log(JSON.stringify(view));
          return;
        }
        const id = shortSessionId(view.night.sessionId);
        console.log(`Night started: ${view.session?.agent} orchestrator ${id} goes until ${formatRetryAt(view.night.until)}.`);
        console.log(`The report is on card #${view.night.cardId}: ${cli} night status`);
        for (const warning of view.warnings ?? []) console.log(`Warning: ${warning}`);
        console.log("Keep the machine on: a suspended one does no work, and goes on when it wakes up.");
        if (process.platform === "linux") console.log(`To have the daemon come back if it dies: ${cli} service install`);
      } catch (error) {
        const unbound = (error as { code?: unknown }).code === "ROLE_NOT_BOUND";
        reportError(error, options.json === true);
        if (unbound && !options.json) console.error(`Choose one with ${cli} setup.`);
      }
    });

  // The parent takes the same options, and commander gives it the value when
  // it comes before the subcommand.
  const merged = (options: NightOptions): NightOptions => ({ ...night.opts<NightOptions>(), ...options });

  night
    .command("status")
    .description("Show the last night of the project and its report")
    .option("--cwd <cwd>", "project directory (default: current directory)")
    .option("--json", "output JSON")
    .action(async (own: NightOptions) => {
      const options = merged(own);
      try {
        const view = await request("night.get", options);
        console.log(options.json ? JSON.stringify(view) : formatNight(view));
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  night
    .command("stop")
    .description("End the night now, with its closing turn")
    .option("--cwd <cwd>", "project directory (default: current directory)")
    .option("--json", "output JSON")
    .action(async (own: NightOptions) => {
      const options = merged(own);
      try {
        const view = await request("night.stop", options);
        if (options.json) {
          console.log(JSON.stringify(view));
          return;
        }
        console.log("The night is closing: the orchestrator writes its report, and everything still running is cut in 30 minutes at most.");
        console.log(`To cut it right now: ${cli} stop ${shortSessionId(view.night.sessionId)}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });
}
