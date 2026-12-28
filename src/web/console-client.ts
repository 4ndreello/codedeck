import { ICON_PATHS, ROLE_ICONS } from "./icons.js";
import { SETUP_HARNESS_ICONS } from "./setup-icons.js";

export interface PollEnvironment {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  document?: { hidden?: boolean; addEventListener?(type: string, listener: () => void): void };
}

export interface Poller {
  /** Runs at once (or joins the run in flight) and restarts the wait after it. */
  now(): Promise<void>;
  stop(): void;
}

/**
 * Runs `run`, then again `milliseconds` after each run settles, so a slow
 * answer never has a second request stacked behind it. A hidden tab does not
 * poll, and showing it again runs at once. With `wait`, the first run comes
 * after one period, for a page that loads itself first.
 *
 * Shipped to the browser as its source text, so it uses nothing from outside.
 */
export function poll(run: () => unknown, milliseconds: number, environment: PollEnvironment, wait = false): Poller {
  let timer: unknown;
  let running: Promise<void> | undefined;
  let stopped = false;
  const hidden = () => environment.document?.hidden === true;
  const schedule = () => {
    if (!stopped && !hidden()) timer = environment.setTimeout(() => { void tick(); }, milliseconds);
  };
  const tick = (): Promise<void> => {
    environment.clearTimeout(timer);
    timer = undefined;
    if (stopped || hidden()) return Promise.resolve();
    if (running) return running;
    running = Promise.resolve().then(() => run()).then(() => undefined, () => undefined).then(() => {
      running = undefined;
      schedule();
    });
    return running;
  };
  environment.document?.addEventListener?.("visibilitychange", () => {
    if (!hidden()) void tick();
  });
  if (wait) schedule();
  else void tick();
  return {
    now: tick,
    stop: () => {
      stopped = true;
      environment.clearTimeout(timer);
      timer = undefined;
    },
  };
}

export interface FoldStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface FoldStore {
  isFolded(key: string): boolean;
  setFolded(key: string, folded: boolean): void;
}

/**
 * Sections the user folded stay folded on the next visit: one map in
 * localStorage under "codedeck.folded", read once per page and shared by
 * every console page. Without storage the fold still works for the visit.
 *
 * Shipped to the browser as its source text, so it uses nothing from outside.
 */
