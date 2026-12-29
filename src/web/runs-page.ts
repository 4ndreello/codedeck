import { CONSOLE_CLIENT_JS } from "./console-client.js";
import { renderHarnessSprite } from "./setup-icons.js";
import { SESSIONS_PAGE, SESSIONS_PAGE_MAX } from "./sessions-routes.js";
import { renderShell, skeletonDetail, skeletonList } from "./shell.js";

export const RETRY_MESSAGE = "Continue from where you stopped.";

/** Below this width the worker sits under the list of workers instead of beside it. */
const STACKED = "(max-width: 1179px)";

const RUNS_CSS = `
@media (min-width: 768px) { .shell { grid-template-columns: 224px minmax(280px, 340px) minmax(0, 1fr); } }
.row[aria-selected="true"] { background: color-mix(in srgb, var(--text) 9%, var(--bg)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 26%, var(--bg)); }
.group-label.needs, .group-label.needs .fold { color: var(--amber); }
.col-head .search { display: block; width: 100%; height: 32px; margin: 12px 0 0; padding: 0 10px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--bg); color: var(--text); font: inherit; font-size: 13px; transition: border-color 140ms ease, box-shadow 140ms ease; }
.col-head .search::placeholder { color: var(--text-dim); }
.col-head .search:hover { border-color: var(--text-dim); }
.col-head .search:focus { outline: none; border-color: var(--link); box-shadow: 0 0 0 3px color-mix(in srgb, var(--link) 22%, transparent); }
.mark { display: inline-flex; flex: none; color: var(--text-dim); }
.mark.amber { color: var(--amber); } .mark.red { color: var(--red); } .mark.green { color: var(--green); } .mark.blue { color: var(--link); }
.mark.spin svg { animation: spin 900ms linear infinite; animation-delay: var(--spin-at, 0ms); }
.run-row { flex-wrap: wrap; gap: 4px 10px; padding: 12px; }
.run-row .title { flex: 1; min-width: 0; font-size: 15px; font-weight: 600; }
.run-row .sub, .run-row .bar { flex: 0 0 calc(100% - 26px); min-width: 0; margin-left: 26px; }
.row.compact { gap: 10px; min-height: 36px; padding: 0 12px; }
.row.compact .title { flex: 1; min-width: 0; font-weight: 400; }
.row.compact.inner { padding-left: 38px; }
.row.compact .times { flex: none; color: var(--text-muted); font-size: 13px; }
.row .figure { color: var(--text-muted); font-size: 13px; }
.bar { display: flex; gap: 2px; height: 4px; overflow: hidden; border-radius: 3px; }
.bar i { min-width: 3px; background: var(--neutral-dark); }
.bar i.amber, .legend i.amber { background: var(--amber); } .bar i.red, .legend i.red { background: var(--red); }
.bar i.green, .legend i.green { background: var(--green); } .bar i.blue, .legend i.blue { background: var(--link); }
.run-view { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100%; }
.run-head { display: flex; flex-direction: column; gap: 14px; padding: 24px 28px 20px; border-bottom: 1px solid var(--line); }
.run-head .top { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; }
.run-head h2 { min-width: 0; margin: 0; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.03em; overflow-wrap: anywhere; }
.run-head .top .btn { flex: none; }
.run-head .facts { margin: -10px 0 0; color: var(--text-muted); font-size: 13px; }
.run-head .bar { height: 8px; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 0; padding: 0; color: var(--text-muted); font-size: 13px; list-style: none; }
.legend li { display: inline-flex; align-items: center; gap: 7px; }
.legend i { width: 8px; height: 8px; border-radius: 2px; background: var(--neutral-dark); }
.run-body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); min-height: 0; }
.workers { min-width: 0; padding: 16px 8px; overflow-y: auto; }
.workers .row:not(.compact) { gap: 12px; padding-top: 9px; padding-bottom: 9px; }
.workers .row .sub { font-size: 12px; }
.workers .row .who { gap: 8px; min-width: 0; }
.workers .row .who .tag { min-width: 0; gap: 4px; }
.workers .row .who .tag > span:not(.icon):not(.arrow) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.workers .finished-head { min-height: 44px; margin-top: 8px; }
.workers .finished-head .title { font-weight: 500; }
.finished-head .review { color: var(--green); font-size: 13px; }
.finished-head .icon svg { transition: transform 160ms ease; }
.finished-head[aria-expanded="true"] > .icon svg, .row.stack[aria-expanded="true"] > .icon svg { transform: rotate(90deg); }
.worker { min-width: 0; padding: 22px 24px; overflow-y: auto; border-left: 1px solid var(--line); background: var(--surface-hover); }
.worker .section-head { margin: 0; padding: 0; border: 0; }
.worker .section-label { margin-top: 24px; }
.worker .doing { margin: 0; font-family: var(--font-mono); font-size: 12px; line-height: 19px; overflow-wrap: anywhere; }
.worker .lines .what { width: 92px; }
.worker .lines .when { color: var(--text-muted); }
@media ${STACKED} {
  .run-view { display: block; height: auto; }
  .run-body { grid-template-columns: minmax(0, 1fr); }
  .workers, .worker { overflow: visible; }
  .worker { border-left: 0; border-top: 1px solid var(--line); scroll-margin-top: 64px; }
}
.run-pane { height: 100%; }
@media (max-width: 767px) { .run-head { padding: 24px 20px 20px; } }
`;

