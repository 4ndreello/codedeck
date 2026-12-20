import { BRAND_CSS, LOGO_FAVICON_HREF, renderLogoSvg } from "./brand.js";
import { icon, type IconName } from "./icons.js";

export const SHELL_DESTINATIONS = [
  { label: "Now", path: "/", icon: "inbox", count: "needsYou" },
  { label: "Runs", path: "/runs", icon: "layers", count: "runningRuns" },
  { label: "Board", path: "/board", icon: "flow", count: null },
  { label: "Review", path: "/review", icon: "review", count: null },
  { label: "Usage", path: "/usage", icon: "chart", count: null },
  { label: "Setup", path: "/setup", icon: "sliders", count: null },
] as const satisfies readonly { label: string; path: string; icon: IconName; count: string | null }[];

export type ShellPath = (typeof SHELL_DESTINATIONS)[number]["path"];

export interface ShellOptions {
  active: ShellPath;
  title: string;
  /** Middle column. Omitted: the detail takes both columns. */
  list?: string;
  detail: string;
  css?: string;
  script?: string;
}

export const SHELL_CSS = `
html, body { height: 100%; }
body { font-size: 14px; line-height: 20px; }
a { color: inherit; text-decoration: none; }
.shell { display: grid; grid-template-columns: 224px minmax(320px, 440px) minmax(0, 1fr); height: 100vh; }
.shell.no-list { grid-template-columns: 224px minmax(0, 1fr); }
.sidebar { display: flex; flex-direction: column; gap: 4px; padding: 16px 12px; border-right: 1px solid var(--line); overflow-y: auto; }
.sidebar .brand { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 8px; font-weight: 600; letter-spacing: -0.02em; }
.sidebar .new-run { display: flex; align-items: center; gap: 8px; height: 36px; margin: 8px 0 12px; padding: 0 10px; border: 1px solid var(--control-line); border-radius: var(--radius-control); color: var(--text-dim); cursor: not-allowed; }
.sidebar nav { display: flex; flex-direction: column; gap: 2px; }
.sidebar nav a { display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 10px; border-radius: var(--radius-control); color: var(--text-muted); }
.sidebar nav a, .row, .btn, .field { transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 90ms ease, opacity 140ms ease; }
.sidebar nav a svg, .row .tile { transition: transform 180ms cubic-bezier(0.2, 0.7, 0.2, 1); }
.sidebar nav a:hover svg { transform: scale(1.08); }
.row:hover .tile { transform: scale(1.05); }
.row:active, .btn:active:not(:disabled), .sidebar nav a:active { transform: scale(0.985); }
a:focus-visible, button:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.row:focus-visible { outline-offset: -2px; }
.sidebar nav a:hover { background: var(--surface-hover); color: var(--text); }
.sidebar nav a[aria-current="page"] { background: var(--surface-selected); color: var(--text); }
.sidebar nav .count { margin-left: auto; color: var(--text-dim); font-size: 12px; font-variant-numeric: tabular-nums; }
.sidebar .daemon { margin: auto 0 0; padding: 12px 10px 0; color: var(--text-dim); font-size: 12px; line-height: 18px; }
.list-col { border-right: 1px solid var(--line); overflow-y: auto; }
.detail-col { min-width: 0; overflow-y: auto; }
.col-head { padding: 20px 20px 12px; }
.col-head h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: -0.03em; }
.col-head p { margin: 2px 0 0; color: var(--text-dim); font-size: 13px; }
.group-label { margin: 0; padding: 16px 20px 6px; color: var(--text-dim); font-size: 12px; font-weight: 500; }
.rows { display: flex; flex-direction: column; gap: 2px; padding: 0 8px; }
.row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 12px; border: 0; border-radius: var(--radius-tile); background: none; color: var(--text); text-align: left; cursor: pointer; }
.row:hover { background: var(--surface-hover); }
.row[aria-selected="true"] { background: var(--surface-selected); }
.row .text { flex: 1; min-width: 0; }
.row .title, .row .sub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .title { font-weight: 500; }
.row .sub { color: var(--text-muted); font-size: 13px; line-height: 18px; }
.row .figure { flex: none; color: var(--text-dim); font-size: 12px; font-variant-numeric: tabular-nums; }
.tile { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: var(--radius-tile); background: var(--tint-grey); color: var(--text-muted); }
.sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
.tag { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.tag .icon { color: var(--text-dim); }
.who { display: inline-flex; align-items: center; gap: 14px; color: var(--text-muted); }
.row .who .tag { min-width: 96px; }
.row .marks { display: inline-flex; flex: none; align-items: center; gap: 8px; color: var(--text-dim); }
.row .marks > span { display: inline-flex; }
.row .figure { min-width: 28px; text-align: right; }
.icon { display: inline-flex; flex: none; align-items: center; justify-content: center; }
.icon svg, .sidebar svg { display: block; flex: none; }
.tile.spin svg { animation: spin 900ms linear infinite; animation-delay: var(--spin-at, 0ms); }
.tile.large { width: 40px; height: 40px; border-radius: var(--radius-large); }
.tile.amber { background: var(--tint-amber); color: var(--amber); }
.tile.red { background: var(--tint-red); color: var(--red); }
.tile.green { background: var(--tint-green); color: var(--green); }
.tile.blue { background: var(--tint-blue); color: var(--link); }
.detail { padding: 32px 40px; max-width: 880px; }
.detail .kind { font-size: 13px; font-weight: 500; }
.kind.amber { color: var(--amber); } .kind.red { color: var(--red); } .kind.green { color: var(--green); } .kind.blue { color: var(--link); } .kind.grey { color: var(--text-muted); }
.detail h2 { margin: 4px 0 0; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.03em; }
.detail-head { display: flex; align-items: flex-start; gap: 16px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 16px 0 0; padding: 0; color: var(--text-muted); font-size: 13px; list-style: none; }
.meta li { display: inline-flex; align-items: center; gap: 6px; }
.body-text { margin: 24px 0 0; font-size: 15px; line-height: 24px; white-space: pre-wrap; overflow-wrap: anywhere; }
.field { display: block; width: 100%; min-height: 88px; margin: 20px 0 0; padding: 10px 12px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--bg); color: var(--text); resize: vertical; }
.field:hover { border-color: var(--text-dim); }
.field:focus { outline: none; border-color: var(--link); box-shadow: 0 0 0 3px color-mix(in srgb, var(--link) 22%, transparent); }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 16px 0 0; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 32px; padding: 0 12px 0 10px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--surface-hover); color: var(--text); font-size: 13px; line-height: 1; font-weight: 500; white-space: nowrap; cursor: pointer; }
.btn .icon { color: var(--text-muted); }
.btn.primary .icon, .btn.danger .icon { color: inherit; }
.btn:hover { background: var(--surface-selected); }
.btn:hover { border-color: var(--text-dim); }
.btn.primary { border-color: var(--text); background: var(--text); color: var(--on-primary); }
.btn.primary:hover { border-color: var(--text); opacity: 0.86; }
.btn.danger { border-color: color-mix(in srgb, var(--red) 30%, var(--control-line)); background: color-mix(in srgb, var(--red) 7%, transparent); color: var(--red); }
.btn.danger:hover { border-color: color-mix(in srgb, var(--red) 55%, transparent); background: var(--tint-red); }
.btn:disabled:hover { border-color: var(--control-line); background: var(--surface-hover); }
.btn.primary:disabled:hover { border-color: var(--text); background: var(--text); opacity: 0.5; }
.btn:disabled { opacity: 0.5; cursor: default; }
/* Segmented control: a few mutually exclusive choices (range, series, project). */
.segmented { display: inline-flex; flex-wrap: wrap; gap: 2px; max-width: 100%; padding: 2px; border: 1px solid var(--control-line); border-radius: var(--radius-control); }
.segmented button { max-width: 180px; height: 26px; padding: 0 10px; overflow: hidden; border: 0; border-radius: 4px; background: none; color: var(--text-muted); font-size: 13px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; transition: background-color 140ms ease, color 140ms ease; }
.segmented button:hover { color: var(--text); }
.segmented button[aria-pressed="true"] { background: var(--surface-selected); color: var(--text); }
.notice { margin: 0; color: var(--text-muted); font-size: 13px; }
.notice.error { color: var(--red); }
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.sk { display: block; flex: none; border-radius: 4px; background: linear-gradient(90deg, var(--hairline) 20%, var(--line) 50%, var(--hairline) 80%); background-size: 200% 100%; animation: shimmer 1500ms linear infinite; }
.tile.sk { border-radius: var(--radius-tile); }
.sk-row { pointer-events: none; }
.sk-row .text { display: flex; flex-direction: column; gap: 8px; }
.sk-lines { display: flex; flex-direction: column; margin: 0; }
.sk-lines > span { display: flex; align-items: center; gap: 12px; height: 36px; }
.sk-lines > span + span { box-shadow: 0 -1px 0 var(--hairline); }
.sk-meta { display: flex; gap: 16px; margin: 20px 0 0; }
.sk-group { margin: 22px 20px 12px; }
[data-daemon]:empty::before { content: ""; display: block; width: 150px; height: 10px; border-radius: 4px; background: var(--hairline); }
[data-count]:empty { display: inline-block; width: 14px; height: 10px; border-radius: 4px; background: var(--hairline); }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; margin: 32px 0 0; padding: 20px 0 0; border-top: 1px solid var(--line); }
.section-head h3 { min-width: 0; margin: 0; overflow: hidden; font-size: 16px; line-height: 24px; font-weight: 600; letter-spacing: -0.02em; text-overflow: ellipsis; white-space: nowrap; }
.section-head .actions { flex: none; margin: 0; }
.section-head + .meta { margin-top: 8px; }
.row .sub.command, .lines .arg.command { font-family: var(--font-mono); font-size: 12px; }
.row .sub.command::before, .lines .arg.command::before { content: "$ "; color: var(--text-dim); }
.section-label { margin: 32px 0 8px; color: var(--text-dim); font-size: 13px; font-weight: 500; }
.lines { margin: 0; padding: 0; list-style: none; }
.lines li { display: flex; align-items: center; gap: 12px; min-height: 36px; margin: 0 -10px; padding: 0 10px; border-radius: var(--radius-control); font-size: 13px; transition: background-color 140ms ease; }
.lines li + li { box-shadow: 0 -1px 0 var(--hairline); }
.lines li:hover { background: var(--surface-hover); }
.lines li.fresh { animation: arrive 1600ms ease-out; }
.lines .when { flex: none; width: 44px; color: var(--text-dim); font-family: var(--font-mono); font-size: 12px; }
.lines .what { display: inline-flex; flex: none; align-items: center; gap: 8px; width: 112px; overflow: hidden; color: var(--text-muted); white-space: nowrap; }
.lines .what .icon { color: var(--text-dim); }
.lines .arg { flex: 1; min-width: 0; overflow: hidden; color: var(--text-muted); text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono); font-size: 12px; }
.lines .arg.command { color: var(--text); }
.lines .arg.prose { color: var(--text); font-family: var(--font-sans); font-size: 13px; }
.mono { font-family: var(--font-mono); font-size: 12px; }
.empty { padding: 12px 20px; color: var(--text-muted); font-size: 13px; }
/* 220ms is ENTER_MS in console-client.ts. */
.enter { animation: rise 220ms cubic-bezier(0.2, 0.7, 0.2, 1) both; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
@keyframes arrive { from { background: var(--surface-selected); } 30% { background: var(--surface-selected); } }
@view-transition { navigation: auto; }
.sidebar { view-transition-name: sidebar; }
::view-transition-old(root), ::view-transition-new(root) { animation-duration: 160ms; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-delay: 0s !important; transition-duration: 0.01ms !important; }
  .tile.spin svg { animation-duration: 1800ms !important; }
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; }
}
@media (max-width: 767px) {
  .shell, .shell.no-list { grid-template-columns: minmax(0, 1fr); height: auto; }
  .sidebar, .list-col { border-right: 0; border-bottom: 1px solid var(--line); overflow: visible; }
  .detail-col { overflow: visible; }
  .detail { padding: 24px 20px; }
}
`;

