import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { Session } from "../src/core/session.js";
import { startWebServer, type WebServerHandle } from "../src/web/server.js";
import {
  buildSessionTree,
  createSessionsRoutes,
  describeActivity,
  loadSessionsSnapshot,
} from "../src/web/sessions-routes.js";
import { renderSessionsBody, renderSessionsPage, sessionsSharedPrefix, startSessionsPage } from "../src/web/sessions-page.js";
import { createUiRoutes } from "../src/cli/commands/ui.js";
import { sessionFetch } from "./helpers/web-session.js";

const T = "2026-12-18T17:00:00.000Z";

function session(overrides: Partial<Session> & { id: string }): Session {
  return {
    agent: "codex",
    status: "working",
    cwd: "/repo",
    createdAt: new Date(T),
    updatedAt: new Date(T),
    ...overrides,
  } as Session;
}

const ev = (event: Record<string, unknown>): AgentEvent =>
  ({ sessionId: "s", agent: "codex", timestamp: T, ...event }) as unknown as AgentEvent;

describe("describeActivity", () => {
  it("names the latest tool call with its main argument", () => {
    const events = [
      ev({ type: "message", role: "assistant", text: "hi" }),
      ev({ type: "tool.started", tool: { name: "Read", input: { file_path: "/home/u/repo/src/chat/chat.service.ts" } } }),
    ];
    expect(describeActivity({ status: "working" }, events)).toBe("Read …/src/chat/chat.service.ts");
  });

  it("reads past a completed tool call to the call that started it", () => {
    const events = [
      ev({ type: "tool.started", tool: { name: "Bash", id: "toolu_1", input: { command: "ls src/web" } } }),
      ev({ type: "tool.completed", tool: { name: "toolu_1", id: "toolu_1", success: true } }),
    ];
    expect(describeActivity({ status: "working" }, events)).toBe("Bash ls src/web");
  });

  it("prefers a pending permission and reports input waits", () => {
    expect(describeActivity({ status: "working" }, [ev({ type: "permission.requested", tool: "Bash" })]))
      .toBe("waiting for permission: Bash");
    expect(describeActivity({ status: "needs_input" }, [])).toBe("waiting for input");
  });

  it("uses the command of a shell call and the failure of a finished session", () => {
    expect(describeActivity({ status: "working" }, [ev({ type: "tool.started", tool: { name: "shell", input: { command: ["npm", "test"] } } })]))
      .toBe("shell npm test");
    expect(describeActivity({ status: "failed", lastEvent: "boom", failure: { code: "HARNESS_EXIT", blame: "harness", retryable: true } } as never, []))
      .toBe("HARNESS_EXIT: boom");
    expect(describeActivity({ status: "completed", lastEvent: "end_turn" }, [])).toBe("end_turn");
  });
});

