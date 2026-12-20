import type { BoardCardView } from "../daemon/protocol.js";
import type { BoardCardSnapshot, BoardSnapshot } from "./board-routes.js";
import { BRAND_CSS, LOGO_FAVICON_HREF, renderTopBar, type WebPageLink } from "./brand.js";

// The page script is built from the functions below (Function.toString), so
// they must stay self-contained: no imports, no closures over module state
// beyond BOARD_COLUMNS, which the page writes as a literal first.

export const BOARD_COLUMNS = [
  { key: "backlog", label: "Backlog" },
  { key: "doing", label: "Doing" },
  { key: "attention", label: "Needs attention" },
  { key: "review", label: "Review" },
  { key: "done", label: "Done" },
] as const;

export function escapeBoardHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export function renderBoardCard(card: BoardCardView): string {
  const chips = [
    card.ref ? `<span class="chip ref">${escapeBoardHtml(card.ref)}</span>` : "",
    `<span class="chip">rev ${escapeBoardHtml(card.revision)}</span>`,
    card.sessions.length ? `<span class="chip">${card.sessions.length} session${card.sessions.length === 1 ? "" : "s"}</span>` : "",
  ].join("");
  const attention = card.attention ? `<span class="attention" aria-label="needs attention">!</span>` : "";
  return `<article class="bcard column-${escapeBoardHtml(card.column)}" data-card="${escapeBoardHtml(card.id)}">`
    + `<header><strong>${escapeBoardHtml(card.title)}</strong>${attention}</header>`
    + `<div class="chips"><span class="chip stage">${escapeBoardHtml(card.stage)}</span>${chips}</div></article>`;
}

export function renderBoardColumns(snapshot: BoardSnapshot): string {
  return `<div class="board">${BOARD_COLUMNS.map((column) => {
    const cards = snapshot.cards.filter((card) => card.column === column.key);
    const body = cards.map(renderBoardCard).join("") || `<div class="placeholder">No cards.</div>`;
    return `<section class="bcolumn column-${column.key}" aria-label="${column.label}">`
      + `<h2><span><span class="dot" aria-hidden="true"></span>${column.label}</span><span class="count">${cards.length}</span></h2>`
      + `${body}</section>`;
  }).join("")}</div>`;
}

export function renderBoardProjects(snapshot: BoardSnapshot, selected: string | null): string {
  if (snapshot.projects.length < 2) return "";
  const buttons = snapshot.projects.map((project) => {
    const label = project.project.split(/[\\/]/).filter(Boolean).pop() || project.project;
    return `<button data-project="${escapeBoardHtml(project.project)}" aria-pressed="${project.project === selected}" title="${escapeBoardHtml(project.project)}">${escapeBoardHtml(label)}</button>`;
  }).join("");
  return `<div class="projects" role="group" aria-label="Project">${buttons}</div>`;
}

