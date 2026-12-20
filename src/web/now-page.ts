import { CONSOLE_CLIENT_JS } from "./console-client.js";
import { NEEDS_PAGE, NEEDS_PAGE_MAX } from "./now-routes.js";
import { renderHarnessSprite } from "./setup-icons.js";
import { renderShell, skeletonDetail, skeletonList } from "./shell.js";

export const RETRY_MESSAGE = "Continue from where you stopped.";

export const NOW_PAGE_SCRIPT = `${CONSOLE_CLIENT_JS}
(function () {
  var listEl = document.getElementById("now-list");
  var detailEl = document.getElementById("now-detail");
  var subEl = document.getElementById("now-sub");
  var state = { data: null, selected: null, events: null, busy: {}, notes: {}, drafts: {}, failed: false, shown: "", entered: null, enteredAt: 0, limit: 0, loadingMore: false };

  function needKey(item) { return "need:" + item.id; }
  function runKey(run) { return "run:" + run.runId; }

  function select() {
    var data = state.data;
    var needs = data.needsYou.map(needKey);
    var running = data.running.map(runKey);
    var keys = needs.concat(running);
    if (state.selected && keys.indexOf(state.selected) >= 0) return;
    // The first item of an open group; a folded group's rows cannot show the selection.
    var shown = (isFolded("now:needs") ? [] : needs).concat(isFolded("now:running") ? [] : running);
    state.selected = shown[0] || keys[0] || null;
  }

  // The role and the harness as marks alone: the list is narrow, and the names
  // are in the detail and in the tooltip.
  function marks(role, agent) {
    return h("span", { class: "marks" }, [
      role ? h("span", { title: role, "data-role": role }, [roleEl(role, 14)]) : null,
      agent ? h("span", { title: agent, "data-agent": agent }, [harnessEl(agent, 14)]) : null
    ]);
  }

  function row(key, tileEl, title, sub, figure, who) {
    return h("button", {
      class: "row", type: "button", "aria-selected": state.selected === key ? "true" : "false", "data-key": key,
      on: { click: function () { state.selected = key; render(); revealDetail(detailEl.parentNode || detailEl); loadEvents(); } }
    }, [tileEl, h("span", { class: "text" }, [h("span", { class: "title", text: title }), h("span", { class: "sub", text: sub })]), who, h("span", { class: "figure", text: figure })]);
  }

  // What a group shows while it is open: its rows, or the line saying it is empty.
  function needsRows(data) {
    if (!data.needsYou.length) return [h("p", { class: "empty", text: "Nothing is waiting on you." })];
    var rows = [h("div", { class: "rows" }, data.needsYou.map(function (item) {
      var kind = KINDS[item.kind];
      return row(needKey(item), tile(kind.icon, kind.color), item.name || item.id, kind.label + " \\u00b7 " + item.runLabel, ago(item.since, data.generatedAt), marks(item.role, item.agent));
    }))];
    // The rest comes a page at a time. The route answers at most
    // ${NEEDS_PAGE_MAX} items; past that, say where the list stops.
    if (data.more && (data.limit || 0) >= ${NEEDS_PAGE_MAX}) rows.push(h("p", { class: "empty", "data-cap": "1", text: "Showing the first " + ${NEEDS_PAGE_MAX} + " items, " + data.more + " more not shown." }));
    else if (data.more) rows.push(h("div", { class: "actions empty" }, [h("button", { class: "btn", type: "button", "data-more": "1", disabled: state.loadingMore, on: { click: function () {
      state.limit = Math.min((data.limit || ${NEEDS_PAGE}) + ${NEEDS_PAGE}, ${NEEDS_PAGE_MAX});
      state.loadingMore = true;
      render();
      load().then(function () { state.loadingMore = false; render(); });
    } } }, [h("span", { text: state.loadingMore ? "Loading" : "Show more (" + data.more + ")" })])]));
    return rows;
  }
  function runningRows(data) {
    if (!data.running.length) return h("p", { class: "empty", text: "No run is active." });
    return h("div", { class: "rows" }, data.running.map(function (run) {
      return row(runKey(run), tile("spin", "blue"), runTitle(run), run.active + " of " + run.total + " working", ago(run.updatedAt, data.generatedAt), marks(run.roots[0] && run.roots[0].role, run.roots[0] && run.roots[0].agent));
    }));
  }
  function renderList() {
    var data = state.data;
    var waiting = data.needsYou.length + data.more;
    var children = [foldHead("now:needs", "h2", "group-label", "Needs you", waiting || null, render)].concat(isFolded("now:needs") ? [] : needsRows(data));
    children.push(foldHead("now:running", "h2", "group-label", "Running", data.running.length || null, render));
    if (!isFolded("now:running")) children.push(runningRows(data));
    children.push(h("p", { class: "empty", text: "Showing the last 24 hours" }));
    // Rows are replaced only when what they show changed, so a poll does not
    // take the keyboard focus or the hover off the row under the user.
    var listed = JSON.stringify([data.needsYou, data.more, data.limit, !!state.loadingMore, data.running, state.selected, String(data.generatedAt).slice(0, 16), isFolded("now:needs"), isFolded("now:running")]);
    if (listed !== state.listed) {
      var first = !state.listed;
      state.listed = listed;
      listEl.replaceChildren.apply(listEl, first ? entering(children) : children);
    }
    subEl.textContent = state.failed ? "Could not refresh" : data.needsYou.length + data.more + " waiting, " + data.running.length + " running";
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

  function note(id) {
    var value = state.notes[id];
    return value ? h("p", { class: "notice" + (value.error ? " error" : ""), text: value.text }) : null;
  }

  function send(item, message, sentText) {
    return act(item.id, "/api/sessions/send", { id: item.id, message: message }, function (body) {
      delete state.drafts[item.id];
      state.notes[item.id] = { error: false, text: body.queued ? "Queued. It runs when the current turn ends." : sentText };
    });
  }

  function needDetail(item) {
    var kind = KINDS[item.kind];
    var busy = !!state.busy[item.id];
    var children = [
      h("div", { class: "detail-head" }, [tile(kind.icon, kind.color, true), h("div", {}, [
        h("div", { class: "kind " + kind.color, text: kind.label }),
        h("h2", { text: item.name || item.id })
      ])]),
      h("ul", { class: "meta" }, [
        metaItem("layers", item.runLabel),
        metaItem("branch", item.branch)
      ].concat(whoItems(item.role, item.agent), [
        metaItem("cpu", item.model),
        metaItem("clock", ago(item.since, state.data.generatedAt)),
        metaItem("coin", money(item.cost))
      ])),
      h("p", { class: "body-text", text: item.detail })
    ];
    var buttons = [];
    if (item.canAct && item.kind === "question") {
      children.push(h("textarea", {
        class: "field", "aria-label": "Your answer", placeholder: "Answer the worker", value: state.drafts[item.id] || "", disabled: busy,
        on: { input: function (event) {
          state.drafts[item.id] = event.target.value;
          state.shown = signatureOf(selection());
        } }
      }));
      buttons.push(h("button", { class: "btn primary", type: "button", disabled: busy, on: { click: function () {
        var text = (state.drafts[item.id] || "").trim();
        if (text) send(item, text, "Sent.");
      } } }, [iconEl("msg"), h("span", { text: "Reply" })]));
    }
    if (item.canAct && (item.kind === "failed" || item.kind === "interrupted")) {
      buttons.push(h("button", { class: "btn primary", type: "button", disabled: busy, on: { click: function () {
        send(item, ${JSON.stringify(RETRY_MESSAGE)}, "Retrying.");
      } } }, [iconEl("retry"), h("span", { text: "Retry" })]));
    }
    buttons.push(h("button", { class: "btn", type: "button", disabled: busy, on: { click: function () {
      act(item.id, "/api/sessions/dismiss", { id: item.id }, function () {});
    } } }, [iconEl("check"), h("span", { text: "Dismiss" })]));
    children.push(h("div", { class: "actions" }, buttons));
    if (!item.canAct) children.push(h("p", { class: "notice", text: "Interactive session: answer it in its terminal." }));
    children.push(note(item.id));
    var events = state.events && state.events.id === item.id ? state.events.events : null;
    children.push(foldHead("now:events", "h3", "section-label", "Last events", null, renderDetail));
    if (isFolded("now:events")) return children;
    if (!events) children.push(eventsLoading());
    else if (!events.length) children.push(h("p", { class: "notice", text: "No events yet." }));
    else children.push(eventLines(item.id, events));
    return children;
  }

  function runDetail(run) {
    var workers = flatten(run.roots);
    var stoppable = workers.filter(function (node) { return node.active && node.origin !== "open"; });
    var title = runTitle(run);
    var busy = !!state.busy[run.runId];
    var children = [
      h("div", { class: "detail-head" }, [tile("spin", "blue", true), h("div", {}, [
        h("div", { class: "kind blue", text: "Running" }),
        h("h2", { text: title })
      ])]),
      h("ul", { class: "meta" }, [
        metaItem("branch", run.roots[0] && run.roots[0].branch),
        metaItem("flow", run.active + " of " + run.total + " working"),
        metaItem("clock", ago(run.updatedAt, state.data.generatedAt))
      ]),
      foldHead("now:workers", "h3", "section-label", "Workers", null, renderDetail),
      isFolded("now:workers") ? null : h("ul", { class: "lines" }, workers.map(function (node) {
        var doing = tidy(node.activity);
        return h("li", { title: doing.text }, [
          h("span", { class: "what" }, [harnessEl(node.agent, 14), h("span", { text: node.name || node.role || node.agent })]),
          h("span", { class: "arg" + (doing.command ? " command" : ""), text: doing.text })
        ]);
      }))
    ];
    var buttons = [h("a", { class: "btn", href: "/runs?run=" + encodeURIComponent(run.runId) }, [iconEl("layers"), h("span", { text: "Open run" })])];
    if (stoppable.length) {
      buttons.push(h("button", { class: "btn danger", type: "button", disabled: busy, on: { click: function () {
        var count = stoppable.length;
        if (!confirm("Stop " + title + " and its " + count + " active " + (count === 1 ? "session" : "sessions") + "?")) return;
        state.busy[run.runId] = true;
        state.notes[run.runId] = null;
        renderDetail();
        Promise.all(stoppable.map(function (node) { return postJson("/api/sessions/stop", { id: node.id }); })).then(function (results) {
          state.busy[run.runId] = false;
          var failure = results.filter(function (result) { return !result.ok; })[0];
          state.notes[run.runId] = failure ? { error: true, text: errorText(failure) } : { error: false, text: "Stopped." };
          renderDetail();
          load();
        });
      } } }, [iconEl("stop"), h("span", { text: "Stop run" })]));
    }
    children.push(h("div", { class: "actions" }, buttons));
    children.push(note(run.runId));
    return children;
  }

  function selection() {
    var data = state.data;
    var need = data.needsYou.filter(function (item) { return needKey(item) === state.selected; })[0];
    if (need) return { id: need.id, value: need, children: needDetail };
    var run = data.running.filter(function (candidate) { return runKey(candidate) === state.selected; })[0];
    if (run) return { id: run.runId, value: run, children: runDetail };
    return null;
  }

  // The detail is rebuilt only when what it shows changed, so a poll does not
  // reset the answer being typed. Nor do fresh events while a draft is open;
  // they show once it is sent or cleared.
  function signatureOf(chosen) {
    if (!chosen) return "";
    var events = !state.drafts[chosen.id] && state.events && state.events.id === chosen.id ? state.events.events : null;
    return JSON.stringify([state.selected, chosen.value, !!state.busy[chosen.id], state.notes[chosen.id] || null, events, isFolded("now:events"), isFolded("now:workers")]);
  }

  function renderDetail() {
    var chosen = selection();
    var signature = signatureOf(chosen);
    if (signature === state.shown) return;
    state.shown = signature;
    if (!chosen) detailEl.replaceChildren(h("p", { class: "empty", text: "Nothing selected." }));
    else {
      // The pane animates in when another item is chosen, never on a poll.
      var built = chosen.children(chosen.value);
      if (state.entered !== state.selected) {
        state.entered = state.selected;
        state.enteredAt = Date.now();
      }
      entering(built, state.enteredAt);
      detailEl.replaceChildren.apply(detailEl, built.filter(Boolean));
    }
  }

  function render() {
    if (!state.data) {
      subEl.textContent = state.failed ? "Could not refresh" : "";
      return;
    }
    select();
    renderList();
    renderDetail();
  }

  // The last events of the selected item, read again on every poll.
  function loadEvents() {
    var chosen = state.data ? selection() : null;
    if (!chosen || chosen.children !== needDetail) return Promise.resolve();
    var id = chosen.id;
    return getJson("/api/sessions/events?id=" + encodeURIComponent(id)).then(function (body) {
      // An answer for an item the user already left is dropped.
      if (state.selected !== "need:" + id) return;
      state.events = { id: id, events: body.events || [] };
      renderDetail();
    }).catch(function () {
      if (state.selected !== "need:" + id) return;
      if (!state.events || state.events.id !== id) state.events = { id: id, events: [] };
      renderDetail();
    });
  }

  function load() {
    var asked = state.limit;
    return getJson("/api/now" + (asked ? "?limit=" + asked : "")).then(function (data) {
      // A poll that left before Show more asked for a shorter page; its answer is dropped.
      if (asked !== state.limit) return;
      state.data = data;
      state.failed = false;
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

export function renderNowPage(): string {
  return renderShell({
    active: "/",
    title: "Now",
    list: `${renderHarnessSprite()}<header class="col-head"><h1>Now</h1><p id="now-sub" aria-live="polite"></p></header><div id="now-list">${skeletonList()}</div>`,
    detail: `<div id="now-detail" class="detail">${skeletonDetail()}</div>`,
    script: NOW_PAGE_SCRIPT,
  });
}
