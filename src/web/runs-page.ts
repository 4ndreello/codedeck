import { CONSOLE_CLIENT_JS } from "./console-client.js";
import { RETRY_MESSAGE } from "./now-page.js";
import { renderHarnessSprite } from "./setup-icons.js";
import { SESSIONS_PAGE, SESSIONS_PAGE_MAX } from "./sessions-routes.js";
import { renderShell, skeletonDetail, skeletonList } from "./shell.js";

export const RUNS_PAGE_SCRIPT = `${CONSOLE_CLIENT_JS}
(function () {
  var listEl = document.getElementById("runs-list");
  var detailEl = document.getElementById("runs-detail");
  var subEl = document.getElementById("runs-sub");
  var query = new URLSearchParams(location.search);
  var state = {
    data: null, all: false, limit: 0, run: query.get("run"), session: query.get("session"), missing: false,
    events: null, busy: {}, notes: {}, drafts: {}, failed: false, shown: "", entered: "", enteredAt: 0, enterFrom: 0, workerAt: 0
  };

  function sameDay(a, b) { return new Date(a).toDateString() === new Date(b).toDateString(); }
  function clock(iso) {
    var date = new Date(iso);
    return ("0" + date.getHours()).slice(-2) + ":" + ("0" + date.getMinutes()).slice(-2);
  }
  function groupOf(run) {
    if (run.active > 0) return "running";
    return sameDay(run.updatedAt, state.data.generatedAt) ? "today" : "older";
  }
  function findRun(id) { return state.data.runs.filter(function (run) { return run.runId === id; })[0]; }
  // A finished run shows what its workers still need, so a failed run never reads as done.
  function runKind(run) {
    if (run.active > 0) return KINDS.running;
    var needs = flatten(run.roots).map(function (node) { return node.need; });
    var worst = ["question", "failed", "interrupted", "review"].filter(function (kind) { return needs.indexOf(kind) >= 0; })[0];
    return KINDS[worst || "done"];
  }
  function workerKind(node) {
    if (node.need) return KINDS[node.need];
    return node.active ? KINDS.running : KINDS.done;
  }

  function remember() {
    var params = new URLSearchParams();
    if (state.run) params.set("run", state.run);
    if (state.session) params.set("session", state.session);
    var search = params.toString();
    history.replaceState(null, "", "/runs" + (search ? "?" + search : ""));
  }

  function select() {
    var runs = state.data.runs;
    var run = state.run ? findRun(state.run) : null;
    // The run may be listed under another id (an old link): follow the worker.
    if (!run && state.session) {
      run = runs.filter(function (candidate) {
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
      run = runs.filter(function (candidate) {
        var key = groupOf(candidate);
        return !isFolded("runs:" + key) && (key !== "older" || state.all);
      })[0] || runs[0] || null;
      state.run = run ? run.runId : null;
      state.session = null;
    }
    if (!run) return;
    var workers = flatten(run.roots);
    if (!workers.some(function (node) { return node.id === state.session; })) state.session = workers[0] ? workers[0].id : null;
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

  function runRow(run) {
    var active = run.active > 0;
    var kind = runKind(run);
    return h("button", {
      class: "row", type: "button", "aria-selected": state.run === run.runId ? "true" : "false", "data-run": run.runId, "data-kind": kind.label,
      on: { click: function () { choose(run.runId, null); revealDetail(detailEl.parentNode || detailEl); } }
    }, [
      tile(kind.icon, kind.color),
      h("span", { class: "text" }, [
        h("span", { class: "title", text: runTitle(run) }),
        h("span", { class: "sub", text: active ? run.active + " of " + run.total + " working" : run.total + (run.total === 1 ? " session" : " sessions") })
      ]),
      h("span", { class: "figure", text: ago(run.updatedAt, state.data.generatedAt) })
    ]);
  }

  // A group folds under its heading; the choice is kept for the next visit.
  function group(key, label, runs) {
    if (!runs.length) return [];
    var head = foldHead("runs:" + key, "h2", "group-label", label, runs.length, render);
    return isFolded("runs:" + key) ? [head] : [head, h("div", { class: "rows" }, runs.map(runRow))];
  }

  function renderList() {
    var data = state.data;
    var running = data.runs.filter(function (run) { return run.active > 0; });
    var finished = data.runs.filter(function (run) { return run.active === 0; });
    var today = finished.filter(function (run) { return sameDay(run.updatedAt, data.generatedAt); });
    var older = finished.filter(function (run) { return !sameDay(run.updatedAt, data.generatedAt); });
    var children = group("running", "Running", running).concat(group("today", "Finished today", today));
    if (state.all) children = children.concat(group("older", "Older", older));
    if (!running.length && !today.length && !(state.all && older.length)) children.push(h("p", { class: "empty", text: "No runs yet." }));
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
    // take the keyboard focus or the hover off the row under the user.
    var listed = JSON.stringify([data.runs.map(function (run) {
      return [run.runId, run.active, run.total, run.updatedAt, runTitle(run), runKind(run).label];
    }), state.all, !!data.more, !!state.loadingMore, state.run, String(data.generatedAt).slice(0, 16), isFolded("runs:running"), isFolded("runs:today"), isFolded("runs:older")]);
    if (listed !== state.listed) {
      var first = !state.listed;
      state.listed = listed;
      listEl.replaceChildren.apply(listEl, first ? entering(children) : children);
    }
    subEl.textContent = state.failed ? "Could not refresh" : running.length + " running, " + today.length + " finished today";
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

  function workerWho(node) {
    if (!node.originAgent || node.originAgent === node.agent) return who(node.role, node.agent, 14);
    return [
      node.role ? h("span", { class: "tag", "data-role": node.role }, [roleEl(node.role, 14), h("span", { text: node.role })]) : null,
      h("span", { class: "tag", "data-agent": node.agent }, [
        harnessEl(node.originAgent, 14),
        h("span", { text: node.originAgent }),
        h("span", { "aria-hidden": "true", text: "\\u2192" }),
        harnessEl(node.agent, 14),
        h("span", { text: node.agent })
      ])
    ];
  }

  function tree(run, nodes, depth) {
    var rows = [];
    nodes.forEach(function (node) {
      var kind = workerKind(node);
      rows.push(h("button", {
        class: "row", type: "button", style: "padding-left: " + (12 + depth * 20) + "px",
        "aria-selected": state.session === node.id ? "true" : "false", "data-session": node.id,
        on: { click: function () { choose(run.runId, node.id); } }
      }, [
        tile(kind.icon, kind.color),
        h("span", { class: "text" }, [
          h("span", { class: "title", text: node.name || node.role || node.id }),
          workerSub(node, kind)
        ]),
        h("span", { class: "figure who" }, workerWho(node))
      ]));
      rows = rows.concat(tree(run, node.children, depth + 1));
    });
    return rows;
  }

  // What the worker is doing. A shell command shows as the command itself.
  function workerSub(node, kind) {
    var doing = tidy(node.activity);
    if (node.active) return h("span", { class: "sub" + (doing.command ? " command" : ""), text: doing.text });
    return h("span", { class: "sub", text: kind.label + " \\u00b7 " + doing.text });
  }

  function workerDetail(node) {
    var busy = !!state.busy[node.id];
    var canAct = node.origin !== "open";
    var events = state.events && state.events.id === node.id ? state.events : null;
    var head = h("div", { class: "section-head" }, [h("h3", { text: node.name || node.role || node.id })]);
    var children = [
      head,
      h("ul", { class: "meta" }, whoItems(node.role, node.agent).concat([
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
      children.push(h("p", { class: "body-text", text: events && events.message ? events.message : node.activity }));
      if (canAct) {
        children.push(h("textarea", {
          class: "field", "aria-label": "Your answer", placeholder: "Answer the worker", value: state.drafts[node.id] || "", disabled: busy,
          on: { input: function (event) {
            state.drafts[node.id] = event.target.value;
            state.shown = signatureOf(findRun(state.run));
          } }
        }));
        buttons.push(h("button", { class: "btn primary", type: "button", disabled: busy, on: { click: function () {
          var text = (state.drafts[node.id] || "").trim();
          if (text) send(node, text, "Sent.");
        } } }, [iconEl("msg"), h("span", { text: "Reply" })]));
      }
    }
    if (canAct && (node.need === "failed" || node.need === "interrupted")) {
      buttons.push(h("button", { class: "btn primary", type: "button", disabled: busy, on: { click: function () {
        send(node, ${JSON.stringify(RETRY_MESSAGE)}, "Retrying.");
      } } }, [iconEl("retry"), h("span", { text: "Retry" })]));
    }
    if (canAct && node.active) {
      buttons.push(h("button", { class: "btn danger", type: "button", disabled: busy, on: { click: function () {
        act(node.id, "/api/sessions/stop", { id: node.id }, function () { state.notes[node.id] = { error: false, text: "Stopped." }; });
      } } }, [iconEl("stop"), h("span", { text: "Stop" })]));
    }
    // Reply sits under the answer it sends; Retry and Stop sit beside the worker's name.
    if (node.need === "question" && buttons.length) children.push(h("div", { class: "actions" }, buttons));
    else if (buttons.length) head.appendChild(h("div", { class: "actions" }, buttons));
    children.push(note(node.id));
    children.push(foldHead("runs:events", "h3", "section-label", "Last events", null, renderDetail));
    if (isFolded("runs:events")) return children;
    if (!events) children.push(eventsLoading());
    else if (!events.events.length) children.push(h("p", { class: "notice", text: "No events yet." }));
    else children.push(eventLines(node.id, events.events));
    return children;
  }

  function runDetail(run) {
    var workers = flatten(run.roots);
    var active = run.active > 0;
    var started = workers.map(function (node) { return node.createdAt; }).sort()[0];
    var cost = workers.reduce(function (sum, node) { return sum + (typeof node.cost === "number" ? node.cost : 0); }, 0);
    var selected = workers.filter(function (node) { return node.id === state.session; })[0];
    var children = [];
    if (state.missing) children.push(h("p", { class: "notice", text: "That run is no longer listed." }));
    var kind = runKind(run);
    children.push(h("div", { class: "detail-head" }, [tile(kind.icon, kind.color, true), h("div", {}, [
      h("div", { class: "kind " + kind.color, text: kind.label }),
      h("h2", { text: runTitle(run) })
    ])]));
    children.push(h("ul", { class: "meta" }, [
      metaItem("branch", run.roots[0] && run.roots[0].branch),
      metaItem("flow", workers.length + (workers.length === 1 ? " worker" : " workers")),
      metaItem("clock", "Started " + clock(started) + " \\u00b7 " + ago(started, active ? state.data.generatedAt : run.updatedAt)),
      metaItem("coin", cost ? money(cost) : "")
    ]));
    children.push(foldHead("runs:workers", "h3", "section-label", "Workers", null, renderDetail));
    if (!isFolded("runs:workers")) children.push(h("div", { class: "rows", "data-tree": "1" }, tree(run, run.roots, 0)));
    state.workerAt = children.length;
    if (selected) children = children.concat(workerDetail(selected));
    return children;
  }

  // While an answer is being typed the pane is left alone, so a poll does not
  // take the focus away; it catches up once the draft is sent or cleared.
  function signatureOf(run) {
    var typing = !!(state.session && state.drafts[state.session]);
    return JSON.stringify([typing ? state.run : run, state.session, state.missing, typing ? null : state.events, state.busy, state.notes, isFolded("runs:events"), isFolded("runs:workers")]);
  }

  function renderDetail() {
    var run = state.run ? findRun(state.run) : null;
    var signature = run ? signatureOf(run) : "";
    if (signature === state.shown && run) return;
    state.shown = signature;
    if (!run) detailEl.replaceChildren(h("p", { class: "empty", text: "No run selected." }));
    else {
      // A new run brings the whole pane in; another worker of the same run
      // brings in only the worker part. A poll brings in nothing.
      var built = runDetail(run);
      var entered = state.run + "|" + state.session;
      if (entered !== state.entered) {
        state.enterFrom = state.entered.split("|")[0] === state.run ? state.workerAt : 0;
        state.enteredAt = Date.now();
        state.entered = entered;
      }
      entering(built.slice(state.enterFrom), state.enteredAt);
      detailEl.replaceChildren.apply(detailEl, built.filter(Boolean));
    }
  }

  function render() {
    if (!state.data) {
      subEl.textContent = state.failed ? "Could not refresh" : "";
      return;
    }
    renderList();
    renderDetail();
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
    list: `${renderHarnessSprite()}<header class="col-head"><h1>Runs</h1><p id="runs-sub" aria-live="polite"></p></header><div id="runs-list">${skeletonList()}</div>`,
    detail: `<div id="runs-detail" class="detail">${skeletonDetail()}</div>`,
    script: RUNS_PAGE_SCRIPT,
  });
}
