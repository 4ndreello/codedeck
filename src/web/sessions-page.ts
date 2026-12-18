import { BRAND_CSS, LOGO_FAVICON_HREF, renderTopBar, type WebPageLink } from "./brand.js";

// The page script is built from the functions below (Function.toString), so
// they must stay self-contained: no imports, no closures over module state.

export interface SessionsViewNode {
  id: string;
  runId: string;
  origin: string | null;
  role: string | null;
  name: string | null;
  agent: string;
  model: string | null;
  effort: string | null;
  status: string;
  active: boolean;
  path: string | null;
  branch: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  tokens: number;
  cost: number | null;
  activity: string;
  children: SessionsViewNode[];
}

export interface SessionsViewRun {
  runId: string;
  directory?: string | null;
  active: number;
  total: number;
  updatedAt: string;
  roots: SessionsViewNode[];
}

export interface SessionsViewSnapshot {
  generatedAt: string;
  active: number;
  runs: SessionsViewRun[];
}

export interface SessionsViewState {
  showFinished: boolean;
}

export function escapeSessionsHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export function formatSessionsDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function formatSessionsTokens(value: number): string {
  if (!value) return "";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M tok`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K tok`;
  return `${value} tok`;
}

export function sessionsHarnessName(agent: string): string {
  const names: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", omp: "OMP", antigravity: "Antigravity", grok: "Grok" };
  return names[agent] ?? agent;
}

export function sessionsStatusTone(status: string): string {
  if (status === "working" || status === "starting") return "working";
  if (status === "needs_input") return "waiting";
  if (status === "idle") return "idle";
  if (status === "completed" || status === "stopped") return "done";
  return "failed";
}

export function renderSessionsNode(node: SessionsViewNode, nowMs: number, depth: number, groupPath: string | null = null): string {
  const end = node.active ? nowMs : Date.parse(node.completedAt || node.updatedAt);
  const elapsed = formatSessionsDuration(end - Date.parse(node.createdAt));
  const title = node.name || (node.origin === "open" ? "open session" : node.id.slice(0, 8));
  const chips = [
    `<span class="chip harness harness-${escapeSessionsHtml(node.agent)}">${escapeSessionsHtml(sessionsHarnessName(node.agent))}</span>`,
    node.model ? `<span class="chip model">${escapeSessionsHtml(node.model)}</span>` : "",
    node.effort ? `<span class="chip">${escapeSessionsHtml(node.effort)}</span>` : "",
    node.role ? `<span class="chip role">${escapeSessionsHtml(node.role)}</span>` : "",
  ].join("");
  const meta = [
    `<span class="status-word">${escapeSessionsHtml(node.status.replace("_", " "))}</span>`,
    elapsed ? `<span>${escapeSessionsHtml(elapsed)}</span>` : "",
    node.tokens ? `<span>${escapeSessionsHtml(formatSessionsTokens(node.tokens))}</span>` : "",
    node.cost != null && node.cost > 0 ? `<span>$${escapeSessionsHtml(node.cost.toFixed(2))}</span>` : "",
  ].join("");
  const where = node.branch || (node.path && node.path !== groupPath ? node.path : "");
  const children = node.children.map((child) => renderSessionsNode(child, nowMs, depth + 1, groupPath)).join("");
  return `<li class="node tone-${sessionsStatusTone(node.status)}${node.active ? "" : " finished"}" data-session="${escapeSessionsHtml(node.id)}">`
    + `<div class="row"><span class="dot" aria-hidden="true"></span>`
    + `<div class="main"><div class="line"><strong class="title">${escapeSessionsHtml(title)}</strong><code class="sid" title="${escapeSessionsHtml(node.id)}">${escapeSessionsHtml(node.id.slice(0, 8))}</code>${chips}</div>`
    + `<div class="activity" title="${escapeSessionsHtml(node.activity)}">${escapeSessionsHtml(node.activity)}</div>`
    + (where ? `<div class="where" title="${escapeSessionsHtml(node.path ?? "")}">${escapeSessionsHtml(where)}</div>` : "")
    + `</div><div class="meta">${meta}</div></div>`
    + (children ? `<ul class="children">${children}</ul>` : "")
    + `</li>`;
}

