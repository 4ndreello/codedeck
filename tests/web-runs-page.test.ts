import { describe, expect, it } from "vitest";
import { ICON_PATHS } from "../src/web/icons.js";
import { RUNS_PAGE_SCRIPT, renderRunsPage } from "../src/web/runs-page.js";
import type { SessionNode, SessionRun, SessionsSnapshot } from "../src/web/sessions-routes.js";
import { FakeElement, jsonResponse, runPageScript, type FakeResponse } from "./helpers/page-script.js";

const NOW = "2026-12-19T15:00:00.000Z";

function node(overrides: Partial<SessionNode> & { id: string }): SessionNode {
  return {
    runId: "A", parentId: null, origin: "run", role: "general", name: overrides.id, agent: "claude", model: "sonnet", effort: "high",
    status: "working", active: true, path: "/repo/app", branch: "feat/x", createdAt: "2026-12-19T14:00:00.000Z", updatedAt: NOW,
    completedAt: null, tokens: 12345, cost: 0.5, activity: "Read x.ts", need: null, children: [], ...overrides,
  };
}

function run(runId: string, roots: SessionNode[], updatedAt = "2026-12-19T14:30:00.000Z"): SessionRun {
  const all = roots.flatMap(function walk(item): SessionNode[] { return [item, ...item.children.flatMap(walk)]; });
  return { runId, directory: null, active: all.filter((item) => item.active).length, total: all.length, updatedAt, roots };
}

function snapshot(runs: SessionRun[]): SessionsSnapshot {
  return { generatedAt: NOW, active: runs.reduce((sum, item) => sum + item.active, 0), runs };
}

const done = (id: string, extra: Partial<SessionNode> = {}) => node({ id, status: "completed", active: false, activity: "session completed", ...extra });

interface Options {
  search?: string;
  older?: SessionsSnapshot;
  more?: (limit: number) => SessionsSnapshot;
  events?: Record<string, { message: string | null; events: { time: string; kind: string; argument: string }[] }>;
  post?: (url: string, body: any) => FakeResponse | Promise<FakeResponse>;
  storage?: Map<string, string>;
  confirm?: (message: string) => boolean;
}

function open(initial: SessionsSnapshot | Error, options: Options = {}) {
  const gets: string[] = [];
  const posts: { url: string; body: any }[] = [];
  const page = { sessions: initial as SessionsSnapshot | Error };
  const result = runPageScript(RUNS_PAGE_SCRIPT, {
    deferTimeouts: true,
    selectors: ["#runs-list", "#runs-detail", "#runs-sub", "#runs-search"],
    search: options.search,
    storage: options.storage,
    confirm: options.confirm,
    fetch: async (url, init) => {
      if (init?.method === "POST") {
        const body = JSON.parse(init.body ?? "{}");
        posts.push({ url, body });
        return options.post ? options.post(url, body) : jsonResponse({ ok: true, queued: false });
      }
      gets.push(url);
      if (url.startsWith("/api/sessions/events")) {
        const id = new URLSearchParams(url.slice(url.indexOf("?"))).get("id")!;
        return jsonResponse({ id, ...(options.events?.[id] ?? { message: null, events: [] }) });
      }
      if (url === "/api/sessions?all=1") return jsonResponse(options.older ?? page.sessions);
      if (url.startsWith("/api/sessions?all=1&limit=")) return jsonResponse(options.more?.(Number(url.slice(url.lastIndexOf("=") + 1))) ?? page.sessions);
      if (page.sessions instanceof Error) throw page.sessions;
      return jsonResponse(page.sessions);
    },
  });
  const list = result.elements.get("#runs-list")!;
  const detail = result.elements.get("#runs-detail")!;
  const history = result.context.history as { replaced: string[] };
  return {
    ...result, page, gets, posts, list, detail, history,
    sub: result.elements.get("#runs-sub")!,
    searchBox: result.elements.get("#runs-search")!,
    runIds: () => list.findAll((element) => element.getAttribute("data-run") !== null).map((element) => element.getAttribute("data-run")),
    runRow: (id: string) => list.find((element) => element.getAttribute("data-run") === id)!,
    workerRow: (id: string) => detail.find((element) => element.getAttribute("data-session") === id)!,
    selectedRun: () => list.find((element) => element.getAttribute("aria-selected") === "true")?.getAttribute("data-run"),
    selectedWorker: () => detail.find((element) => element.getAttribute("data-session") !== null && element.getAttribute("aria-selected") === "true")?.getAttribute("data-session"),
    button: (label: string) => detail.find((element) => element.tagName === "button" && element.getAttribute("data-session") === null && element.text.trim() === label),
    field: () => detail.find((element) => element.tagName === "textarea"),
    pane: (name: string) => detail.find((element) => element.className === name)!,
    finished: () => detail.find((element) => element.getAttribute("data-finished") !== null),
    stack: () => list.find((element) => element.getAttribute("data-stack") !== null),
    fold: (key: string) => [list, detail].map((pane) => pane.find((element) => element.getAttribute("data-fold") === key)).find(Boolean),
    poll: async () => { result.timers[0].fn(); await result.settle(); },
  };
}

function type(field: FakeElement, text: string) {
  field.value = text;
  for (const listener of field.listeners.get("input") ?? []) listener({ target: field });
}

const TWO_RUNS = () => snapshot([
  run("A", [node({ id: "orch", role: "orchestrator", children: [node({ id: "w1", parentId: "orch", children: [node({ id: "w1a", parentId: "w1" })] }), done("w2", { parentId: "orch" })] })]),
  run("B", [done("solo", { runId: "B" })], "2026-12-19T13:00:00.000Z"),
]);