describe("buildSessionTree", () => {
  it("hangs workers from their dispatcher and falls back to the run root", () => {
    const snapshot = buildSessionTree([
      session({ id: "open1", runId: "open1", origin: "open", agent: "claude", model: "opus" }),
      session({ id: "w1", runId: "open1", parentId: "open1", name: "v2-engine", model: "gpt-5.5", effort: "high", role: "general" }),
      session({ id: "w2", runId: "open1", parentId: "w1", name: "review", role: "reviewer", status: "completed", createdAt: new Date("2026-12-18T17:05:00Z") }),
      session({ id: "w3", runId: "open1", parentId: "gone", name: "ci" }),
      session({ id: "solo", status: "completed" }),
    ]);

    expect(snapshot.active).toBe(3);
    expect(snapshot.runs.map((run) => run.runId)).toEqual(["open1", "solo"]);
    const [root] = snapshot.runs[0].roots;
    expect(root.id).toBe("open1");
    expect(root.children.map((child) => child.id).sort()).toEqual(["w1", "w3"]);
    const w1 = root.children.find((child) => child.id === "w1")!;
    expect(w1).toMatchObject({ agent: "codex", model: "gpt-5.5", effort: "high", role: "general", path: "/repo" });
    expect(w1.children.map((child) => child.id)).toEqual(["w2"]);
    expect(snapshot.runs[0]).toMatchObject({ active: 3, total: 4 });
  });

  it("groups sessions with no run link by their working directory", () => {
    const snapshot = buildSessionTree([
      session({ id: "a", name: "motor-v2", worktree: "/wt/adoring-goldberg" }),
      session({ id: "b", name: "ci-audit", worktree: "/wt/adoring-goldberg", status: "completed" }),
      session({ id: "c", name: "other", cwd: "/repo/other" }),
    ]);
    const group = snapshot.runs.find((run) => run.directory === "/wt/adoring-goldberg")!;
    expect(group.roots.map((node) => node.id)).toEqual(["a", "b"]);
    expect(group).toMatchObject({ active: 1, total: 2 });
    const html = renderSessionsBody(snapshot, { showFinished: false }, Date.parse(T));
    expect(html).toContain("adoring-goldberg · a");
    expect(html).not.toContain('class="where"');
  });

  it("does not loop on a parent cycle", () => {
    const snapshot = buildSessionTree([
      session({ id: "a", runId: "r", parentId: "b" }),
      session({ id: "b", runId: "r", parentId: "a" }),
    ]);
    const ids = snapshot.runs.flatMap((run) => run.roots).flatMap(function walk(node): string[] {
      return [node.id, ...node.children.flatMap(walk)];
    });
    expect(ids.sort()).toEqual(["a", "b"]);
  });
});

describe("loadSessionsSnapshot", () => {
  it("reads events only for active sessions and survives one failure", async () => {
    const recentEvents = vi.fn(async (id: string) => {
      if (id === "bad") throw new Error("gone");
      return [ev({ type: "file.changed", path: "src/a.ts", change: "modified" })];
    });
    const snapshot = await loadSessionsSnapshot({
      listSessions: async () => [session({ id: "ok" }), session({ id: "bad", lastEvent: "send: go" }), session({ id: "done", status: "completed" })],
      recentEvents,
    });
    expect(recentEvents.mock.calls.map(([id]) => id).sort()).toEqual(["bad", "ok"]);
    const byId = new Map(snapshot.runs.flatMap((run) => run.roots).map((node) => [node.id, node.activity]));
    expect(byId.get("ok")).toBe("modified src/a.ts");
    expect(byId.get("bad")).toBe("send: go");
  });
});

describe("sessions page rendering", () => {
  const snapshot = buildSessionTree([
    session({ id: "open1", runId: "open1", origin: "open", agent: "claude", model: "opus" }),
    session({ id: "w1", runId: "open1", parentId: "open1", name: "<v2>", model: "gpt-5.5", role: "reviewer" }),
    session({ id: "old", status: "completed", name: "old run" }),
  ]);

  it("shows harness, model and role, escapes names, and hides finished runs", () => {
    const html = renderSessionsBody(snapshot, { showFinished: false }, Date.parse(T) + 65_000);
    expect(html).toContain("Codex");
    expect(html).toContain("gpt-5.5");
    expect(html).toContain("reviewer");
    expect(html).toContain("&lt;v2&gt;");
    expect(html).toContain("1m 05s");
    expect(html).not.toContain("old run");
    expect(html).toContain("1 finished run hidden");
    expect(renderSessionsBody(snapshot, { showFinished: true }, Date.parse(T))).toContain("old run");
  });

  it("embeds a working script that polls the API", async () => {
    const page = renderSessionsPage();
    expect(page).toContain("startSessionsPage");
    const script = page.slice(page.indexOf("<script>") + 8, page.lastIndexOf("</script>"));
    expect(() => new Function(script)).not.toThrow();

    const elements: Record<string, { innerHTML: string; textContent: string | null; hidden: boolean; setAttribute: () => void; addEventListener: () => void }> = {};
    for (const id of ["sessions-body", "sessions-summary", "sessions-error", "sessions-finished"]) {
      elements[id] = { innerHTML: "", textContent: "", hidden: true, setAttribute: () => {}, addEventListener: () => {} };
    }
    const fetch = vi.fn(async () => ({ ok: true, json: async () => snapshot }));
    const controller = startSessionsPage({ fetch, setInterval: () => 0, now: () => Date.parse(T), document: { getElementById: (id) => elements[id] ?? null } });
    await controller.refresh();
    expect(fetch).toHaveBeenCalledWith("/api/sessions");
    expect(elements["sessions-summary"].textContent).toBe("2 agents running");
    expect(elements["sessions-body"].innerHTML).toContain("gpt-5.5");
  });
});