export const RUNS_PAGE_SCRIPT = `${CONSOLE_CLIENT_JS}
(function () {
  var listEl = document.getElementById("runs-list");
  var detailEl = document.getElementById("runs-detail");
  var subEl = document.getElementById("runs-sub");
  var searchEl = document.getElementById("runs-search");
  var query = new URLSearchParams(location.search);
  var state = {
    data: null, all: false, limit: 0, run: query.get("run"), session: query.get("session"), missing: false, search: query.get("q") || "",
    events: null, busy: {}, notes: {}, drafts: {}, failed: false, finished: {}, stacks: {}, linked: query.get("session")
  };
  // A finished list the user opened or closed is part of the link.
  if (state.run && query.get("finished")) state.finished[state.run] = query.get("finished") === "1";

  // The three parts of the detail stay in the page and each is filled again
  // only when what it shows changed, so a poll keeps the scroll of the others.
  var head = { el: h("header", { class: "run-head" }) };
  var workers = { el: h("section", { class: "workers", "aria-label": "Workers" }) };
  var worker = { el: h("section", { class: "worker", "aria-label": "Selected worker" }) };
  var view = h("div", { class: "run-view" }, [head.el, h("div", { class: "run-body" }, [workers.el, worker.el])]);

  function sameDay(a, b) { return new Date(a).toDateString() === new Date(b).toDateString(); }
  function clock(iso) {
    var date = new Date(iso);
    return ("0" + date.getHours()).slice(-2) + ":" + ("0" + date.getMinutes()).slice(-2);
  }
  function plural(count, word) { return count + " " + word + (count === 1 ? "" : "s"); }
  function findRun(id) { return state.data.runs.filter(function (run) { return run.runId === id; })[0]; }
  function hasNeed(run, kinds) { return flatten(run.roots).some(function (node) { return kinds.indexOf(node.need) >= 0; }); }

  // A question waits for the user whatever else the run does. A failure waits
  // only once the run stopped: until then its dispatcher may still handle it.
  function needsUser(run) { return hasNeed(run, ["question"]) || (run.active === 0 && hasNeed(run, ["failed", "interrupted"])); }
  function waiting(nodes) {
    return ["question", "failed", "interrupted"].reduce(function (found, kind) {
      return found || nodes.filter(function (node) { return node.need === kind; })[0];
    }, null);
  }
  function groupOf(run) {
    if (needsUser(run)) return "needs";
    if (run.active > 0) return "running";
    return sameDay(run.updatedAt, state.data.generatedAt) ? "today" : "older";
  }
  // A run matches when every word typed is in its title, its folder or one of
  // its workers' name, role, harness, branch or id.
  function haystack(run) {
    var parts = [runTitle(run), run.directory, run.runId];
    flatten(run.roots).forEach(function (node) { parts.push(node.name, node.role, node.agent, node.originAgent, node.branch, node.path, node.id); });
    return parts.filter(Boolean).join("\\n").toLowerCase();
  }
  var typed = { text: null, words: [] };
  function searchWords() {
    if (typed.text !== state.search) typed = { text: state.search, words: state.search.toLowerCase().split(/\\s+/).filter(Boolean) };
    return typed.words;
  }
  function searching() { return searchWords().length > 0; }
  function matches(run) {
    var words = searchWords();
    if (!words.length) return true;
    var text = haystack(run);
    return words.every(function (word) { return text.indexOf(word) >= 0; });
  }
  // The runs the list shows. The default listing holds the last 24 hours, so
  // a run that finished yesterday is loaded but waits for Show older, unless
  // a search is looking through everything loaded.
  function shownRuns() {
    return state.data.runs.filter(function (run) {
      return matches(run) && (state.all || searching() || groupOf(run) !== "older");
    });
  }
  // A finished run shows what its workers still need, so a failed run never reads as done.
  function runKind(run) {
    if (hasNeed(run, ["question"])) return KINDS.question;
    if (run.active > 0) return KINDS.running;
    var worst = ["failed", "interrupted", "review"].filter(function (kind) { return hasNeed(run, [kind]); })[0];
    return KINDS[worst || "done"];
  }
  function workerKind(node) {
    if (node.need) return KINDS[node.need];
    return node.active ? KINDS.running : KINDS.done;
  }

  // The workers in two parts: the ones at work or waiting for the user, as a
  // tree, and the finished ones. A finished worker stays in the tree while
  // something under it does, so no row hangs from nothing.
  function isLive(node) { return node.active || ["question", "failed", "interrupted"].indexOf(node.need) >= 0; }
  function split(run) {
    var live = [], finished = [];
    (function walk(nodes, depth) {
      nodes.forEach(function (node) {
        var shown = flatten([node]).some(isLive);
        if (shown) live.push({ node: node, depth: depth });
        else finished.push(node);
        walk(node.children, shown ? depth + 1 : depth);
      });
    })(run.roots, 0);
    finished.sort(function (a, b) { return (b.need === "review" ? 1 : 0) - (a.need === "review" ? 1 : 0); });
    return { live: live, finished: finished };
  }
  // Folded while the run works; open once there is nothing else to see, or
  // when the page was opened on one of them.
  function finishedOpen(run, parts) {
    var chosen = state.finished[run.runId];
    if (chosen !== undefined) return chosen;
    return !parts.live.length || (state.session === state.linked && parts.finished.some(function (node) { return node.id === state.linked; }));
  }

  function remember() {
    var params = new URLSearchParams();
    if (state.run) params.set("run", state.run);
    if (state.session) params.set("session", state.session);
    if (state.search.trim()) params.set("q", state.search.trim());
    if (state.run && state.finished[state.run] !== undefined) params.set("finished", state.finished[state.run] ? "1" : "0");
    var search = params.toString();
    history.replaceState(null, "", "/runs" + (search ? "?" + search : ""));
  }

  function select() {
    var runs = shownRuns();
    var run = state.run ? findRun(state.run) : null;
    // A run the search leaves out is not shown in the detail either.
    if (run && !matches(run)) {
      run = null;
      state.run = null;
      state.session = null;
    }
    // The run may be listed under another id (an old link): follow the worker.
    if (!run && state.session) {
      run = state.data.runs.filter(matches).filter(function (candidate) {
        return flatten(candidate.roots).some(function (node) { return node.id === state.session; });
      })[0] || null;
      if (run) {
        state.run = run.runId;
        remember();
      }
    }
    if (!run) {
      state.missing = !!state.run;
      // The first run of an open group; a folded group's rows cannot show the selection.
      run = ["running", "needs", "today", "older"].reduce(function (found, key) {
        if (found || isFolded("runs:" + key)) return found;
        return runs.filter(function (candidate) { return groupOf(candidate) === key; })[0];
      }, null) || runs[0] || null;
      state.run = run ? run.runId : null;
      state.session = null;
    }
    if (!run) return;
    if (flatten(run.roots).some(function (node) { return node.id === state.session; })) return;
    var parts = split(run);
    var nodes = parts.live.map(function (item) { return item.node; }).concat(parts.finished);
    // What the run waits for comes up first, a question before a failure.
    var first = (needsUser(run) && waiting(nodes)) || nodes[0];
    state.session = first ? first.id : null;
  }

  function choose(runId, sessionId) {
    state.run = runId;
    state.session = sessionId;
    state.missing = false;
    state.events = null;
    select();
    remember();
    render();
    loadEvents();
  }

  // Replacing rows drops the keyboard focus; give it back to the same row.
  function refill(element, nodes) {
    var active = document.activeElement;
    var key = null;
    if (active && active.getAttribute && element.contains && element.contains(active)) {
      ["data-run", "data-stack", "data-session", "data-finished", "data-fold"].forEach(function (name) {
        if (!key && active.getAttribute(name) !== null) key = [name, active.getAttribute(name)];
      });
    }
    element.replaceChildren.apply(element, nodes);
    if (!key) return;
    Array.prototype.forEach.call(element.querySelectorAll("[" + key[0] + "]"), function (row) {
      if (row.getAttribute(key[0]) === key[1]) row.focus({ preventScroll: true });
    });
  }

  function mark(kind) {
    var spinning = kind.icon === "spin";
    return h("span", {
      class: "mark " + kind.color + (spinning ? " spin" : ""), title: kind.label,
      style: spinning ? "--spin-at: -" + (Date.now() % 900) + "ms" : null
    }, [iconEl(kind.icon)]);
  }

  // How many workers are in each state, in the order the bar draws them.
  function tally(run) {
    var nodes = flatten(run.roots);
    function count(test) { return nodes.filter(test).length; }
    function need(kind) { return count(function (node) { return node.need === kind; }); }
    return [
      { color: "amber", count: need("question"), label: "waiting for you" },
      { color: "red", count: need("failed"), label: "failed" },
      { color: "blue", count: count(function (node) { return node.active && !node.need; }), label: "working" },
      { color: "green", count: need("review"), label: "to review" },
      { color: "grey", count: need("interrupted"), label: "interrupted" },
      { color: "grey", count: count(function (node) { return !node.active && !node.need; }), label: "done" }
    ].filter(function (part) { return part.count; });
  }
  function bar(run) {
    return h("span", { class: "bar", "aria-hidden": "true" }, tally(run).map(function (part) {
      return h("i", { class: part.color, style: "flex: " + part.count + " 1 0" });
    }));
  }

  function runSub(run) {
    if (needsUser(run)) {
      var first = waiting(flatten(run.roots));
      return first.needDetail || workerKind(first).label;
    }
    var rest = run.total - run.active;
    return run.active + " working" + (rest ? " \\u00b7 " + rest + " finished" : "");
  }

  function rowProps(run, kind, className) {
    return {
      class: className, type: "button", "aria-selected": state.run === run.runId ? "true" : "false", "data-run": run.runId, "data-kind": kind.label,
      on: { click: function () { choose(run.runId, null); revealDetail(detailEl.parentNode || detailEl); } }
    };
  }
  function runRow(run) {
    var kind = runKind(run);
    return h("button", rowProps(run, kind, "row run-row"), [
      mark(kind),
      h("span", { class: "title", text: runTitle(run) }),
      h("span", { class: "figure", text: ago(run.updatedAt, state.data.generatedAt) }),
      h("span", { class: "sub", text: runSub(run) }),
      run.total > 1 ? bar(run) : null
    ]);
  }
  // Inside a stack every run has the same name, so the row says what differs.
  function finishedRow(run, inner) {
    var kind = runKind(run);
    var branch = run.roots[0] && run.roots[0].branch;
    return h("button", rowProps(run, kind, "row compact" + (inner ? " inner" : "")), [
      mark(kind),
      h("span", { class: "title", title: runTitle(run), text: inner ? plural(run.total, "worker") + (branch ? " \\u00b7 " + branch : "") : runTitle(run) }),
      h("span", { class: "figure", text: ago(run.updatedAt, state.data.generatedAt) })
    ]);
  }
  // Finished runs with the same name share one row that opens on them.
  function finishedRows(group, runs) {
    var names = [], byName = {};
    runs.forEach(function (run) {
      var name = "=" + runTitle(run);
      if (!byName[name]) { byName[name] = []; names.push(name); }
      byName[name].push(run);
    });
    return names.reduce(function (rows, name) {
      var same = byName[name];
      if (same.length === 1) return rows.concat([finishedRow(same[0], false)]);
      var key = group + name;
      var chosen = state.stacks[key];
      var open = chosen === undefined ? same.some(function (run) { return run.runId === state.run; }) : chosen;
      return rows.concat([h("button", {
        class: "row compact stack", type: "button", "aria-expanded": open ? "true" : "false", "data-stack": key,
        on: { click: function () { state.stacks[key] = !open; renderList(); } }
      }, [
        iconEl("chevron"),
        h("span", { class: "title", title: runTitle(same[0]), text: runTitle(same[0]) }),
        h("span", { class: "times", text: "\\u00d7" + same.length }),
        h("span", { class: "figure", text: ago(same[0].updatedAt, state.data.generatedAt) })
      ])], open ? same.map(function (run) { return finishedRow(run, true); }) : []);
    }, []);
  }

  // A group folds under its heading; the choice is kept for the next visit.
  function group(key, label, runs) {
    if (!runs.length) return [];
    var heading = foldHead("runs:" + key, "h2", "group-label " + key, label, runs.length, render);
    if (isFolded("runs:" + key)) return [heading];
    return [heading, h("div", { class: "rows" }, key === "today" || key === "older" ? finishedRows(key, runs) : runs.map(runRow))];
  }

  function renderList() {
    var data = state.data;
    var groups = { needs: [], running: [], today: [], older: [] };
    var shown = shownRuns();
    var looking = searching();
    shown.forEach(function (run) { groups[groupOf(run)].push(run); });
    var children = group("needs", "Needs you", groups.needs).concat(group("running", "Running", groups.running), group("today", "Finished today", groups.today), group("older", "Older", groups.older));
    if (!shown.length) children.push(h("p", { class: "empty", text: looking ? "No run matches \\u201c" + state.search.trim() + "\\u201d." : "No runs yet." }));
    // The search covers only the sessions loaded; say how to reach further.
    if (looking && !state.all) children.push(h("p", { class: "empty", "data-scope": "1", text: "Searching the last 24 hours. Show older to search further." }));
    else if (looking && data.more) children.push(h("p", { class: "empty", "data-scope": "1", text: "Searching the runs loaded so far. Show more to search further." }));
    if (!state.all) children.push(h("div", { class: "actions empty" }, [h("button", { class: "btn", type: "button", "data-older": "1", on: { click: function () {
      state.all = true;
      load();
    } } }, [h("span", { text: "Show older" })])]));
    // Older runs come a page of sessions at a time; the next page adds to the list.
    // The route reads at most ${SESSIONS_PAGE_MAX} sessions; past that, say where the list stops.
    // A folded Older group hides its paging too.
    else if (data.more && !isFolded("runs:older") && (data.limit || 0) >= ${SESSIONS_PAGE_MAX}) children.push(h("p", { class: "empty", "data-cap": "1", text: "Showing the newest " + ${SESSIONS_PAGE_MAX} + " sessions." }));
    else if (data.more && !isFolded("runs:older")) children.push(h("div", { class: "actions empty" }, [h("button", { class: "btn", type: "button", "data-more": "1", disabled: state.loadingMore, on: { click: function () {
      state.limit = (data.limit || ${SESSIONS_PAGE}) + ${SESSIONS_PAGE};
      state.loadingMore = true;
      render();
      load().then(function () { state.loadingMore = false; render(); });
    } } }, [h("span", { text: state.loadingMore ? "Loading" : "Show more" })])]));
    // Rows are replaced only when what they show changed, so a poll does not
    // take the hover off the row under the user.
    var listed = JSON.stringify([state.search, shown.map(function (run) {
      return [run.runId, groupOf(run), run.total, ago(run.updatedAt, data.generatedAt), runTitle(run), runKind(run).label, runSub(run), tally(run)];
    }), state.all, !!data.more, !!state.loadingMore, state.run, state.stacks, ["needs", "running", "today", "older"].map(function (key) { return isFolded("runs:" + key); })]);
    if (listed !== state.listed) {
      var first = !state.listed;
      state.listed = listed;
      refill(listEl, first ? entering(children) : children);
    }
    subEl.textContent = state.failed ? "Could not refresh"
      : looking ? shown.length + (shown.length === 1 ? " run matches" : " runs match")
      : (groups.needs.length ? groups.needs.length + " waiting, " : "") + groups.running.length + " running, " + groups.today.length + " finished today";
  }

  function note(id) {
    var value = state.notes[id];
    return value ? h("p", { class: "notice" + (value.error ? " error" : ""), text: value.text }) : null;
  }

  function act(id, url, body, done) {
    state.busy[id] = true;
    state.notes[id] = null;
    renderDetail();
    return postJson(url, body).then(function (result) {
      state.busy[id] = false;
      if (result.ok) done(result.body);
      else state.notes[id] = { error: true, text: errorText(result) };
      renderDetail();
      if (result.ok) load();
    });
  }

  function send(node, message, sentText) {
    return act(node.id, "/api/sessions/send", { id: node.id, message: message }, function (body) {
      delete state.drafts[node.id];
      state.notes[node.id] = { error: false, text: body.queued ? "Queued. It runs when the current turn ends." : sentText };
    });
  }

  function agentTag(node) {
    if (!node.originAgent || node.originAgent === node.agent) return who(null, node.agent, 14)[1];
    return h("span", { class: "tag", "data-agent": node.agent }, [
      harnessEl(node.originAgent, 14),
      h("span", { text: node.originAgent }),
      h("span", { class: "arrow", "aria-hidden": "true", text: "\\u2192" }),
      harnessEl(node.agent, 14),
      h("span", { text: node.agent })
    ]);
  }
  // A role or a harness every worker shares says nothing on each row; the
  // worker's own pane names both.
  function mixed(run) {
    var nodes = flatten(run.roots);
    function varies(value) { return nodes.some(function (node) { return value(node) !== value(nodes[0]); }); }
    return {
      role: varies(function (node) { return node.role || ""; }),
      agent: varies(function (node) { return (node.originAgent || node.agent) + ">" + node.agent; })
    };
  }
  function rowWho(node, shows) {
    var tags = [shows.role ? who(node.role, null, 14)[0] : null, shows.agent ? agentTag(node) : null].filter(Boolean);
    if (!tags.length) return null;
    var names = [shows.role ? node.role : null, shows.agent ? (node.originAgent && node.originAgent !== node.agent ? node.originAgent + " \\u2192 " : "") + node.agent : null];
    return h("span", { class: "figure who", title: names.filter(Boolean).join(", ") }, tags);
  }

  function workerProps(run, node, className, style) {
    return {
      class: className, type: "button", style: style,
      "aria-selected": state.session === node.id ? "true" : "false", "data-session": node.id,
      on: { click: function () { choose(run.runId, node.id); revealDetail(worker.el, "${STACKED}"); } }
    };
  }
  function nameOf(node) { return node.name || node.role || node.id; }
  // What the worker is doing. A shell command shows as the command itself.
  function workerSub(node, kind) {
    var doing = tidy(node.activity);
    if (node.active && !node.need) return h("span", { class: "sub" + (doing.command ? " command" : ""), text: doing.text });
    return h("span", { class: "sub", text: kind.label + " \\u00b7 " + (node.needDetail || doing.text) });
  }
  function liveRow(run, item, shows) {
    var kind = workerKind(item.node);
    return h("button", workerProps(run, item.node, "row", "padding-left: " + (12 + item.depth * 20) + "px"), [
      mark(kind),
      h("span", { class: "text" }, [h("span", { class: "title", text: nameOf(item.node) }), workerSub(item.node, kind)]),
      rowWho(item.node, shows)
    ]);
  }
  function finishedWorkerRow(run, node, shows) {
    var kind = workerKind(node);
    return h("button", workerProps(run, node, "row compact"), [
      mark(kind),
      h("span", { class: "title", text: nameOf(node) }),
      rowWho(node, shows),
      h("span", { class: "figure", text: kind.label })
    ]);
  }

  function workerList(run) {
    var parts = split(run);
    var shows = mixed(run);
    var open = finishedOpen(run, parts);
    var rows = parts.live.map(function (item) { return liveRow(run, item, shows); });
    var children = rows.length ? [h("div", { class: "rows", "data-tree": "1" }, rows)] : [];
    if (!parts.finished.length) return children;
    var review = parts.finished.filter(function (node) { return node.need === "review"; }).length;
    children.push(h("div", { class: "rows" }, [h("button", {
      class: "row compact finished-head", type: "button", "aria-expanded": open ? "true" : "false", "data-finished": "1",
      on: { click: function () {
        state.finished[run.runId] = !open;
        remember();
        renderDetail();
      } }
    }, [
      iconEl("chevron"),
      h("span", { class: "title", text: (open ? "Hide " : "Show ") + parts.finished.length + " finished" }),
      review ? h("span", { class: "review", text: review + " to review" }) : null
    ])].concat(open ? parts.finished.map(function (node) { return finishedWorkerRow(run, node, shows); }) : [])));
    return children;
  }

  function button(className, icon, label, busy, onClick) {
    return h("button", { class: "btn" + className, type: "button", disabled: busy, on: { click: onClick } }, [iconEl(icon), h("span", { text: label })]);
  }

  function workerDetail(node) {
    var busy = !!state.busy[node.id];
    var canAct = node.origin !== "open";
    var events = state.events && state.events.id === node.id ? state.events : null;
    var kind = workerKind(node);
    var top = h("div", { class: "section-head" }, [h("h3", { text: nameOf(node) })]);
    var children = [
      top,
      h("ul", { class: "meta" }, [
        h("li", {}, [mark(kind), h("span", { text: node.active && !node.need ? "Working" : kind.label })])
      ].concat(whoItems(node.role, null), [
        h("li", {}, [agentTag(node)]),
        metaItem("cpu", node.model),
        metaItem("gauge", node.effort),
        node.failure && node.failure.code === "USAGE_LIMIT"
          ? metaItem("alert", node.failure.resetsAt ? "Account limit \\u00b7 resets " + node.failure.resetsAt : "Account limit")
          : null,
        metaItem("file", node.tokens ? node.tokens.toLocaleString("en-US") + " tokens" : ""),
        metaItem("coin", money(node.cost))
      ]))
    ];
    var buttons = [];
    if (node.need === "question") {
      children.push(h("p", { class: "body-text", text: (events && events.message) || node.needDetail || node.activity }));
      if (canAct) {
        children.push(h("textarea", {
          class: "field", "aria-label": "Your answer", placeholder: "Answer the worker", value: state.drafts[node.id] || "", disabled: busy,
          on: { input: function (event) {
            state.drafts[node.id] = event.target.value;
            worker.shown = workerSignature(node);
          } }
        }));
        buttons.push(button(" primary", "msg", "Reply", busy, function () {
          var text = (state.drafts[node.id] || "").trim();
          if (text) send(node, text, "Sent.");
        }));
      }
    } else if (node.need === "failed" || node.need === "interrupted") {
      children.push(h("p", { class: "body-text", text: node.needDetail || node.activity }));
      if (canAct) buttons.push(button(" primary", "retry", "Retry", busy, function () { send(node, ${JSON.stringify(RETRY_MESSAGE)}, "Retrying."); }));
    } else if (node.need === "review" && node.path) {
      buttons.push(h("a", {
        class: "btn primary", href: "/review?repo=" + encodeURIComponent(node.path) + (node.baseCommit ? "&ref=" + encodeURIComponent(node.baseCommit) : "")
      }, [iconEl("review"), h("span", { text: "Review changes" })]));
    } else if (node.active) {
      var doing = tidy(node.activity);
      children.push(h("h4", { class: "section-label", text: "Now" }));
      children.push(h("p", { class: "doing", text: doing.text }));
    }
    if (canAct && node.active) {
      buttons.push(button(" danger", "stop", "Stop", busy, function () {
        act(node.id, "/api/sessions/stop", { id: node.id }, function () { state.notes[node.id] = { error: false, text: "Stopped." }; });
      }));
    }
    if (node.need) {
      buttons.push(button("", "check", "Dismiss", busy, function () {
        act(node.id, "/api/sessions/dismiss", { id: node.id }, function () {});
      }));
    }
    // What answers a text sits under it; the rest sits beside the worker's name.
    if (node.need && node.need !== "review") children.push(h("div", { class: "actions" }, buttons));
    else if (buttons.length) top.appendChild(h("div", { class: "actions" }, buttons));
    if (node.need && node.need !== "review" && !canAct) children.push(h("p", { class: "notice", text: "Interactive session: answer it in its terminal." }));
    children.push(note(node.id));
    children.push(foldHead("runs:events", "h4", "section-label", "Last events", null, renderDetail));
    if (isFolded("runs:events")) return children;
    if (!events) children.push(eventsLoading());
    else if (!events.events.length) children.push(h("p", { class: "notice", text: "No events yet." }));
    else children.push(eventLines(node.id, events.events));
    return children;
  }

  function stoppable(run) { return flatten(run.roots).filter(function (node) { return node.active && node.origin !== "open"; }); }
  function stopRun(run) {
    var nodes = stoppable(run);
    if (!confirm("Stop " + runTitle(run) + " and its " + plural(nodes.length, "active worker") + "?")) return;
    var key = "run:" + run.runId;
    state.busy[key] = true;
    state.notes[key] = null;
    renderDetail();
    Promise.all(nodes.map(function (node) { return postJson("/api/sessions/stop", { id: node.id }); })).then(function (results) {
      state.busy[key] = false;
      var failure = results.filter(function (result) { return !result.ok; })[0];
      state.notes[key] = failure ? { error: true, text: errorText(failure) } : { error: false, text: "Stopped." };
      renderDetail();
      load();
    });
  }

  function facts(run) {
    var nodes = flatten(run.roots);
    var started = nodes.map(function (node) { return node.createdAt; }).sort()[0];
    var cost = nodes.reduce(function (sum, node) { return sum + (typeof node.cost === "number" ? node.cost : 0); }, 0);
    return [
      run.roots[0] && run.roots[0].branch,
      plural(nodes.length, "worker"),
      "Started " + clock(started),
      ago(started, run.active > 0 ? state.data.generatedAt : run.updatedAt),
      cost ? money(cost) : ""
    ].filter(Boolean).join(" \\u00b7 ");
  }
  function runHead(run) {
    var key = "run:" + run.runId;
    return [
      state.missing ? h("p", { class: "notice", text: "That run is no longer listed." }) : null,
      h("div", { class: "top" }, [
        h("h2", { text: runTitle(run) }),
        // With one worker, its own Stop is the same thing.
        stoppable(run).length > 1 ? button(" danger", "stop", "Stop run", !!state.busy[key], function () { stopRun(findRun(run.runId) || run); }) : null
      ]),
      h("p", { class: "facts", text: facts(run) }),
      bar(run),
      h("ul", { class: "legend" }, tally(run).map(function (part) {
        return h("li", {}, [h("i", { class: part.color, "aria-hidden": "true" }), h("span", { text: part.count + " " + part.label })]);
      })),
      note(key)
    ];
  }

  // While an answer is being typed the pane is left alone, so a poll does not
  // take the focus away; it catches up once the draft is sent or cleared.
  function workerSignature(node) {
    var typing = !!state.drafts[node.id];
    var events = !typing && state.events && state.events.id === node.id ? state.events : null;
    return JSON.stringify([node.id, typing ? null : Object.assign({}, node, { children: null }), events, !!state.busy[node.id], state.notes[node.id] || null, isFolded("runs:events")]);
  }

  // Fills one part when its signature changed. It animates in when it is about
  // something else than before (another key), never on a poll.
  function paint(part, key, signature, build) {
    if (part.shown === signature) return;
    part.shown = signature;
    if (part.key !== key) {
      part.key = key;
      part.at = Date.now();
      part.el.scrollTop = 0;
    }
    refill(part.el, entering(build().filter(Boolean), part.at));
  }

  function renderDetail() {
    var run = state.run ? findRun(state.run) : null;
    if (!run) {
      detailEl.className = "detail";
      state.mounted = false;
      detailEl.replaceChildren(h("p", { class: "empty", text: "No run selected." }));
      return;
    }
    if (!state.mounted) {
      state.mounted = true;
      detailEl.className = "run-pane";
      detailEl.replaceChildren(view);
    }
    var id = run.runId;
    var node = flatten(run.roots).filter(function (candidate) { return candidate.id === state.session; })[0];
    paint(head, id, JSON.stringify([id, state.missing, runTitle(run), facts(run), tally(run), stoppable(run).length > 1, !!state.busy["run:" + id], state.notes["run:" + id] || null]), function () { return runHead(run); });
    paint(workers, id, JSON.stringify([id, state.session, state.finished[id], run.roots]), function () { return workerList(run); });
    paint(worker, node ? node.id : "", node ? workerSignature(node) : "none", function () { return node ? workerDetail(node) : []; });
  }

  function render() {
    if (!state.data) {
      subEl.textContent = state.failed ? "Could not refresh" : "";
      return;
    }
    renderList();
    renderDetail();
  }

  // The search filters the runs already loaded, as the user types. The chosen
  // run is kept while it still matches; otherwise select() picks again, by
  // the same rule as a first visit.
  function onSearch(text) {
    state.search = text;
    if (!state.data) { remember(); return; }
    var before = state.session;
    select();
    remember();
    if (state.session !== before) state.events = null;
    render();
    if (state.session !== before) loadEvents();
  }
  if (searchEl) {
    searchEl.value = state.search;
    searchEl.addEventListener("input", function (event) { onSearch(event.target.value || ""); });
    searchEl.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || !state.search) return;
      event.target.value = "";
      onSearch("");
    });
    // "/" jumps to the search, as it does on Usage.
    document.addEventListener("keydown", function (event) {
      var tag = document.activeElement && document.activeElement.tagName;
      if (event.key !== "/" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.preventDefault) event.preventDefault();
      searchEl.focus();
    });
  }

  function loadEvents() {
    var id = state.session;
    if (!id) return Promise.resolve();
    return getJson("/api/sessions/events?id=" + encodeURIComponent(id)).then(function (body) {
      if (state.session !== id) return;
      state.events = body;
      renderDetail();
    }).catch(function () {
      if (state.session !== id) return;
      state.events = { id: id, message: null, events: [] };
      renderDetail();
    });
  }

  function load() {
    var query = state.all ? "?all=1" + (state.limit ? "&limit=" + state.limit : "") : "";
    return getJson("/api/sessions" + query).then(function (data) {
      state.data = data;
      state.failed = false;
      select();
      render();
      return loadEvents();
    }).catch(function () {
      state.failed = true;
      render();
    });
  }

  poll(load, 2000, window);
})();
`;

export function renderRunsPage(): string {
  return renderShell({
    active: "/runs",
    title: "Runs",
    list: `${renderHarnessSprite()}<header class="col-head"><h1>Runs</h1><p id="runs-sub" aria-live="polite"></p><input id="runs-search" class="search" type="search" placeholder="Search runs" aria-label="Search runs" autocomplete="off" spellcheck="false"></header><div id="runs-list">${skeletonList()}</div>`,
    detail: `<div id="runs-detail" class="detail">${skeletonDetail()}</div>`,
    css: RUNS_CSS,
    script: RUNS_PAGE_SCRIPT,
  });
}
