import { BRAND_CSS, LOGO_FAVICON_HREF, renderLogoSvg } from "./brand.js";
import { icon, type IconName } from "./icons.js";

export const SHELL_DESTINATIONS = [
  { label: "Now", path: "/", icon: "inbox", count: "needsYou" },
  { label: "Runs", path: "/runs", icon: "layers", count: "runningRuns" },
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
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 16px 0 0; }
.btn { display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: none; color: var(--text); font-weight: 500; cursor: pointer; }
.btn:hover { background: var(--surface-hover); }
.btn.primary { border-color: var(--text); background: var(--text); color: var(--on-primary); }
.btn.danger { color: var(--red); }
.btn:disabled { opacity: 0.5; cursor: default; }
.notice { margin: 0; color: var(--text-muted); font-size: 13px; }
.notice.error { color: var(--red); }
.section-label { margin: 32px 0 8px; color: var(--text-dim); font-size: 13px; font-weight: 500; }
.lines { margin: 0; padding: 0; list-style: none; }
.lines li { display: flex; gap: 12px; padding: 9px 0; border-top: 1px solid var(--hairline); font-size: 13px; }
.lines .when { flex: none; width: 64px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
.lines .what { flex: none; width: 120px; color: var(--text-muted); }
.lines .arg { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono); font-size: 12px; }
.mono { font-family: var(--font-mono); font-size: 12px; }
.empty { padding: 12px 20px; color: var(--text-muted); font-size: 13px; }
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
        set("[data-daemon]", "Daemon running \\u00b7 " + state.harnesses.detected + "/" + state.harnesses.total + " harnesses");
      })
      .catch(function () {
        set("[data-daemon]", "Daemon not reachable");
      });
  }
  refresh();
  setInterval(refresh, 10000);
})();
`;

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
