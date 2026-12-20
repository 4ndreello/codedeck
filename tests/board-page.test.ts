import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { BoardCardView } from "../src/daemon/protocol.js";
import type { BoardCardSnapshot, BoardSnapshot } from "../src/web/board-routes.js";
import {
  type BoardPageEvent,
  formatBoardTime,
  renderBoardColumns,
  renderBoardDetail,
  renderBoardPage,
  renderBoardProjects,
  startBoardPage,
} from "../src/web/board-page.js";

const T = "2026-12-19T12:00:00.000Z";
const SHOWN_T = formatBoardTime(T);

function card(overrides: Partial<BoardCardView> & { id: number; title: string }): BoardCardView {
  return {
    project: "/repo",
    stage: "backlog",
    ref: null,
    revision: 0,
    archived: false,
    createdAt: T,
    updatedAt: T,
    column: "backlog",
    attention: false,
    sessions: [],
    ...overrides,
  };
}

const snapshot: BoardSnapshot = {
  projects: [
    { project: "/repo", cards: 3, updatedAt: T },
    { project: "/other", cards: 1, updatedAt: T },
  ],
  project: "/repo",
  cards: [
    card({ id: 1, title: "Login flow" }),
    card({ id: 2, title: "Search", stage: "review", column: "review" }),
    card({ id: 3, title: "Broken worker", stage: "doing", column: "attention", attention: true }),
  ],
};

function escapeTestSnapshot(): BoardSnapshot {
  return {
    projects: [{ project: "/repo", cards: 1, updatedAt: T }],
    project: "/repo",
    cards: [card({ id: 1, title: "<script>alert('title')</script>", ref: "<b>ref</b>" })],
  };
}

const detail: BoardCardSnapshot = {
  card: card({ id: 2, title: "Search", stage: "review", column: "review", revision: 2 }),
  spec: "Build search.\n<script>alert('spec')</script>",
  revisions: [
    { cardId: 2, revision: 1, author: "human", createdAt: T },
    { cardId: 2, revision: 2, author: "session-a", createdAt: T },
  ],
  log: [
    { seq: 1, cardId: 2, type: "created", author: "human", createdAt: T, data: {} },
    { seq: 2, cardId: 2, type: "note", author: "session-a", createdAt: T, data: { text: "moved on" } },
  ],
};

function fakeElement() {
  return {
    innerHTML: "",
    textContent: null as string | null,
    hidden: true,
    setAttribute: vi.fn(),
    addEventListener: vi.fn<(type: string, listener: (event: BoardPageEvent) => void) => void>(),
    dispatchClick(event: BoardPageEvent) {
      for (const [type, listener] of this.addEventListener.mock.calls) {
        if (type === "click") listener(event);
      }
    },
  };
}

function fakeDocument(ids: string[]) {
  const elements: Record<string, ReturnType<typeof fakeElement>> = {};
  for (const id of ids) elements[id] = fakeElement();
  return { elements, document: { getElementById: (id: string) => elements[id] ?? null } };
}

describe("renderBoardColumns", () => {
  it("groups the cards by column, what needs the user first, and names the empty columns in one line", () => {
    const html = renderBoardColumns(snapshot);
    const positions = ["Needs attention", "Review", "Backlog"].map((label) => html.indexOf(`<span>${label}</span><span class="count">1</span>`));

    for (const position of positions) expect(position).toBeGreaterThan(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).toContain('<p class="empty-groups">Nothing in <span>Doing</span>, <span>Done</span></p>');
    expect(html).not.toContain("No cards.");
  });

  it("places each card in the column the API reported", () => {
    const html = renderBoardColumns(snapshot);
    const column = (label: string) => {
      const start = html.indexOf(`aria-label="${label}"`);
      return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start));
    };

    expect(column("Backlog")).toContain("Login flow");
    expect(column("Backlog")).not.toContain("Search");
    expect(column("Review")).toContain("Search");
    expect(column("Review")).not.toContain("Login flow");
    expect(column("Needs attention")).toContain("Broken worker");
    expect(column("Needs attention")).toContain("Doing, a session needs you");
    expect(column("Doing")).toBe("");
  });

  it("marks the selected card and says how to add the first one", () => {
    expect(renderBoardColumns(snapshot, 2)).toContain('data-card="2" aria-selected="true"');
    expect(renderBoardColumns(snapshot, 2)).toContain('data-card="1" aria-selected="false"');
    const empty = renderBoardColumns({ ...snapshot, cards: [] });
    expect(empty).toContain("No cards in this project yet");
    expect(empty).toContain("codedeck board add");
  });

  it("escapes every value that comes from a card", () => {
    const html = renderBoardColumns(escapeTestSnapshot());

    expect(html).not.toContain("<script>alert('title')</script>");
    expect(html).toContain("&lt;script&gt;alert(&#39;title&#39;)&lt;/script&gt;");
    expect(html).not.toContain("<b>ref</b>");
    expect(html).toContain('<span class="ref">&lt;b&gt;ref&lt;/b&gt;</span>');
  });
});

