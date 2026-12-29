import { BRAND_CSS, LOGO_FAVICON_HREF, renderLogoSvg } from "./brand.js";
import { icon, type IconName } from "./icons.js";
import { renderHarnessSprite } from "./setup-icons.js";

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
.sidebar .sidebar-foot { display: flex; flex-direction: column; gap: 10px; margin: auto 0 0; padding: 12px 0 0; }
.sidebar .daemon { margin: 0; padding: 0 10px; color: var(--text-dim); font-size: 12px; line-height: 18px; }
.sidebar .quota { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 0 5px; }
.sidebar .quota:empty { display: none; }
.quota-icon { position: relative; display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: var(--surface-hover); color: var(--text-dim); cursor: pointer; transition: background-color 140ms ease; }
.quota-icon:hover, .quota-icon[aria-expanded="true"] { background: var(--control-line); }
.quota-icon .quota-ring { position: absolute; inset: 0; width: 28px; height: 28px; pointer-events: none; }
.quota-ring .quota-track { fill: none; stroke: var(--line); stroke-width: 2; }
.quota-ring .quota-arc { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
.quota-icon.tone-green { color: var(--green); }
.quota-icon.tone-amber { color: var(--amber); }
.quota-icon.tone-red { color: var(--red); }
.quota-icon.tone-red .quota-track { stroke: color-mix(in srgb, var(--red) 35%, var(--line)); }
.quota-logo { display: inline-flex; align-items: center; justify-content: center; flex: none; color: var(--text-muted); }
.quota-logo svg { display: block; width: 14px; height: 14px; }
.quota-icon .quota-logo { position: relative; }
.quota-pop { position: fixed; z-index: 45; width: 320px; max-width: calc(100% - 16px); max-height: calc(100% - 16px); overflow: auto; padding: 16px; border: 1px solid var(--control-line); border-radius: 12px; background: var(--surface-raised); box-shadow: 0 12px 32px color-mix(in srgb, var(--bg) 75%, transparent); }
.quota-head { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; font-size: 14px; font-weight: 600; }
.quota-head .quota-logo { width: 26px; height: 26px; border-radius: var(--radius-control); background: var(--surface-hover); color: var(--text); }
.quota-head .quota-logo svg { width: 16px; height: 16px; }
.quota-cooldown { margin-top: 12px; color: var(--red); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.quota-row { display: grid; grid-template-columns: 44px minmax(0, 1fr) 65px 58px; align-items: center; gap: 8px; font-size: 12px; line-height: 18px; white-space: nowrap; }
.quota-row + .quota-row { margin-top: 10px; }
.quota-label { color: var(--text-muted); }
.quota-left { font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
.quota-left.tone-green { color: var(--green); }
.quota-left.tone-amber { color: var(--amber); }
.quota-left.tone-red { color: var(--red); }
.quota-bar { height: 6px; border-radius: 3px; background: var(--control-line); overflow: hidden; }
.quota-bar i { display: block; height: 100%; border-radius: 3px; }
.quota-bar i.tone-green { background: var(--green); }
.quota-bar i.tone-amber { background: var(--amber); }
.quota-bar i.tone-red { background: var(--red); }
.quota-reset { color: var(--text-dim); font-size: 11px; text-align: right; font-variant-numeric: tabular-nums; }
.quota-foot { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--line); color: var(--text-dim); font-size: 11px; line-height: 15px; }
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
/* A heading that folds its section: the chevron points down while it is open. */
.fold { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 24px; margin: 0; padding: 0; border: 0; border-radius: var(--radius-control); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: color 140ms ease; }
.fold:hover { color: var(--text); }
.fold .icon { color: var(--text-dim); }
.fold .icon svg { transition: transform 160ms ease; }
.fold[aria-expanded="true"] .icon svg { transform: rotate(90deg); }
.fold .fold-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fold .fold-count { color: var(--text-dim); font-weight: 400; font-variant-numeric: tabular-nums; }
.group-label .fold { display: flex; width: 100%; }
.group-label .fold .fold-label { flex: 1; }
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
  /* One compact bar that stays on top: the logo, then the destinations in a row that scrolls sideways. */
  .sidebar { position: sticky; top: 0; z-index: 20; flex-direction: row; align-items: center; gap: 4px; padding: 6px 8px; background: var(--bg); }
  .sidebar .brand { flex: none; padding: 0 6px; }
  .sidebar .brand span, .sidebar .new-run, .sidebar .sidebar-foot { display: none; }
  .sidebar nav { flex: 1; flex-direction: row; min-width: 0; padding: 4px 4px; overflow-x: auto; scrollbar-width: none; }
  .sidebar nav a { flex: none; height: 36px; padding: 0 10px; }
  .sidebar nav .count { margin-left: 2px; }
  /* A row picked in the list scrolls the detail to the top, clear of the bar. */
  .detail-col { scroll-margin-top: 64px; }
}
`;

/** Fills the sidebar counts, quota icons and the daemon line from /api/shell, on load and every 10 s. */
export const SHELL_SCRIPT = `
(function () {
  var HARNESS_NAMES = { claude: "Claude", codex: "Codex", opencode: "OpenCode", omp: "OMP", antigravity: "Antigravity", grok: "Grok" };
  var quotaEl = document.querySelector("[data-quota]");
  var quotaPop = document.querySelector("#quota-popover");
  var sidebar = document.querySelector(".sidebar");
  var quotaEntries = new Map();
  var activeQuota = null;
  var pinned = false;
  var hoverTimer, closeTimer;
  var lastCardMarkup = "";
  function set(selector, value) {
    var element = document.querySelector(selector);
    if (element) element.textContent = value;
  }
  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (character) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] || character;
    });
  }
  function tone(left) {
    if (left < 10) return "red";
    if (left < 25) return "amber";
    return "green";
  }
  function percentLeft(window, now) {
    if (!window) return null;
    var used = Number(window.usedPercent);
    if (!isFinite(used)) used = 0;
    used = Math.max(0, Math.min(100, used));
    var resetsMs = Number(window.resetsAt) * 1000;
    if (isFinite(resetsMs) && resetsMs <= now) return 100;
    return Math.max(0, Math.min(100, 100 - used));
  }
  function compactDuration(seconds) {
    if (!isFinite(seconds) || seconds <= 0) return "now";
    var days = Math.floor(seconds / 86400);
    var hours = Math.floor((seconds % 86400) / 3600);
    var minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return days + "d " + hours + "h";
    if (hours > 0) return hours + "h " + minutes + "m";
    if (minutes > 0) return minutes + "m";
    return "<1m";
  }
  function age(iso, now) {
    var then = Date.parse(iso);
    if (!isFinite(then)) return "";
    var seconds = Math.max(0, Math.round((now - then) / 1000));
    if (seconds < 60) return seconds + "s";
    if (seconds < 3600) return Math.floor(seconds / 60) + "m";
    if (seconds < 86400) return Math.floor(seconds / 3600) + "h";
    return Math.floor(seconds / 86400) + "d";
  }
  function harnessName(harness) {
    return HARNESS_NAMES[harness] || harness;
  }
  function harnessIcon(harness, size) {
    return '<svg width="' + size + '" height="' + size + '" aria-hidden="true" focusable="false"><use href="#hi-' + esc(harness) + '"/></svg>';
  }
  function quotaWindowHtml(label, window, now) {
    if (!window) return "";
    var left = percentLeft(window, now);
    var color = tone(left);
    var resetsMs = Number(window.resetsAt) * 1000;
    var remaining = isFinite(resetsMs) ? compactDuration((resetsMs - now) / 1000) : "";
    return '<div class="quota-row">'
      + '<span class="quota-label">' + label + '</span>'
      + '<div class="quota-bar"><i class="tone-' + color + '" style="width:' + left + '%"></i></div>'
      + '<span class="quota-left tone-' + color + '">' + Math.round(left) + '% left</span>'
      + '<div class="quota-reset">' + esc(remaining) + '</div></div>';
  }
  function renderQuotaCard(item) {
    var now = Date.now();
    var windows = item.windows || {};
    var rows = quotaWindowHtml("5-hour", windows.fiveHour, now) + quotaWindowHtml("Weekly", windows.weekly, now);
    var cooldown = "";
    if (item.cooldown) {
      var until = Date.parse(item.cooldown.until);
      var back = isFinite(until) ? compactDuration((until - now) / 1000) : "";
      cooldown = '<div class="quota-cooldown">Usage limit' + (item.cooldown.provider ? ' on ' + esc(item.cooldown.provider) : '') + (back ? ' \\u00b7 back in ' + esc(back) : '') + (item.cooldown.reason ? ' \\u00b7 ' + esc(item.cooldown.reason) : '') + '</div>';
    }
    var updated = item.capturedAt ? age(item.capturedAt, now) : "";
    var foot = updated ? '<div class="quota-foot">updated ' + esc(updated) + ' ago</div>' : "";
    return '<div class="quota-head"><span class="quota-logo">' + harnessIcon(item.harness, 16) + '</span><strong id="quota-title">' + esc(harnessName(item.harness)) + '</strong></div>'
      + rows + cooldown + foot;
  }
  function positionQuota() {
    if (!activeQuota || quotaPop.hidden) return;
    var rect = activeQuota.button.getBoundingClientRect();
    var width = quotaPop.offsetWidth, height = quotaPop.offsetHeight;
    var viewportWidth = document.documentElement.clientWidth, viewportHeight = document.documentElement.clientHeight;
    var left = sidebar.getBoundingClientRect().right + 10;
    var top = rect.bottom - height;
    if (left + width > viewportWidth - 8) {
      left = rect.left;
      top = rect.top - height - 8;
      if (top < 8) top = rect.bottom + 8;
    }
    quotaPop.style.left = Math.max(8, Math.min(left, viewportWidth - width - 8)) + "px";
    quotaPop.style.top = Math.max(8, Math.min(top, viewportHeight - height - 8)) + "px";
  }
  function updateQuotaCard() {
    var markup = renderQuotaCard(activeQuota.item);
    if (markup !== lastCardMarkup) {
      quotaPop.innerHTML = markup;
      lastCardMarkup = markup;
    }
    quotaPop.hidden = false;
    positionQuota();
  }
  function clearQuotaTimers() {
    clearTimeout(hoverTimer);
    clearTimeout(closeTimer);
  }
  function closeQuota() {
    clearQuotaTimers();
    if (activeQuota) {
      activeQuota.button.setAttribute("aria-expanded", "false");
      activeQuota.button.removeAttribute("aria-describedby");
    }
    activeQuota = null;
    pinned = false;
    quotaPop.hidden = true;
  }
  function showQuota(entry, pin) {
    clearQuotaTimers();
    if (activeQuota !== entry) closeQuota();
    activeQuota = entry;
    pinned = pinned || pin;
    updateQuotaCard();
    entry.button.setAttribute("aria-expanded", "true");
    entry.button.setAttribute("aria-describedby", "quota-popover");
  }
  function scheduleQuotaClose() {
    clearQuotaTimers();
    if (activeQuota && !pinned && document.activeElement !== activeQuota.button) {
      // Give the pointer time to travel from the sidebar to the floating card.
      closeTimer = setTimeout(closeQuota, 300);
    }
  }
  function createQuotaEntry(harness) {
    var button = document.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("data-harness", harness);
    button.setAttribute("aria-controls", "quota-popover");
    button.setAttribute("aria-expanded", "false");
    var entry = { button: button, item: null, ringMarkup: "" };
    button.addEventListener("pointerenter", function () {
      clearQuotaTimers();
      if (activeQuota !== entry) hoverTimer = setTimeout(function () {
        if (quotaEntries.get(harness) === entry) showQuota(entry, false);
      }, 140);
    });
    button.addEventListener("pointerleave", scheduleQuotaClose);
    button.addEventListener("focus", function () { showQuota(entry, false); });
    button.addEventListener("blur", function () {
      if (activeQuota === entry && !pinned) closeQuota();
    });
    button.addEventListener("click", function () {
      if (activeQuota === entry && pinned) closeQuota();
      else showQuota(entry, true);
    });
    return entry;
  }
  function updateQuota(items) {
    var now = Date.now();
    items = (items || []).filter(function (item) {
      return item && (item.cooldown || (item.windows && (item.windows.fiveHour || item.windows.weekly)));
    });
    var visible = new Set(items.map(function (item) { return item.harness; }));
    quotaEntries.forEach(function (entry, harness) {
      if (visible.has(harness)) return;
      if (activeQuota === entry) closeQuota();
      entry.button.remove();
      quotaEntries.delete(harness);
    });
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var windows = item.windows || {};
      var lefts = [];
      var five = percentLeft(windows.fiveHour, now);
      var week = percentLeft(windows.weekly, now);
      if (five !== null) lefts.push(five);
      if (week !== null) lefts.push(week);
      var baseLeft = lefts.length ? Math.min.apply(null, lefts) : 100;
      var ringColor = item.cooldown ? "red" : tone(baseLeft);
      var ringLeft = item.cooldown ? 100 : baseLeft;
      var name = harnessName(item.harness);
      var label = item.cooldown
        ? name + " quota, usage limit"
        : name + " quota, " + Math.round(ringLeft) + "% left";
      var entry = quotaEntries.get(item.harness);
      if (!entry) {
        entry = createQuotaEntry(item.harness);
        quotaEntries.set(item.harness, entry);
      }
      entry.item = item;
      entry.button.className = "quota-icon tone-" + ringColor;
      entry.button.setAttribute("aria-label", label);
      var ringMarkup = '<svg class="quota-ring" width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><circle class="quota-track" cx="16" cy="16" r="14"/><circle class="quota-arc" cx="16" cy="16" r="14" pathLength="100" stroke-dasharray="' + ringLeft + ' 100" transform="rotate(-90 16 16)"/></svg>'
        + '<span class="quota-logo">' + harnessIcon(item.harness, 14) + '</span>';
      if (ringMarkup !== entry.ringMarkup) {
        entry.button.innerHTML = ringMarkup;
        entry.ringMarkup = ringMarkup;
      }
      if (quotaEl.children[i] !== entry.button) {
        quotaEl.insertBefore(entry.button, quotaEl.children[i] || null);
      }
    }
    if (activeQuota) updateQuotaCard();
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
        if (quotaEl && quotaPop) updateQuota(state.quota);
        // The harness count comes a few seconds after the first answer.
        if (state.harnesses) set("[data-daemon]", "Daemon running \\u00b7 " + state.harnesses.detected + "/" + state.harnesses.total + " harnesses");
        else { set("[data-daemon]", "Daemon running"); setTimeout(refresh, 2000); }
      })
      .catch(function () {
        set("[data-daemon]", "Daemon not reachable");
      });
  }
  if (quotaEl && quotaPop) {
    quotaPop.addEventListener("pointerenter", clearQuotaTimers);
    quotaPop.addEventListener("pointerleave", scheduleQuotaClose);
    document.addEventListener("click", function (event) {
      if (!quotaEl.contains(event.target) && !quotaPop.contains(event.target)) closeQuota();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeQuota();
    });
    document.addEventListener("scroll", positionQuota, true);
    window.addEventListener("resize", positionQuota);
  }
  // On a phone the destinations scroll sideways: start with the current one in view.
  var current = document.querySelector('.sidebar nav a[aria-current="page"]');
  if (current && current.scrollIntoView && window.matchMedia && window.matchMedia("(max-width: 767px)").matches) {
    current.scrollIntoView({ block: "nearest", inline: "center" });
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

function renderSidebar(active: ShellPath, includeSprite: boolean): string {
  const links = SHELL_DESTINATIONS.map((destination) => {
    const current = destination.path === active ? ' aria-current="page"' : "";
    const count = destination.count ? `<span class="count" data-count="${destination.count}"></span>` : "";
    return `<a href="${destination.path}"${current}>${icon(destination.icon)}<span>${destination.label}</span>${count}</a>`;
  }).join("");
  const sprite = includeSprite ? renderHarnessSprite() : "";
  return `<aside class="sidebar">${sprite}<a class="brand" href="/" aria-label="CodeDeck home">${renderLogoSvg(20)}<span>codedeck</span></a><span class="new-run" role="button" aria-disabled="true" title="Use codedeck run for now">${icon("plus")}<span>New run</span></span><nav aria-label="Main navigation">${links}</nav><div class="sidebar-foot"><div class="quota" data-quota></div><p class="daemon" data-daemon></p></div></aside>`;
}

export function renderShell(options: ShellOptions): string {
  const list = options.list === undefined ? "" : `<section class="list-col" aria-label="List">${options.list}</section>`;
  const page = options.script ? `<script>${options.script}</script>` : "";
  const pageMarkup = `${options.list ?? ""}${options.detail}`;
  const includeSprite = !pageMarkup.includes('id="hi-claude"');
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
<div class="shell${options.list === undefined ? " no-list" : ""}">${renderSidebar(options.active, includeSprite)}${list}<main class="detail-col">${options.detail}</main></div>
<div id="quota-popover" class="quota-pop" role="region" aria-labelledby="quota-title" hidden></div>
<script>${SHELL_SCRIPT}</script>${page}
</body>
</html>`;
}