export function renderSessionsBody(snapshot: SessionsViewSnapshot, state: SessionsViewState, nowMs: number): string {
  const runs = snapshot.runs.filter((run) => state.showFinished || run.active > 0);
  const hidden = snapshot.runs.length - runs.length;
  if (runs.length === 0) {
    return `<div class="empty"><strong>No agent is running.</strong><span>${hidden > 0 ? `${hidden} finished run${hidden === 1 ? "" : "s"} hidden.` : "Start one with codedeck run or codedeck open."}</span></div>`;
  }
  const cards = runs.map((run) => {
    const root = run.roots[0];
    const folder = run.directory ? run.directory.split(/[\\/]/).filter(Boolean).pop() || run.directory : "";
    const label = folder || (root ? (root.name || (root.origin === "open" ? "open session" : root.id.slice(0, 8))) : run.runId.slice(0, 8));
    const tag = run.directory
      ? `<code title="${escapeSessionsHtml(run.directory)}">${escapeSessionsHtml(run.directory)}</code>`
      : `<code title="run id">${escapeSessionsHtml(run.runId.slice(0, 8))}</code>`;
    const count = run.active > 0 ? `${run.active} of ${run.total} running` : `${run.total} finished`;
    const nodes = run.roots.map((node) => renderSessionsNode(node, nowMs, 0, run.directory ?? null)).join("");
    return `<section class="run${run.active > 0 ? " live" : ""}"><header><h2>${escapeSessionsHtml(label)}</h2>${tag}<span class="count">${escapeSessionsHtml(count)}</span></header><ul class="tree">${nodes}</ul></section>`;
  }).join("");
  const note = hidden > 0 ? `<p class="hidden-note">${hidden} finished run${hidden === 1 ? "" : "s"} hidden.</p>` : "";
  return cards + note;
}

interface SessionsPageElement {
  innerHTML: string;
  textContent: string | null;
  hidden: boolean;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
}

