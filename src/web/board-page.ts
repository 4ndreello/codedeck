import type { BoardCardView } from "../daemon/protocol.js";
import type { BoardCardSnapshot, BoardSnapshot } from "./board-routes.js";
import { poll } from "./console-client.js";
import { icon } from "./icons.js";
import { renderShell, skeletonList } from "./shell.js";

// The page script is built from the functions below (Function.toString), so
// they must stay self-contained: no imports, no closures over module state
// beyond BOARD_COLUMNS, BOARD_GROUP_ORDER and BOARD_ICONS, which the page
// writes as literals first.

export const BOARD_COLUMNS = [
  { key: "backlog", label: "Backlog", color: "grey", icon: "backlog" },
  { key: "doing", label: "Doing", color: "blue", icon: "doing" },
  { key: "attention", label: "Needs attention", color: "amber", icon: "attention" },
  { key: "review", label: "Review", color: "blue", icon: "review" },
  { key: "done", label: "Done", color: "green", icon: "done" },
] as const;

/** The order the list shows the columns in: what needs the user first, finished work last. */
export const BOARD_GROUP_ORDER = ["attention", "review", "doing", "backlog", "done"] as const;

/** Icon markup the render functions use, written into the page script as a literal (see the note above). */
export const BOARD_ICONS: Record<string, string> = {
  backlog: icon("clock"), doing: icon("spin"), attention: icon("alert"), review: icon("review"), done: icon("check"),
  branch: icon("branch"), file: icon("file"), layers: icon("layers"), clock: icon("clock"), terminal: icon("terminal"),
  "large-backlog": icon("clock", 20), "large-doing": icon("spin", 20), "large-attention": icon("alert", 20),
  "large-review": icon("review", 20), "large-done": icon("check", 20),
};

export function escapeBoardHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

/** A log or revision time as the reader's local date and minute; the raw value stays in a title. */
export function formatBoardTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function boardColumn(key: string) {
  return BOARD_COLUMNS.find((column) => column.key === key) ?? BOARD_COLUMNS[0];
}

function boardTile(key: string, large = false): string {
  const column = boardColumn(key);
  const tint = column.color === "grey" ? "" : ` ${column.color}`;
  const spin = column.icon === "doing" ? " spin" : "";
  return `<span class="tile${large ? " large" : ""}${tint}${spin}">${BOARD_ICONS[(large ? "large-" : "") + column.icon] ?? ""}</span>`;
}

