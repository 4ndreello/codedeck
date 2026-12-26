import fs from "node:fs";
import path from "node:path";
import { isActiveStatus, isWaitingOnLimit, shortSessionId, type LiveSessionStatus, type Session } from "../core/session.js";
import type { Night, NightOutcome } from "../store/nights.js";

const MINUTE_MS = 60_000;
/** How long after `until` the closing turn and the last workers may still run. */
export const NIGHT_GRACE_MS = 30 * MINUTE_MS;
/** With workers running and nothing new, look in on them this often. */
export const NIGHT_CHECK_MS = 30 * MINUTE_MS;
const BACKOFF_BASE_MS = MINUTE_MS;
const BACKOFF_MAX_MS = 30 * MINUTE_MS;

export interface NightWorker {
  id: string;
  role?: string;
  cardId?: number;
  status: LiveSessionStatus;
  endedAtMs: number;
}

export function isRunning(worker: Pick<NightWorker, "status">): boolean {
  return worker.status !== "dead" && isActiveStatus(worker.status);
}

function endedSince(worker: NightWorker, since: string): boolean {
  return !isRunning(worker) && worker.endedAtMs >= Date.parse(since);
}

export interface NightSnapshot {
  nowMs: number;
  night: Night;
  session: Pick<Session, "status" | "retryAt" | "updatedAt" | "completedAt" | "nativeSessionId">;
  /** What the orchestrator itself dispatched. */
  workers: readonly NightWorker[];
}

export type NightAction =
  | { action: "wait" }
  /** `restart` leaves a conversation that keeps failing and starts over from the contract. */
  | { action: "wake"; idleTurns: number; restart: boolean }
  | { action: "close" }
  | { action: "finish"; outcome: NightOutcome };

/** The first turn that led to nothing gets another right away, the next ones 1, 2, 4... up to 30 minutes later. */
function backoff(idleTurns: number): number {
  return idleTurns < 2 ? 0 : Math.min(BACKOFF_BASE_MS * 2 ** (idleTurns - 2), BACKOFF_MAX_MS);
}

/** The next step of a night. Reads nothing and changes nothing. */
export function planNight({ nowMs, night, session, workers }: NightSnapshot): NightAction {
  const untilMs = Date.parse(night.until);
  const running = workers.some(isRunning);
  // Past the time it may be the end itself that stopped it, in a step that is taken again.
  if (session.status === "stopped") return { action: "finish", outcome: nowMs >= untilMs ? "deadline" : "stopped" };
  if (nowMs >= untilMs + NIGHT_GRACE_MS) return { action: "finish", outcome: "deadline" };
  const busy = isActiveStatus(session.status);
  if (nowMs >= untilMs) {
    // No quota for a closing turn. The wait ends with the night.
    const waiting = isWaitingOnLimit(session);
    if (busy && !waiting) return { action: "wait" };
    // Without a conversation to go back to, a turn would start the night over.
    if (!waiting && !night.closingAt && session.nativeSessionId) return { action: "close" };
    return running ? { action: "wait" } : { action: "finish", outcome: "deadline" };
  }
  if (busy) return { action: "wait" };
  // Cut by a restart of the daemon, not over: it goes on where it was.
  if (session.status === "interrupted") return { action: "wake", idleTurns: night.idleTurns, restart: false };

  const failed = session.status === "failed";
  // What ended before the last turn began was told when that turn was opened.
  const ended = workers.filter((worker) => endedSince(worker, night.turnAt));
  const useful = !failed && (ended.length > 0 ? ended.some((worker) => worker.status === "completed") : running);
  const idleTurns = useful ? 0 : night.idleTurns + 1;
  const nothingNew = !failed && running && ended.length === 0;
  const turnEndedMs = (session.completedAt ?? session.updatedAt).getTime();
  if (nowMs < turnEndedMs + (nothingNew ? NIGHT_CHECK_MS : backoff(idleTurns))) return { action: "wait" };
  return { action: "wake", idleTurns, restart: failed && idleTurns > 2 };
}