/** Fills the sidebar counts and the daemon line from /api/shell, on load and every 10 s. */
export const SHELL_SCRIPT = `
(function () {
  function set(selector, value) {
    var element = document.querySelector(selector);
    if (element) element.textContent = value;
  }
  function refresh() {
    fetch("/api/shell", { credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) throw new Error("status " + response.status);
        return response.json();
      })
      .then(function (state) {
        set('[data-count="needsYou"]', String(state.needsYou));
        set('[data-count="runningRuns"]', String(state.runningRuns));
        // The harness count comes a few seconds after the first answer.
        if (state.harnesses) set("[data-daemon]", "Daemon running \\u00b7 " + state.harnesses.detected + "/" + state.harnesses.total + " harnesses");
        else { set("[data-daemon]", "Daemon running"); setTimeout(refresh, 2000); }
      })
      .catch(function () {
        set("[data-daemon]", "Daemon not reachable");
      });
  }
  refresh();
  setInterval(refresh, 10000);
})();
`;

function bar(width: string, height = 12): string {
  return `<span class="sk" style="width:${width};height:${height}px"></span>`;
}

/** Placeholder rows for the list column, shown until the first answer arrives. */
export function skeletonList(rows = 6): string {
  const widths = ["52%", "68%", "44%", "60%", "38%", "56%", "48%", "64%"];
  const row = (index: number) => `<div class="row sk-row"><span class="tile sk"></span><span class="text">${bar(widths[index % widths.length]!, 12)}${bar(widths[(index + 3) % widths.length]!, 10)}</span>${bar("20px", 10)}</div>`;
  return `<div aria-hidden="true"><div class="sk-group">${bar("72px", 10)}</div><div class="rows">${Array.from({ length: rows }, (_, index) => row(index)).join("")}</div></div><p class="sr-only">Loading</p>`;
}

