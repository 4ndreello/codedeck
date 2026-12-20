import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import type { Session } from "../src/core/session.js";
import { NOW_REUSE_MS, classifyNeed, createNowLoader, createNowRoutes, lastAssistantMessage } from "../src/web/now-routes.js";
import { sessionTreeOf } from "../src/web/sessions-routes.js";
import { callRoute } from "./helpers/route-call.js";

const NOW = new Date("2026-12-19T12:00:00.000Z");

function session(overrides: Partial<Session> & { id: string }): Session {
  const at = new Date("2026-12-19T11:00:00.000Z");
  return { agent: "claude", status: "completed", cwd: "/repo/app", runId: "run-1", origin: "run", createdAt: at, updatedAt: at, ...overrides } as Session;
}

function message(content: string, role: "assistant" | "user" = "assistant"): AgentEvent {
  return { type: "message", sessionId: "x", timestamp: NOW.toISOString(), role, content };
}

interface Fixture {
  sessions: Session[];
  events?: Record<string, AgentEvent[] | Error>;
  diffs?: Record<string, string[] | Error>;
}

/** Each call of the default clock is a reuse window later, so every load reads again. */
function loader(fixture: Fixture, clock?: () => number) {
  const calls = { events: [] as string[], diff: [] as string[], list: 0 };
  let tick = 0;
  const load = createNowLoader({
    listSessions: async () => {
      calls.list += 1;
      return fixture.sessions;
    },
    recentEvents: async (id) => {
      calls.events.push(id);
      const value = fixture.events?.[id] ?? [];
      if (value instanceof Error) throw value;
      return value;
    },
    sessionDiff: async (id) => {
      calls.diff.push(id);
      const value = fixture.diffs?.[id] ?? [];
      if (value instanceof Error) throw value;
      return { files: value };
    },
    now: () => NOW,
    clock: clock ?? (() => (tick += NOW_REUSE_MS)),
  });
  return { load, calls };
}

describe("classifyNeed", () => {
  it("maps failed and interrupted sessions to their own kinds", () => {
    expect(classifyNeed({ status: "failed" }, null, false)).toBe("failed");
    expect(classifyNeed({ status: "interrupted" }, null, false)).toBe("interrupted");
  });

  it("calls a completed session a question when its last message ends in ? after trimming", () => {
    expect(classifyNeed({ status: "completed" }, "Keep it?  \n", false)).toBe("question");
    expect(classifyNeed({ status: "completed" }, "Keep it? Yes.", false)).toBeNull();
  });

  it("calls a completed session with a diff a review, and lists nothing without a diff", () => {
    expect(classifyNeed({ status: "completed" }, "Done.", true)).toBe("review");
    expect(classifyNeed({ status: "completed" }, "Done.", false)).toBeNull();
  });

  it("does not call an empty message a question", () => {
    expect(classifyNeed({ status: "completed" }, "", false)).toBeNull();
    expect(classifyNeed({ status: "completed" }, "   ", true)).toBe("review");
    expect(classifyNeed({ status: "completed" }, null, false)).toBeNull();
  });

  it("lists a question that also has a diff as a question", () => {
    expect(classifyNeed({ status: "completed" }, "Ship it?", true)).toBe("question");
  });

  it("skips a dismissed session of any kind", () => {
    const dismissedAt = "2026-12-19T11:30:00.000Z";
    expect(classifyNeed({ status: "failed", dismissedAt }, null, false)).toBeNull();
    expect(classifyNeed({ status: "interrupted", dismissedAt }, null, false)).toBeNull();
    expect(classifyNeed({ status: "completed", dismissedAt }, "Ship it?", true)).toBeNull();
  });

  it.each(["starting", "working", "needs_input", "idle", "stopped", "orphaned"] as const)("lists nothing for a %s session", (status) => {
    expect(classifyNeed({ status }, "Ship it?", true)).toBeNull();
  });
});

describe("lastAssistantMessage", () => {
  it("ignores a later user message", () => {
    expect(lastAssistantMessage([message("Keep the Map view?"), message("yes", "user")])).toBe("Keep the Map view?");
  });

  it("is null when the agent wrote nothing", () => {
    expect(lastAssistantMessage([message("hello", "user")])).toBeNull();
  });
});

