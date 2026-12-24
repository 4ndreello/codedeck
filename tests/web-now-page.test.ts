import { describe, expect, it } from "vitest";
import { NOW_PAGE_SCRIPT, renderNowPage } from "../src/web/now-page.js";
import type { NeedItem, NowSnapshot } from "../src/web/now-routes.js";
import type { SessionNode, SessionRun } from "../src/web/sessions-routes.js";
import { FakeElement, jsonResponse, runPageScript, type FakeResponse } from "./helpers/page-script.js";

const NOW = "2026-12-19T12:00:00.000Z";

function need(overrides: Partial<NeedItem> & { id: string; kind: NeedItem["kind"] }): NeedItem {
  return {
    name: overrides.id, role: "general", agent: "claude", model: "sonnet", runId: "run-1", runLabel: "sessions page",
    branch: "feat/sessions-page", since: "2026-12-19T11:58:00.000Z", detail: `detail of ${overrides.id}`, cost: 0.42, canAct: true,
    ...overrides,
  };
}

function node(overrides: Partial<SessionNode> & { id: string }): SessionNode {
  return {
    runId: "run-9", parentId: null, origin: "run", role: "general", name: overrides.id, agent: "claude", model: null, effort: null,
    status: "working", active: true, path: "/repo/app", branch: "feat/x", createdAt: NOW, updatedAt: NOW, completedAt: null,
    tokens: 0, cost: null, activity: "Read x.ts", children: [], ...overrides,
  };
}

function run(roots: SessionNode[], runId = "run-9"): SessionRun {
  const all = roots.flatMap((root) => [root, ...root.children]);
  return { runId, directory: null, active: all.filter((item) => item.active).length, total: all.length, updatedAt: "2026-12-19T11:30:00.000Z", roots };
}

function snapshot(needsYou: NeedItem[], running: SessionRun[] = [], more = 0): NowSnapshot {
  return { generatedAt: NOW, needsYou, more, running };
}

interface Posted { url: string; body: any }

function open(initial: NowSnapshot | Error, options: { post?: (posted: Posted) => FakeResponse | Promise<FakeResponse>; confirm?: (message: string) => boolean; events?: Record<string, { time: string; kind: string; argument: string }[]>; holdEvents?: (id: string) => Promise<FakeResponse> | undefined; storage?: Map<string, string> } = {}) {
  const posts: Posted[] = [];
  const gets: string[] = [];
  const page = { now: initial as NowSnapshot | Error };
  const run = runPageScript(NOW_PAGE_SCRIPT, {
    deferTimeouts: true,
    selectors: ["#now-list", "#now-detail", "#now-sub"],
    confirm: options.confirm,
    storage: options.storage,
    fetch: async (url, init) => {
      if (init?.method === "POST") {
        const posted = { url, body: JSON.parse(init.body ?? "{}") };
        posts.push(posted);
        return options.post ? options.post(posted) : jsonResponse({ ok: true, queued: false });
      }
      gets.push(url);
      if (url.startsWith("/api/sessions/events")) {
        const id = new URLSearchParams(url.slice(url.indexOf("?"))).get("id")!;
        return options.holdEvents?.(id) ?? jsonResponse({ id, message: null, events: options.events?.[id] ?? [] });
      }
      if (page.now instanceof Error) throw page.now;
      return jsonResponse(page.now);
    },
  });
  const list = run.elements.get("#now-list")!;
  const detail = run.elements.get("#now-detail")!;
  return {
    ...run, page, posts, gets, list, detail,
    sub: run.elements.get("#now-sub")!,
    rows: () => list.findAll((element) => element.className === "row"),
    selectedKey: () => list.find((element) => element.getAttribute("aria-selected") === "true")?.getAttribute("data-key"),
    button: (label: string) => detail.find((element) => element.tagName === "button" && element.text.includes(label)),
    field: () => detail.find((element) => element.tagName === "textarea"),
    fold: (key: string) => [list, detail].map((pane) => pane.find((element) => element.getAttribute("data-fold") === key)).find(Boolean),
    poll: async () => { run.timers[0].fn(); await run.settle(); },
  };
}

function type(field: FakeElement, text: string) {
  field.value = text;
  for (const listener of field.listeners.get("input") ?? []) listener({ target: field });
}

describe("renderNowPage", () => {
  it("renders inside the shell with Now marked current", () => {
    const html = renderNowPage();
    expect(html).toContain('<a href="/" aria-current="page">');
    expect(html).toContain('id="now-list"');
    expect(html).toContain('id="now-detail"');
  });
});