export function renderBoardCard(card: BoardCardView, selected = false): string {
  const sessions = card.sessions.length;
  const stage = boardColumn(card.stage).label;
  const sub = [
    card.column === "attention" ? `${stage}, a session needs you` : "",
    card.ref ? `<span class="ref">${escapeBoardHtml(card.ref)}</span>` : "",
    sessions ? `${sessions} session${sessions === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(" · ") || "No sessions yet";
  return `<button type="button" class="row" data-card="${escapeBoardHtml(card.id)}" aria-selected="${selected}">`
    + `${boardTile(card.column)}<span class="text"><span class="title">${escapeBoardHtml(card.title)}</span><span class="sub">${sub}</span></span>`
    + `<span class="figure">#${escapeBoardHtml(card.id)}</span></button>`;
}

export function renderBoardColumns(snapshot: BoardSnapshot, selected: number | null = null): string {
  if (!snapshot.cards.length) {
    return `<div class="board-groups"><p class="empty">No cards in this project yet. Add one with <span class="mono">codedeck board add "title"</span>.</p></div>`;
  }
  const empty: string[] = [];
  const groups = BOARD_GROUP_ORDER.map((key) => {
    const column = boardColumn(key);
    const cards = snapshot.cards.filter((card) => card.column === key);
    if (!cards.length) {
      empty.push(column.label);
      return "";
    }
    return `<section class="board-group" aria-label="${column.label}"><h2 class="group-label"><span>${column.label}</span><span class="count">${cards.length}</span></h2>`
      + `<div class="rows">${cards.map((card) => renderBoardCard(card, card.id === selected)).join("")}</div></section>`;
  }).join("");
  const none = empty.length ? `<p class="empty-groups">Nothing in ${empty.map((label) => `<span>${label}</span>`).join(", ")}</p>` : "";
  return `<div class="board-groups">${groups}${none}</div>`;
}

export function renderBoardProjects(snapshot: BoardSnapshot, selected: string | null): string {
  if (snapshot.projects.length < 2) return "";
  const buttons = snapshot.projects.map((project) => {
    const label = project.project.split(/[\\/]/).filter(Boolean).pop() || project.project;
    return `<button type="button" data-project="${escapeBoardHtml(project.project)}" aria-pressed="${project.project === selected}" title="${escapeBoardHtml(project.project)}">${escapeBoardHtml(label)}</button>`;
  }).join("");
  return `<div class="segmented projects" role="group" aria-label="Project">${buttons}</div>`;
}

export function renderBoardDetail(
  detail: BoardCardSnapshot | null,
  selectedRevision: number | null = null,
): string {
  if (!detail) return `<div class="detail"><p class="empty-detail">Select a card to read its spec and history.</p></div>`;
  const { card } = detail;
  const column = boardColumn(card.column);
  const shownRevision = selectedRevision ?? card.revision;
  const meta = (name: string, text: string) => `<li><span class="icon">${BOARD_ICONS[name] ?? ""}</span><span>${text}</span></li>`;
  const sessions = card.sessions.length;
  const head = `<div class="detail-head">${boardTile(card.column, true)}<div><div class="kind ${column.color}">${column.label}</div><h2>${escapeBoardHtml(card.title)}</h2></div></div>`
    + `<ul class="meta">${[
      card.ref ? meta("branch", escapeBoardHtml(card.ref)) : "",
      meta("file", `Revision ${escapeBoardHtml(card.revision)}`),
      meta("layers", sessions ? `${sessions} session${sessions === 1 ? "" : "s"}` : "No sessions"),
      meta("clock", `Updated <span title="${escapeBoardHtml(card.updatedAt)}">${escapeBoardHtml(formatBoardTime(card.updatedAt))}</span>`),
    ].join("")}</ul>`;
  const attention = card.column !== card.stage
    ? `<p class="notice attention-note">Needs attention: the card is in ${boardColumn(card.stage).label} and a linked session stopped or waits for you.</p>`
    : "";
  const cli = `<p class="notice cli-note">Change it from the CLI: <span class="mono">codedeck board move ${escapeBoardHtml(card.id)} &lt;stage&gt;</span></p>`;
  const spec = detail.spec === null
    ? `<p class="empty-detail">No spec yet.</p>`
    : `<pre class="spec">${escapeBoardHtml(detail.spec)}</pre>`;
  const revisions = detail.revisions?.length
    ? `<ul class="lines revisions">${detail.revisions.map((revision) =>
      `<li><button data-revision="${escapeBoardHtml(revision.revision)}" aria-pressed="${revision.revision === shownRevision}"><strong>revision ${escapeBoardHtml(revision.revision)}</strong><span>${escapeBoardHtml(revision.author)} · <time title="${escapeBoardHtml(revision.createdAt)}">${escapeBoardHtml(formatBoardTime(revision.createdAt))}</time></span></button></li>`,
    ).join("")}</ul>`
    : `<p class="empty-detail">No revisions.</p>`;
  const linked = sessions
    ? `<h3 class="section-label">Sessions</h3><ul class="lines sessions">${card.sessions.map((session) =>
      `<li><span class="what"><span class="icon">${BOARD_ICONS.terminal}</span>${escapeBoardHtml(session.role ?? "general")}</span><span class="arg">${escapeBoardHtml(session.agent)} · ${escapeBoardHtml(session.id)}</span><span class="status">${escapeBoardHtml(session.status)}</span></li>`,
    ).join("")}</ul>`
    : "";
  // What an entry changed: a note's text, a move's old and new value, a
  // revision number or the linked session.
  const describe = (data: Record<string, unknown> | undefined): string => {
    if (!data) return "";
    if (typeof data.text === "string") return data.text;
    if ("from" in data || "to" in data) return `${data.from ?? "(none)"} → ${data.to ?? "(none)"}`;
    if (data.revision !== undefined) return `revision ${data.revision}`;
    if (typeof data.sessionId === "string") return data.sessionId;
    return "";
  };
  const log = detail.log?.length
    ? `<ul class="lines log">${detail.log.map((event) =>
      `<li><strong>${escapeBoardHtml(event.type.replaceAll("_", " "))}</strong><span>${escapeBoardHtml(event.author)} · <time title="${escapeBoardHtml(event.createdAt)}">${escapeBoardHtml(formatBoardTime(event.createdAt))}</time></span>`
      + `${describe(event.data) ? `<p>${escapeBoardHtml(describe(event.data))}</p>` : ""}</li>`,
    ).join("")}</ul>`
    : `<p class="empty-detail">No entries.</p>`;
  return `<div class="detail">${head}${attention}${cli}`
    + `<div class="section-head"><h3>Spec · revision ${escapeBoardHtml(shownRevision)}</h3></div>${spec}`
    + `<h3 class="section-label">Revisions</h3>${revisions}`
    + linked
    + `<h3 class="section-label">Log</h3>${log}</div>`;
}

interface BoardPageTarget {
  closest?(selector: string): { getAttribute(name: string): string | null } | null;
}

export interface BoardPageEvent {
  target?: unknown;
}

interface BoardPageElement {
  innerHTML: string;
  textContent: string | null;
  hidden: boolean;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: BoardPageEvent) => void): void;
}