describe("renderBoardProjects", () => {
  it("offers a selector only when more than one project has cards", () => {
    expect(renderBoardProjects(snapshot, "/repo")).toContain('data-project="/other"');
    expect(renderBoardProjects(snapshot, "/repo")).toContain('aria-pressed="true"');

    const single: BoardSnapshot = { ...snapshot, projects: [snapshot.projects[0]] };
    expect(renderBoardProjects(single, "/repo")).toBe("");
  });
});

describe("renderBoardDetail", () => {
  it("renders the spec as escaped plain text, the revisions and the log", () => {
    const html = renderBoardDetail(detail);

    expect(html).toContain("<pre class=\"spec\">");
    expect(html).toContain("Build search.");
    expect(html).not.toContain("<script>alert('spec')</script>");
    expect(html).toContain("&lt;script&gt;alert(&#39;spec&#39;)&lt;/script&gt;");
    expect(html).toContain("revision 1");
    expect(html).toContain("revision 2");
    expect(html).toContain("session-a");
    expect(html).toContain("moved on");
    expect(html).toContain(`<strong>revision 1</strong><span>human · <time title="${T}">${SHOWN_T}</time></span>`);
    expect(html).toContain(`<strong>revision 2</strong><span>session-a · <time title="${T}">${SHOWN_T}</time></span>`);
    expect(html).toContain(`<strong>created</strong><span>human · <time title="${T}">${SHOWN_T}</time></span>`);
    expect(html).toContain(`<strong>note</strong><span>session-a · <time title="${T}">${SHOWN_T}</time></span>`);
  });

  it("shows what each log entry changed, escaped", () => {
    const html = renderBoardDetail({
      ...detail,
      log: [
        { seq: 1, cardId: 2, type: "stage_changed", author: "system", createdAt: T, data: { from: "backlog", to: "doing" } },
        { seq: 2, cardId: 2, type: "spec_revised", author: "human", createdAt: T, data: { revision: 2 } },
        { seq: 3, cardId: 2, type: "session_linked", author: "system", createdAt: T, data: { sessionId: "abc123" } },
        { seq: 4, cardId: 2, type: "title_changed", author: "human", createdAt: T, data: { from: "<b>Old</b>", to: "New" } },
        { seq: 5, cardId: 2, type: "ref_changed", author: "human", createdAt: T, data: { from: null, to: "MEG-1" } },
      ],
    });

    expect(html).toContain("<p>backlog → doing</p>");
    expect(html).toContain("<p>revision 2</p>");
    expect(html).toContain("<p>abc123</p>");
    expect(html).toContain("<p>&lt;b&gt;Old&lt;/b&gt; → New</p>");
    expect(html).toContain("<p>(none) → MEG-1</p>");
  });

  it("shows the attention note only when the column differs from the stage", () => {
    expect(renderBoardDetail(detail)).not.toContain("attention-note");
    const flagged = { ...detail, card: { ...detail.card, column: "attention" as const, attention: true } };
    expect(renderBoardDetail(flagged)).toContain('<p class="notice attention-note">Needs attention: the card is in Review');
    expect(renderBoardDetail(flagged)).toContain('<div class="kind amber">Needs attention</div>');
  });

  it("asks for a card when none is selected", () => {
    expect(renderBoardDetail(null)).toContain("Select a card");
  });

  it("renders each revision as a button that marks the chosen one", () => {
    const html = renderBoardDetail(detail, 1);

    expect(html).toContain('<button data-revision="1" aria-pressed="true">');
    expect(html).toContain('<button data-revision="2" aria-pressed="false">');
    expect(html).toContain("Spec · revision 1");
    expect(renderBoardDetail(detail)).toContain('<button data-revision="2" aria-pressed="true">');
  });

  it("renders an empty revision as an empty spec block", () => {
    const html = renderBoardDetail({ ...detail, spec: "" });

    expect(html).toContain('<pre class="spec"></pre>');
    expect(html).not.toContain("No spec yet.");
  });

  it("says so when a card has no spec", () => {
    expect(renderBoardDetail({ ...detail, spec: null })).toContain("No spec yet");
  });
});