describe("now snapshot", () => {
  it("describes a failure in words, never as a code followed by a bare colon", async () => {
    const { load } = loader({
      sessions: [
        session({ id: "i", status: "interrupted", failure: { code: "SHUTDOWN", blame: "infra", retryable: true } }),
        session({ id: "f", status: "failed", failure: { code: "HARNESS_CRASH", blame: "harness", retryable: true } }),
        session({ id: "g", status: "failed", lastEvent: "exit 1", failure: { code: "HARNESS_CRASH", blame: "harness", retryable: true } }),
      ],
      events: {},
      diffs: {},
    });
    const details = Object.fromEntries((await load()).needsYou.map((item) => [item.id, item.detail]));
    expect(details.i).toBe("The daemon shut down while this session was running.");
    expect(details.f).not.toMatch(/:\s*$/);
    expect(details.f).toContain("HARNESS_CRASH");
    expect(details.g).toContain("exit 1");
  });

  it("lists each kind with its fields", async () => {
    const { load } = loader({
      sessions: [
        session({ id: "root", name: "sessions page", runId: "root", status: "working" }),
        session({
          id: "q", name: "board-view", role: "general", model: "sonnet", runId: "root", branch: "feat/x",
          completedAt: new Date("2026-12-19T11:58:00.000Z"), usage: { cost: 0.42 },
        }),
        session({ id: "f", status: "failed", lastEvent: "exit 1", failure: { code: "HARNESS_CRASH", blame: "harness", retryable: true } }),
        session({ id: "r", agent: "codex" }),
      ],
      events: { q: [message("Keep the Map view or ship without it?"), message("ok", "user")], r: [message("Done.")] },
      diffs: { r: ["a.ts", "b.ts"] },
    });
    const snapshot = await load();
    expect(snapshot.generatedAt).toBe("2026-12-19T12:00:00.000Z");
    expect(snapshot.more).toBe(0);
    expect(snapshot.needsYou.map((item) => [item.kind, item.id])).toEqual([["question", "q"], ["failed", "f"], ["review", "r"]]);
    expect(snapshot.needsYou[0]).toEqual({
      kind: "question", id: "q", name: "board-view", role: "general", agent: "claude", model: "sonnet",
      runId: "root", runLabel: "sessions page", branch: "feat/x", since: "2026-12-19T11:58:00.000Z",
      detail: "Keep the Map view or ship without it?", cost: 0.42, canAct: true,
    });
    expect(snapshot.needsYou[1].detail).toBe("HARNESS_CRASH: exit 1");
    expect(snapshot.needsYou[2]).toMatchObject({ agent: "codex", detail: "2 files changed", runLabel: "app", cost: null });
  });

  it("orders by kind, then newest first inside a kind", async () => {
    const at = (minute: number) => new Date(`2026-12-19T11:${String(minute).padStart(2, "0")}:00.000Z`);
    const { load } = loader({
      sessions: [
        session({ id: "review-old", completedAt: at(1) }),
        session({ id: "int", status: "interrupted", updatedAt: at(2) }),
        session({ id: "fail-old", status: "failed", updatedAt: at(3) }),
        session({ id: "q-old", completedAt: at(4) }),
        session({ id: "fail-new", status: "failed", updatedAt: at(5) }),
        session({ id: "q-new", completedAt: at(6) }),
        session({ id: "review-new", completedAt: at(7) }),
      ],
      events: { "q-old": [message("a?")], "q-new": [message("b?")] },
      diffs: { "review-old": ["x"], "review-new": ["y"] },
    });
    expect((await load()).needsYou.map((item) => item.id)).toEqual(["q-new", "q-old", "fail-new", "fail-old", "int", "review-new", "review-old"]);
  });

  it("keeps every item, so the sidebar and Runs see past one page", async () => {
    const sessions = Array.from({ length: 51 }, (_, index) => session({ id: `f${index}`, status: "failed" }));
    const snapshot = await loader({ sessions }).load();
    expect(snapshot.needsYou).toHaveLength(51);
    expect(snapshot.more).toBe(0);
  });

  it("leaves out dismissed sessions and completed sessions with nothing to review", async () => {
    const { load, calls } = loader({
      sessions: [
        session({ id: "gone", status: "failed", dismissedAt: "2026-12-19T11:30:00.000Z" }),
        session({ id: "gone-q", dismissedAt: "2026-12-19T11:30:00.000Z" }),
        session({ id: "clean" }),
      ],
      events: { "gone-q": [message("ok?")], clean: [message("Done.")] },
    });
    expect((await load()).needsYou).toEqual([]);
    expect(calls.events).toEqual(["clean"]);
  });

  it("marks interactive open sessions as not actionable", async () => {
    const { load } = loader({ sessions: [session({ id: "o", status: "interrupted", origin: "open" })] });
    expect((await load()).needsYou[0]).toMatchObject({ id: "o", kind: "interrupted", canAct: false });
  });

  it("lists one running entry per run with an active session, with worker activity", async () => {
    const { load } = loader({
      sessions: [
        session({ id: "a", runId: "a", status: "working" }),
        session({ id: "a1", runId: "a", parentId: "a", status: "working" }),
        session({ id: "b", runId: "b", status: "completed" }),
      ],
      events: { a1: [{ type: "tool.started", sessionId: "a1", timestamp: NOW.toISOString(), tool: { name: "Read", input: { file_path: "/repo/app/src/web/x.ts" } } } as AgentEvent] },
    });
    const { running } = await load();
    expect(running.map((run) => [run.runId, run.active, run.total])).toEqual([["a", 2, 2]]);
    expect(running[0].roots[0].children[0].activity).toBe("Read …/src/web/x.ts");
  });

  it("still lists a session whose events cannot be read, with its last event as detail", async () => {
    const { load } = loader({
      sessions: [session({ id: "r", lastEvent: "session completed" })],
      events: { r: new Error("events locked") },
      diffs: { r: ["a.ts"] },
    });
    expect((await load()).needsYou).toMatchObject([{ id: "r", kind: "review", detail: "session completed" }]);
  });

  it("treats a failing diff as no diff and still answers", async () => {
    const { load } = loader({
      sessions: [session({ id: "broken" }), session({ id: "f", status: "failed" })],
      events: { broken: [message("Done.")] },
      diffs: { broken: new Error("not a git repository") },
    });
    expect((await load()).needsYou.map((item) => item.id)).toEqual(["f"]);
  });

  it("reads the message and the diff of a finished session once across polls", async () => {
    const { load, calls } = loader({
      sessions: [session({ id: "q" }), session({ id: "r" }), session({ id: "f", status: "failed" })],
      events: { q: [message("ok?")], r: [message("Done.")] },
      diffs: { r: ["a.ts"] },
    });
    await load();
    await load();
    expect(calls.events).toEqual(["q", "r"]);
    expect(calls.diff).toEqual(["r"]);
  });

  it("reads again when the session changed, and retries a failed read", async () => {
    const fixture: Fixture = {
      sessions: [session({ id: "r" })],
      events: { r: [message("Done.")] },
      diffs: { r: new Error("busy") },
    };
    const { load, calls } = loader(fixture);
    expect((await load()).needsYou).toEqual([]);
    fixture.diffs = { r: ["a.ts"] };
    expect((await load()).needsYou.map((item) => item.kind)).toEqual(["review"]);
    expect(calls.diff).toEqual(["r", "r"]);

    fixture.sessions = [session({ id: "r", updatedAt: new Date("2026-12-19T11:59:00.000Z") })];
    fixture.events = { r: [message("Anything else?")] };
    expect((await load()).needsYou.map((item) => item.kind)).toEqual(["question"]);
  });
});