export function renderBoardDetail(
  detail: BoardCardSnapshot | null,
  selectedRevision: number | null = null,
): string {
  if (!detail) return `<p class="muted">Select a card to read its spec and history.</p>`;
  const { card } = detail;
  const shownRevision = selectedRevision ?? card.revision;
  const spec = detail.spec === null
    ? `<p class="muted">No spec yet.</p>`
    : `<pre class="spec">${escapeBoardHtml(detail.spec)}</pre>`;
  const revisions = detail.revisions?.length
    ? `<ol class="revisions">${detail.revisions.map((revision) =>
      `<li><button data-revision="${escapeBoardHtml(revision.revision)}" aria-pressed="${revision.revision === shownRevision}"><strong>revision ${escapeBoardHtml(revision.revision)}</strong><span>${escapeBoardHtml(revision.author)} · ${escapeBoardHtml(revision.createdAt)}</span></button></li>`,
    ).join("")}</ol>`
    : `<p class="muted">No revisions.</p>`;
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
    ? `<ol class="log">${detail.log.map((event) =>
      `<li><strong>${escapeBoardHtml(event.type)}</strong><span>${escapeBoardHtml(event.author)} · ${escapeBoardHtml(event.createdAt)}</span>`
      + `${describe(event.data) ? `<p>${escapeBoardHtml(describe(event.data))}</p>` : ""}</li>`,
    ).join("")}</ol>`
    : `<p class="muted">No entries.</p>`;
  return `<section class="detail"><header><h2>${escapeBoardHtml(card.title)}</h2>`
    + `<div class="chips"><span class="chip stage">${escapeBoardHtml(card.stage)}</span>${card.column !== card.stage ? `<span class="chip attention">needs attention</span>` : ""}`
    + `${card.ref ? `<span class="chip ref">${escapeBoardHtml(card.ref)}</span>` : ""}</div></header>`
    + `<h3>Spec · revision ${escapeBoardHtml(shownRevision)}</h3>${spec}`
    + `<h3>Revisions</h3>${revisions}`
    + `<h3>Log</h3>${log}</section>`;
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
  setInterval: (callback: () => void, milliseconds: number) => unknown;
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

  const paint = () => {
    if (!state.snapshot) return;
    if (projects) projects.innerHTML = renderBoardProjects(state.snapshot, state.project);
    if (columns) columns.innerHTML = renderBoardColumns(state.snapshot);
    if (detailElement) detailElement.innerHTML = renderBoardDetail(state.detail, state.revision);
  };

  const showError = (failure: unknown) => {
    if (!error) return;
    error.hidden = false;
    error.textContent = `Could not read the board: ${failure instanceof Error ? failure.message : String(failure)}`;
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
  environment.setInterval(() => { void refresh(); }, intervalMs);
  return {
    refresh,
    act,
    get detailLoaded() { return detailLoaded; },
    getState: () => ({ ...state }),
  };
}

export interface BoardPageOptions {
  pages?: WebPageLink[];
}

export function renderBoardPage(options: BoardPageOptions = {}): string {
  const behavior = [
    `const BOARD_COLUMNS = ${JSON.stringify(BOARD_COLUMNS)};`,
    escapeBoardHtml, renderBoardCard, renderBoardColumns, renderBoardProjects, renderBoardDetail, startBoardPage,
  ].map((entry) => typeof entry === "string" ? entry : Function.prototype.toString.call(entry)).join("\n\n");
  const topbar = renderTopBar({
    pages: options.pages ?? [{ label: "Home", path: "/" }, { label: "Board", path: "/board" }],
    activePath: "/board",
    title: "Board",
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CodeDeck board</title><link rel="icon" href="${LOGO_FAVICON_HREF}"><style>${BRAND_CSS}
${BOARD_CSS}
</style></head><body>${topbar}<main><header class="page-header"><div><h1>Board</h1><p>Every card of one project, by column. Writes go through the CLI.</p></div><div id="board-projects"></div></header><div id="board-error" class="error" role="alert" hidden></div><div id="board-body"><div id="board-columns">${renderBoardColumns({ projects: [], project: null, cards: [] })}</div><div id="board-detail" aria-live="polite">${renderBoardDetail(null)}</div></div></main><script>
${behavior}
const boardPage = startBoardPage({fetch:(url)=>globalThis.fetch(url,{credentials:"same-origin"}),setInterval:(cb,ms)=>globalThis.setInterval(cb,ms),document:globalThis.document,storage:globalThis.localStorage});
boardPage.refresh();
</script></body></html>`;
}

export const BOARD_CSS = `
.topbar{height:52px;display:flex;align-items:center;gap:24px;padding:0 28px;border-bottom:1px solid var(--border);background:var(--bg)}.brand{display:flex;align-items:center;gap:8px;color:var(--text);text-decoration:none;font-weight:600;font-size:15px;letter-spacing:-.3px}.brand svg{display:block}.topbar-title{font-size:13px;color:var(--text-muted);border-left:1px solid var(--border-strong);padding-left:18px}.topbar nav{display:flex;gap:20px;margin-left:auto}.topbar nav a{color:var(--text-faint);font-size:12px;text-decoration:none}.topbar nav a.active{color:var(--text);font-weight:550}
main{max-width:1360px;margin:0 auto;padding:24px 30px 60px}
.page-header{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:16px;margin-bottom:20px}.page-header h1{margin:0;font-size:22px;font-weight:600;letter-spacing:-.3px}.page-header p{margin:4px 0 0;color:var(--text-muted);font-size:12px}
.projects{display:flex;border:1px solid var(--border-strong);border-radius:7px;overflow:hidden}.projects:empty{display:none}.projects button{border:0;border-left:1px solid var(--border-strong);background:transparent;color:var(--text-muted);padding:7px 13px;font-size:12px;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.projects button:first-child{border-left:0}.projects button[aria-pressed="true"]{background:var(--surface-raised);color:var(--text)}.projects button:hover{color:var(--text)}
.error{margin:0 0 14px;padding:10px 12px;border:1px solid #65363a;border-radius:6px;background:#1c0d0e;color:#f2a5a7;font-size:12px}[hidden]{display:none!important}
.muted{color:var(--text-faint)}.dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--neutral)}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;align-items:start}
.bcolumn{display:flex;flex-direction:column;gap:8px;min-width:0}.bcolumn>h2{display:flex;justify-content:space-between;align-items:center;margin:0 0 2px;font-size:12px;font-weight:500;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em}.bcolumn>h2>span:first-child{display:flex;align-items:center;gap:8px}.bcolumn>h2 .count{font:12px var(--font-mono)}
.column-attention>h2 .dot{background:var(--error)}.column-done>h2 .dot{background:var(--neutral-dark)}.column-doing>h2 .dot{background:var(--success)}
.placeholder{border:1px dashed var(--border);border-radius:10px;padding:16px;color:var(--text-faint);font-size:12px;text-align:center}
.bcard{border:1px solid var(--border-strong);border-radius:10px;background:var(--surface);padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0;cursor:pointer}.bcard:hover{border-color:var(--neutral)}.bcard header{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}.bcard header strong{font-size:13.5px;font-weight:600;overflow-wrap:anywhere}.bcard.column-attention{border-color:#5c1f22;background:#120607}.bcard .attention{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:#2a0d0f;color:#ff8a8e;font:600 11px var(--font-mono)}
.chips{display:flex;flex-wrap:wrap;gap:5px}.chip{font:10.5px var(--font-mono);border:1px solid var(--border-strong);border-radius:99px;padding:1px 7px;color:var(--text-muted);background:var(--bg)}.chip.stage{color:var(--text)}.chip.ref{color:var(--blue-2);border-color:#1e3a8a}
#board-body{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:18px;align-items:start}
@media(max-width:1100px){#board-body{grid-template-columns:1fr}}
.detail{border:1px solid var(--border);border-radius:12px;background:var(--surface);padding:18px;display:flex;flex-direction:column;gap:10px;min-width:0}.detail header{display:flex;flex-direction:column;gap:6px}.detail h2{margin:0;font-size:17px;font-weight:600;overflow-wrap:anywhere}.detail h3{margin:8px 0 0;font-size:11px;font-weight:500;color:var(--text-faint);text-transform:uppercase;letter-spacing:.06em}.detail p{margin:0;font-size:12px}
.spec{margin:0;padding:12px;border:1px solid var(--border);border-radius:8px;background:#050505;font:11.5px/1.6 var(--font-mono);color:var(--text-muted);white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto}
.revisions,.log{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.revisions li,.log li{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid #141414;font:11.5px var(--font-mono)}.revisions li strong,.log li strong{color:var(--text-muted);font-weight:500}.revisions li span,.log li span{color:var(--text-faint);white-space:nowrap}.revisions li>button{display:flex;justify-content:space-between;gap:10px;flex:1;min-width:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}.revisions li>button:hover strong,.revisions li>button[aria-pressed="true"] strong{color:var(--text)}.log li{flex-wrap:wrap}.log li p{flex-basis:100%;color:var(--text-muted);white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:640px){main{padding:14px 12px 36px}.topbar{padding:0 14px;gap:12px}}
`;