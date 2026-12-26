import { CodedeckError } from "../core/errors.js";
import type { RoleTier } from "../config/config.js";
import type { Session } from "../core/session.js";
import type { BoardStore, Card } from "../store/board.js";
import type { Night, NightStore } from "../store/nights.js";
import { nightPrompt, type NightWorker } from "./night.js";
import type { NightCardView, NightView, StartNightParams } from "./protocol.js";

// A day, and the hour more it has when the clocks go back.
const MAX_NIGHT_MS = 25 * 60 * 60_000;
/** Projects whose night is being created, before its row exists. */
const starting = new Set<string>();

export interface NightHandlerDeps {
  nights: NightStore;
  board: BoardStore;
  pluginDir: string;
  /** The configured tiers of the orchestrator role. */
  tiers(): RoleTier[];
  session(id: string): Session | null;
  workers(sessionId: string): NightWorker[];
  /** `session.create`, with everything `run` gives it. */
  createSession(tier: RoleTier, params: { rawPrompt: string; name: string; cwd: string; cardId: number }): Promise<Session>;
  /** What the human should know before going to sleep. */
  check(cwd: string): Promise<string[]>;
  /** Starts looking after a new night. */
  arm(): void;
}

function required(params: Record<string, unknown>, field: string): string {
  const value = params[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CodedeckError(`${field} is required`, "INVALID_REQUEST");
  }
  return value;
}

function view(night: Night, deps: NightHandlerDeps): NightView {
  const cards: NightCardView[] = [];
  for (const id of deps.nights.touchedCards(night.project, night.startedAt)) {
    if (id === night.cardId) continue;
    const { title, stage, ref } = deps.board.get(id);
    cards.push({ id, title, stage, ref });
  }
  const notes = deps.board.log(night.cardId)
    .filter((event) => event.type === "note")
    .map((event) => ({ at: event.createdAt, author: event.author, text: String(event.data.text) }));
  const session = deps.session(night.sessionId);
  return {
    night,
    session: session && { id: session.id, agent: session.agent, model: session.model, status: session.status, retryAt: session.retryAt },
    workers: deps.workers(night.sessionId).map(({ id, role, cardId, status }) => ({ id, role, cardId, status })),
    cards,
    notes,
  };
}

async function start(params: StartNightParams, deps: NightHandlerDeps): Promise<NightView> {
  const { project, until } = params;
  const now = new Date();
  const untilMs = Date.parse(until);
  if (!(untilMs > now.getTime() && untilMs <= now.getTime() + MAX_NIGHT_MS)) {
    throw new CodedeckError("until must be within the next 24 hours", "INVALID_REQUEST");
  }
  const [tier] = deps.tiers();
  if (!tier) throw new CodedeckError("the orchestrator role has no harness bound to it", "ROLE_NOT_BOUND");
  const latest = deps.nights.latest(project);
  const active = latest && !latest.endedAt ? latest.sessionId : undefined;
  if (active || starting.has(project)) {
    throw new CodedeckError(`${project} already has a night going${active ? ` (session ${active})` : ""}`, "NIGHT_ACTIVE");
  }

  starting.add(project);
  try {
    return await create(params, now, tier, deps);
  } finally {
    starting.delete(project);
  }
}

async function create(params: StartNightParams, now: Date, tier: RoleTier, deps: NightHandlerDeps): Promise<NightView> {
  const { project, cwd, until, goal } = params;
  const warnings = await deps.check(cwd);
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const card: Card = deps.board.add({ project, title: `Night ${date}`, author: "human", ...(goal ? { spec: goal } : {}) });
  let session: Session;
  try {
    session = await deps.createSession(tier, {
      rawPrompt: nightPrompt(deps.pluginDir, { project, until, cardId: card.id, goal, warnings }),
      name: `night-${date}`,
      cwd,
      cardId: card.id,
    });
  } catch (error) {
    deps.board.setArchived(card.id, true, "system", false);
    throw error;
  }
  const night = deps.nights.create({ sessionId: session.id, project, cardId: card.id, goal, until }, now);
  deps.arm();
  return { ...view(night, deps), warnings };
}

export async function handleNightRequest(
  method: string,
  params: Record<string, unknown>,
  deps: NightHandlerDeps,
): Promise<NightView> {
  const project = required(params, "project");
  if (method === "night.start") {
    const goal = typeof params.goal === "string" ? params.goal.trim() || undefined : undefined;
    return start({ project, cwd: required(params, "cwd"), until: required(params, "until"), goal }, deps);
  }
  const night = deps.nights.latest(project);
  if (!night) throw new CodedeckError(`${project} never had a night`, "NIGHT_NOT_FOUND");
  if (method === "night.get") return view(night, deps);
  if (method === "night.stop") {
    if (night.endedAt) throw new CodedeckError(`the last night of ${project} is over`, "NIGHT_NOT_FOUND");
    // Now is the new end, so the closing turn and its report still happen.
    if (Date.parse(night.until) > Date.now()) deps.nights.setUntil(night.sessionId, new Date());
    return view(deps.nights.get(night.sessionId)!, deps);
  }
  throw new CodedeckError(`Unknown method ${method}`, "UNKNOWN_METHOD");
}