describe("snapshot reuse", () => {
  const fixture = (): Fixture => ({
    sessions: [session({ id: "w", status: "working" }), session({ id: "f", status: "failed" })],
    events: { w: [message("thinking")] },
  });

  it("shares one read between concurrent callers and reuses it inside the window", async () => {
    let time = 0;
    const { load, calls } = loader(fixture(), () => time);
    const [first, second] = await Promise.all([load(), load()]);
    expect(second).toBe(first);
    expect(calls.list).toBe(1);
    expect(calls.events).toEqual(["w"]);

    time += NOW_REUSE_MS - 1;
    expect(await load()).toBe(first);
    expect(calls.list).toBe(1);

    time += 1;
    expect(await load()).not.toBe(first);
    expect(calls.list).toBe(2);
    expect(calls.events).toEqual(["w", "w"]);
  });

  it("takes a longer age from a caller that tolerates it", async () => {
    let time = 0;
    const { load, calls } = loader(fixture(), () => time);
    const first = await load();
    time += 4_000;
    expect(await load(5_000)).toBe(first);
    expect(calls.list).toBe(1);
    expect(await load()).not.toBe(first);
    expect(calls.list).toBe(2);
  });

  it("reads again after invalidate, even while a read is in flight", async () => {
    const time = 0;
    const { load, calls } = loader(fixture(), () => time);
    const first = await load();
    load.invalidate();
    const second = await load();
    expect(second).not.toBe(first);
    expect(calls.list).toBe(2);

    const inFlight = load(0);
    load.invalidate();
    const third = await load();
    expect(await inFlight).not.toBe(third);
    // The read that began before invalidate is not kept for later callers.
    expect(await load()).toBe(third);
    expect(calls.list).toBe(4);
  });

  it("does not keep a failed read", async () => {
    let fail = true;
    const load = createNowLoader({
      listSessions: async () => { if (fail) throw new Error("daemon down"); return []; },
      clock: () => 0,
    });
    await expect(load()).rejects.toThrow("daemon down");
    fail = false;
    expect((await load()).needsYou).toEqual([]);
  });

  it("remembers the session tree each snapshot was built from", async () => {
    const { load } = loader(fixture());
    const snapshot = await load();
    const tree = sessionTreeOf(snapshot);
    expect(tree?.runs.flatMap((run) => run.roots.map((root) => root.id)).sort()).toEqual(["f", "w"]);
    expect(snapshot.running.map((run) => run.runId)).toEqual(["run-1"]);
  });
});