describe("startBoardPage", () => {
  it("loads the board, keeps the project in storage, and loads a selected card", async () => {
    const { elements, document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const stored = new Map<string, string>();
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith("/api/board/card")) return { ok: true, json: async () => detail };
      return { ok: true, json: async () => snapshot };
    });
    const intervals = vi.fn((_callback: () => void, _milliseconds: number) => 0);
    const controller = startBoardPage({
      fetch,
      poll: intervals,
      document,
      storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    });

    await controller.refresh();

    expect(fetch).toHaveBeenCalledWith("/api/board");
    expect(stored.get("codedeck.board.project")).toBe("/repo");
    expect(elements["board-columns"].innerHTML).toContain("Login flow");
    expect(intervals).toHaveBeenCalledOnce();
    expect(intervals.mock.calls[0]![1]).toBe(2000);

    const target = (attribute: string, value: string) => ({
      closest: (selector: string) => selector === `[${attribute}]` ? { getAttribute: () => value } : null,
    });
    expect(controller.act({ target: target("data-card", "2") })).toBe(true);
    await controller.detailLoaded;

    expect(fetch).toHaveBeenCalledWith("/api/board/card?id=2");
    expect(elements["board-detail"].innerHTML).toContain("Build search.");
    expect(controller.act({ target: {} })).toBe(false);
  });

  it("refetches the board on each timer tick", async () => {
    const { document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const fetch = vi.fn(async () => ({ ok: true, json: async () => snapshot }));
    const intervals = vi.fn((_callback: () => void, _milliseconds: number) => 0);
    const controller = startBoardPage({ fetch, poll: intervals, document });

    expect(intervals).toHaveBeenCalledOnce();
    expect(intervals.mock.calls[0]![1]).toBe(2000);

    await controller.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);

    const tick = intervals.mock.calls[0]![0];
    tick();

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("opens an older revision and keeps it across the 2 s refresh", async () => {
    const { elements, document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/board/card?id=2&revision=1") {
        return { ok: true, json: async () => ({ ...detail, spec: "First search spec" }) };
      }
      if (url.startsWith("/api/board/card")) return { ok: true, json: async () => detail };
      return { ok: true, json: async () => snapshot };
    });
    const intervals = vi.fn((_callback: () => void, _milliseconds: number) => 0);
    const controller = startBoardPage({ fetch, poll: intervals, document });
    const target = (attribute: string, value: string) => ({
      closest: (selector: string) => selector === `[${attribute}]` ? { getAttribute: () => value } : null,
    });

    await controller.refresh();
    controller.act({ target: target("data-card", "2") });
    await controller.detailLoaded;
    expect(controller.act({ target: target("data-revision", "1") })).toBe(true);
    await controller.detailLoaded;

    expect(fetch).toHaveBeenCalledWith("/api/board/card?id=2&revision=1");
    expect(elements["board-detail"].innerHTML).toContain("First search spec");
    expect(elements["board-detail"].innerHTML).toContain("Spec · revision 1");

    await controller.refresh();

    expect(fetch).toHaveBeenLastCalledWith("/api/board/card?id=2&revision=1");
    expect(controller.getState().revision).toBe(1);
    expect(elements["board-detail"].innerHTML).toContain("First search spec");
  });

  it("uses the project remembered in storage for the first fetch", async () => {
    const { document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const fetch = vi.fn(async () => ({ ok: true, json: async () => snapshot }));

    const controller = startBoardPage({
      fetch,
      poll: () => undefined,
      document,
      storage: {
        getItem: (key) => key === "codedeck.board.project" ? "/other" : null,
        setItem: () => {},
      },
    });

    expect(controller.getState().project).toBe("/other");
    await controller.refresh();
    expect(fetch).toHaveBeenCalledWith("/api/board?project=%2Fother");
  });

  it("keeps the selected card and project across a repaint", async () => {
    const { elements, document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith("/api/board/card")) return { ok: true, json: async () => detail };
      return { ok: true, json: async () => snapshot };
    });
    const controller = startBoardPage({
      fetch,
      poll: () => undefined,
      document,
    });
    const target = (attribute: string, value: string) => ({
      closest: (selector: string) => selector === `[${attribute}]` ? { getAttribute: () => value } : null,
    });

    await controller.refresh();
    controller.act({ target: target("data-card", "2") });
    await controller.detailLoaded;
    const rendered = elements["board-detail"].innerHTML;

    await controller.refresh();

    expect(controller.getState().selected).toBe(2);
    expect(controller.getState().project).toBe("/repo");
    expect(elements["board-detail"].innerHTML).toBe(rendered);
    expect(elements["board-detail"].innerHTML).toContain("Build search.");
  });

  it("switches project from the selector and remembers it", async () => {
    const { elements, document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    const stored = new Map<string, string>();
    const fetch = vi.fn(async (url: string) => {
      const project = new URL(url, "http://127.0.0.1").searchParams.get("project") ?? "/repo";
      return { ok: true, json: async () => ({ ...snapshot, project }) };
    });
    const controller = startBoardPage({
      fetch,
      poll: () => undefined,
      document,
      storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    });
    const target = (attribute: string, value: string) => ({
      closest: (selector: string) => selector === `[${attribute}]` ? { getAttribute: () => value } : null,
    });

    await controller.refresh();
    const act = controller.act({ target: target("data-project", "/other") });
    expect(act).toBe(true);
    await controller.refresh();

    expect(stored.get("codedeck.board.project")).toBe("/other");
    expect(fetch).toHaveBeenCalledWith("/api/board?project=%2Fother");
    expect(elements["board-projects"].innerHTML).toContain('data-project="/other" aria-pressed="true"');
  });

  it("keeps the last render and shows an error line when a fetch fails", async () => {
    const { elements, document } = fakeDocument([
      "board-columns",
      "board-projects",
      "board-detail",
      "board-error",
    ]);
    let fail = false;
    const fetch = vi.fn(async () => {
      if (fail) throw new Error("no daemon");
      return { ok: true, json: async () => snapshot };
    });
    const controller = startBoardPage({
      fetch,
      poll: () => undefined,
      document,
    });

    await controller.refresh();
    const rendered = elements["board-columns"].innerHTML;
    expect(elements["board-error"].hidden).toBe(true);

    fail = true;
    await controller.refresh();

    expect(elements["board-columns"].innerHTML).toBe(rendered);
    expect(elements["board-error"].hidden).toBe(false);
    expect(elements["board-error"].textContent).toContain("no daemon");
  });
});