describe("renderRunsPage", () => {
  it("renders inside the shell with Runs marked current", () => {
    const html = renderRunsPage();
    expect(html).toContain('<a href="/runs" aria-current="page">');
    expect(html).toContain('id="runs-list"');
    expect(html).toContain('id="runs-detail"');
    expect(html).toContain('<input id="runs-search" class="search" type="search" placeholder="Search runs" aria-label="Search runs"');
  });
});

function search(box: FakeElement, text: string) {
  box.value = text;
  for (const listener of box.listeners.get("input") ?? []) listener({ target: box });
}

describe("Runs search", () => {
  const RUNS = () => snapshot([
    run("A", [node({ id: "orch", name: "billing refactor", role: "orchestrator", branch: "feat/billing", children: [node({ id: "w1", name: "tests", agent: "codex", parentId: "orch" })] })]),
    run("B", [done("solo", { runId: "B", name: "docs pass", branch: "docs/readme" })], "2026-12-19T13:00:00.000Z"),
  ]);

  it("filters runs by title, branch, worker name and harness as the user types", async () => {
    const page = open(RUNS());
    await page.settle();
    expect(page.runIds()).toEqual(["A", "B"]);
    search(page.searchBox, "readme");
    expect(page.runIds()).toEqual(["B"]);
    search(page.searchBox, "CODEX");
    expect(page.runIds()).toEqual(["A"]);
    search(page.searchBox, "billing tests");
    expect(page.runIds()).toEqual(["A"]);
    expect(page.sub.textContent).toBe("1 run matches");
    search(page.searchBox, "");
    expect(page.runIds()).toEqual(["A", "B"]);
    expect(page.sub.textContent).toBe("1 running, 1 finished today");
  });

  it("chooses the first match when the chosen run no longer matches and keeps the query in the address", async () => {
    const page = open(RUNS());
    await page.settle();
    expect(page.selectedRun()).toBe("A");
    search(page.searchBox, "docs");
    await page.settle();
    expect(page.selectedRun()).toBe("B");
    expect(page.history.replaced.at(-1)).toBe("/runs?run=B&session=solo&q=docs");
    search(page.searchBox, "solo");
    expect(page.selectedRun()).toBe("B");
  });

  it("says when nothing matches and that only the last 24 hours are searched", async () => {
    const page = open(RUNS());
    await page.settle();
    search(page.searchBox, "nothing-like-this");
    expect(page.runIds()).toEqual([]);
    expect(page.list.text).toContain("No run matches \u201cnothing-like-this\u201d.");
    expect(page.list.find((element) => element.getAttribute("data-scope") === "1")).toBeDefined();
    expect(page.detail.text).toContain("No run selected.");
  });

  it("keeps the filter across a poll and restores it from the address", async () => {
    const page = open(RUNS(), { search: "?q=docs" });
    await page.settle();
    expect(page.searchBox.value).toBe("docs");
    expect(page.runIds()).toEqual(["B"]);
    await page.poll();
    expect(page.runIds()).toEqual(["B"]);
  });

  it("clears the search on Escape", async () => {
    const page = open(RUNS());
    await page.settle();
    search(page.searchBox, "docs");
    for (const listener of page.searchBox.listeners.get("keydown") ?? []) listener({ key: "Escape", target: page.searchBox });
    expect(page.searchBox.value).toBe("");
    expect(page.runIds()).toEqual(["A", "B"]);
  });

  it("puts the query in the page as text, never as markup", async () => {
    const page = open(RUNS());
    await page.settle();
    const hostile = '<img src=x onerror="alert(1)">';
    search(page.searchBox, hostile);
    expect(page.list.find((element) => element.textContent === `No run matches \u201c${hostile}\u201d.`)).toBeDefined();
    expect(page.list.findAll((element) => element.innerHTML.includes("onerror"))).toEqual([]);
  });

  it("does not show in the detail a run the search leaves out", async () => {
    const page = open(RUNS(), { search: "?run=A&q=docs" });
    await page.settle();
    expect(page.runIds()).toEqual(["B"]);
    expect(page.selectedRun()).toBe("B");
    expect(page.detail.text).not.toContain("billing refactor");
    expect(page.detail.text).not.toContain("That run is no longer listed.");
  });

  it("lets go of a run that stops matching on a poll", async () => {
    const page = open(RUNS());
    await page.settle();
    search(page.searchBox, "billing");
    expect(page.selectedRun()).toBe("A");
    page.page.sessions = snapshot([
      run("A", [node({ id: "orch", name: "payments refactor", role: "orchestrator", branch: "feat/pay" })]),
      run("B", [done("solo", { runId: "B", name: "docs pass", branch: "docs/readme" })], "2026-12-19T13:00:00.000Z"),
    ]);
    await page.poll();
    expect(page.runIds()).toEqual([]);
    expect(page.sub.textContent).toBe("0 runs match");
    expect(page.detail.text).toContain("No run selected.");
  });

  it("picks again by the fold rule when the search is cleared", async () => {
    const storage = new Map([["codedeck.folded", JSON.stringify({ "runs:running": 1 })]]);
    const page = open(RUNS(), { storage });
    await page.settle();
    expect(page.selectedRun()).toBe("B");
    search(page.searchBox, "nothing-like-this");
    expect(page.detail.text).toContain("No run selected.");
    search(page.searchBox, "");
    expect(page.selectedRun()).toBe("B");
  });

  it("finds a run from yesterday that the default listing loaded, and lists it under Older", async () => {
    const page = open(snapshot([...RUNS().runs, run("Y", [done("late", { runId: "Y", name: "nightly import" })], "2026-12-18T20:00:00.000Z")]));
    await page.settle();
    expect(page.runIds()).toEqual(["A", "B"]);
    search(page.searchBox, "nightly");
    expect(page.runIds()).toEqual(["Y"]);
    expect(page.list.text).toMatch(/Older.*nightly import/s);
    expect(page.sub.textContent).toBe("1 run matches");
    expect(page.selectedRun()).toBe("Y");
    search(page.searchBox, "");
    expect(page.runIds()).toEqual(["A", "B"]);
  });

  it("filters Needs you too, and does not follow a worker into a run the search leaves out", async () => {
    const page = open(snapshot([...RUNS().runs, run("Q", [done("ask", { runId: "Q", name: "audit", need: "question" })])]), { search: "?run=gone&session=ask&q=docs" });
    await page.settle();
    expect(page.runIds()).toEqual(["B"]);
    expect(page.selectedRun()).toBe("B");
    search(page.searchBox, "audit");
    await page.settle();
    expect(page.runIds()).toEqual(["Q"]);
    expect(page.list.text).toContain("Needs you");
    expect(page.selectedWorker()).toBe("ask");
  });

  it("says the search covers only the loaded runs while more can be loaded", async () => {
    const older = { ...snapshot([...RUNS().runs, run("Y", [done("late", { runId: "Y", name: "nightly import" })], "2026-12-17T12:00:00.000Z")]), more: true, limit: 100 };
    const page = open(RUNS(), { older });
    await page.settle();
    page.list.find((element) => element.getAttribute("data-older") === "1")!.click();
    await page.settle();
    search(page.searchBox, "nightly");
    expect(page.list.find((element) => element.getAttribute("data-scope") === "1")?.text).toBe("Searching the runs loaded so far. Show more to search further.");
  });
});

