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

export type SessionsView = "board" | "map" | "timeline";

export interface SessionsViewState {
  showFinished: boolean;
  view?: SessionsView;
  windowMinutes?: number;
  selected?: string | null;
  expanded?: Record<string, boolean>;
}

export interface SessionsFlatNode {
  node: SessionsViewNode;
  parent: SessionsViewNode | null;
  depth: number;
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

export function sessionsNodeTitle(node: SessionsViewNode): string {
  return node.name || (node.origin === "open" ? "open session" : node.id.slice(0, 8));
}

export function sessionsRunLabel(run: SessionsViewRun): string {
  const folder = run.directory ? run.directory.split(/[\\/]/).filter(Boolean).pop() || run.directory : "";
  const root = run.roots[0];
  return folder || (root ? sessionsNodeTitle(root) : run.runId.slice(0, 8));
}

export function sessionsElapsedMs(node: SessionsViewNode, nowMs: number): number {
  const end = node.active ? nowMs : Date.parse(node.completedAt || node.updatedAt);
  return end - Date.parse(node.createdAt);
}

export function flattenSessionsRun(run: SessionsViewRun): SessionsFlatNode[] {
  const out: SessionsFlatNode[] = [];
  const walk = (node: SessionsViewNode, parent: SessionsViewNode | null, depth: number) => {
    out.push({ node, parent, depth });
    for (const child of node.children) walk(child, node, depth + 1);
  };
  for (const root of run.roots) walk(root, null, 0);
  return out;
}

/** The longest prefix ending in "-" that every name shares; the map strips it so a fan-out of review-foo-* reads as its suffixes. */
export function sessionsSharedPrefix(names: string[]): string {
  if (names.length < 2) return "";
  let prefix = names[0];
  for (const name of names) while (prefix && !name.startsWith(prefix)) prefix = prefix.slice(0, -1);
  const cut = prefix.lastIndexOf("-");
  if (cut < 3) return "";
  prefix = prefix.slice(0, cut + 1);
  return names.some((name) => name.length <= prefix.length) ? "" : prefix;
}

export function renderSessionsChips(node: SessionsViewNode): string {
  return [
    `<span class="chip harness harness-${escapeSessionsHtml(node.agent)}">${escapeSessionsHtml(sessionsHarnessName(node.agent))}</span>`,
    node.model ? `<span class="chip model">${escapeSessionsHtml(node.model)}</span>` : "",
    node.effort ? `<span class="chip">${escapeSessionsHtml(node.effort)}</span>` : "",
    node.role ? `<span class="chip role">${escapeSessionsHtml(node.role)}</span>` : "",
    node.tokens ? `<span class="chip">${escapeSessionsHtml(formatSessionsTokens(node.tokens))}</span>` : "",
    node.cost != null && node.cost > 0 ? `<span class="chip">$${escapeSessionsHtml(node.cost.toFixed(2))}</span>` : "",
  ].join("");
}

export function renderSessionsCard(item: SessionsFlatNode, run: SessionsViewRun, nowMs: number): string {
  const { node, parent } = item;
  const tone = sessionsStatusTone(node.status);
  const where = node.branch || (node.path && node.path !== run.directory ? node.path : "");
  const sub = [sessionsRunLabel(run), node.id.slice(0, 8), parent ? `↳ ${sessionsNodeTitle(parent)}` : ""].filter(Boolean).join(" · ");
  const live = tone === "working" ? `<div class="sweep" aria-hidden="true"><span></span></div>` : "";
  return `<article class="card tone-${tone}" data-session="${escapeSessionsHtml(node.id)}">`
    + `<div class="card-head"><div class="card-title"><strong>${escapeSessionsHtml(sessionsNodeTitle(node))}</strong><span class="card-sub" title="${escapeSessionsHtml(node.id)}">${escapeSessionsHtml(sub)}</span></div>`
    + `<span class="card-time"><span class="status-word">${escapeSessionsHtml(node.status.replace("_", " "))}</span>${escapeSessionsHtml(formatSessionsDuration(sessionsElapsedMs(node, nowMs)))}</span></div>`
    + live
    + `<div class="activity" title="${escapeSessionsHtml(node.activity)}">${escapeSessionsHtml(node.activity)}</div>`
    + (where ? `<div class="where" title="${escapeSessionsHtml(node.path ?? "")}">${escapeSessionsHtml(where)}</div>` : "")
    + `<div class="chips">${renderSessionsChips(node)}</div></article>`;
}

export function renderSessionsBoard(runs: SessionsViewRun[], nowMs: number, expanded: Record<string, boolean>): string {
  const running: string[] = [];
  const attention: string[] = [];
  const done: string[] = [];
  let doneCount = 0;
  for (const run of runs) {
    const finished: SessionsFlatNode[] = [];
    for (const item of flattenSessionsRun(run)) {
      const tone = sessionsStatusTone(item.node.status);
      if (tone === "working" || tone === "idle") running.push(renderSessionsCard(item, run, nowMs));
      else if (tone === "waiting" || tone === "failed") attention.push(renderSessionsCard(item, run, nowMs));
      else finished.push(item);
    }
    if (finished.length === 0) continue;
    doneCount += finished.length;
    const tokens = finished.reduce((sum, item) => sum + item.node.tokens, 0);
    const open = Boolean(expanded[run.runId]);
    const shown = open ? finished : finished.slice(0, 4);
    const rows = shown.map(({ node, depth }) => `<li class="tone-${sessionsStatusTone(node.status)}" data-session="${escapeSessionsHtml(node.id)}" title="${escapeSessionsHtml(node.activity)}">`
      + `<span class="done-name" style="padding-left:${Math.min(depth, 4) * 12}px">${depth > 0 ? '<span class="branch" aria-hidden="true">↳</span>' : ""}${escapeSessionsHtml(sessionsNodeTitle(node))}${node.status === "stopped" ? ' <span class="muted">stopped</span>' : ""}</span>`
      + `<span class="done-meta">${escapeSessionsHtml(formatSessionsDuration(sessionsElapsedMs(node, nowMs)))}</span></li>`).join("");
    const more = finished.length > 4
      ? `<li><button class="link" data-expand="${escapeSessionsHtml(run.runId)}">${open ? "Show less" : `+${finished.length - 4} more`}</button></li>`
      : "";
    done.push(`<section class="done-run"><header><strong title="${escapeSessionsHtml(run.directory ?? run.runId)}">${escapeSessionsHtml(sessionsRunLabel(run))}</strong><span>${finished.length}${tokens ? ` · ${escapeSessionsHtml(formatSessionsTokens(tokens))}` : ""}</span></header><ul>${rows}${more}</ul></section>`);
  }
  const column = (key: string, label: string, count: number, body: string, empty: string) =>
    `<section class="column column-${key}" aria-label="${label}"><h2><span><span class="dot" aria-hidden="true"></span>${label}</span><span class="count">${count}</span></h2>${body || `<div class="placeholder">${empty}</div>`}</section>`;
  return `<div class="board">`
    + column("running", "Running", running.length, running.join(""), "No agent is running.")
    + column("attention", "Needs attention", attention.length, attention.join(""), "Nothing failed or waiting.")
    + column("done", "Done", doneCount, done.join(""), "Nothing finished yet.")
    + `</div>`;
}

export function renderSessionsMap(runs: SessionsViewRun[], nowMs: number, selected: string | null): string {
  const VIEW = 860;
  const GAP = 28;
  const TOP = 40;
  const STEP = 84;
  const leaves = (node: SessionsViewNode): number => node.children.length ? node.children.reduce((sum, child) => sum + leaves(child), 0) : 1;
  const depthOf = (node: SessionsViewNode): number => node.children.length ? 1 + Math.max(...node.children.map(depthOf)) : 0;
  const clusters = runs.map((run) => {
    const single = run.roots.length === 1 ? run.roots[0] : null;
    const ring0 = single ? single.children : run.roots;
    const total = Math.max(1, ring0.reduce((sum, node) => sum + leaves(node), 0));
    const depth = ring0.length ? Math.max(...ring0.map(depthOf)) : 0;
    const ring = Math.max(single && !ring0.length ? 0 : 90, (total * 96) / (2 * Math.PI));
    const placed: Array<{ node: SessionsViewNode; x: number; y: number; r: number; angle: number; parent: string | null; label: string }> = [];
    const radiusOf = (node: SessionsViewNode) => Math.min(26, 6 + Math.sqrt(node.tokens / 1000) * 0.45);
    const place = (list: SessionsViewNode[], start: number, span: number, level: number, parent: string | null) => {
      const titles = list.map(sessionsNodeTitle);
      const prefixOf = (index: number) => titles.reduce((best, other, at) => {
        if (at === index) return best;
        const shared = sessionsSharedPrefix([titles[index], other]);
        return shared.length > best.length ? shared : best;
      }, "");
      const weight = list.reduce((sum, node) => sum + leaves(node), 0) || 1;
      let cursor = start;
      for (const [index, node] of list.entries()) {
        const share = (span * leaves(node)) / weight;
        const angle = cursor + share / 2;
        const radius = ring + level * STEP;
        const title = titles[index];
        const prefix = prefixOf(index);
        const rest = prefix.length >= 8 ? title.slice(prefix.length) : title;
        placed.push({ node, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, r: radiusOf(node), angle, parent, label: rest.length > 22 ? `${rest.slice(0, 21)}…` : rest });
        place(node.children, cursor, share, level + 1, node.id);
        cursor += share;
      }
    };
    if (single) placed.push({ node: single, x: 0, y: 0, r: Math.max(12, radiusOf(single)), angle: 0, parent: null, label: "" });
    place(ring0, -Math.PI / 2, 2 * Math.PI, 0, single ? single.id : null);
    const extent = (ring0.length ? ring + Math.max(0, depth) * STEP : 30) + 96;
    return { run, single, placed, extent, cx: 0, cy: 0 };
  });

  let x = 0, y = 0, rowHeight = 0, width = 0;
  for (const cluster of clusters) {
    const size = cluster.extent * 2;
    if (x > 0 && x + size > VIEW) { y += rowHeight + GAP; x = 0; rowHeight = 0; }
    cluster.cx = x + cluster.extent;
    cluster.cy = y + TOP + cluster.extent;
    x += size + GAP;
    rowHeight = Math.max(rowHeight, size + TOP);
    width = Math.max(width, x - GAP);
  }
  const height = y + rowHeight;
  const n = (value: number) => Math.round(value * 10) / 10;

  let focus: SessionsFlatNode | null = null;
  let focusRun: SessionsViewRun | null = null;
  for (const run of runs) for (const item of flattenSessionsRun(run)) {
    if (item.node.id === selected || (!selected && !focus && item.node.active)) { focus = item; focusRun = run; }
  }

  const svg = clusters.map((cluster) => {
    const { cx, cy, run } = cluster;
    const byId = new Map(cluster.placed.map((item) => [item.node.id, item]));
    const edges = cluster.placed.map((item) => {
      const from = item.parent ? byId.get(item.parent) : null;
      const fx = from ? from.x : 0;
      const fy = from ? from.y : 0;
      if (!from && cluster.single) return "";
      return `<line class="edge tone-${sessionsStatusTone(item.node.status)}" x1="${n(cx + fx)}" y1="${n(cy + fy)}" x2="${n(cx + item.x)}" y2="${n(cy + item.y)}"/>`;
    }).join("");
    const hub = cluster.single ? "" : `<rect class="hub" x="${n(cx - 13)}" y="${n(cy - 13)}" width="26" height="26" rx="7"/>`;
    const count = run.active > 0 ? `${run.active} of ${run.total} running` : `${run.total} finished`;
    const head = `<circle class="cluster" cx="${n(cx)}" cy="${n(cy)}" r="${n(cluster.extent - 18)}"/>`
      + `<text class="run-label" x="${n(cx)}" y="${n(cy - cluster.extent - 6)}"><title>${escapeSessionsHtml(run.directory ?? run.runId)}</title>${escapeSessionsHtml(sessionsRunLabel(run))}</text>`
      + `<text class="run-count${run.active > 0 ? " live" : ""}" x="${n(cx)}" y="${n(cy - cluster.extent + 9)}">${escapeSessionsHtml(count)}</text>`;
    const nodes = cluster.placed.map((item) => {
      const { node } = item;
      const tone = sessionsStatusTone(node.status);
      const px = n(cx + item.x);
      const py = n(cy + item.y);
      const tip = [sessionsNodeTitle(node), node.status.replace("_", " "), formatSessionsDuration(sessionsElapsedMs(node, nowMs)), formatSessionsTokens(node.tokens), node.activity].filter(Boolean).join(" · ");
      const isSelected = focus?.node.id === node.id;
      return `<g class="mnode tone-${tone}${isSelected ? " selected" : ""}" data-select="${escapeSessionsHtml(node.id)}" tabindex="0" role="button" aria-label="${escapeSessionsHtml(`${sessionsNodeTitle(node)}, ${node.status}`)}"><title>${escapeSessionsHtml(tip)}</title>`
        + (isSelected ? `<circle class="ring" cx="${px}" cy="${py}" r="${n(item.r + 6)}"/>` : "")
        + (tone === "working" ? `<circle class="halo" cx="${px}" cy="${py}" r="${n(item.r)}"/>` : "")
        + `<circle class="body" cx="${px}" cy="${py}" r="${n(item.r)}"/>`
        + (item.label ? (() => {
          const cos = Math.cos(item.angle);
          const sin = Math.sin(item.angle);
          const anchor = cos > 0.35 ? "start" : cos < -0.35 ? "end" : "middle";
          const lx = px + cos * (item.r + 6);
          const ly = py + sin * (item.r + 6) + (anchor !== "middle" ? 3.5 : sin > 0 ? 10 : -3);
          return `<text x="${n(lx)}" y="${n(ly)}" text-anchor="${anchor}">${escapeSessionsHtml(item.label)}</text>`;
        })() : "")
        + `</g>`;
    }).join("");
    return head + edges + hub + nodes;
  }).join("");

  const detail = focus && focusRun
    ? `<span class="tag tone-${sessionsStatusTone(focus.node.status)}"><span class="dot" aria-hidden="true"></span>${escapeSessionsHtml(focus.node.status.replace("_", " "))} · ${escapeSessionsHtml(formatSessionsDuration(sessionsElapsedMs(focus.node, nowMs)))}</span>`
      + `<h2>${escapeSessionsHtml(sessionsNodeTitle(focus.node))}</h2>`
      + `<code class="sid">${escapeSessionsHtml(focus.node.id)} · ${escapeSessionsHtml(sessionsRunLabel(focusRun))}</code>`
      + (focus.parent ? `<p class="muted">↳ dispatched by ${escapeSessionsHtml(sessionsNodeTitle(focus.parent))}</p>` : "")
      + `<div class="chips">${renderSessionsChips(focus.node)}</div>`
      + `<h3>Activity</h3><div class="activity tone-${sessionsStatusTone(focus.node.status)}">${escapeSessionsHtml(focus.node.activity || "—")}</div>`
      + ((focus.node.branch || focus.node.path) ? `<h3>Where</h3><code class="where-full">${escapeSessionsHtml(focus.node.branch || focus.node.path)}</code>` : "")
    : `<p class="muted">Select a node to inspect it.</p>`;

  return `<div class="map"><div class="map-canvas"><svg viewBox="-80 0 ${Math.max(width, 480) + 160} ${Math.max(height, 240)}" role="group" aria-label="Sessions graph: each run is a cluster, each session a node sized by tokens">${svg}</svg>`
    + `<div class="legend"><span class="tone-working"><span class="dot"></span>working</span><span class="tone-waiting"><span class="dot"></span>waiting</span><span class="tone-done"><span class="dot"></span>done</span><span class="tone-failed"><span class="dot"></span>failed</span><span class="muted">size = tokens · line = dispatched by</span></div></div>`
    + `<aside class="map-detail" aria-live="polite">${detail}</aside></div>`;
}

export function renderSessionsTimeline(runs: SessionsViewRun[], nowMs: number, windowMinutes: number): string {
  const span = windowMinutes * 60_000;
  const start = nowMs - span;
  const tick = (fraction: number) => {
    const minutes = Math.round(windowMinutes * (1 - fraction));
    if (minutes === 0) return "now";
    return minutes >= 120 && minutes % 60 === 0 ? `−${minutes / 60}h` : `−${minutes}m`;
  };
  const windows = [15, 60, 360, 1440].map((minutes) => `<button data-window="${minutes}" aria-pressed="${minutes === windowMinutes}">${minutes < 60 ? `${minutes}m` : `${minutes / 60}h`}</button>`).join("");
  let olderRuns = 0;
  const groups = runs.map((run) => {
    let older = 0;
    const rows = flattenSessionsRun(run).map(({ node, depth }) => {
      const begin = Date.parse(node.createdAt);
      const end = node.active ? nowMs : Date.parse(node.completedAt || node.updatedAt);
      if (end < start) { older += 1; return ""; }
      const left = Math.max(0, (begin - start) / span) * 100;
      const right = Math.min(1, (end - start) / span) * 100;
      const tone = sessionsStatusTone(node.status);
      const clipped = begin < start;
      const meta = [formatSessionsDuration(end - begin), formatSessionsTokens(node.tokens)].filter(Boolean).join(" · ");
      return `<div class="tl-row tone-${tone}" data-session="${escapeSessionsHtml(node.id)}">`
        + `<div class="tl-name" style="padding-left:${16 + Math.min(depth, 4) * 14}px"><span class="dot" aria-hidden="true"></span>${depth > 0 ? '<span class="branch" aria-hidden="true">↳</span>' : ""}<span class="tl-title" title="${escapeSessionsHtml(sessionsNodeTitle(node))}">${escapeSessionsHtml(sessionsNodeTitle(node))}</span>${node.role ? `<span class="chip role">${escapeSessionsHtml(node.role)}</span>` : ""}</div>`
        + `<div class="tl-track"><div class="tl-bar${clipped ? " clipped" : ""}" style="left:${left.toFixed(2)}%;width:${Math.max(right - left, 0.4).toFixed(2)}%" title="${escapeSessionsHtml(`${sessionsNodeTitle(node)} · ${node.status} · ${node.activity}`)}"></div>`
        + (node.active || tone === "failed" ? `<span class="tl-note" style="${right > 60 ? `right:${(100 - left + 0.8).toFixed(2)}%` : `left:${(right + 0.8).toFixed(2)}%`}">${escapeSessionsHtml(node.activity)}</span>` : "")
        + `</div><div class="tl-meta">${escapeSessionsHtml(meta)}</div></div>`;
    }).join("");
    const olderRow = older ? `<div class="tl-row tl-older"><div class="tl-name">${older} older than this window</div><div class="tl-track"></div><div class="tl-meta"></div></div>` : "";
    if (!rows) { if (older) olderRuns += 1; return ""; }
    return `<div class="tl-group"><div class="tl-head"><strong title="${escapeSessionsHtml(run.directory ?? run.runId)}">${escapeSessionsHtml(sessionsRunLabel(run))}</strong><span>${run.active > 0 ? `${run.active} of ${run.total} running` : `${run.total} finished`}</span></div>${rows}${olderRow}</div>`;
  }).join("");
  const axis = [0, 0.25, 0.5, 0.75].map((fraction) => `<span style="left:${fraction * 100}%">${tick(fraction)}</span>`).join("") + `<span class="now">now</span>`;
  return `<div class="timeline"><div class="tl-toolbar"><span class="muted">Window</span><div class="segmented" role="group" aria-label="Time window">${windows}</div></div>`
    + `<div class="tl-scroll"><div class="tl-table"><div class="tl-row tl-axis"><div class="tl-name">Session</div><div class="tl-track">${axis}</div><div class="tl-meta">Time · tokens</div></div>${groups || '<div class="placeholder">Nothing ran in this window.</div>'}</div></div>`
    + (olderRuns ? `<p class="hidden-note">${olderRuns} run${olderRuns === 1 ? "" : "s"} finished before this window.</p>` : "")
    + `</div>`;
}

export function renderSessionsTabs(view: SessionsView): string {
  return (["board", "map", "timeline"] as const).map((key) => `<button role="tab" data-view="${key}" aria-selected="${key === view}">${key === "board" ? "Board" : key === "map" ? "Map" : "Timeline"}</button>`).join("");
}

export function renderSessionsBody(snapshot: SessionsViewSnapshot, state: SessionsViewState, nowMs: number): string {
  const runs = snapshot.runs.filter((run) => state.showFinished || run.active > 0);
  const hidden = snapshot.runs.length - runs.length;
  if (runs.length === 0) {
    return `<div class="empty"><strong>No agent is running.</strong><span>${hidden > 0 ? `${hidden} finished run${hidden === 1 ? "" : "s"} hidden.` : "Start one with codedeck run or codedeck open."}</span></div>`;
  }
  const view = state.view ?? "board";
  const content = view === "map"
    ? renderSessionsMap(runs, nowMs, state.selected ?? null)
    : view === "timeline"
      ? renderSessionsTimeline(runs, nowMs, state.windowMinutes ?? 60)
      : renderSessionsBoard(runs, nowMs, state.expanded ?? {});
  const note = hidden > 0 ? `<p class="hidden-note">${hidden} finished run${hidden === 1 ? "" : "s"} hidden.</p>` : "";
  return content + note;
}

interface SessionsPageTarget {
  closest?(selector: string): { getAttribute(name: string): string | null } | null;
}

export interface SessionsPageEvent {
  target?: unknown;
  key?: string;
  preventDefault?(): void;
}

interface SessionsPageElement {
  innerHTML: string;
  textContent: string | null;
  hidden: boolean;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: SessionsPageEvent) => void): void;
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
  const tabs = environment.document.getElementById("sessions-views");
  const storedView = environment.storage?.getItem("codedeck.sessions.view");
  const storedWindow = Number(environment.storage?.getItem("codedeck.sessions.window"));
  const state: SessionsViewState & { view: SessionsView; windowMinutes: number; expanded: Record<string, boolean> } = {
    showFinished: environment.storage?.getItem("codedeck.sessions.finished") === "1",
    view: storedView === "map" || storedView === "timeline" ? storedView : "board",
    windowMinutes: [15, 60, 360, 1440].includes(storedWindow) ? storedWindow : 60,
    selected: null,
    expanded: {},
  };
  let snapshot: SessionsViewSnapshot | null = null;

  const paint = () => {
    if (toggle) toggle.setAttribute("aria-pressed", String(state.showFinished));
    if (tabs) tabs.innerHTML = renderSessionsTabs(state.view);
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

  const act = (event: SessionsPageEvent): boolean => {
    const target = event.target as SessionsPageTarget | undefined;
    const hit = (selector: string) => target?.closest?.(selector)?.getAttribute(selector.slice(1, -1)) ?? null;
    const view = hit("[data-view]");
    if (view === "board" || view === "map" || view === "timeline") {
      state.view = view;
      environment.storage?.setItem("codedeck.sessions.view", view);
    } else if (hit("[data-window]")) {
      state.windowMinutes = Number(hit("[data-window]"));
      environment.storage?.setItem("codedeck.sessions.window", String(state.windowMinutes));
    } else if (hit("[data-select]")) {
      state.selected = hit("[data-select]");
    } else if (hit("[data-expand]")) {
      const run = hit("[data-expand]") as string;
      state.expanded[run] = !state.expanded[run];
    } else {
      return false;
    }
    paint();
    return true;
  };

  toggle?.addEventListener("click", () => {
    state.showFinished = !state.showFinished;
    environment.storage?.setItem("codedeck.sessions.finished", state.showFinished ? "1" : "0");
    paint();
  });
  tabs?.addEventListener("click", act);
  body?.addEventListener("click", act);
  body?.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && (event.target as SessionsPageTarget | undefined)?.closest?.("[data-select]") && act(event)) {
      event.preventDefault?.();
    }
  });

  paint();
  environment.setInterval(() => { void refresh(); }, intervalMs);
  return { refresh, act, getState: () => ({ ...state, snapshot }) };
}