export interface BoardPageEnvironment {
  fetch: (url: string) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;
  /** Calls `run` every `milliseconds` once the previous run settled; see poll in console-client. */
  poll: (run: () => Promise<void>, milliseconds: number) => unknown;
  document: { getElementById(id: string): BoardPageElement | null };
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

export function startBoardPage(environment: BoardPageEnvironment, intervalMs = 2000) {
  const columns = environment.document.getElementById("board-columns");
  const projects = environment.document.getElementById("board-projects");
  const detailElement = environment.document.getElementById("board-detail");
  const error = environment.document.getElementById("board-error");
  const state: { project: string | null; selected: number | null; revision: number | null; snapshot: BoardSnapshot | null; detail: BoardCardSnapshot | null } = {
    project: environment.storage?.getItem("codedeck.board.project") || null,
    selected: null,
    revision: null,
    snapshot: null,
    detail: null,
  };
  let detailLoaded: Promise<void> = Promise.resolve();

  // A poll that changes nothing leaves the markup alone, so keyboard focus on
  // a card or revision and the live region's announcement survive the 2 s refresh.
  const shown = new Map<BoardPageElement, string>();
  const write = (element: BoardPageElement | null, html: string) => {
    if (!element || shown.get(element) === html) return;
    shown.set(element, html);
    element.innerHTML = html;
  };
  const paint = () => {
    if (!state.snapshot) return;
    write(projects, renderBoardProjects(state.snapshot, state.project));
    write(columns, renderBoardColumns(state.snapshot, state.selected));
    write(detailElement, renderBoardDetail(state.detail, state.revision));
  };

  const showError = (failure: unknown) => {
    if (!error) return;
    error.hidden = false;
    // The alert is announced on each change, so a repeated failure leaves it as it is.
    const message = `Could not read the board: ${failure instanceof Error ? failure.message : String(failure)}`;
    if (error.textContent !== message) error.textContent = message;
    // Nothing loaded yet: replace the loading rows so they do not shimmer forever.
    if (!state.snapshot) write(columns, `<p class="empty">The board is not available right now.</p>`);
  };

  const loadDetail = async () => {
    if (state.selected === null) {
      state.detail = null;
      paint();
      return;
    }
    try {
      const revision = state.revision === null ? "" : `&revision=${state.revision}`;
      const response = await environment.fetch(`/api/board/card?id=${state.selected}${revision}`);
      const data = await response.json() as BoardCardSnapshot & { error?: string };
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
      state.detail = data;
    } catch (failure) {
      showError(failure);
    }
    paint();
  };

  const refresh = async () => {
    try {
      const query = state.project ? `?project=${encodeURIComponent(state.project)}` : "";
      const response = await environment.fetch(`/api/board${query}`);
      const data = await response.json() as BoardSnapshot & { error?: string };
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
      state.snapshot = data;
      if (data.project) {
        state.project = data.project;
        environment.storage?.setItem("codedeck.board.project", data.project);
      }
      if (error) error.hidden = true;
      if (state.selected !== null) await loadDetail();
    } catch (failure) {
      // Keep the last render; the error line says what happened.
      showError(failure);
    }
    paint();
  };

  const act = (event: BoardPageEvent): boolean => {
    const target = event.target as BoardPageTarget | undefined;
    const hit = (selector: string) => target?.closest?.(selector)?.getAttribute(selector.slice(1, -1)) ?? null;
    const project = hit("[data-project]");
    if (project !== null) {
      state.project = project;
      state.selected = null;
      state.revision = null;
      state.detail = null;
      environment.storage?.setItem("codedeck.board.project", project);
      void refresh();
      return true;
    }
    const revision = hit("[data-revision]");
    if (revision !== null) {
      state.revision = Number(revision);
      detailLoaded = loadDetail();
      return true;
    }
    const selected = hit("[data-card]");
    if (selected !== null) {
      state.selected = Number(selected);
      state.revision = null;
      state.detail = null;
      detailLoaded = loadDetail();
      return true;
    }
    return false;
  };

  const onEvent = (event: BoardPageEvent) => { act(event); };
  projects?.addEventListener("click", onEvent);
  columns?.addEventListener("click", onEvent);
  detailElement?.addEventListener("click", onEvent);

  paint();
  environment.poll(refresh, intervalMs);
  return {
    refresh,
    act,
    get detailLoaded() { return detailLoaded; },
    getState: () => ({ ...state }),
  };
}

export function renderBoardPage(): string {
  const behavior = [
    `const BOARD_COLUMNS = ${JSON.stringify(BOARD_COLUMNS)};`,
    `const BOARD_GROUP_ORDER = ${JSON.stringify(BOARD_GROUP_ORDER)};`,
    `const BOARD_ICONS = ${JSON.stringify(BOARD_ICONS)};`,
    escapeBoardHtml, formatBoardTime, boardColumn, boardTile, renderBoardCard, renderBoardColumns, renderBoardProjects, renderBoardDetail, poll, startBoardPage,
  ].map((entry) => typeof entry === "string" ? entry : Function.prototype.toString.call(entry)).join("\n\n");
  const list = `<div class="col-head"><h1>Board</h1><p>Cards of one project. Writes go through the CLI.</p></div>`
    + `<div id="board-projects"></div><div id="board-error" class="board-error" role="alert" hidden></div>`
    + `<div id="board-columns">${skeletonList(5)}</div>`;
  const detail = `<div id="board-detail" aria-live="polite">${renderBoardDetail(null)}</div>`;
  const script = `${behavior}
const boardPage = startBoardPage({fetch:(url)=>globalThis.fetch(url,{credentials:"same-origin"}),poll:(run,ms)=>poll(run,ms,globalThis,true),document:globalThis.document,storage:globalThis.localStorage});
boardPage.refresh();`;
  return renderShell({ active: "/board", title: "Board", list, detail, css: BOARD_CSS, script });
}

/** Board on top of SHELL_CSS: list and detail like Now and Runs. Colors only from BRAND_CSS. */
export const BOARD_CSS = `
[hidden] { display: none !important; }
#board-projects:not(:empty) { padding: 0 20px 4px; }
.board-error { margin: 8px 20px 0; padding: 8px 12px; border-radius: var(--radius-tile); background: var(--tint-red); color: var(--red); font-size: 13px; }
.board-groups { padding: 0 0 24px; }
.board-group .group-label { display: flex; align-items: center; gap: 8px; }
.board-group .group-label .count { color: var(--text-dim); font-variant-numeric: tabular-nums; }
.board-group .row { align-items: flex-start; }
.board-group .row .tile { margin-top: 2px; }
.board-group .row .title { white-space: normal; overflow-wrap: anywhere; }
.board-group .row .figure { margin-top: 2px; font-family: var(--font-mono); }
.row .sub .ref { font-family: var(--font-mono); font-size: 12px; }
.empty-groups { margin: 12px 20px 0; color: var(--text-dim); font-size: 12px; }
.empty-groups span { color: var(--text-muted); }
.empty-detail { margin: 12px 0 0; color: var(--text-muted); font-size: 13px; }
.detail h2 { overflow-wrap: anywhere; }
.attention-note { margin: 20px 0 0; padding: 8px 12px; border-radius: var(--radius-tile); background: var(--tint-amber); color: var(--amber); }
.cli-note { margin: 16px 0 0; }
.cli-note .mono { color: var(--text); }
.spec { margin: 12px 0 0; padding: 0; color: var(--text); font: 13px/22px var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.revisions li { padding: 0; }
.revisions li > button { display: flex; flex: 1; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; min-height: 36px; padding: 0 10px; border: 0; border-radius: var(--radius-control); background: none; color: var(--text-muted); font: inherit; text-align: left; cursor: pointer; }
.revisions li > button[aria-pressed="true"] { background: var(--surface-selected); color: var(--text); }
.revisions strong, .log strong { font-weight: 500; }
.revisions span, .log li > span { flex: none; color: var(--text-dim); font-size: 12px; }
.sessions .what { width: 120px; }
.sessions .status { flex: none; color: var(--text-dim); font-size: 12px; }
.log li { flex-wrap: wrap; justify-content: space-between; row-gap: 0; padding-top: 8px; padding-bottom: 8px; }
.log strong { color: var(--text); }
.log li p { flex-basis: 100%; margin: 2px 0 0; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
`;