/** Placeholder for the detail column: a heading, its meta line and a few event lines. */
export function skeletonDetail(): string {
  return `<div aria-hidden="true"><div class="detail-head"><span class="tile large sk"></span><div>${bar("64px", 10)}<span class="sk" style="width:260px;height:22px;margin-top:10px"></span></div></div><div class="sk-meta">${bar("96px", 10)}${bar("72px", 10)}${bar("120px", 10)}</div><div class="section-label">${bar("80px", 10)}</div>${skeletonLines(["62%", "48%", "70%", "36%", "55%"])}</div><p class="sr-only">Loading</p>`;
}

function skeletonLines(widths: string[]): string {
  const line = (width: string) => `<span>${bar("36px", 10)}${bar("72px", 10)}${bar(width, 10)}</span>`;
  return `<div class="sk-lines">${widths.map(line).join("")}</div>`;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function renderSidebar(active: ShellPath): string {
  const links = SHELL_DESTINATIONS.map((destination) => {
    const current = destination.path === active ? ' aria-current="page"' : "";
    const count = destination.count ? `<span class="count" data-count="${destination.count}"></span>` : "";
    return `<a href="${destination.path}"${current}>${icon(destination.icon)}<span>${destination.label}</span>${count}</a>`;
  }).join("");
  return `<aside class="sidebar"><a class="brand" href="/" aria-label="CodeDeck home">${renderLogoSvg(20)}<span>codedeck</span></a><span class="new-run" role="button" aria-disabled="true" title="Use codedeck run for now">${icon("plus")}<span>New run</span></span><nav aria-label="Main navigation">${links}</nav><p class="daemon" data-daemon></p></aside>`;
}

export function renderShell(options: ShellOptions): string {
  const list = options.list === undefined ? "" : `<section class="list-col" aria-label="List">${options.list}</section>`;
  const page = options.script ? `<script>${options.script}</script>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)} · CodeDeck</title>
<link rel="icon" href="${LOGO_FAVICON_HREF}">
<style>${BRAND_CSS}${SHELL_CSS}${options.css ?? ""}</style>
</head>
<body>
<div class="shell${options.list === undefined ? " no-list" : ""}">${renderSidebar(options.active)}${list}<main class="detail-col">${options.detail}</main></div>
<script>${SHELL_SCRIPT}</script>${page}
</body>
</html>`;
}