function clock(at: Date): string {
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

function describe(worker: NightWorker): string {
  const about = [worker.role, worker.cardId !== undefined ? `card ${worker.cardId}` : undefined].filter(Boolean).join(", ");
  return `${shortSessionId(worker.id)} ${worker.status}${about ? ` (${about})` : ""}`;
}

function list(label: string, workers: readonly NightWorker[]): string {
  return `${label}: ${workers.length > 0 ? workers.map(describe).join("; ") : "none"}.`;
}

/** What opens every turn but the first and the last. */
export function nightWakeMessage(night: Night, workers: readonly NightWorker[], now: Date): string {
  return [
    `[CodeDeck night] It is ${clock(now)} and the night goes until ${clock(new Date(night.until))}.`,
    list("Workers running", workers.filter(isRunning)),
    list("Finished since your last turn began", workers.filter((worker) => endedSince(worker, night.turnAt))),
    "Go on with the night contract: settle what finished, pick what is next, dispatch it in the background and end your turn.",
  ].join("\n");
}

export function nightCloseMessage(night: Night, workers: readonly NightWorker[]): string {
  const cut = new Date(Date.parse(night.until) + NIGHT_GRACE_MS);
  return [
    "[CodeDeck night] Time is up. Start nothing new: this is your last turn.",
    list("Workers still running", workers.filter(isRunning)),
    `One about to finish may finish, but everything still running at ${clock(cut)} is cut. Stop the others with \`codedeck stop <id>\` and note on their cards where they stopped.`,
    `Then add one last note to card ${night.cardId} with three parts: done (with the pull request links), waiting for the human, and not finished.`,
  ].join("\n");
}

/** The task of the orchestrator: the contract and tonight's facts. */
export function nightPrompt(
  pluginDir: string,
  tonight: { project: string; until: string; cardId: number; goal?: string; warnings?: readonly string[] },
): string {
  const until = new Date(tonight.until);
  return [
    fs.readFileSync(path.join(pluginDir, "night.md"), "utf8").trim(),
    [
      "# Tonight",
      "",
      `- Project: ${tonight.project}`,
      `- Goes until: ${clock(until)} (${tonight.until})`,
      `- Night card: ${tonight.cardId}`,
      `- Goal: ${tonight.goal ?? "none given; start from the board"}`,
      ...(tonight.warnings ?? []).map((warning) => `- Checked at the start: ${warning}`),
    ].join("\n"),
  ].join("\n\n");
}

/** The daemon's own line in the report, for a night the orchestrator could not close. */
export function nightSummary(
  night: Night,
  outcome: NightOutcome,
  workers: readonly NightWorker[],
  failure: string | undefined,
  now: Date,
): string {
  const counts = new Map<string, number>();
  for (const { status } of workers) counts.set(status, (counts.get(status) ?? 0) + 1);
  const results = [...counts].map(([status, count]) => `${count} ${status}`).join(", ");
  return [
    `Night over at ${clock(now)}: ${outcome === "deadline" ? "the time was up" : "it was stopped"}.`,
    `${night.turns} turn(s), ${workers.length} worker(s)${results ? ` (${results})` : ""}.`,
    ...(failure ? [`The last turn of the orchestrator failed: ${failure}`] : []),
  ].join(" ");
}

export interface NightRunnerDeps {
  running(): Night[];
  session(sessionId: string): Session | null;
  /** Direct workers, or with `all` every session under the orchestrator. */
  workers(sessionId: string, all?: boolean): NightWorker[];
  /** Opens a turn. False when the session cannot take one right now. */
  wake(sessionId: string, message: string, restart: boolean): Promise<boolean>;
  recordTurn(sessionId: string, turn: { at: Date; idleTurns: number; closing: boolean }): Promise<void>;
  /** Stops a session, or only what is left of its process when it is already over. */
  stop(sessionId: string): Promise<void>;
  /** Writes the end of the night and its note in the report. */
  finish(night: Night, outcome: NightOutcome, summary: string): Promise<void>;
  log(line: string): void;
}

const TICK_MS = 5000;
const STOP_PASSES = 3;

/**
 * Looks at every night in progress every few seconds. It keeps nothing: the
 * store has the whole night, so a daemon that restarts just goes on.
 */
export class NightRunner {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private stepping = new Set<string>();

  constructor(private readonly deps: NightRunnerDeps, private readonly tickMs = TICK_MS) {}

  /** Call when a night starts, and once at boot. */
  arm(): void {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.disarm();
  }

  private disarm(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    let nights: Night[];
    try {
      nights = this.deps.running();
    } catch (error) {
      this.deps.log(`night check failed: ${String(error)}`);
      return;
    }
    if (nights.length === 0) this.disarm();
    for (const night of nights) void this.step(night);
  }

  /** One look at one night. A step that fails is taken again at the next look. */
  async step(night: Night): Promise<void> {
    if (this.stopped || this.stepping.has(night.sessionId)) return;
    this.stepping.add(night.sessionId);
    try {
      await this.act(night);
    } catch (error) {
      this.deps.log(`night ${night.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.stepping.delete(night.sessionId);
    }
  }

  private async act(night: Night): Promise<void> {
    const { sessionId } = night;
    const session = this.deps.session(sessionId);
    if (!session) {
      await this.deps.finish(night, "stopped", "Night over: its session is gone.");
      return;
    }
    const now = new Date();
    const workers = this.deps.workers(sessionId);
    const plan = planNight({ nowMs: now.getTime(), night, session, workers });
    if (plan.action === "wait") return;
    if (plan.action === "finish") {
      await this.finish(night, plan.outcome, session);
      return;
    }
    const closing = plan.action === "close";
    const message = closing ? nightCloseMessage(night, workers) : nightWakeMessage(night, workers, now);
    if (!(await this.deps.wake(sessionId, message, !closing && plan.restart))) return;
    await this.deps.recordTurn(sessionId, { at: now, idleTurns: closing ? night.idleTurns : plan.idleTurns, closing });
    this.deps.log(`night ${sessionId}: ${closing ? "closing turn" : `turn ${night.turns + 1}`}`);
  }

  private async finish(night: Night, outcome: NightOutcome, session: Session): Promise<void> {
    const { sessionId } = night;
    // The orchestrator first, so it cannot dispatch while its workers end.
    await this.tryStop(night, sessionId);
    // A worker can still start one of its own while the others are stopped.
    for (let pass = 0; pass < STOP_PASSES; pass += 1) {
      const running = this.deps.workers(sessionId, true).filter(isRunning).map(({ id }) => id);
      if (isActiveStatus(this.deps.session(sessionId)?.status ?? "stopped")) running.unshift(sessionId);
      if (running.length === 0) break;
      for (const id of running) await this.tryStop(night, id);
    }
    const failure = session.status === "failed" ? session.failure?.detail ?? session.lastEvent : undefined;
    const summary = nightSummary(night, outcome, this.deps.workers(night.sessionId, true), failure, new Date());
    await this.deps.finish(night, outcome, summary);
    this.deps.log(`night ${night.sessionId} over (${outcome})`);
  }

  /** One that cannot be stopped must not keep the night from ending. */
  private async tryStop(night: Night, sessionId: string): Promise<void> {
    try {
      await this.deps.stop(sessionId);
    } catch (error) {
      this.deps.log(`night ${night.sessionId}: could not stop ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
