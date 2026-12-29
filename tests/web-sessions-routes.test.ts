import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { Session } from "../src/core/session.js";
import type { NowSnapshot } from "../src/web/now-routes.js";
import { IpcClient } from "../src/daemon/ipc.js";
import {
  buildSessionTree,
  createSessionsRoutes,
  describeActivity,
  describeEvent,
  RECENT_EVENTS,
  loadSessionsSnapshot,
} from "../src/web/sessions-routes.js";
import { createUiRoutes } from "../src/cli/commands/ui.js";
import { callRoute } from "./helpers/route-call.js";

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

function fallbackEvent(timestamp = T) {
  return ev({
    type: "session.fallback",
    from: { harness: "claude", model: "claude-opus-4" },
    to: { harness: "opencode", model: "deepseek-r1" },
    reason: "USAGE_LIMIT",
    tier: 1,
    timestamp,
  });
}

describe("describeActivity", () => {
  it("says a session waits for its usage limit and until when, whatever it did last", () => {
    const at = new Date(Date.now() + 60 * 60 * 1000);
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    const events = [ev({ type: "tool.started", tool: { name: "Bash" } })];
    expect(describeActivity({ status: "idle", retryAt: at.toISOString() }, events)).toBe(`usage limit, retrying at ${time}`);
    expect(describeActivity({ status: "idle" }, [])).toBe("idle");
    expect(describeEvent(ev({ type: "session.waiting", reason: "USAGE_LIMIT", until: at.toISOString(), attempt: 2, since: at.toISOString() })))
      .toMatchObject({ kind: "usage limit", argument: expect.stringMatching(/^retrying at .*\(attempt 2\)$/) });
  });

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

  it("labels USAGE_LIMIT failures as Account limit reached and includes resetsAt when present", () => {
    expect(describeActivity({
      status: "failed",
      lastEvent: "Individual quota reached",
      failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true, resetsAt: "2026-12-19T18:30:00.000Z" },
    }, [])).toBe("Account limit reached (resets 2026-12-19T18:30:00.000Z)");
    expect(describeActivity({
      status: "failed",
      lastEvent: "weekly usage limit reached",
      failure: { code: "USAGE_LIMIT", blame: "infra", retryable: true },
    }, [])).toBe("Account limit reached");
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
    expect(snapshot.runs.map((run) => run.runId)).toEqual(["open1", "dir:/repo"]);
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
  });

  it("keeps a directory group's run id when a newer worker takes the top of the list", () => {
    const first = session({ id: "a", worktree: "/wt/lab" });
    const newer = session({ id: "b", worktree: "/wt/lab", createdAt: new Date("2026-12-18T18:00:00.000Z") });
    const before = buildSessionTree([first]).runs[0];
    const after = buildSessionTree([first, newer]).runs[0];
    expect(after.roots[0].id).toBe("b");
    expect(after.runId).toBe(before.runId);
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

  it("copies originAgent and failure metadata including resetsAt onto SessionNode", () => {
    const failure = {
      code: "USAGE_LIMIT" as const,
      blame: "infra" as const,
      retryable: true,
      resetsAt: "2026-12-19T19:00:00.000Z",
      detail: "tried: claude/opus -> opencode/deepseek-r1",
    };
    const snapshot = buildSessionTree([
      session({ id: "fb", agent: "opencode", originAgent: "claude", status: "failed", failure } as Session),
      session({ id: "plain", agent: "claude", status: "completed" }),
    ]);
    const nodes = new Map(snapshot.runs.flatMap((run) => run.roots).map((item) => [item.id, item]));
    expect(nodes.get("fb")?.originAgent).toBe("claude");
    expect(nodes.get("fb")?.failure).toEqual(failure);
    expect(nodes.get("plain")?.originAgent).toBeNull();
    expect(nodes.get("plain")?.failure).toBeNull();
  });
});

describe("loadSessionsSnapshot", () => {
  it("lists running runs first, then finished runs from the most recently updated", async () => {
    const at = (minute: number) => new Date(`2026-12-18T16:${String(minute).padStart(2, "0")}:00.000Z`);
    const snapshot = await loadSessionsSnapshot({
      listSessions: async () => [
        session({ id: "old", runId: "old", status: "completed", updatedAt: at(10) }),
        session({ id: "live-old", runId: "live-old", updatedAt: at(5) }),
        session({ id: "new", runId: "new", status: "completed", updatedAt: at(40) }),
        session({ id: "mid", runId: "mid", status: "failed", updatedAt: at(20) }),
        session({ id: "live-new", runId: "live-new", updatedAt: at(30) }),
      ],
      recentEvents: async () => [],
    });
    expect(snapshot.runs.map((run) => run.runId)).toEqual(["live-new", "live-old", "new", "mid", "old"]);
  });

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

describe("GET /api/sessions", () => {
  function routes(extra: Parameters<typeof createSessionsRoutes>[0] = {}) {
    const asked: (boolean | undefined)[] = [];
    const created = createSessionsRoutes({
      listSessions: async (all) => {
        asked.push(all);
        return [session({ id: "root", runId: "root" }), session({ id: "w", runId: "root", parentId: "root", status: "completed" })];
      },
      recentEvents: async () => [],
      now: () => new Date(T),
      ...extra,
    });
    return { asked, created };
  }

  it("lists the default window without all, and every session with all=1", async () => {
    const { asked, created } = routes();
    expect((await callRoute(created, "/api/sessions")).status).toBe(200);
    expect((await callRoute(created, "/api/sessions?all=1")).status).toBe(200);
    expect((await callRoute(created, "/api/sessions?all=0")).status).toBe(200);
    expect(asked).toEqual([false, true, false]);
  });

  it("asks for one row past the page and says whether more sessions exist", async () => {
    const limits: (number | undefined)[] = [];
    const many = Array.from({ length: 5 }, (_, index) => session({ id: `s${index}`, runId: `s${index}`, status: "completed", updatedAt: new Date(Date.parse(T) - index * 60_000) }));
    const created = createSessionsRoutes({
      listSessions: async (_all, limit) => { limits.push(limit); return many.slice(0, limit); },
      recentEvents: async () => [],
      now: () => new Date(T),
    });
    const first = (await callRoute(created, "/api/sessions?all=1&limit=3")).json;
    expect(limits).toEqual([4]);
    expect(first.more).toBe(true);
    expect(first.limit).toBe(3);
    expect(first.runs.map((run: { runId: string }) => run.runId)).toEqual(["s0", "s1", "s2"]);
    const rest = (await callRoute(created, "/api/sessions?all=1&limit=5")).json;
    expect(rest.more).toBe(false);
    expect(rest.runs).toHaveLength(5);
  });

  it("pages 100 sessions unless a sane limit is asked for", async () => {
    const limits: (number | undefined)[] = [];
    const created = createSessionsRoutes({ listSessions: async (_all, limit) => { limits.push(limit); return []; }, recentEvents: async () => [], now: () => new Date(T) });
    for (const query of ["", "?limit=0", "?limit=-3", "?limit=abc", "?limit=2.5", "?limit=50000"]) await callRoute(created, `/api/sessions${query}`);
    expect(limits).toEqual([101, 101, 101, 101, 101, 1000]);
  });

  it("gives every node a null need when no source is wired", async () => {
    const { created } = routes();
    const root = (await callRoute(created, "/api/sessions")).json.runs[0].roots[0];
    expect(root.need).toBeNull();
    expect(root.children[0].need).toBeNull();
  });

  it("marks each node with the kind the Now snapshot gives its session", async () => {
    const loadNow = async () => ({ needsYou: [{ id: "w", kind: "question" }] }) as unknown as NowSnapshot;
    const { created } = routes({ loadNow });
    const root = (await callRoute(created, "/api/sessions")).json.runs[0].roots[0];
    expect(root.need).toBeNull();
    expect(root.children[0].need).toBe("question");
  });

  it("still lists sessions when the need source fails", async () => {
    const { created } = routes({ loadNow: async () => { throw new Error("git broke"); } });
    const result = await callRoute(created, "/api/sessions");
    expect(result.status).toBe(200);
    expect(result.json.runs[0].roots[0].children[0].need).toBeNull();
  });

  it("answers 500 when sessions cannot be listed", async () => {
    const created = createSessionsRoutes({ listSessions: async () => { throw new Error("daemon down"); }, recentEvents: async () => [] });
    const result = await callRoute(created, "/api/sessions");
    expect(result.status).toBe(500);
    expect(result.json).toEqual({ error: "daemon down" });
  });
});

describe("GET /api/sessions/events", () => {
  const events: AgentEvent[] = [
    ev({ type: "turn.started", timestamp: "2026-12-18T16:50:00.000Z", prompt: "Build the board" }),
    ev({ type: "tool.started", timestamp: "2026-12-18T16:51:00.000Z", tool: { name: "Read", input: { file_path: "/repo/app/src/web/x.ts" } } }),
    ev({ type: "tool.completed", timestamp: "2026-12-18T16:51:01.000Z", tool: { name: "toolu_1" } }),
    ev({ type: "file.changed", timestamp: "2026-12-18T16:52:00.000Z", path: "/repo/app/src/web/x.ts", change: "modified" }),
    ev({ type: "message", timestamp: "2026-12-18T16:53:00.000Z", role: "assistant", content: "Keep the Map view?" }),
    ev({ type: "message", timestamp: "2026-12-18T16:54:00.000Z", role: "user", content: "yes" }),
    ev({ type: "session.failed", timestamp: "2026-12-18T16:55:00.000Z", error: "exit 1", failure: { code: "HARNESS_CRASH", blame: "harness", retryable: true } }),
  ];

  function routes(recentEvents: (id: string) => Promise<AgentEvent[]>) {
    return createSessionsRoutes({ listSessions: async () => [], recentEvents });
  }

  it("answers the worker's events as time, kind and argument, plus its last reply", async () => {
    const asked: string[] = [];
    const result = await callRoute(routes(async (id) => { asked.push(id); return events; }), "/api/sessions/events?id=w1");
    expect(result.status).toBe(200);
    expect(asked).toEqual(["w1"]);
    expect(result.json).toEqual({
      id: "w1",
      message: "Keep the Map view?",
      events: [
        { time: "2026-12-18T16:50:00.000Z", kind: "turn started", argument: "Build the board" },
        { time: "2026-12-18T16:51:00.000Z", kind: "Read", argument: "…/src/web/x.ts" },
        { time: "2026-12-18T16:52:00.000Z", kind: "modified", argument: "…/src/web/x.ts" },
        { time: "2026-12-18T16:53:00.000Z", kind: "reply", argument: "Keep the Map view?" },
        { time: "2026-12-18T16:54:00.000Z", kind: "user", argument: "yes" },
        { time: "2026-12-18T16:55:00.000Z", kind: "failed", argument: "HARNESS_CRASH: exit 1" },
      ],
    });
  });

  it("asks the daemon for the last 12 events", () => {
    expect(RECENT_EVENTS).toBe(12);
  });

  it("keeps every session.fallback from the session.get fallbacks list outside the recent window", async () => {
    const fallback = fallbackEvent("2026-12-18T16:00:00.000Z");
    const later = Array.from({ length: RECENT_EVENTS + 1 }, (_value, index) =>
      ev({
        type: "tool.started",
        timestamp: `2026-12-18T16:${String(index + 10).padStart(2, "0")}:00.000Z`,
        tool: { name: `Tool${index}`, input: { command: `step ${index}` } },
      }));
    const requested: Array<Record<string, unknown>> = [];
    vi.spyOn(IpcClient.prototype, "request").mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      requested.push({ method, params });
      return {
        session: session({ id: "w1" }),
        events: later,
        eventCount: later.length + 1,
        fallbacks: [fallback],
      } as never;
    });

    const result = await callRoute(createSessionsRoutes(), "/api/sessions/events?id=w1");

    expect(requested).toEqual([{ method: "session.get", params: { id: "w1", recent: RECENT_EVENTS } }]);
    expect(result.status).toBe(200);
    const lines = result.json.events as Array<{ time: string; kind: string; argument: string }>;
    expect(lines[0]).toEqual({
      time: "2026-12-18T16:00:00.000Z",
      kind: "fallback",
      argument: "claude/claude-opus-4 -> opencode/deepseek-r1 (USAGE_LIMIT)",
    });
    expect(lines).toHaveLength(RECENT_EVENTS + 2);
    expect(lines.slice(1)).toEqual(later.map((event) => describeEvent(event)));
  });

  it("answers 400 without an id", async () => {
    const result = await callRoute(routes(async () => events), "/api/sessions/events");
    expect(result.status).toBe(400);
    expect(result.json).toEqual({ error: "id is required" });
  });

  it("answers 404 for an unknown session", async () => {
    const missing = Object.assign(new Error("Session nope not found"), { code: "SESSION_NOT_FOUND" });
    const result = await callRoute(routes(async () => { throw missing; }), "/api/sessions/events?id=nope");
    expect(result.status).toBe(404);
    expect(result.json).toEqual({ error: "Session nope not found" });
  });

  it("answers 405 to other methods", async () => {
    expect((await callRoute(routes(async () => events), "/api/sessions/events?id=w1", { method: "POST" })).status).toBe(405);
  });
});

describe("describeEvent", () => {
  it("skips events that add nothing to read", () => {
    expect(describeEvent(ev({ type: "tool.completed", tool: { name: "toolu_1" } }))).toBeNull();
    expect(describeEvent(ev({ type: "usage.updated", usage: {} }))).toBeNull();
  });

  it("describes session.fallback with from, to and reason", () => {
    expect(describeEvent(fallbackEvent())).toEqual({
      time: T,
      kind: "fallback",
      argument: "claude/claude-opus-4 -> opencode/deepseek-r1 (USAGE_LIMIT)",
    });
  });
});

describe("console IPC budget", () => {
  // 20 sessions, 8 of them active, the rest finished and already summarized.
  function startConsole(daemon: { request?: (method: string, params: unknown) => Promise<unknown> } = {}) {
    const calls = { list: [] as (boolean | undefined)[], get: [] as string[], diff: [] as string[] };
    let time = 0;
    const sessions = Array.from({ length: 20 }, (_, index) => session({
      id: `s${index}`,
      runId: `run-${index % 4}`,
      status: index < 8 ? "working" : "completed",
      cwd: `/repo/${index % 4}`,
    }));
    const routes = createUiRoutes({
      sessions: {
        listSessions: async (all) => { calls.list.push(all); return sessions; },
        recentEvents: async (id) => { calls.get.push(id); return [ev({ type: "turn.started" })]; },
        now: () => new Date(T),
      },
      now: { sessionDiff: async (id) => { calls.diff.push(id); return { files: ["a.ts"] }; }, clock: () => time },
      shell: { detectHarnesses: async () => 6, loadQuota: () => [] },
      daemonRequest: daemon.request ?? (async () => ({})),
    });
    const reset = () => { calls.list.length = 0; calls.get.length = 0; calls.diff.length = 0; };
    return { routes, calls, reset, advance: (ms: number) => { time += ms; } };
  }

  it("answers a Runs poll and the sidebar with one listing and one read per active session", async () => {
    const deck = startConsole();
    await callRoute(deck.routes, "/api/sessions");
    deck.reset();
    deck.advance(10_000);

    // Before: /api/sessions listed twice and read 16 events, /api/shell once and 8.
    const sessions = await callRoute(deck.routes, "/api/sessions");
    const shell = await callRoute(deck.routes, "/api/shell");
    expect(sessions.json.active).toBe(8);
    expect(sessions.json.runs[0].roots[0].activity).toBe("thinking");
    expect(shell.json).toMatchObject({ needsYou: 12, runningRuns: 4 });
    expect(deck.calls.list).toEqual([undefined]);
    expect(deck.calls.get).toHaveLength(8);
    expect(deck.calls.diff).toEqual([]);
  });

  it("answers a Now poll and the sidebar with one listing and one read per active session", async () => {
    const deck = startConsole();
    await callRoute(deck.routes, "/api/now");
    deck.reset();
    deck.advance(10_000);

    await callRoute(deck.routes, "/api/now");
    await callRoute(deck.routes, "/api/shell");
    expect(deck.calls.list).toHaveLength(1);
    expect(deck.calls.get).toHaveLength(8);
  });

  it("reads no event twice for all=1 and marks needs from the shared snapshot", async () => {
    const deck = startConsole();
    await callRoute(deck.routes, "/api/now");
    deck.reset();
    const result = await callRoute(deck.routes, "/api/sessions?all=1");
    expect(deck.calls.list).toEqual([true]);
    expect(deck.calls.get).toEqual([]);
    const nodes = result.json.runs.flatMap((run: { roots: { need: string | null; activity: string }[] }) => run.roots);
    expect(nodes.filter((node: { need: string | null }) => node.need === "review")).toHaveLength(12);
    expect(nodes.filter((node: { activity: string }) => node.activity === "thinking")).toHaveLength(8);
  });

  it("does not let one answer change the shared snapshot of the next", async () => {
    const deck = startConsole();
    const first = await callRoute(deck.routes, "/api/sessions");
    const now = await callRoute(deck.routes, "/api/now");
    expect(first.json.runs.flatMap((run: { roots: { need: string | null }[] }) => run.roots).some((node: { need: string | null }) => node.need)).toBe(true);
    expect(now.json.running.flatMap((run: { roots: { need: string | null }[] }) => run.roots).every((node: { need: string | null }) => node.need === null)).toBe(true);
  });

  it("reads the daemon again after an accepted dismiss", async () => {
    const deck = startConsole();
    await callRoute(deck.routes, "/api/now");
    await callRoute(deck.routes, "/api/now");
    expect(deck.calls.list).toHaveLength(1);
    const dismissed = await callRoute(deck.routes, "/api/sessions/dismiss", { method: "POST", body: { id: "s9" } });
    expect(dismissed.status).toBe(200);
    await callRoute(deck.routes, "/api/now");
    expect(deck.calls.list).toHaveLength(2);
  });

  it("keeps the reused snapshot when the daemon refuses the action", async () => {
    const refusal = Object.assign(new Error("no such session"), { code: "SESSION_NOT_FOUND" });
    const deck = startConsole({ request: async () => { throw refusal; } });
    await callRoute(deck.routes, "/api/now");
    expect((await callRoute(deck.routes, "/api/sessions/stop", { method: "POST", body: { id: "nope" } })).status).toBe(404);
    await callRoute(deck.routes, "/api/now");
    expect(deck.calls.list).toHaveLength(1);
  });
});