describe("Now page script", () => {
  it("lists Needs you and Running and selects the first item with its detail", async () => {
    const page = open(snapshot(
      [need({ id: "board-view", kind: "question", detail: "Keep the Map view or ship without it?" }), need({ id: "tests", kind: "failed" })],
      [run([node({ id: "orchestrator" })])],
    ));
    await page.settle();
    expect(page.list.text).toMatch(/Needs you.*board-view.*tests.*Running.*orchestrator/s);
    expect(page.rows()).toHaveLength(3);
    expect(page.selectedKey()).toBe("need:board-view");
    const text = page.detail.text;
    for (const part of ["Question", "board-view", "feat/sessions-page", "general", "claude", "sonnet", "2m", "$0.42", "Keep the Map view or ship without it?"]) {
      expect(text).toContain(part);
    }
  });

  it("marks each row with the role and the harness of its session", async () => {
    const page = open(snapshot([need({ id: "board-view", kind: "question", role: "general", agent: "claude" })]));
    await page.settle();
    const row = page.rows()[0];
    const role = row.find((element) => element.getAttribute("data-role") !== null)!;
    const agent = row.find((element) => element.getAttribute("data-agent") !== null)!;
    expect([role.getAttribute("title"), agent.getAttribute("title")]).toEqual(["general", "claude"]);
    expect(role.children[0].innerHTML).toContain("M4 17l6-5-6-5");
    expect(agent.children[0].innerHTML).toContain('<use href="#hi-claude"/>');
  });

  it("polls /api/now every 2 s", async () => {
    const page = open(snapshot([]));
    await page.settle();
    expect(page.timers.map((timer) => timer.ms)).toEqual([2000]);
  });

  it("waits for a slow answer before the next poll, and pauses while the tab is hidden", async () => {
    const page = open(snapshot([]));
    await page.settle();
    const nowGets = () => page.gets.filter((url) => url === "/api/now").length;
    expect(nowGets()).toBe(1);

    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    page.context.fetch = async () => { await slow; return jsonResponse(snapshot([])); };
    await page.poll();
    // The answer is still out: no timer is pending, so no request stacks behind it.
    expect(page.timers).toEqual([]);
    release();
    await page.settle();
    expect(page.timers.map((timer) => timer.ms)).toEqual([2000]);

    const fetched: string[] = [];
    page.context.fetch = async (url: string) => { fetched.push(url); return jsonResponse(snapshot([])); };
    page.setHidden(true);
    await page.poll();
    expect(fetched).toEqual([]);
    expect(page.timers).toEqual([]);
    page.setHidden(false);
    await page.settle();
    expect(fetched).toEqual(["/api/now"]);
    expect(page.timers.map((timer) => timer.ms)).toEqual([2000]);
  });

  it("renders the detail of the row the user selects", async () => {
    const page = open(snapshot([need({ id: "a", kind: "question" }), need({ id: "b", kind: "failed", detail: "HARNESS_CRASH: exit 1" })]));
    await page.settle();
    page.rows()[1].click();
    expect(page.selectedKey()).toBe("need:b");
    expect(page.detail.text).toContain("HARNESS_CRASH: exit 1");
    expect(page.detail.text).toContain("Failed");
  });

  it("keeps the selection across a refresh while the item is present, then falls to the first", async () => {
    const page = open(snapshot([need({ id: "a", kind: "question" }), need({ id: "b", kind: "failed" })]));
    await page.settle();
    page.rows()[1].click();
    page.page.now = snapshot([need({ id: "z", kind: "question" }), need({ id: "a", kind: "question" }), need({ id: "b", kind: "failed" })]);
    await page.poll();
    expect(page.selectedKey()).toBe("need:b");
    page.page.now = snapshot([need({ id: "z", kind: "question" }), need({ id: "a", kind: "question" })]);
    await page.poll();
    expect(page.selectedKey()).toBe("need:z");
  });

  it("says nothing is waiting and selects the first running run", async () => {
    const page = open(snapshot([], [run([node({ id: "orchestrator" })])]));
    await page.settle();
    expect(page.list.text).toContain("Nothing is waiting on you.");
    expect(page.selectedKey()).toBe("run:run-9");
    expect(page.detail.text).toContain("Running");
  });

  it("sends the typed answer of a question through /api/sessions/send", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]));
    await page.settle();
    type(page.field()!, "  Keep it.  ");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/send", body: { id: "q", message: "Keep it." } }]);
  });

  it("does not send an empty answer", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]));
    await page.settle();
    type(page.field()!, "   ");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.posts).toEqual([]);
  });

  it.each(["failed", "interrupted"] as const)("retries a %s session with the fixed message", async (kind) => {
    const page = open(snapshot([need({ id: "f", kind })]));
    await page.settle();
    expect(page.field()).toBeUndefined();
    page.button("Retry")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/send", body: { id: "f", message: "Continue from where you stopped." } }]);
  });

  it.each(["question", "failed", "interrupted", "review"] as const)("dismisses a %s item through /api/sessions/dismiss", async (kind) => {
    const page = open(snapshot([need({ id: "x", kind })]));
    await page.settle();
    page.button("Dismiss")!.click();
    await page.settle();
    expect(page.posts).toEqual([{ url: "/api/sessions/dismiss", body: { id: "x" } }]);
  });

  it("offers only Dismiss on a review item", async () => {
    const page = open(snapshot([need({ id: "r", kind: "review" })]));
    await page.settle();
    expect(page.button("Reply")).toBeUndefined();
    expect(page.button("Retry")).toBeUndefined();
    expect(page.detail.text).toContain("Ready to review");
  });

  it("says the message was queued when the daemon queued it", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]), { post: () => jsonResponse({ ok: true, queued: true }) });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.detail.text).toContain("Queued. It runs when the current turn ends.");
  });

  it("shows the returned message and keeps the typed text when an action fails", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]), {
      post: () => jsonResponse({ error: { code: "SESSION_BUSY", message: "Session q has another lifecycle operation in progress" } }, 409),
    });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.detail.text).toContain("Session q has another lifecycle operation in progress");
    expect(page.field()!.value).toBe("Keep it.");
    expect(page.button("Reply")!.disabled).toBe(false);
  });

  it("disables the controls of the session while its request is in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const page = open(snapshot([need({ id: "q", kind: "question" })]), { post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    type(page.field()!, "Keep it.");
    page.button("Reply")!.click();
    await page.settle();
    expect(page.button("Reply")!.disabled).toBe(true);
    expect(page.button("Dismiss")!.disabled).toBe(true);
    expect(page.field()!.disabled).toBe(true);
    release(jsonResponse({ ok: true, queued: false }));
    await page.settle();
    expect(page.button("Dismiss")!.disabled).toBe(false);
  });

  it("disables Stop run while its requests are in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const workers = [node({ id: "root", children: [node({ id: "w1" })] })];
    const page = open(snapshot([], [run(workers)]), { confirm: () => true, post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    page.button("Stop run")!.click();
    await page.settle();
    expect(page.button("Stop run")!.disabled).toBe(true);
    release(jsonResponse({ ok: true }));
    await page.settle();
  });

  it("renders no Reply, Retry or Stop for an interactive session", async () => {
    const page = open(snapshot(
      [need({ id: "q", kind: "question", canAct: false }), need({ id: "f", kind: "failed", canAct: false })],
      [run([node({ id: "open-root", origin: "open" })])],
    ));
    await page.settle();
    expect(page.button("Reply")).toBeUndefined();
    expect(page.field()).toBeUndefined();
    page.rows()[1].click();
    expect(page.button("Retry")).toBeUndefined();
    page.rows()[2].click();
    expect(page.button("Stop run")).toBeUndefined();
  });

  it("asks before stopping a run and posts nothing when declined", async () => {
    const asked: string[] = [];
    const workers = [node({ id: "root", children: [node({ id: "w1" }), node({ id: "w2", active: false, status: "completed" })] })];
    const page = open(snapshot([], [run(workers)]), { confirm: (message) => { asked.push(message); return false; } });
    await page.settle();
    page.button("Stop run")!.click();
    await page.settle();
    expect(asked).toEqual(["Stop root and its 2 active sessions?"]);
    expect(page.posts).toEqual([]);
  });

  it("stops every active session of the run once confirmed", async () => {
    const workers = [node({ id: "root", children: [node({ id: "w1" }), node({ id: "w2", active: false, status: "completed" })] })];
    const page = open(snapshot([], [run(workers)]), { confirm: () => true });
    await page.settle();
    page.button("Stop run")!.click();
    await page.settle();
    expect(page.posts).toEqual([
      { url: "/api/sessions/stop", body: { id: "root" } },
      { url: "/api/sessions/stop", body: { id: "w1" } },
    ]);
  });

  it("keeps the list and says it could not refresh when a poll fails", async () => {
    const page = open(snapshot([need({ id: "a", kind: "failed" })]));
    await page.settle();
    page.page.now = new Error("down");
    await page.poll();
    expect(page.sub.textContent).toBe("Could not refresh");
    expect(page.rows()).toHaveLength(1);
  });

  it("keeps the typed answer when a poll brings the same item", async () => {
    const item = need({ id: "q", kind: "question" });
    const page = open(snapshot([item]));
    await page.settle();
    const field = page.field()!;
    type(field, "half an ans");
    page.page.now = snapshot([item]);
    await page.poll();
    expect(page.field()).toBe(field);
    expect(page.field()!.value).toBe("half an ans");
  });

  it("shows the last events of the selected item, and of the next one when the selection moves", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" }), need({ id: "f", kind: "failed" })]), {
      events: {
        q: [{ time: "2026-12-19T11:57:00.000Z", kind: "Read", argument: "…/src/board.ts" }, { time: "2026-12-19T11:58:00.000Z", kind: "reply", argument: "Keep the Map view?" }],
        f: [{ time: "2026-12-19T11:50:00.000Z", kind: "Bash", argument: "npm test" }],
      },
    });
    await page.settle();
    expect(page.gets).toContain("/api/sessions/events?id=q");
    const text = page.detail.text;
    expect(text).toMatch(/Last events.*Read.*…\/src\/board\.ts.*reply.*Keep the Map view\?/s);
    expect(text).not.toContain("npm test");
    page.rows()[1].click();
    await page.settle();
    expect(page.gets).toContain("/api/sessions/events?id=f");
    expect(page.detail.text).toMatch(/Last events.*Bash.*npm test/s);
    expect(page.detail.text).not.toContain("board.ts");
  });

  it("never shows one item's events under another, even when its answer arrives late", async () => {
    let release: (response: FakeResponse) => void = () => {};
    let held = false;
    const page = open(snapshot([need({ id: "q", kind: "question" }), need({ id: "f", kind: "failed" })]), {
      events: { f: [{ time: "2026-12-19T11:50:00.000Z", kind: "Bash", argument: "npm test" }] },
      holdEvents: (id) => {
        if (id !== "q" || held) return undefined;
        held = true;
        return new Promise((resolve) => { release = resolve; });
      },
    });
    await page.settle();
    expect(page.detail.text).toContain("Loading events");
    page.rows()[1].click();
    await page.settle();
    expect(page.detail.text).toMatch(/Last events.*Bash.*npm test/s);
    release(jsonResponse({ id: "q", message: null, events: [{ time: "2026-12-19T11:57:00.000Z", kind: "Read", argument: "late.ts" }] }));
    await page.settle();
    expect(page.selectedKey()).toBe("need:f");
    expect(page.detail.text).toContain("npm test");
    expect(page.detail.text).not.toContain("late.ts");
    page.rows()[0].click();
    expect(page.detail.text).not.toContain("npm test");
  });

  it("shows each event with the time it happened", async () => {
    const time = "2026-12-19T11:57:00.000Z";
    const page = open(snapshot([need({ id: "q", kind: "question" })]), { events: { q: [{ time, kind: "Read", argument: "x.ts" }] } });
    await page.settle();
    const date = new Date(time);
    const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    const line = page.detail.find((element) => element.tagName === "li" && element.text.includes("x.ts"))!;
    expect(line.children.map((child) => child.text.trim())).toEqual([clock, "Read", "x.ts"]);
  });

  it("disables Retry while its request is in flight", async () => {
    let release: (response: FakeResponse) => void = () => {};
    const page = open(snapshot([need({ id: "f", kind: "failed" })]), { post: () => new Promise((resolve) => { release = resolve; }) });
    await page.settle();
    page.button("Retry")!.click();
    await page.settle();
    expect(page.button("Retry")!.disabled).toBe(true);
    expect(page.button("Dismiss")!.disabled).toBe(true);
    release(jsonResponse({ ok: true, queued: false }));
    await page.settle();
    expect(page.button("Dismiss")!.disabled).toBe(false);
  });

  it("says so when the selected item has no events", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]));
    await page.settle();
    expect(page.detail.text).toMatch(/Last events.*No events yet\./s);
  });

  it("leaves the rows in place when a poll brings nothing new", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" }), need({ id: "f", kind: "failed" })]));
    await page.settle();
    const rows = page.rows();
    page.page.now = snapshot([need({ id: "q", kind: "question" }), need({ id: "f", kind: "failed" })]);
    await page.poll();
    expect(page.rows()).toEqual(rows);
    expect(page.rows()[0]).toBe(rows[0]);
    page.page.now = snapshot([need({ id: "f", kind: "failed" })]);
    await page.poll();
    expect(page.rows()).toHaveLength(1);
    expect(page.rows()[0]).not.toBe(rows[1]);
  });

  it("puts session text in the page as text, never as markup", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const page = open(snapshot([need({ id: "q", kind: "question", name: hostile, detail: hostile, runLabel: hostile, branch: hostile })]));
    await page.settle();
    const withMarkup = [...page.list.findAll(() => true), ...page.detail.findAll(() => true)].filter((element) => element.innerHTML !== "");
    expect(withMarkup.length).toBeGreaterThan(0);
    for (const element of withMarkup) expect(element.innerHTML.startsWith("<svg ")).toBe(true);
    expect(withMarkup.some((element) => element.innerHTML.includes("onerror"))).toBe(false);
    expect(page.detail.text).toContain(hostile);
  });

  it("offers the items beyond the page and loads the next page on Show more", async () => {
    const first = { ...snapshot([need({ id: "a", kind: "failed" })], [], 7), limit: 50 };
    const page = open(first);
    await page.settle();
    const more = () => page.list.find((element) => element.getAttribute("data-more") === "1");
    expect(more()!.text).toBe("Show more (7)");
    expect(page.sub.textContent).toBe("8 waiting, 0 running");
    expect(page.gets[0]).toBe("/api/now");

    page.page.now = { ...snapshot([need({ id: "a", kind: "failed" }), need({ id: "b", kind: "failed" })]), limit: 100 };
    more()!.click();
    await page.settle();
    expect(page.gets).toContain("/api/now?limit=100");
    expect(page.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:a", "need:b"]);
    expect(more()).toBeUndefined();
    await page.poll();
    expect(page.gets.filter((url) => url.startsWith("/api/now")).at(-1)).toBe("/api/now?limit=100");
  });

  it("says where the list stops once the most items a page can hold are shown", async () => {
    const page = open({ ...snapshot([need({ id: "a", kind: "failed" })], [], 3), limit: 1000 });
    await page.settle();
    expect(page.list.find((element) => element.getAttribute("data-more") === "1")).toBeUndefined();
    expect(page.list.find((element) => element.getAttribute("data-cap") === "1")?.text).toBe("Showing the first 1000 items, 3 more not shown.");
  });

  it("folds a group under its heading and keeps it folded across a poll and the next visit", async () => {
    const storage = new Map<string, string>();
    const data = snapshot([need({ id: "q", kind: "question" })], [run([node({ id: "w" })])]);
    const page = open(data, { storage });
    await page.settle();
    const head = page.fold("now:running")!;
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(head.text).toContain("Running");
    expect(head.text).toContain("1");
    expect(page.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:q", "run:run-9"]);

    head.click();
    expect(page.fold("now:running")!.getAttribute("aria-expanded")).toBe("false");
    expect(page.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:q"]);
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "now:running": 1 });
    await page.poll();
    expect(page.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:q"]);

    const again = open(data, { storage });
    await again.settle();
    expect(again.fold("now:running")!.getAttribute("aria-expanded")).toBe("false");
    expect(again.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:q"]);
    again.fold("now:running")!.click();
    expect(again.rows().map((row) => row.getAttribute("data-key"))).toEqual(["need:q", "run:run-9"]);
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({});
  });

  it("folds the last events of the detail", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]), { events: { q: [{ time: NOW, kind: "Read", argument: "a.ts" }] } });
    await page.settle();
    expect(page.detail.text).toContain("a.ts");
    page.fold("now:events")!.click();
    expect(page.detail.text).toContain("Last events");
    expect(page.detail.text).not.toContain("a.ts");
  });

  it("still folds when the browser keeps no storage", async () => {
    const page = open(snapshot([need({ id: "q", kind: "question" })]));
    await page.settle();
    page.fold("now:needs")!.click();
    expect(page.rows()).toHaveLength(0);
    expect(page.fold("now:needs")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("selects the first item of an open group when Needs you is folded", async () => {
    const storage = new Map([["codedeck.folded", JSON.stringify({ "now:needs": 1 })]]);
    const page = open(snapshot([need({ id: "q", kind: "question" })], [run([node({ id: "w" })])]), { storage });
    await page.settle();
    expect(page.selectedKey()).toBe("run:run-9");
  });

  it("keeps a fold made in another tab when it folds here", async () => {
    const storage = new Map<string, string>();
    const page = open(snapshot([need({ id: "q", kind: "question" })], [run([node({ id: "w" })])]), { storage });
    await page.settle();
    storage.set("codedeck.folded", JSON.stringify({ "runs:today": 1 }));
    page.fold("now:running")!.click();
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "runs:today": 1, "now:running": 1 });
  });
});