describe("GET /api/now", () => {
  it("answers the snapshot", async () => {
    const routes = createNowRoutes(loader({ sessions: [session({ id: "f", status: "failed" })] }).load);
    const result = await callRoute(routes, "/api/now");
    expect(result.status).toBe(200);
    expect(Object.keys(result.json)).toEqual(["generatedAt", "needsYou", "more", "running", "limit"]);
    expect(result.json.needsYou[0].id).toBe("f");
  });

  it("answers the first 50 items and counts the rest", async () => {
    const sessions = Array.from({ length: 51 }, (_, index) => session({ id: `f${index}`, status: "failed" }));
    const result = await callRoute(createNowRoutes(loader({ sessions }).load), "/api/now");
    expect(result.json.needsYou).toHaveLength(50);
    expect(result.json.more).toBe(1);
    expect(result.json.limit).toBe(50);
  });

  it("answers a longer page on limit and caps it at 1000", async () => {
    const sessions = Array.from({ length: 120 }, (_, index) => session({ id: `f${index}`, status: "failed" }));
    const routes = createNowRoutes(loader({ sessions }).load);
    const longer = await callRoute(routes, "/api/now?limit=100");
    expect(longer.json.needsYou).toHaveLength(100);
    expect(longer.json.more).toBe(20);
    expect((await callRoute(routes, "/api/now?limit=5000")).json.limit).toBe(1000);
    for (const bad of ["0", "-3", "abc", "1.5"]) expect((await callRoute(routes, `/api/now?limit=${bad}`)).json.limit).toBe(50);
  });

  it("answers 500 with the error when sessions cannot be listed", async () => {
    const routes = createNowRoutes(createNowLoader({ listSessions: async () => { throw new Error("daemon down"); } }));
    const result = await callRoute(routes, "/api/now");
    expect(result.status).toBe(500);
    expect(result.json).toEqual({ error: "daemon down" });
  });

  it("answers 405 to other methods", async () => {
    const routes = createNowRoutes(loader({ sessions: [] }).load);
    expect((await callRoute(routes, "/api/now", { method: "POST" })).status).toBe(405);
  });
});