describe("Runs page script", () => {
  it("groups runs as Running then Finished today, in the order the API gives", async () => {
    const page = open(snapshot([
      run("A", [node({ id: "a" })]),
      run("B", [done("b", { runId: "B" })], "2026-12-19T13:00:00.000Z"),
      run("C", [done("c", { runId: "C" })], "2026-12-19T12:00:00.000Z"),
      run("Y", [done("y", { runId: "Y" })], "2026-12-18T12:00:00.000Z"),
    ]));
    await page.settle();
    expect(page.list.text).toMatch(/Running.*\ba\b.*Finished today.*\bb\b.*\bc\b/s);
    expect(page.list.find((element) => element.getAttribute("data-run") === "Y")).toBeUndefined();
    expect(page.sub.textContent).toBe("1 running, 2 finished today");
    expect(page.timers.map((timer) => timer.ms)).toEqual([2000]);
  });

  it("shows the selected run with its figures and its worker tree by parent", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    expect(page.selectedRun()).toBe("A");
    const text = page.detail.text;
    for (const part of ["orch", "feat/x", "4 workers", "Started ", "1h", "$2.00", "3 working", "1 done", "Show 1 finished"]) expect(text).toContain(part);
    const tree = page.detail.find((element) => element.getAttribute("data-tree") === "1")!;
    expect(tree.children.map((row) => [row.getAttribute("data-session"), row.getAttribute("style")])).toEqual([
      ["orch", "padding-left: 12px"], ["w1", "padding-left: 32px"], ["w1a", "padding-left: 52px"],
    ]);
  });

  it("shows the selected worker's role, harness, model, effort, tokens, cost and events", async () => {
    const page = open(TWO_RUNS(), { events: { w1: { message: null, events: [{ time: NOW, kind: "Read", argument: "…/src/web/x.ts" }, { time: NOW, kind: "reply", argument: "Done." }] } } });
    await page.settle();
    page.workerRow("w1").click();
    await page.settle();
    expect(page.selectedWorker()).toBe("w1");
    expect(page.gets).toContain("/api/sessions/events?id=w1");
    const after = page.pane("worker").text;
    for (const part of ["general", "claude", "sonnet", "high", "12,345 tokens", "$0.50", "Last events", "Read", "…/src/web/x.ts", "reply", "Done."]) {
      expect(after).toContain(part);
    }
  });

  it("shows the last message and an answer field for a worker that asked a question", async () => {
    const asking = snapshot([run("A", [node({ id: "orch", children: [done("w1", { parentId: "orch", need: "question" })] })])]);
    const page = open(asking, { search: "?run=A&session=w1", events: { w1: { message: "Keep the Map view?", events: [{ time: NOW, kind: "reply", argument: "Keep the Map view?" }] } } });
    await page.settle();
    const text = page.detail.text;
    expect(text.indexOf("Keep the Map view?")).toBeLessThan(text.indexOf("Last events"));
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/send", body: { id: "w1", message: "Keep it." } }]);
  });

  it("selects the run and the worker named in the query string", async () => {
    const page = open(TWO_RUNS(), { search: "?run=A&session=w2" });
    await page.settle();
    expect(page.selectedRun()).toBe("A");
    expect(page.selectedWorker()).toBe("w2");
    expect(page.gets).toContain("/api/sessions/events?id=w2");
  });

  it("writes the selection to the query string without reloading", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    page.workerRow("w1").click();
    await page.settle();
    page.runRow("B").click();
    await page.settle();
    expect(page.history.replaced).toEqual(["/runs?run=A&session=w1", "/runs?run=B&session=solo"]);
    expect(page.selectedRun()).toBe("B");
  });

  it("keeps the run and worker selected across a refresh", async () => {
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1" });
    await page.settle();
    page.page.sessions = TWO_RUNS();
    await page.poll();
    expect(page.selectedRun()).toBe("A");
    expect(page.selectedWorker()).toBe("w1");
  });

  it("selects the first run and says so when the run in the query is not listed", async () => {
    const page = open(TWO_RUNS(), { search: "?run=gone&session=x" });
    await page.settle();
    expect(page.selectedRun()).toBe("A");
    expect(page.detail.text).toContain("That run is no longer listed.");
  });

  it("follows the selected worker when its run is listed under another id", async () => {
    const page = open(TWO_RUNS(), { search: "?run=gone&session=solo" });
    await page.settle();
    expect(page.selectedRun()).toBe("B");
    expect(page.selectedWorker()).toBe("solo");
    expect(page.detail.text).not.toContain("That run is no longer listed.");
    expect(page.history.replaced).toEqual(["/runs?run=B&session=solo"]);
  });

  it("does not say a run is missing when none was asked for", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    expect(page.detail.text).not.toContain("That run is no longer listed.");
  });

  it("adds runs finished before today when Show older is pressed", async () => {
    const older = snapshot([...TWO_RUNS().runs, run("Y", [done("yesterday", { runId: "Y" })], "2026-12-18T12:00:00.000Z")]);
    const page = open(TWO_RUNS(), { older });
    await page.settle();
    expect(page.list.text).not.toContain("yesterday");
    page.list.find((element) => element.getAttribute("data-older") === "1")!.click();
    await page.settle();
    expect(page.gets).toContain("/api/sessions?all=1");
    expect(page.list.text).toMatch(/Older.*yesterday/s);
    expect(page.list.find((element) => element.getAttribute("data-older") === "1")).toBeUndefined();
  });

  it("loads the next page of older sessions when Show more is pressed", async () => {
    const page1 = { ...snapshot([...TWO_RUNS().runs, run("Y", [done("yesterday", { runId: "Y" })], "2026-12-18T12:00:00.000Z")]), more: true, limit: 100 };
    const page2 = { ...snapshot([...page1.runs, run("Z", [done("last-week", { runId: "Z" })], "2026-12-12T12:00:00.000Z")]), more: false, limit: 200 };
    const page = open(TWO_RUNS(), { older: page1, more: (limit) => (limit === 200 ? page2 : page1) });
    await page.settle();
    page.list.find((element) => element.getAttribute("data-older") === "1")!.click();
    await page.settle();
    const more = () => page.list.find((element) => element.getAttribute("data-more") === "1");
    expect(page.list.text).toContain("yesterday");
    expect(page.list.text).not.toContain("last-week");
    more()!.click();
    await page.settle();
    expect(page.gets).toContain("/api/sessions?all=1&limit=200");
    expect(page.list.text).toMatch(/Older.*yesterday.*last-week/s);
    expect(more()).toBeUndefined();
    await page.poll();
    expect(page.gets.at(-1)?.startsWith("/api/sessions/events") ? page.gets.at(-2) : page.gets.at(-1)).toBe("/api/sessions?all=1&limit=200");
  });

  it("says where the list stops once the most sessions a page can read are shown", async () => {
    const capped = { ...snapshot([...TWO_RUNS().runs, run("Y", [done("yesterday", { runId: "Y" })], "2026-12-18T12:00:00.000Z")]), more: true, limit: 999 };
    const page = open(TWO_RUNS(), { older: capped });
    await page.settle();
    page.list.find((element) => element.getAttribute("data-older") === "1")!.click();
    await page.settle();
    expect(page.list.find((element) => element.getAttribute("data-more") === "1")).toBeUndefined();
    expect(page.list.find((element) => element.getAttribute("data-cap") === "1")?.text).toBe("Showing the newest 999 sessions.");
  });

  it("stops an active worker through /api/sessions/stop", async () => {
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1" });
    await page.settle();
    page.button("Stop")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/stop", body: { id: "w1" } }]);
  });

  it("offers no Stop on a finished worker or on an interactive session", async () => {
    const page = open(snapshot([run("A", [node({ id: "head", origin: "open", children: [done("w2", { parentId: "head" })] })])]));
    await page.settle();
    expect(page.selectedWorker()).toBe("head");
    expect(page.button("Stop")).toBeUndefined();
    page.finished()!.click();
    page.workerRow("w2").click();
    await page.settle();
    expect(page.button("Stop")).toBeUndefined();
  });

  it("retries a failed worker with the fixed message", async () => {
    const failed = snapshot([run("A", [done("w1", { status: "failed", need: "failed" })])]);
    const page = open(failed);
    await page.settle();
    page.button("Retry")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/send", body: { id: "w1", message: "Continue from where you stopped." } }]);
  });

  it("shows the daemon's message when an action fails", async () => {
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1", post: () => jsonResponse({ error: { code: "SESSION_BUSY", message: "Session w1 is busy" } }, 409) });
    await page.settle();
    page.button("Stop")!.click();
    await page.settle();
    expect(page.detail.text).toContain("Session w1 is busy");
  });

  it("keeps the answer field in place while the user types and a poll arrives", async () => {
    const asking = () => snapshot([run("A", [node({ id: "orch", activity: `step ${Math.random()}`, children: [done("w1", { parentId: "orch", need: "question" })] })])]);
    const page = open(asking(), { search: "?run=A&session=w1" });
    await page.settle();
    const field = page.field()!;
    type(field, "half an ans");
    page.page.sessions = asking();
    await page.poll();
    expect(page.field()).toBe(field);
  });

  it("marks a finished run by what its workers still need, never as done when one failed", async () => {
    const page = open(snapshot([
      run("F", [done("orch", { runId: "F", children: [done("bad", { runId: "F", parentId: "orch", status: "failed", need: "failed" }), done("ask", { runId: "F", parentId: "orch", need: "question" })] })]),
      run("R", [done("r", { runId: "R", need: "review" })]),
      run("D", [done("d", { runId: "D" })]),
      run("W", [node({ id: "w", runId: "W", children: [done("wf", { runId: "W", parentId: "w", status: "failed", need: "failed" })] })]),
    ]));
    await page.settle();
    const kinds = Object.fromEntries(["F", "R", "D", "W"].map((id) => [id, page.runRow(id).getAttribute("data-kind")]));
    expect(kinds).toEqual({ F: "Question", R: "Ready to review", D: "Done", W: "Running" });
    page.runRow("D").click();
    await page.settle();
    expect(page.pane("worker").text).toContain("Done");
    page.runRow("F").click();
    await page.settle();
    expect(page.selectedWorker()).toBe("ask");
    expect(page.pane("run-head").text).toContain("1 waiting for you");
    expect(page.list.text).toMatch(/Needs you.*\borch\b.*Running.*\bw\b.*Finished today/s);
  });

  it("leaves the rows in place when a poll brings nothing new", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    const row = page.runRow("A");
    page.page.sessions = TWO_RUNS();
    await page.poll();
    expect(page.runRow("A")).toBe(row);
    const changed = TWO_RUNS();
    changed.runs[0].total = 9;
    page.page.sessions = changed;
    await page.poll();
    expect(page.runRow("A")).not.toBe(row);
    expect(page.runRow("A").text).toContain("6 finished");
  });

  it("offers no Reply and no Retry on an interactive session", async () => {
    const page = open(snapshot([run("A", [
      done("ask", { origin: "open", need: "question" }),
      done("bad", { origin: "open", status: "failed", need: "failed" }),
    ])]));
    await page.settle();
    expect(page.selectedWorker()).toBe("ask");
    expect(page.field()).toBeUndefined();
    expect(page.button("Reply")).toBeUndefined();
    page.workerRow("bad").click();
    await page.settle();
    expect(page.button("Retry")).toBeUndefined();
    expect(page.posts).toEqual([]);
  });

  it("disables a worker's controls while its request is in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1", post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    page.button("Stop")!.click();
    await page.settle();
    expect(page.button("Stop")!.disabled).toBe(true);
    release(jsonResponse({ ok: true }));
    await page.settle();
    expect(page.detail.text).toContain("Stopped.");
  });

  it("disables Reply and the answer field while the reply is in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const page = open(snapshot([run("A", [done("w1", { need: "question" })])]), { post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.button("Reply")!.disabled).toBe(true);
    expect(page.field()!.disabled).toBe(true);
    release(jsonResponse({ ok: true, queued: false }));
    await page.settle();
    expect(page.detail.text).toContain("Sent.");
  });

  it("disables Retry while the retry is in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const page = open(snapshot([run("A", [done("w1", { status: "failed", need: "failed" })])]), { post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    page.button("Retry")!.click();
    await page.settle();
    expect(page.button("Retry")!.disabled).toBe(true);
    release(jsonResponse({ ok: true, queued: false }));
    await page.settle();
    expect(page.detail.text).toContain("Retrying.");
  });

  it("keeps the typed answer and shows the message when the reply fails", async () => {
    const asking = snapshot([run("A", [done("w1", { need: "question" })])]);
    const page = open(asking, { post: () => jsonResponse({ error: { code: "SESSION_BUSY", message: "Session w1 is busy" } }, 409) });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.detail.text).toContain("Session w1 is busy");
    expect(page.field()!.value).toBe("Keep it.");
    expect(page.button("Reply")!.disabled).toBe(false);
  });

  it("says the answer was queued when the daemon queued it", async () => {
    const asking = snapshot([run("A", [done("w1", { need: "question" })])]);
    const page = open(asking, { post: () => jsonResponse({ ok: true, queued: true }) });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.detail.text).toContain("Queued. It runs when the current turn ends.");
    expect(page.field()!.value).toBe("");
  });

  it("shows each event with the time it happened", async () => {
    const time = "2026-12-19T14:07:00.000Z";
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1", events: { w1: { message: null, events: [{ time, kind: "Read", argument: "x.ts" }] } } });
    await page.settle();
    const date = new Date(time);
    const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    const line = page.detail.find((element) => element.tagName === "li" && element.text.includes("x.ts"))!;
    expect(line.children.map((child) => child.text.trim())).toEqual([clock, "Read", "x.ts"]);
  });

  it("marks a working tile as spinning, in step with the clock, and no other", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    const spinning = page.runRow("A").find((element) => element.className.startsWith("mark"))!;
    expect(spinning.className).toBe("mark blue spin");
    expect(spinning.getAttribute("style")).toMatch(/^--spin-at: -\d+ms$/);
    const still = page.runRow("B").find((element) => element.className.startsWith("mark"))!;
    expect(still.className).not.toContain("spin");
    expect(still.getAttribute("style")).toBeNull();
  });

  it("brings the pane in when a run is chosen and leaves it still on a poll", async () => {
    const page = open(TWO_RUNS(), { events: { orch: { message: null, events: [{ time: NOW, kind: "Read", argument: "a.ts" }] } } });
    await page.settle();
    const panes = () => ["run-head", "workers", "worker"].flatMap((name) => page.pane(name).children);
    expect(panes().every((child) => child.className.includes("enter"))).toBe(true);
    page.page.sessions = snapshot([run("A", [node({ id: "orch", role: "orchestrator", activity: "Edit y.ts" })])]);
    await new Promise((resolve) => setTimeout(resolve, 260));
    await page.poll();
    expect(page.detail.text).toContain("Edit y.ts");
    expect(panes().some((child) => child.className.includes("enter"))).toBe(false);
  });

  it("brings in only the worker part when another worker of the same run is chosen", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    const head = page.pane("run-head").children[0];
    await new Promise((resolve) => setTimeout(resolve, 260));
    page.workerRow("w1").click();
    await page.settle();
    expect(page.pane("run-head").children[0]).toBe(head);
    expect(page.pane("workers").children.some((child) => child.className.includes("enter"))).toBe(false);
    expect(page.pane("worker").children.every((child) => child.className.includes("enter"))).toBe(true);
  });

  it("marks as fresh only an event that arrived after the first paint", async () => {
    const events = { w1: { message: null, events: [{ time: NOW, kind: "Read", argument: "a.ts" }] } };
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1", events });
    await page.settle();
    const lines = () => page.detail.findAll((element) => element.tagName === "li" && element.children.length === 3);
    expect(lines().map((line) => line.className)).toEqual([""]);
    events.w1.events.push({ time: NOW, kind: "Edit", argument: "b.ts" });
    await page.poll();
    expect(lines().map((line) => line.className)).toEqual(["", "fresh"]);
  });

  it("shows a shell call as the command inside it, in the worker row and in the events", async () => {
    const wrapped = "/usr/bin/bash -lc 'codedeck wait 83f7 | tail -5'";
    const page = open(snapshot([run("A", [node({ id: "w1", activity: `bash ${wrapped}` })])]), {
      events: { w1: { message: null, events: [{ time: NOW, kind: "bash", argument: wrapped }, { time: NOW, kind: "bash", argument: 'bash -lc "echo it\'s' }] } },
    });
    await page.settle();
    const sub = page.workerRow("w1").find((element) => element.className.startsWith("sub"))!;
    expect(sub.textContent).toBe("codedeck wait 83f7 | tail -5");
    expect(sub.className).toBe("sub command");
    const args = page.detail.findAll((element) => element.className.startsWith("arg"));
    expect(args.map((element) => [element.textContent, element.className])).toEqual([
      ["codedeck wait 83f7 | tail -5", "arg command"],
      ["echo it's", "arg command"],
    ]);
  });

  it("leaves a call that is not a shell wrapper as it came", async () => {
    const page = open(snapshot([run("A", [node({ id: "w1", activity: "Read …/bash/x.ts" })])]), {
      events: { w1: { message: null, events: [{ time: NOW, kind: "Read", argument: "…/bash/x.ts" }, { time: NOW, kind: "reply", argument: "Done." }] } },
    });
    await page.settle();
    expect(page.workerRow("w1").find((element) => element.className.startsWith("sub"))!.className).toBe("sub");
    const args = page.detail.findAll((element) => element.className.startsWith("arg"));
    expect(args.map((element) => [element.textContent, element.className])).toEqual([["…/bash/x.ts", "arg"], ["Done.", "arg prose"]]);
  });

  it("puts Stop beside the worker's name and Reply under the answer", async () => {
    const working = open(snapshot([run("A", [node({ id: "w1" })])]));
    await working.settle();
    const head = working.detail.find((element) => element.className.startsWith("section-head"))!;
    expect(head.text).toContain("w1");
    expect(head.find((element) => element.tagName === "button")!.text).toContain("Stop");
    const asking = open(snapshot([run("A", [done("w1", { need: "question" })])]));
    await asking.settle();
    expect(asking.detail.find((element) => element.className.startsWith("section-head"))!.find((element) => element.tagName === "button")).toBeUndefined();
    expect(asking.button("Reply")).toBeDefined();
  });

  it("shows placeholders until the first answer, and for events until they are read", async () => {
    const html = renderRunsPage();
    expect(html).toMatch(/id="runs-list"><div aria-hidden="true">.*class="row sk-row"/s);
    expect(html).toMatch(/id="runs-detail" class="detail"><div aria-hidden="true">.*class="sk-lines"/s);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const result = runPageScript(RUNS_PAGE_SCRIPT, {
    deferTimeouts: true,
      selectors: ["#runs-list", "#runs-detail", "#runs-sub", "#runs-search"],
      fetch: async (url) => {
        if (url.startsWith("/api/sessions/events")) { await held; return jsonResponse({ id: "w1", message: null, events: [] }); }
        return jsonResponse(snapshot([run("A", [node({ id: "w1" })])]));
      },
    });
    await result.settle();
    const detail = result.elements.get("#runs-detail")!;
    expect(detail.find((element) => element.className.startsWith("sk-lines"))).toBeDefined();
    expect(detail.text).toContain("Loading events");
    release();
    await result.settle();
    expect(detail.find((element) => element.className.startsWith("sk-lines"))).toBeUndefined();
    expect(detail.text).toContain("No events yet.");
  });

  it("marks each worker with an icon for its role and the logo of its harness", async () => {
    const page = open(snapshot([run("A", [node({ id: "orch", role: "orchestrator", agent: "codex", children: [
      node({ id: "rev", parentId: "orch", role: "reviewer", agent: "antigravity" }),
      node({ id: "odd", parentId: "orch", role: "auditor", agent: "newharness" }),
    ] })])]));
    await page.settle();
    const marks = (id: string) => {
      const row = page.workerRow(id);
      const role = row.find((element) => element.getAttribute("data-role") !== null)!;
      const agent = row.find((element) => element.getAttribute("data-agent") !== null)!;
      return [role.text.trim(), role.children[0].innerHTML, agent.text.trim(), agent.children[0].innerHTML];
    };
    const [role, roleIcon, agent, logo] = marks("orch");
    expect([role, agent]).toEqual(["orchestrator", "codex"]);
    expect(roleIcon).toContain(ICON_PATHS.flow);
    expect(logo).toContain('<use href="#hi-codex"/>');
    expect(marks("rev")[1]).toContain(ICON_PATHS.eye);
    expect(marks("rev")[3]).toContain('<use href="#hi-antigravity"/>');
    expect(marks("odd")[1]).toContain(ICON_PATHS.shield);
    expect(marks("odd")[3]).toContain(ICON_PATHS.box);
    expect(renderRunsPage()).toContain('<symbol id="hi-codex"');
  });

  it("folds the finished workers of a working run, and keeps the choice in the link", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    expect(page.workerRow("w2")).toBeUndefined();
    page.finished()!.click();
    expect(page.workerRow("w2")).toBeDefined();
    expect(page.finished()!.text).toContain("Hide 1 finished");
    expect(page.history.replaced.at(-1)).toBe("/runs?run=A&session=orch&finished=1");
    await page.poll();
    expect(page.workerRow("w2")).toBeDefined();
    const again = open(TWO_RUNS(), { search: "?run=A&session=orch&finished=1" });
    await again.settle();
    expect(again.workerRow("w2")).toBeDefined();
  });

  it("shows the finished workers at once when nothing is left working", async () => {
    const page = open(TWO_RUNS(), { search: "?run=B" });
    await page.settle();
    expect(page.selectedWorker()).toBe("solo");
  });

  it("keeps a finished parent in the tree while a worker under it still works", async () => {
    const page = open(snapshot([run("A", [done("orch", { children: [node({ id: "w1", parentId: "orch" }), done("w2", { parentId: "orch" })] })])]));
    await page.settle();
    expect(page.workerRow("orch").getAttribute("style")).toBe("padding-left: 12px");
    expect(page.workerRow("w1").getAttribute("style")).toBe("padding-left: 32px");
    expect(page.finished()!.text).toContain("Show 1 finished");
  });

  it("keeps failed workers in sight and counts the ones to review on the fold", async () => {
    const page = open(snapshot([run("A", [node({ id: "w1" }), done("bad", { status: "failed", need: "failed", needDetail: "CRASH: out of memory" }), done("r1", { need: "review" }), done("d1")])]));
    await page.settle();
    expect(page.workerRow("bad").text).toContain("CRASH: out of memory");
    expect(page.finished()!.text).toMatch(/Show 2 finished.*1 to review/);
  });

  it("gathers finished runs with the same name in one row that opens on them", async () => {
    const same = (id: string) => run(id, [done(id, { runId: id, name: "read-the-spec", branch: `feat/${id}` })]);
    const page = open(snapshot([run("A", [node({ id: "a" })]), same("S1"), same("S2"), run("D", [done("d", { runId: "D" })])]));
    await page.settle();
    expect(page.stack()!.text).toMatch(/read-the-spec.*\u00d72/);
    expect(page.runRow("S1")).toBeUndefined();
    page.stack()!.click();
    expect(page.runRow("S2").text).toContain("feat/S2");
    page.runRow("S2").click();
    await page.settle();
    expect(page.selectedRun()).toBe("S2");
    page.stack()!.click();
    expect(page.runRow("S2")).toBeUndefined();
  });

  it("names a shared project folder after the folder, and a worktree after its oldest session", async () => {
    const shared = (directory: string) => ({ ...run("X", [node({ id: "newer", createdAt: "2026-12-19T14:10:00.000Z" }), node({ id: "oldest" })]), directory });
    for (const [directory, title] of [["C:\\dev\\esp-lab", "esp-lab"], ["/home/me/.codedeck/worktrees/ab12/9f3c", "oldest"]]) {
      const page = open(snapshot([shared(directory)]));
      await page.settle();
      expect(page.pane("run-head").find((element) => element.tagName === "h2")!.text).toBe(title);
    }
  });

  it("dismisses a worker that waits for the user", async () => {
    const page = open(snapshot([run("A", [done("bad", { origin: "open", status: "failed", need: "failed" })])]));
    await page.settle();
    expect(page.detail.text).toContain("Interactive session: answer it in its terminal.");
    page.button("Dismiss")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/dismiss", body: { id: "bad" } }]);
  });

  it("links a worker to review to its changes since the commit it started from", async () => {
    const page = open(snapshot([run("A", [done("w1", { need: "review", path: "/repo/my app", baseCommit: "abc123" })])]));
    await page.settle();
    const link = page.detail.find((element) => element.tagName === "a")!;
    expect(link.getAttribute("href")).toBe("/review?repo=%2Frepo%2Fmy%20app&ref=abc123");
  });

  it("stops every active worker of a run once confirmed, sparing the interactive session", async () => {
    let answer = false;
    const asked: string[] = [];
    const page = open(snapshot([run("A", [node({ id: "head", origin: "open", children: [node({ id: "w1", parentId: "head" }), node({ id: "w2", parentId: "head" })] })])]), {
      confirm: (message) => { asked.push(message); return answer; },
    });
    await page.settle();
    page.button("Stop run")!.click();
    await page.settle();
    expect(page.posts).toEqual([]);
    answer = true;
    page.button("Stop run")!.click();
    await page.settle();
    expect(asked[0]).toBe("Stop head and its 2 active workers?");
    expect(page.posts.map((post) => post.body.id)).toEqual(["w1", "w2"]);
    expect(page.pane("run-head").text).toContain("Stopped.");
  });

  it("names role and harness on the rows only when they differ between workers", async () => {
    const page = open(TWO_RUNS(), { search: "?run=A&session=w1" });
    await page.settle();
    expect(page.workerRow("w1").find((element) => element.getAttribute("data-agent") !== null)).toBeUndefined();
    expect(page.workerRow("w1").find((element) => element.getAttribute("data-role") !== null)).toBeDefined();
    expect(page.pane("worker").find((element) => element.getAttribute("data-agent") !== null)!.text).toContain("claude");
  });

  it("draws Retry with its own icon, not the spinner", async () => {
    const page = open(snapshot([run("A", [done("w1", { status: "failed", need: "failed" })])]));
    await page.settle();
    const retry = page.button("Retry")!;
    expect(retry.children[0].innerHTML).toContain("M21 3v5h-5");
  });

  it("says it could not refresh and keeps the list when a poll fails", async () => {
    const page = open(TWO_RUNS());
    await page.settle();
    page.page.sessions = new Error("down");
    await page.poll();
    expect(page.sub.textContent).toBe("Could not refresh");
    expect(page.runRow("A")).toBeDefined();
  });

  it("draws fallback events with the flow icon", async () => {
    const page = open(snapshot([run("A", [node({ id: "w1" })])]), {
      events: {
        w1: {
          message: null,
          events: [{ time: NOW, kind: "fallback", argument: "claude/claude-opus-4 -> opencode/deepseek-r1 (USAGE_LIMIT)" }],
        },
      },
    });
    await page.settle();
    const line = page.detail.find((element) => element.tagName === "li" && element.text.includes("fallback"))!;
    expect(line).toBeDefined();
    expect(line.children[1].children[0].innerHTML).toContain(ICON_PATHS.flow);
  });

  it("shows origin to current harness with both logos when a worker fell back", async () => {
    const page = open(snapshot([run("A", [
      done("switched", { role: "general", agent: "opencode", originAgent: "claude" }),
      done("same", { role: "reviewer", agent: "claude", originAgent: "claude" }),
    ])]));
    await page.settle();

    const switchedTag = page.workerRow("switched").find((element) => element.getAttribute("data-agent") !== null)!;
    expect(switchedTag.getAttribute("data-agent")).toBe("opencode");
    expect(switchedTag.text.replace(/\s+/g, " ").trim()).toBe("claude → opencode");
    const logos = switchedTag.children.filter((child) => child.className.includes("logo"));
    expect(logos.map((el) => el.innerHTML)).toEqual([
      expect.stringContaining('<use href="#hi-claude"/>'),
      expect.stringContaining('<use href="#hi-opencode"/>'),
    ]);

    const sameTag = page.workerRow("same").find((element) => element.getAttribute("data-agent") !== null)!;
    expect(sameTag.text.trim()).toBe("claude");
    expect(sameTag.text).not.toContain("→");
  });

  it("shows Account limit and resetsAt in worker detail for USAGE_LIMIT failures", async () => {
    const withReset = open(snapshot([run("A", [
      done("w1", {
        status: "failed",
        need: "failed",
        failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, resetsAt: "2026-12-19T18:30:00.000Z" },
      }),
    ])]));
    await withReset.settle();
    expect(withReset.detail.text).toContain("Account limit");
    expect(withReset.detail.text).toContain("2026-12-19T18:30:00.000Z");

    const withoutReset = open(snapshot([run("A", [
      done("w2", {
        status: "failed",
        need: "failed",
        failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true },
      }),
    ])]));
    await withoutReset.settle();
    expect(withoutReset.detail.text).toContain("Account limit");
    expect(withoutReset.detail.text).not.toContain("resets");
  });

  it("brings the detail into view when a run is picked on a narrow screen, and not on a wide one", async () => {
    for (const narrow of [true, false]) {
      const page = open(TWO_RUNS());
      await page.settle();
      const scrolled: unknown[] = [];
      // The detail column (the pane's parent) carries the scroll margin, so it is what scrolls.
      (page.detail as unknown as { parentNode: unknown }).parentNode = { scrollIntoView: (options: unknown) => { scrolled.push(options); } };
      page.context.matchMedia = (query: string) => ({ matches: query === "(max-width: 767px)" ? narrow : false });
      page.runRow("B").click();
      expect(scrolled).toEqual(narrow ? [{ block: "start", behavior: "smooth" }] : []);
    }
  });

  it("folds a group of runs and the sections of the detail, and remembers it", async () => {
    const storage = new Map<string, string>();
    const page = open(TWO_RUNS(), { storage, events: { orch: { message: null, events: [{ time: NOW, kind: "Read", argument: "seen.ts" }] } } });
    await page.settle();
    const listed = () => page.list.findAll((element) => element.getAttribute("data-run") !== null).map((element) => element.getAttribute("data-run"));
    expect(listed()).toEqual(["A", "B"]);
    expect(page.fold("runs:today")!.text).toContain("Finished today");

    page.fold("runs:today")!.click();
    expect(listed()).toEqual(["A"]);
    expect(page.fold("runs:today")!.getAttribute("aria-expanded")).toBe("false");
    await page.poll();
    expect(listed()).toEqual(["A"]);

    expect(page.detail.text).toContain("seen.ts");
    page.fold("runs:events")!.click();
    expect(page.detail.text).not.toContain("seen.ts");
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "runs:today": 1, "runs:events": 1 });

    const again = open(TWO_RUNS(), { storage });
    await again.settle();
    expect(again.list.findAll((element) => element.getAttribute("data-run") !== null).map((element) => element.getAttribute("data-run"))).toEqual(["A"]);
    expect(again.fold("runs:events")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("selects the first run of an open group when Running is folded", async () => {
    const storage = new Map([["codedeck.folded", JSON.stringify({ "runs:running": 1 })]]);
    const page = open(TWO_RUNS(), { storage });
    await page.settle();
    expect(page.selectedRun()).toBe("B");
  });
});