describe("renderBoardPage", () => {
  it("boots the shipped script with the stored project and a 2 s timer", async () => {
    const { elements, document } = fakeDocument([
      "board-columns", "board-projects", "board-detail", "board-error",
    ]);
    const fetch = vi.fn(async (_url: string, _options: { credentials: string }) => ({
      ok: true, json: async () => ({ ...snapshot, project: "/other" }),
    }));
    const setTimeout = vi.fn((_callback: () => void, _milliseconds: number) => 0);
    const localStorage = {
      getItem: vi.fn((key: string) => key === "codedeck.board.project" ? "/other" : null),
      setItem: vi.fn(),
    };
    const page = renderBoardPage();
    const script = page.slice(page.lastIndexOf("<script>") + 8, page.lastIndexOf("</script>"));

    runInNewContext(script, { document, fetch, setTimeout, clearTimeout: () => {}, localStorage });

    expect(fetch.mock.calls).toEqual([["/api/board?project=%2Fother", { credentials: "same-origin" }]]);
    expect(setTimeout).toHaveBeenCalledOnce();
    expect(setTimeout.mock.calls[0]![1]).toBe(2000);
    await vi.waitFor(() => expect(elements["board-projects"].innerHTML)
      .toContain('data-project="/other" aria-pressed="true"'));
    expect(elements["board-columns"].innerHTML).toContain('<span>Needs attention</span><span class="count">1</span>');
    expect(elements["board-columns"].innerHTML).toContain('<span class="tile amber">');
  });

  it("renders a selected card's detail from the shipped script", async () => {
    const { elements, document } = fakeDocument(["board-columns", "board-projects", "board-detail", "board-error"]);
    const fetch = vi.fn(async (url: string) => ({ ok: true, json: async () => url.startsWith("/api/board/card") ? detail : snapshot }));
    const page = renderBoardPage();
    const script = page.slice(page.lastIndexOf("<script>") + 8, page.lastIndexOf("</script>")).replace("boardPage.refresh();", "globalThis.boardPage = boardPage;");
    const context: Record<string, unknown> = { document, fetch, setTimeout: () => 0, clearTimeout: () => {}, localStorage: { getItem: () => null, setItem() {} } };
    runInNewContext(script, context);
    const controller = context.boardPage as ReturnType<typeof startBoardPage>;
    await controller.refresh();
    controller.act({ target: { closest: (selector: string) => selector === "[data-card]" ? { getAttribute: () => "2" } : null } });
    await controller.detailLoaded;
    expect(elements["board-detail"].innerHTML).toContain('<div class="kind blue">Review</div>');
    expect(elements["board-detail"].innerHTML).toContain("Build search.");
    expect(elements["board-columns"].innerHTML).toContain('data-card="2" aria-selected="true"');
  });

  it("leaves unchanged markup alone on a poll and replaces the loading rows when the first read fails", async () => {
    const { elements, document } = fakeDocument(["board-columns", "board-projects", "board-detail", "board-error"]);
    let writes = 0;
    let html = "";
    Object.defineProperty(elements["board-columns"], "innerHTML", { get: () => html, set: (value: string) => { writes += 1; html = value; } });
    const fetch = vi.fn(async () => ({ ok: true, json: async () => snapshot }));
    const controller = startBoardPage({ fetch, poll: () => undefined, document });
    await controller.refresh();
    await controller.refresh();
    expect(writes).toBe(1);

    const failing = fakeDocument(["board-columns", "board-projects", "board-detail", "board-error"]);
    failing.elements["board-columns"].innerHTML = "loading";
    const broken = startBoardPage({ fetch: async () => ({ ok: false, status: 500, json: async () => ({ error: "no daemon" }) }), poll: () => undefined, document: failing.document });
    await broken.refresh();
    expect(failing.elements["board-columns"].innerHTML).toContain("The board is not available right now.");
  });

  it("opens cards and revisions through the registered click listeners", async () => {
    const { elements, document } = fakeDocument([
      "board-columns", "board-projects", "board-detail", "board-error",
    ]);
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/board/card?id=2&revision=1") {
        return { ok: true, json: async () => ({ ...detail, spec: "First search spec" }) };
      }
      if (url === "/api/board/card?id=1" || url === "/api/board/card?id=1&revision=1") {
        return { ok: true, json: async () => ({
          card: card({ id: 1, title: "Login flow", revision: 2 }),
          spec: url.endsWith("&revision=1") ? "First login spec" : "Current login spec",
          revisions: [
            { cardId: 1, revision: 1, author: "human", createdAt: T },
            { cardId: 1, revision: 2, author: "human", createdAt: T },
          ],
          log: [],
        }) };
      }
      if (url === "/api/board/card?id=2") return { ok: true, json: async () => detail };
      return { ok: true, json: async () => snapshot };
    });
    const controller = startBoardPage({ fetch, poll: () => undefined, document });
    const target = (attribute: string, value: string) => ({
      closest: (selector: string) => selector === `[${attribute}]`
        ? { getAttribute: (name: string) => name === attribute ? value : null }
        : null,
    });

    await controller.refresh();
    for (const id of ["board-columns", "board-projects", "board-detail"]) {
      expect(elements[id].addEventListener.mock.calls).toEqual([["click", expect.any(Function)]]);
    }

    elements["board-columns"].dispatchClick({ target: target("data-card", "2") });
    await controller.detailLoaded;
    expect(fetch).toHaveBeenLastCalledWith("/api/board/card?id=2");
    expect(controller.getState().selected).toBe(2);
    expect(elements["board-detail"].innerHTML).toContain("Build search.");

    elements["board-detail"].dispatchClick({ target: target("data-revision", "1") });
    await controller.detailLoaded;
    expect(fetch).toHaveBeenLastCalledWith("/api/board/card?id=2&revision=1");
    expect(controller.getState().revision).toBe(1);
    expect(elements["board-detail"].innerHTML).toContain("First search spec");

    elements["board-columns"].dispatchClick({ target: target("data-card", "1") });
    await controller.detailLoaded;
    expect(fetch).toHaveBeenLastCalledWith("/api/board/card?id=1");
    expect(controller.getState().revision).toBeNull();
    expect(elements["board-detail"].innerHTML).toContain("Current login spec");
    expect(elements["board-detail"].innerHTML).toContain("Spec · revision 2");
  });

  it("embeds a self-contained page script with a 2 s poll", () => {
    const page = renderBoardPage();
    expect(page).toContain("startBoardPage");
    expect(page).toContain(">Board<");
    expect(page).toContain('<section class="list-col"');
    for (const label of ["Backlog", "Doing", "Needs attention", "Review", "Done"]) {
      expect(page).toContain(`"label":"${label}"`);
    }

    const script = page.slice(page.lastIndexOf("<script>") + 8, page.lastIndexOf("</script>"));
    expect(() => new Function(script)).not.toThrow();
  });
});
it.each(["board", "card"])("keeps the last render when the %s request returns HTTP 500", async (failedRequest) => {
  const { elements, document } = fakeDocument([
    "board-columns", "board-projects", "board-detail", "board-error",
  ]);
  let fail = false;
  const fetch = vi.fn(async (url: string) => {
    const isCard = url.startsWith("/api/board/card");
    if (fail && (isCard ? failedRequest === "card" : failedRequest === "board")) {
      return { ok: false, status: 500, json: async () => ({ error: "no daemon" }) };
    }
    return { ok: true, json: async () => isCard ? detail : snapshot };
  });
  const controller = startBoardPage({ fetch, poll: () => undefined, document });
  await controller.refresh();
  controller.act({ target: {
    closest: (selector: string) => selector === "[data-card]" ? { getAttribute: () => "2" } : null,
  } });
  await controller.refresh();
  const rendered = ["board-columns", "board-projects", "board-detail"].map(id => elements[id].innerHTML);
  expect(rendered[2]).toContain("Build search.");
  expect(elements["board-error"].hidden).toBe(true);
  fail = true;
  await controller.refresh();
  expect(["board-columns", "board-projects", "board-detail"].map(id => elements[id].innerHTML)).toEqual(rendered);
  expect(elements["board-error"].hidden).toBe(false);
  expect(elements["board-error"].textContent).toBe("Could not read the board: no daemon");
});

describe("board page in the console shell", () => {
  it("declares no color of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/web/board-page.ts", import.meta.url), "utf8");
    expect(source.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)).toBeNull();
  });
});