export interface SessionsPageEnvironment {
  fetch: (url: string) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;
  setInterval: (callback: () => void, milliseconds: number) => unknown;
  now: () => number;
  document: { getElementById(id: string): SessionsPageElement | null };
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

export function startSessionsPage(environment: SessionsPageEnvironment, intervalMs = 2000) {
  const body = environment.document.getElementById("sessions-body");
  const summary = environment.document.getElementById("sessions-summary");
  const error = environment.document.getElementById("sessions-error");
  const toggle = environment.document.getElementById("sessions-finished");
  const state = { showFinished: environment.storage?.getItem("codedeck.sessions.finished") === "1" };
  let snapshot: SessionsViewSnapshot | null = null;

  const paint = () => {
    if (toggle) toggle.setAttribute("aria-pressed", String(state.showFinished));
    if (!snapshot || !body) return;
    body.innerHTML = renderSessionsBody(snapshot, state, environment.now());
    if (summary) summary.textContent = snapshot.active === 1 ? "1 agent running" : `${snapshot.active} agents running`;
  };

  const refresh = async () => {
    try {
      const response = await environment.fetch("/api/sessions");
      const data = await response.json() as SessionsViewSnapshot & { error?: string };
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
      snapshot = data;
      if (error) error.hidden = true;
    } catch (failure) {
      if (error) {
        error.hidden = false;
        error.textContent = `Could not reach the CodeDeck daemon: ${failure instanceof Error ? failure.message : String(failure)}`;
      }
    }
    paint();
  };

  toggle?.addEventListener("click", () => {
    state.showFinished = !state.showFinished;
    environment.storage?.setItem("codedeck.sessions.finished", state.showFinished ? "1" : "0");
    paint();
  });

  environment.setInterval(() => { void refresh(); }, intervalMs);
  return { refresh, getState: () => ({ ...state, snapshot }) };
}

export interface SessionsPageOptions {
  pages?: WebPageLink[];
}

export function renderSessionsPage(options: SessionsPageOptions = {}): string {
  const behavior = [escapeSessionsHtml, formatSessionsDuration, formatSessionsTokens, sessionsHarnessName, sessionsStatusTone, renderSessionsNode, renderSessionsBody, startSessionsPage]
    .map((fn) => Function.prototype.toString.call(fn)).join("\n\n");
  const topbar = renderTopBar({
    pages: options.pages ?? [{ label: "Home", path: "/" }, { label: "Sessions", path: "/sessions" }],
    activePath: "/sessions",
    title: "Sessions",
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CodeDeck sessions</title><link rel="icon" href="${LOGO_FAVICON_HREF}"><style>${BRAND_CSS}
${SESSIONS_CSS}
</style></head><body>${topbar}<main><header class="page-header"><div><h1>Sessions</h1><p id="sessions-summary">Loading…</p></div><button id="sessions-finished" class="toggle" aria-pressed="false">Show finished</button></header><div id="sessions-error" class="error" role="alert" hidden></div><div id="sessions-body" aria-live="polite"></div></main><script>
${behavior}
const sessionsPage = startSessionsPage({fetch:(url)=>globalThis.fetch(url,{credentials:"same-origin"}),setInterval:(cb,ms)=>globalThis.setInterval(cb,ms),now:()=>Date.now(),document:globalThis.document,storage:globalThis.localStorage});
sessionsPage.refresh();
</script></body></html>`;
}

export const SESSIONS_CSS = `
.topbar{height:52px;display:flex;align-items:center;gap:24px;padding:0 28px;border-bottom:1px solid var(--border);background:var(--bg)}.brand{display:flex;align-items:center;gap:8px;color:var(--text);text-decoration:none;font-weight:600;font-size:15px;letter-spacing:-.3px}.brand svg{display:block}.topbar-title{font-size:13px;color:var(--text-muted);border-left:1px solid var(--border-strong);padding-left:18px}.topbar nav{display:flex;gap:20px;margin-left:auto}.topbar nav a{color:var(--text-faint);font-size:12px;text-decoration:none}.topbar nav a.active{color:var(--text);font-weight:550}
main{max-width:1180px;margin:0 auto;padding:24px 30px 60px}
.page-header{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:18px}.page-header h1{margin:0;font-size:21px;font-weight:600;letter-spacing:-.3px}.page-header p{margin:4px 0 0;color:var(--text-muted);font-size:12px}
.toggle{border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text-muted);padding:6px 10px;font-size:12px;cursor:pointer}.toggle[aria-pressed="true"]{color:var(--text);border-color:var(--blue);background:#04142b}
.error{margin:0 0 14px;padding:10px 12px;border:1px solid #65363a;border-radius:6px;background:#1c0d0e;color:#f2a5a7;font-size:12px}[hidden]{display:none!important}
.run{border:1px solid var(--border);border-radius:10px;background:var(--surface);margin-bottom:14px;overflow:hidden}.run.live{border-color:var(--border-strong)}
.run>header{display:flex;align-items:center;gap:10px;padding:11px 16px;border-bottom:1px solid var(--border);background:var(--surface-raised)}.run>header h2{margin:0;font-size:13px;font-weight:600}.run>header h2{flex:none}.run>header code{min-width:0;font:11px var(--font-mono);color:var(--text-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.run>header .count{flex:none}.run>header .count{margin-left:auto;font-size:11px;color:var(--text-muted)}
ul.tree,ul.children{list-style:none;margin:0;padding:0}ul.tree{padding:6px 0}ul.children{margin-left:22px;border-left:1px solid var(--border-strong)}
.node .row{display:flex;align-items:flex-start;gap:10px;padding:9px 16px}.children .node .row{padding-left:14px}.node .row:hover{background:var(--surface-hover)}
.dot{flex:none;width:9px;height:9px;border-radius:50%;margin-top:5px;background:var(--neutral)}
.tone-working>.row .dot{background:var(--success);box-shadow:0 0 0 0 rgba(16,185,129,.6);animation:pulse 1.6s infinite}.tone-waiting>.row .dot{background:#f5a524}.tone-idle>.row .dot{background:var(--blue-4)}.tone-done>.row .dot{background:var(--neutral-dark)}.tone-failed>.row .dot{background:var(--error)}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(16,185,129,.55)}70%{box-shadow:0 0 0 7px rgba(16,185,129,0)}100%{box-shadow:0 0 0 0 rgba(16,185,129,0)}}
.main{min-width:0;flex:1}.line{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.title{font-size:13px;font-weight:600}.sid{font:10px var(--font-mono);color:var(--text-faint)}
.chip{font:10.5px var(--font-mono);border:1px solid var(--border-strong);border-radius:99px;padding:1px 7px;color:var(--text-muted);background:var(--bg)}.chip.model{color:var(--text)}.chip.role{color:var(--blue-2);border-color:#1e3a8a}
.harness-claude{color:#f0a37e;border-color:#5c3424}.harness-codex{color:#b9c2ff;border-color:#33386b}.harness-opencode{color:#9be3c5;border-color:#1f4d3c}.harness-omp{color:#e6c07b;border-color:#5a4720}.harness-grok{color:#e5e5e5}.harness-antigravity{color:#c4b5fd;border-color:#3f2f75}
.activity{margin-top:4px;font:12px var(--font-mono);color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tone-working>.row .activity{color:var(--text)}.tone-failed>.row .activity{color:#f2a5a7}
.where{margin-top:2px;font:10.5px var(--font-mono);color:var(--text-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:2px;font:11px var(--font-mono);color:var(--text-faint)}.meta .status-word{color:var(--text-muted)}.tone-working>.row .status-word{color:var(--success)}.tone-waiting>.row .status-word{color:#f5a524}.tone-failed>.row .status-word{color:var(--error)}
.finished>.row{opacity:.6}
.empty{display:flex;flex-direction:column;gap:6px;align-items:center;padding:60px 20px;border:1px dashed var(--border-strong);border-radius:10px;color:var(--text-muted);font-size:13px}.empty strong{color:var(--text);font-size:14px}
.hidden-note{color:var(--text-faint);font-size:11px;text-align:center}
@media(max-width:640px){main{padding:14px 12px 36px}.topbar{padding:0 14px;gap:12px}.node .row{flex-wrap:wrap}.meta{flex-direction:row;gap:10px;width:100%;padding-left:19px}}
`;