export interface SessionsPageOptions {
  pages?: WebPageLink[];
}

export function renderSessionsPage(options: SessionsPageOptions = {}): string {
  const behavior = [
    escapeSessionsHtml, formatSessionsDuration, formatSessionsTokens, sessionsHarnessName, sessionsStatusTone,
    sessionsNodeTitle, sessionsRunLabel, sessionsElapsedMs, flattenSessionsRun, sessionsSharedPrefix, renderSessionsChips,
    renderSessionsCard, renderSessionsBoard, renderSessionsMap, renderSessionsTimeline, renderSessionsTabs, renderSessionsBody, startSessionsPage,
  ].map((fn) => Function.prototype.toString.call(fn)).join("\n\n");
  const topbar = renderTopBar({
    pages: options.pages ?? [{ label: "Home", path: "/" }, { label: "Sessions", path: "/sessions" }],
    activePath: "/sessions",
    title: "Sessions",
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CodeDeck sessions</title><link rel="icon" href="${LOGO_FAVICON_HREF}"><style>${BRAND_CSS}
${SESSIONS_CSS}
</style></head><body>${topbar}<main><header class="page-header"><div><h1>Sessions</h1><p id="sessions-summary">Loading…</p></div><div class="page-actions"><div id="sessions-views" class="segmented" role="tablist" aria-label="View"></div><button id="sessions-finished" class="toggle" aria-pressed="false">Show finished</button></div></header><div id="sessions-error" class="error" role="alert" hidden></div><div id="sessions-body" aria-live="polite"></div></main><script>
${behavior}
const sessionsPage = startSessionsPage({fetch:(url)=>globalThis.fetch(url,{credentials:"same-origin"}),setInterval:(cb,ms)=>globalThis.setInterval(cb,ms),now:()=>Date.now(),document:globalThis.document,storage:globalThis.localStorage});
sessionsPage.refresh();
</script></body></html>`;
}

export const SESSIONS_CSS = `
.topbar{height:52px;display:flex;align-items:center;gap:24px;padding:0 28px;border-bottom:1px solid var(--border);background:var(--bg)}.brand{display:flex;align-items:center;gap:8px;color:var(--text);text-decoration:none;font-weight:600;font-size:15px;letter-spacing:-.3px}.brand svg{display:block}.topbar-title{font-size:13px;color:var(--text-muted);border-left:1px solid var(--border-strong);padding-left:18px}.topbar nav{display:flex;gap:20px;margin-left:auto}.topbar nav a{color:var(--text-faint);font-size:12px;text-decoration:none}.topbar nav a.active{color:var(--text);font-weight:550}
main{max-width:1360px;margin:0 auto;padding:24px 30px 60px}
.page-header{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:16px;margin-bottom:20px}.page-header h1{margin:0;font-size:22px;font-weight:600;letter-spacing:-.3px}.page-header p{margin:4px 0 0;color:var(--text-muted);font-size:12px}.page-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.segmented{display:flex;border:1px solid var(--border-strong);border-radius:7px;overflow:hidden}.segmented button{border:0;border-left:1px solid var(--border-strong);background:transparent;color:var(--text-muted);padding:7px 13px;font-size:12px;cursor:pointer}.segmented button:first-child{border-left:0}.segmented button[aria-selected="true"],.segmented button[aria-pressed="true"]{background:var(--surface-raised);color:var(--text)}.segmented button:hover{color:var(--text)}
.toggle{border:1px solid var(--border-strong);border-radius:7px;background:var(--surface);color:var(--text-muted);padding:7px 11px;font-size:12px;cursor:pointer}.toggle[aria-pressed="true"]{color:var(--text);border-color:var(--blue);background:#04142b}
.error{margin:0 0 14px;padding:10px 12px;border:1px solid #65363a;border-radius:6px;background:#1c0d0e;color:#f2a5a7;font-size:12px}[hidden]{display:none!important}
.muted{color:var(--text-faint)}.dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--neutral)}
.tone-working .dot,.tone-working.dot{background:var(--success)}.tone-waiting .dot{background:#f5a524}.tone-idle .dot{background:var(--blue-4)}.tone-done .dot{background:var(--neutral-dark)}.tone-failed .dot{background:var(--error)}
.chips{display:flex;flex-wrap:wrap;gap:5px}.chip{font:10.5px var(--font-mono);border:1px solid var(--border-strong);border-radius:99px;padding:1px 7px;color:var(--text-muted);background:var(--bg)}.chip.model{color:var(--text)}.chip.role{color:var(--blue-2);border-color:#1e3a8a}
.harness-claude{color:#f0a37e;border-color:#5c3424}.harness-codex{color:#b9c2ff;border-color:#33386b}.harness-opencode{color:#9be3c5;border-color:#1f4d3c}.harness-omp{color:#e6c07b;border-color:#5a4720}.harness-grok{color:#e5e5e5}.harness-antigravity{color:#c4b5fd;border-color:#3f2f75}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px;align-items:start}
.column{display:flex;flex-direction:column;gap:10px;min-width:0}.column>h2{display:flex;justify-content:space-between;align-items:center;margin:0 0 2px;font-size:12px;font-weight:500;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em}.column>h2>span:first-child{display:flex;align-items:center;gap:8px}.column>h2 .count{font:12px var(--font-mono)}
.column-running>h2 .dot{background:var(--success)}.column-attention>h2 .dot{background:var(--error)}.column-done>h2 .dot{background:var(--neutral-dark)}
.placeholder{border:1px dashed var(--border);border-radius:10px;padding:18px;color:var(--text-faint);font-size:12px;text-align:center}
.card{border:1px solid var(--border-strong);border-radius:10px;background:var(--surface);padding:14px;display:flex;flex-direction:column;gap:9px;min-width:0}
.card.tone-working{border-color:#0f5132;background:#04100b}.card.tone-idle{border-color:#1e3a8a}.card.tone-failed{border-color:#5c1f22;background:#120607}.card.tone-waiting{border-color:#6b4a12;background:#130e04}
.card-head{display:flex;justify-content:space-between;gap:12px}.card-title{display:flex;flex-direction:column;gap:3px;min-width:0}.card-title strong{font-size:14px;font-weight:600;overflow-wrap:anywhere}.card-sub{font:11px var(--font-mono);color:var(--text-faint);overflow-wrap:anywhere}
.card-time{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:2px;font:11px var(--font-mono);color:var(--text-faint)}.status-word{color:var(--text-muted)}.tone-working .status-word{color:var(--success)}.tone-waiting .status-word{color:#f5a524}.tone-failed .status-word{color:var(--error)}
.activity{font:12px var(--font-mono);color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tone-working .activity{color:var(--text)}.tone-failed .activity{color:#f2a5a7;white-space:normal;line-height:1.5}.tone-waiting .activity{color:#f5c56b}
.where{font:10.5px var(--font-mono);color:var(--text-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sweep{height:2px;background:#0f2a1f;border-radius:2px;overflow:hidden}.sweep span{display:block;width:33%;height:100%;background:var(--success);animation:sweep 1.8s linear infinite}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(300%)}}
.done-run{border:1px solid var(--border);border-radius:10px;background:var(--surface);overflow:hidden}.done-run header{display:flex;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border);font-size:13px}.done-run header strong{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.done-run header span{flex:none;font:11px var(--font-mono);color:var(--text-faint)}
.done-run ul{list-style:none;margin:0;padding:5px 0}.done-run li{display:flex;justify-content:space-between;gap:10px;padding:5px 14px;font:12px var(--font-mono)}.done-run li:hover{background:var(--surface-hover)}.done-name{color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.done-meta{flex:none;color:var(--text-faint)}.branch{color:var(--neutral-dark);margin-right:5px}
.link{border:0;background:none;padding:0;color:var(--blue-4);font:inherit;cursor:pointer}
.map{display:flex;flex-wrap:wrap;gap:16px}.map-canvas{position:relative;flex:999 1 600px;min-width:0;border:1px solid var(--border);border-radius:12px;background-color:#050505;background-image:radial-gradient(#1a1a1a 1px,transparent 1px);background-size:20px 20px;padding:16px 16px 56px}
.map-canvas svg{display:block;width:100%;height:auto;font-family:var(--font-mono)}
.map .cluster{fill:#0a0a0a;stroke:var(--border);stroke-dasharray:4 4}.map .hub{fill:var(--surface-raised);stroke:var(--neutral-dark)}.map .edge{stroke:var(--border-strong);stroke-width:1.5}.map .edge.tone-failed{stroke:#5c1f22}.map .edge.tone-working{stroke:#0f5132}
.map .run-label{fill:var(--text);font-size:12px;text-anchor:middle}.map .run-count{fill:var(--text-faint);font-size:10px;text-anchor:middle}.map .run-count.live{fill:var(--success)}
.mnode{cursor:pointer;outline:none}.mnode text{fill:var(--text-muted);font-size:11px}.mnode .body{fill:#1f1f1f;stroke:var(--neutral)}.mnode:hover .body,.mnode:focus-visible .body{stroke:var(--text)}
.mnode.tone-working .body{fill:var(--success);stroke:var(--success)}.mnode.tone-working text{fill:var(--text)}.mnode.tone-idle .body{fill:#0b1a33;stroke:var(--blue-4)}.mnode.tone-waiting .body{fill:#2a1d05;stroke:#f5a524}.mnode.tone-failed .body{fill:#2a0d0f;stroke:var(--error);stroke-width:2}.mnode.tone-failed text{fill:#ff6b70}
.mnode .ring{fill:none;stroke:var(--blue);stroke-width:2}.mnode .halo{fill:none;stroke:var(--success);stroke-width:2;transform-box:fill-box;transform-origin:center;animation:halo 1.6s ease-out infinite}
@keyframes halo{from{transform:scale(1);opacity:.7}to{transform:scale(2.2);opacity:0}}
.legend{position:absolute;left:14px;bottom:12px;display:flex;flex-wrap:wrap;gap:14px;padding:7px 12px;background:var(--surface);border:1px solid var(--border);border-radius:8px;font-size:11px;color:var(--text-muted)}.legend>span{display:flex;align-items:center;gap:6px}
.map-detail{flex:1 1 280px;max-width:380px;border:1px solid var(--border);border-radius:12px;background:var(--surface);padding:18px;display:flex;flex-direction:column;gap:10px;align-self:flex-start;min-width:0}.map-detail h2{margin:4px 0 0;font-size:17px;font-weight:600;overflow-wrap:anywhere}.map-detail h3{margin:8px 0 0;font-size:11px;font-weight:500;color:var(--text-faint);text-transform:uppercase;letter-spacing:.06em}.map-detail p{margin:0;font-size:12px}.map-detail .activity{white-space:normal;overflow-wrap:anywhere;line-height:1.5}
.sid{font:11px var(--font-mono);color:var(--text-faint);overflow-wrap:anywhere}.where-full{font:11px var(--font-mono);color:var(--text-muted);overflow-wrap:anywhere}
.tag{align-self:flex-start;display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:99px;background:var(--surface-raised);font:11px var(--font-mono);color:var(--text-muted)}.tag.tone-working{background:#052e22;color:#34d399}.tag.tone-failed{background:#2a0d0f;color:#ff6b70}.tag.tone-waiting{background:#2a1d05;color:#f5c56b}
.timeline{display:flex;flex-direction:column;gap:12px}.tl-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:10px;font-size:12px}
.tl-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:12px;background:#050505}.tl-table{min-width:900px}
.tl-row{display:grid;grid-template-columns:270px minmax(0,1fr) 180px;align-items:center;min-height:38px;border-bottom:1px solid #141414}.tl-row:last-child{border-bottom:0}
.tl-name{display:flex;align-items:center;gap:8px;padding:0 16px;min-width:0;font-size:12.5px}.tl-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted)}.tl-row.tone-working .tl-title,.tl-row.tone-failed .tl-title{color:var(--text)}
.tl-track{position:relative;align-self:stretch;border-left:1px solid #141414;background-image:linear-gradient(90deg,#141414 1px,transparent 1px);background-size:25% 100%}
.tl-bar{position:absolute;top:50%;height:12px;margin-top:-6px;min-width:4px;border-radius:3px;background:var(--neutral-dark)}.tone-working .tl-bar{background:var(--success)}.tone-idle .tl-bar{background:var(--blue-4)}.tone-waiting .tl-bar{background:#f5a524}.tone-failed .tl-bar{background:#3a1214;border:1px solid var(--error)}.tl-bar.clipped{border-top-left-radius:0;border-bottom-left-radius:0;border-left:2px dashed var(--text-faint)}
.tl-note{position:absolute;top:50%;transform:translateY(-50%);max-width:45%;font:11px var(--font-mono);color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tone-working .tl-note{color:#34d399}.tone-failed .tl-note{color:#ff6b70}
.tl-meta{padding:0 16px;text-align:right;white-space:nowrap;font:11.5px var(--font-mono);color:var(--text-faint)}
.tl-row.tone-working{background:#04100b}.tl-row.tone-failed{background:#0f0607}
.tl-axis{min-height:32px;font:11px var(--font-mono);color:var(--text-faint);text-transform:uppercase;letter-spacing:.04em;border-bottom:1px solid var(--border)}.tl-axis .tl-track span{position:absolute;top:50%;transform:translateY(-50%);padding-left:5px;text-transform:none}.tl-axis .tl-track .now{right:6px;color:var(--success)}
.tl-head{display:flex;justify-content:space-between;gap:10px;padding:8px 16px;background:var(--surface);border-bottom:1px solid var(--border);font-size:12px}.tl-head span{font:11px var(--font-mono);color:var(--text-faint)}
.tl-older .tl-name{color:var(--text-faint);font-size:11.5px}
.empty{display:flex;flex-direction:column;gap:6px;align-items:center;padding:60px 20px;border:1px dashed var(--border-strong);border-radius:10px;color:var(--text-muted);font-size:13px}.empty strong{color:var(--text);font-size:14px}
.hidden-note{color:var(--text-faint);font-size:11px;text-align:center}
@media (prefers-reduced-motion: reduce){.sweep span,.mnode .halo{animation:none}}
@media(max-width:640px){main{padding:14px 12px 36px}.topbar{padding:0 14px;gap:12px}.map-detail{max-width:none}}
`;