describe("sessions page views", () => {
  const now = Date.parse("2026-12-18T18:00:00.000Z");
  const snapshot = buildSessionTree([
    session({ id: "live1", name: "backend-arch-survey", worktree: "/wt/contab", createdAt: new Date(now - 84_000), usage: { inputTokens: 29_000 } as never }),
    session({ id: "fail1", name: "meg-624-flow-spans", worktree: "/wt/musing", status: "failed", lastEvent: "quota reached", failure: { code: "UNKNOWN", blame: "harness", retryable: false }, createdAt: new Date(now - 110 * 60_000), updatedAt: new Date(now - 8 * 60_000), completedAt: new Date(now - 8 * 60_000) } as never),
    session({ id: "done1", name: "review-pasteleiro-security", worktree: "/wt/musing", status: "completed", createdAt: new Date(now - 52 * 60_000), updatedAt: new Date(now - 46 * 60_000), completedAt: new Date(now - 46 * 60_000) } as never),
    session({ id: "done2", name: "review-pasteleiro-flow", worktree: "/wt/musing", status: "completed", createdAt: new Date(now - 52 * 60_000), updatedAt: new Date(now - 45 * 60_000), completedAt: new Date(now - 45 * 60_000) } as never),
    session({ id: "old1", name: "ancient", worktree: "/wt/musing", status: "stopped", createdAt: new Date(now - 300 * 60_000), updatedAt: new Date(now - 290 * 60_000), completedAt: new Date(now - 290 * 60_000) } as never),
  ]);

  it("sorts sessions into running, needs-attention and done columns", () => {
    const html = renderSessionsBody(snapshot, { showFinished: true }, now);
    const column = (key: string) => html.slice(html.indexOf(`column-${key}`), html.indexOf("</section>", html.indexOf(`column-${key}`)));
    expect(column("running")).toContain("backend-arch-survey");
    expect(column("attention")).toContain("meg-624-flow-spans");
    expect(column("attention")).toContain("UNKNOWN: quota reached");
    expect(html).toMatch(/column-done[\s\S]*review-pasteleiro-security/);
    expect(html).toMatch(/column-done[\s\S]*ancient <span class="muted">stopped<\/span>/);
  });

  it("collapses a long done list until the run is expanded", () => {
    const many = buildSessionTree(Array.from({ length: 6 }, (_, index) => session({ id: `d${index}`, name: `job-${index}`, worktree: "/wt/x", status: "completed" })));
    const collapsed = renderSessionsBody(many, { showFinished: true }, now);
    expect(collapsed).toContain("+2 more");
    expect(collapsed).not.toContain("job-5");
    const open = renderSessionsBody(many, { showFinished: true, expanded: { [many.runs[0].runId]: true } }, now);
    expect(open).toContain("job-5");
    expect(open).toContain("Show less");
  });

  it("draws a graph with one node per session and strips a shared name prefix", () => {
    const html = renderSessionsBody(snapshot, { showFinished: true, view: "map" }, now);
    expect(html.match(/data-select="/g)).toHaveLength(5);
    expect(html).toContain(">security</text>");
    expect(html).toContain(">flow</text>");
    expect(html).toContain('class="mnode tone-working selected"');
    expect(html).toContain("<h2>backend-arch-survey</h2>");
    const picked = renderSessionsBody(snapshot, { showFinished: true, view: "map", selected: "fail1" }, now);
    expect(picked).toContain("<h2>meg-624-flow-spans</h2>");
  });

  it("places bars on one clock and counts sessions older than the window", () => {
    const html = renderSessionsBody(snapshot, { showFinished: true, view: "timeline", windowMinutes: 60 }, now);
    expect(html).toContain('class="tl-bar clipped" style="left:0.00%;width:86.67%"');
    expect(html).toContain('style="left:13.33%;width:10.00%"');
    expect(html).toContain("1 older than this window");
    expect(html).not.toContain("ancient");
    expect(html).toContain('data-window="60" aria-pressed="true"');
    const stale = buildSessionTree([session({ id: "gone", name: "gone", worktree: "/wt/old", status: "completed", createdAt: new Date(now - 300 * 60_000), updatedAt: new Date(now - 290 * 60_000), completedAt: new Date(now - 290 * 60_000) } as never)]);
    const empty = renderSessionsBody(stale, { showFinished: true, view: "timeline", windowMinutes: 60 }, now);
    expect(empty).toContain("Nothing ran in this window.");
    expect(empty).toContain("1 run finished before this window.");
    expect(empty).not.toContain("tl-group");
  });

  it("shares the prefix only at a dash boundary", () => {
    expect(sessionsSharedPrefix(["review-a-x", "review-a-y"])).toBe("review-a-");
    expect(sessionsSharedPrefix(["review-x", "other"])).toBe("");
    expect(sessionsSharedPrefix(["solo-one"])).toBe("");
    expect(sessionsSharedPrefix(["abc-", "abc-d"])).toBe("");
  });

  it("switches views from a click and remembers the choice", async () => {
    const stored = new Map<string, string>();
    const element = () => ({ innerHTML: "", textContent: "", hidden: true, setAttribute: () => {}, addEventListener: () => {} });
    const elements: Record<string, ReturnType<typeof element>> = { "sessions-body": element(), "sessions-views": element() };
    const controller = startSessionsPage({
      fetch: async () => ({ ok: true, json: async () => snapshot }),
      setInterval: () => 0,
      now: () => now,
      document: { getElementById: (id) => elements[id] ?? null },
      storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    });
    expect(elements["sessions-views"].innerHTML).toContain('data-view="board" aria-selected="true"');
    await controller.refresh();
    const target = (attribute: string, value: string) => ({ closest: (selector: string) => selector === `[${attribute}]` ? { getAttribute: () => value } : null });
    expect(controller.act({ target: target("data-view", "timeline") })).toBe(true);
    expect(stored.get("codedeck.sessions.view")).toBe("timeline");
    expect(elements["sessions-body"].innerHTML).toContain('class="timeline"');
    controller.act({ target: target("data-window", "15") });
    expect(stored.get("codedeck.sessions.window")).toBe("15");
    expect(elements["sessions-body"].innerHTML).toContain('data-window="15" aria-pressed="true"');
    expect(controller.act({ target: {} })).toBe(false);
  });
});

describe("sessions routes", () => {
  const handles: WebServerHandle[] = [];
  afterEach(async () => { await Promise.all(handles.splice(0).map((handle) => handle.close())); });

  async function start(listSessions: () => Promise<Session[]>) {
    const handle = await startWebServer({
      routes: createSessionsRoutes({ listSessions, recentEvents: async () => [] }),
      port: 0, initialPath: "/sessions", open: false, log: vi.fn(), signalTarget: new EventEmitter(), exit: vi.fn(),
    });
    handles.push(handle);
    return handle;
  }

  it("serves the page and the tree", async () => {
    const handle = await start(async () => [session({ id: "w1", model: "gpt-5.5" })]);
    const get = sessionFetch(handle);
    expect(await (await get(`${handle.baseUrl}/sessions`)).text()).toContain("/api/sessions");
    const body = await (await get(`${handle.baseUrl}/api/sessions`)).json();
    expect(body.runs[0].roots[0]).toMatchObject({ id: "w1", model: "gpt-5.5" });
  });

  it("answers 500 when the daemon cannot list sessions", async () => {
    const handle = await start(async () => { throw new Error("no daemon"); });
    const response = await sessionFetch(handle)(`${handle.baseUrl}/api/sessions`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "no daemon" });
  });

  it("is listed in the console navigation", () => {
    const routes = createUiRoutes({ sessions: { listSessions: async () => [], recentEvents: async () => [] } });
    expect(routes.find((route) => route.path === "/sessions")?.label).toBe("Sessions");
  });
});