export function createFoldStore(environment: { localStorage?: FoldStorage }): FoldStore {
  const name = "codedeck.folded";
  // Null when there is no storage to read, as opposed to an empty map, which
  // means every section was unfolded (perhaps in another tab).
  const read = (): Record<string, number> | null => {
    try {
      const storage = environment.localStorage;
      if (!storage) return null;
      const parsed: unknown = JSON.parse(storage.getItem(name) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, number> : {};
    } catch {
      return null;
    }
  };
  let folds = read() ?? {};
  return {
    isFolded: (key) => folds[key] === 1,
    setFolded: (key, folded) => {
      // Start from what is stored, so a fold made or undone in another tab
      // since this page read the map is kept. Without storage, keep this page's.
      folds = read() ?? folds;
      if (folded) folds[key] = 1;
      else delete folds[key];
      try {
        environment.localStorage?.setItem(name, JSON.stringify(folds));
      } catch {
        // Storage refused (full, or blocked): the fold still holds for the visit.
      }
    },
  };
}

/**
 * Browser helpers shared by the console pages. Text from sessions only ever
 * reaches the DOM through textContent; innerHTML is used for the icon set alone.
 */
export const CONSOLE_CLIENT_JS = `
${Function.prototype.toString.call(poll)}
var ICONS = ${JSON.stringify(ICON_PATHS)};
function h(tag, props, children) {
  var element = document.createElement(tag);
  props = props || {};
  for (var key in props) {
    var value = props[key];
    if (value == null || value === false) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = String(value);
    else if (key === "on") { for (var type in value) element.addEventListener(type, value[type]); }
    else if (key === "value") element.value = value;
    else if (key === "disabled") element.disabled = true;
    else element.setAttribute(key, String(value));
  }
  (children || []).forEach(function (child) { if (child) element.appendChild(child); });
  return element;
}
function iconEl(name, size) {
  var span = h("span", { class: "icon" });
  size = size || 16;
  span.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + ICONS[name] + '"/></svg>';
  return span;
}
var HARNESSES = ${JSON.stringify(SETUP_HARNESS_ICONS)};
var ROLE_ICONS = ${JSON.stringify(ROLE_ICONS)};
// The logo of a harness, from the sprite the page carries. A harness without
// a logo gets the generic box, so the label never stands without a mark.
function harnessEl(agent, size) {
  if (HARNESSES.indexOf(agent) < 0) return iconEl("box", size);
  var span = h("span", { class: "icon logo" });
  size = size || 16;
  span.innerHTML = '<svg width="' + size + '" height="' + size + '" aria-hidden="true"><use href="#hi-' + agent + '"/></svg>';
  return span;
}
function roleEl(role, size) {
  return iconEl(ROLE_ICONS[role] || "user", size);
}
// Who is doing the work: the role and the harness, each with its mark.
function who(role, agent, size) {
  return [
    role ? h("span", { class: "tag", "data-role": role }, [roleEl(role, size), h("span", { text: role })]) : null,
    agent ? h("span", { class: "tag", "data-agent": agent }, [harnessEl(agent, size), h("span", { text: agent })]) : null
  ];
}
function tile(name, color, large) {
  // Every spinner takes its phase from the clock, so a pane rebuilt by a poll
  // carries on turning where the old one was instead of starting over.
  var spinning = name === "spin";
  return h("span", {
    class: "tile " + color + (large ? " large" : "") + (spinning ? " spin" : ""),
    style: spinning ? "--spin-at: -" + (Date.now() % 900) + "ms" : null
  }, [iconEl(name, large ? 20 : 16)]);
}
${Function.prototype.toString.call(createFoldStore)}
var foldStore = createFoldStore(window);
function isFolded(key) { return foldStore.isFolded(key); }
function setFolded(key, folded) { foldStore.setFolded(key, folded); }
// A heading that folds the section under it. The caller leaves the section
// out while it is folded and repaints in onToggle.
function foldHead(key, tag, className, label, count, onToggle) {
  var folded = isFolded(key);
  return h(tag, { class: className + " fold-head" }, [h("button", {
    class: "fold", type: "button", "aria-expanded": folded ? "false" : "true", "data-fold": key,
    on: { click: function () {
      setFolded(key, !isFolded(key));
      onToggle();
      // The repaint replaced the heading; give the keyboard focus back to it.
      var again = document.querySelector('[data-fold="' + key + '"]');
      if (again && again.focus) again.focus();
    } }
  }, [h("span", { class: "fold-label", text: label }), count == null ? null : h("span", { class: "fold-count", text: String(count) }), iconEl("chevron", 14)])]);
}
var ENTER_MS = 220;
// Marks freshly built nodes so they animate in. Used when the selection
// changes, never on a later poll, so a pane that refreshes does not flicker.
// A pane rebuilt while it is still coming in (its events just arrived) takes
// the elapsed time as a negative delay and carries on from where it was.
function entering(nodes, since) {
  var elapsed = since ? Date.now() - since : 0;
  if (elapsed >= ENTER_MS) return nodes;
  nodes.forEach(function (node) {
    if (!node) return;
    node.className = (node.className ? node.className + " " : "") + "enter";
    if (elapsed > 0) node.setAttribute("style", "animation-delay: -" + elapsed + "ms");
  });
  return nodes;
}
// A shell tool call arrives as the harness ran it: bash -lc '...'. Only the
// command inside says anything, so the wrapper is dropped for display.
function tidy(text) {
  var match = /^(?:bash\\s+)?(?:\\S*\\/)?(?:bash|sh|zsh)\\s+-l?c\\s+(['"])([\\s\\S]*)$/.exec(String(text || ""));
  if (!match) return { command: false, text: String(text || "") };
  var inner = match[2];
  if (inner.slice(-1) === match[1]) inner = inner.slice(0, -1);
  return { command: true, text: inner };
}
function eventIcon(kind) {
  var name = String(kind).toLowerCase();
  if (name === "reply") return "msg";
  if (name === "failed") return "alert";
  if (name === "fallback") return "flow";
  if (/^(read|edit|write|multiedit|notebookedit)/.test(name)) return "file";
  if (/^(grep|glob|search|web)/.test(name)) return "eye";
  return "terminal";
}
// Stands in for the event list while it is being read.
function eventsLoading() {
  function bar(width) { return h("span", { class: "sk", style: "width:" + width + ";height:10px" }); }
  return h("div", { class: "sk-lines" }, ["62%", "48%", "70%"].map(function (width) {
    return h("span", {}, [bar("36px"), bar("72px"), bar(width)]);
  }).concat([h("span", { class: "sr-only", text: "Loading events" })]));
}
var shownLines = { id: null, keys: {} };
// The event list of one session. A line that was not there on the last paint
// of the same session is marked fresh, so new activity is seen arriving.
function eventLines(id, lines) {
  var known = shownLines.id === id ? shownLines.keys : null;
  var keys = {};
  var list = h("ul", { class: "lines" }, lines.map(function (line) {
    var key = line.time + "|" + line.kind + "|" + line.argument;
    keys[key] = true;
    var date = new Date(line.time);
    var clock = ("0" + date.getHours()).slice(-2) + ":" + ("0" + date.getMinutes()).slice(-2);
    var shown = tidy(line.argument);
    return h("li", { class: known && !known[key] ? "fresh" : null, title: shown.text }, [
      h("span", { class: "when", text: clock }),
      h("span", { class: "what" }, [iconEl(eventIcon(line.kind), 14), h("span", { text: line.kind })]),
      h("span", { class: "arg" + (shown.command ? " command" : line.kind === "reply" || line.kind === "failed" ? " prose" : ""), text: shown.text })
    ]);
  }));
  shownLines = { id: id, keys: keys };
  return list;
}
function ago(iso, nowIso) {
  var seconds = Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(iso)) / 1000));
  if (!isFinite(seconds)) return "";
  if (seconds < 60) return "now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h";
  return Math.floor(seconds / 86400) + "d";
}
function money(cost) {
  return typeof cost === "number" ? "$" + cost.toFixed(2) : "";
}
function metaItem(name, text) {
  return text ? h("li", {}, [iconEl(name, 14), h("span", { text: text })]) : null;
}
function whoItems(role, agent) {
  return who(role, agent, 14).map(function (tag) { return tag ? h("li", {}, [tag]) : null; });
}
function getJson(url) {
  return fetch(url, { credentials: "same-origin" }).then(function (response) {
    if (!response.ok) throw new Error("status " + response.status);
    return response.json();
  });
}
function postJson(url, body) {
  return fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  }).then(function (response) {
    return response.json().then(function (parsed) { return { ok: response.ok, body: parsed }; });
  }).catch(function (error) {
    return { ok: false, body: { error: { message: String((error && error.message) || error) } } };
  });
}
function errorText(result) {
  return (result.body && result.body.error && result.body.error.message) || "Request failed";
}
function flatten(nodes) {
  var out = [];
  (nodes || []).forEach(function (node) { out.push(node); out = out.concat(flatten(node.children)); });
  return out;
}
function runTitle(run) {
  var root = run.roots[0];
  if (root && root.name) return root.name;
  var path = run.directory || (root && root.path) || run.runId;
  var parts = String(path).split(/[\\\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : run.runId;
}
var KINDS = {
  question: { label: "Question", icon: "question", color: "amber" },
  failed: { label: "Failed", icon: "alert", color: "red" },
  interrupted: { label: "Interrupted", icon: "stop", color: "grey" },
  review: { label: "Ready to review", icon: "review", color: "green" },
  running: { label: "Running", icon: "spin", color: "blue" },
  done: { label: "Done", icon: "check", color: "grey" }
};
// On a phone the detail sits under the list, so picking a row brings it into
// view. On a wide screen both columns show and nothing moves.
function revealDetail(element) {
  if (!element || !element.scrollIntoView || !window.matchMedia) return;
  if (!window.matchMedia("(max-width: 767px)").matches) return;
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
}
`;
