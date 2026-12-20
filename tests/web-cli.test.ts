import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionFetch } from "./helpers/web-session.js";
import { Command } from "commander";
import { createCliProgram } from "../src/cli/index.js";
import { createUiRoutes, registerUiCommand } from "../src/cli/commands/ui.js";
import { registerSetupCommand } from "../src/cli/commands/setup.js";
import { registerUsageCommand } from "../src/cli/commands/usage.js";
import { registerReviewCommand } from "../src/cli/commands/review.js";
import { DEFAULT_CONFIG, serializeConfig, type SetupConfigRead } from "../src/config/config.js";
import type { BatchModelsOptions, BatchModelsResult } from "../src/core/models.js";
import type { UsageQueryResult } from "../src/daemon/protocol.js";
import { startWebServer, type WebServerHandle, type WebServerOptions } from "../src/web/server.js";

const usageIpc = vi.hoisted(() => ({ ensureDaemonStarted: vi.fn(), request: vi.fn() }));
vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = usageIpc.ensureDaemonStarted;
    request = usageIpc.request;
  },
}));

const handles: WebServerHandle[] = [];
const originalExitCode = process.exitCode;

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  process.exitCode = originalExitCode;
  usageIpc.ensureDaemonStarted.mockReset();
  usageIpc.request.mockReset();
  vi.restoreAllMocks();
});

async function startEphemeralServer(options: WebServerOptions): Promise<WebServerHandle> {
  const handle = await startWebServer({
    ...options,
    port: 0,
    signalTarget: new EventEmitter(),
    exit: vi.fn(),
  });
  handles.push(handle);
  return handle;
}

const setupRead: SetupConfigRead = {
  status: "ok",
  source: "canonical",
  path: "/tmp/codedeck-config.json",
  config: { ...DEFAULT_CONFIG, agents: {} },
  raw: serializeConfig({ ...DEFAULT_CONFIG, agents: {} }),
  message: null,
};

const emptyCatalog: BatchModelsResult = {
  models: [],
  status: "fresh",
  source: "cache",
  ageMs: 0,
  cacheWriteFailed: false,
};

const emptyUsage: UsageQueryResult = {
  range: { period: "today", since: "2026-09-22T00:00:00.000Z", until: "2026-09-22T23:59:59.999Z" },
  totals: {
    sessionCount: 0,
    activeSessionCount: 0,
    completedSessionCount: 0,
    failedSessionCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costComplete: true,
    sessionsWithoutCost: 0,
  },
  byDay: [],
  byRepository: [],
  byModel: [],
  byAgent: [],
  byRun: [],
  byOrigin: [],
};

describe("ui CLI command", () => {
  it("appears in root help and opens the home page through the launcher", async () => {
    const root = createCliProgram();
    expect(root.helpInformation()).toContain("ui");

    const launch = vi.fn(async () => 0);
    const program = new Command();
    registerUiCommand(program, { launch });
    await program.parseAsync(["node", "codedeck", "ui", "--no-open"], { from: "node" });

    expect(launch).toHaveBeenCalledWith({ path: "/", title: "CodeDeck UI", port: undefined, open: false });
    expect(process.exitCode).toBe(originalExitCode);
  });

  it("sends an explicit port to the launcher", async () => {
    const launch = vi.fn(async () => 0);
    const program = new Command();
    registerUiCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "ui", "--port", "4200"], { from: "node" });

    expect(launch).toHaveBeenCalledWith({ path: "/", title: "CodeDeck UI", port: 4200, open: true });
  });

  it("sends an explicit host to the launcher", async () => {
    const launch = vi.fn(async () => 0);
    const program = new Command();
    program.exitOverride();
    registerUiCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "ui", "--host", "100.64.0.5"], { from: "node" }).catch(() => {});

    expect(launch).toHaveBeenCalledWith({ path: "/", title: "CodeDeck UI", port: undefined, host: "100.64.0.5", open: true });
  });

  it("rejects an invalid host without launching", async () => {
    const launch = vi.fn(async () => 0);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const program = new Command();
    program.exitOverride();
    registerUiCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "ui", "--host", "deck.local"], { from: "node" }).catch(() => {});

    expect(launch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("--host must be an IP address");
    expect(process.exitCode).toBe(1);
  });

  it("rejects an invalid port without launching", async () => {
    const launch = vi.fn(async () => 0);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const program = new Command();
    registerUiCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "ui", "--port", "0"], { from: "node" });

    expect(launch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("--port must be a positive integer");
    expect(process.exitCode).toBe(1);
  });

  it("exits with the launcher's failure code", async () => {
    const program = new Command();
    registerUiCommand(program, { launch: vi.fn(async () => 1) });

    await program.parseAsync(["node", "codedeck", "ui", "--no-open"], { from: "node" });

    expect(process.exitCode).toBe(1);
  });
});

describe("ui route table", () => {
  it("opens on Now and serves Runs, Review, Setup and Usage inside the shell", async () => {
    const started = await startEphemeralServer({ routes: createUiRoutes(), initialPath: "/", open: false, log: vi.fn() });
    const get = sessionFetch(started);
    const current = (html: string) => [...html.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map((match) => match[1]);

    const rootResponse = await get(`${started.baseUrl}/`);
    const rootHtml = await rootResponse.text();
    expect(rootResponse.status).toBe(200);
    expect(current(rootHtml)).toEqual(["/"]);
    for (const path of ["/runs", "/review", "/usage", "/setup"]) expect(rootHtml).toContain(`<a href="${path}">`);
    expect(rootHtml).toContain("/api/now");

    const runsResponse = await get(`${started.baseUrl}/runs?run=A&session=B`);
    expect(runsResponse.status).toBe(200);
    expect(current(await runsResponse.text())).toEqual(["/runs"]);

    const reviewResponse = await get(`${started.baseUrl}/review`);
    expect(reviewResponse.status).toBe(200);
    expect(reviewResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    const reviewHtml = await reviewResponse.text();
    expect(reviewHtml).toContain("Review changes");
    expect(current(reviewHtml)).toEqual(["/review"]);

    const setupResponse = await get(`${started.baseUrl}/setup`);
    expect(setupResponse.status).toBe(200);
    expect(current(await setupResponse.text())).toEqual(["/setup"]);
    const usageResponse = await get(`${started.baseUrl}/usage`);
    expect(usageResponse.status).toBe(200);
    expect(current(await usageResponse.text())).toEqual(["/usage"]);
  });

  it("sends the old Sessions address to Runs", async () => {
    const started = await startEphemeralServer({ routes: createUiRoutes(), initialPath: "/", open: false, log: vi.fn() });
    const response = await sessionFetch(started)(`${started.baseUrl}/sessions`, { redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/runs");
  });

  it("registers the six pages and the routes the pages call", () => {
    const routes = createUiRoutes();
    const paths = (kind: string) => routes.filter((route) => route.kind === kind).map((route) => route.path).sort();
    expect(paths("page")).toEqual(["/", "/board", "/review", "/runs", "/sessions", "/setup", "/usage"]);
    expect(paths("api")).toEqual(expect.arrayContaining([
      "/api/now", "/api/shell", "/api/sessions", "/api/sessions/events",
      "/api/sessions/send", "/api/sessions/stop", "/api/sessions/dismiss",
    ]));
    expect(paths("asset")).toEqual([
      "/assets/fonts/inter.woff2", "/assets/fonts/jetbrains-mono-400.woff2", "/assets/fonts/jetbrains-mono-500.woff2",
    ]);
    expect(new Set(routes.map((route) => route.path)).size).toBe(routes.length);
  });

  it("feeds the sidebar counts and the worker needs from one Now snapshot", async () => {
    const listSessions = vi.fn(async () => [{
      id: "w1", agent: "claude", status: "failed", cwd: "/repo", runId: "A",
      createdAt: new Date("2026-12-19T10:00:00.000Z"), updatedAt: new Date("2026-12-19T10:05:00.000Z"),
    }]);
    const started = await startEphemeralServer({
      routes: createUiRoutes({
        sessions: { listSessions: listSessions as never, recentEvents: async () => [] },
        now: { sessionDiff: async () => ({ files: [] }) },
        shell: { detectHarnesses: async () => 4, loadQuota: () => [] },
      }),
      initialPath: "/", open: false, log: vi.fn(),
    });
    const get = sessionFetch(started);
    // The first answer does not wait for the harness detection.
    await (await get(`${started.baseUrl}/api/shell`)).json();
    const shell = await (await get(`${started.baseUrl}/api/shell`)).json();
    expect(shell).toEqual({ needsYou: 1, runningRuns: 0, harnesses: { detected: 4, total: 6 }, quota: [] });
    const now = await (await get(`${started.baseUrl}/api/now`)).json();
    expect(now.needsYou.map((item: { id: string; kind: string }) => [item.id, item.kind])).toEqual([["w1", "failed"]]);
    const sessions = await (await get(`${started.baseUrl}/api/sessions?all=1`)).json();
    expect(sessions.runs[0].roots[0]).toMatchObject({ id: "w1", need: "failed" });
  });

  it("serves setup state, catalog, actions, and usage query routes", async () => {
    const getBatchModels = vi.fn(async (_options: BatchModelsOptions) => emptyCatalog);
    const fetchUsageQuery = vi.fn(async () => emptyUsage);
    const started = await startEphemeralServer({
      routes: createUiRoutes({
        setup: { readConfig: () => setupRead, getBatchModels },
        usage: { fetchUsageQuery, cwd: "/repo" },
      }),
      initialPath: "/",
      open: false,
      log: vi.fn(),
    });

    const baseUrl = started.baseUrl;
    const home = await sessionFetch(started)(`${baseUrl}/`);
    const homeHtml = await home.text();
    expect(homeHtml).toContain('href="/setup"');
    expect(homeHtml).toContain('href="/usage"');
    expect((await sessionFetch(started)(`${baseUrl}/api/setup/state`)).status).toBe(200);
    expect((await sessionFetch(started)(`${baseUrl}/api/setup/catalog`)).status).toBe(200);

    const headers = {
      cookie: `codedeck_ui_token_${started.port}=${started.security.token}`,
      origin: baseUrl,
      "content-type": "application/json",
    };
    const emptySelection = JSON.stringify({ agents: {} });
    const refresh = await sessionFetch(started)(`${baseUrl}/api/setup/catalog/refresh`, { method: "POST", headers });
    const dryRun = await sessionFetch(started)(`${baseUrl}/api/setup/dry-run`, {
      method: "POST",
      headers,
      body: emptySelection,
    });
    const apply = await sessionFetch(started)(`${baseUrl}/api/setup/apply`, {
      method: "POST",
      headers,
      body: emptySelection,
    });
    expect(refresh.status).toBe(200);
    expect(dryRun.status).toBe(200);
    expect(apply.status).toBe(200);

    const usage = await sessionFetch(started)(`${baseUrl}/api/usage`);
    expect(usage.status).toBe(200);
    expect(await usage.json()).toEqual(emptyUsage);
    expect(fetchUsageQuery).toHaveBeenCalledOnce();
    expect(getBatchModels).toHaveBeenCalledWith({ allowNetwork: false });
    expect(getBatchModels).toHaveBeenCalledWith({ refresh: true, allowNetwork: true, timeoutMs: 25_000 });
  });
});

describe("board in the console", () => {
  const boardProject = { project: "/repo", cards: 1, updatedAt: "2026-12-19T12:00:00.000Z" };
  const boardCard = {
    id: 7,
    project: "/repo",
    title: "Login flow",
    stage: "backlog",
    ref: null,
    revision: 0,
    archived: false,
    createdAt: "2026-12-19T12:00:00.000Z",
    updatedAt: "2026-12-19T12:00:00.000Z",
    column: "backlog",
    attention: false,
    sessions: [],
  };

  it("serves the board page and both API paths", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "board.projects") return { projects: [boardProject] };
      if (method === "board.list") return { cards: [boardCard] };
      if (method === "board.get") return { card: boardCard, spec: null, revisions: [], log: [] };
      throw new Error(`unexpected ${method}`);
    });
    const started = await startEphemeralServer({
      routes: createUiRoutes({ board: { request } }),
      initialPath: "/",
      open: false,
      log: vi.fn(),
    });
    const get = sessionFetch(started);

    const page = await get(`${started.baseUrl}/board`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/api/board");

    const list = await get(`${started.baseUrl}/api/board`);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ projects: [boardProject], project: "/repo", cards: [boardCard] });

    const detail = await get(`${started.baseUrl}/api/board/card?id=7`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toEqual({ card: boardCard, spec: null, revisions: [], log: [] });
  });

  it("lists Board in the navigation of every console page", async () => {
    const started = await startEphemeralServer({
      routes: createUiRoutes({
        board: { request: async () => ({ projects: [], cards: [] }) },
        sessions: { listSessions: async () => [], recentEvents: async () => [] },
        usage: { fetchUsageQuery: async () => emptyUsage, cwd: "/repo" },
      }),
      initialPath: "/",
      open: false,
      log: vi.fn(),
    });
    const get = sessionFetch(started);

    const home = await (await get(`${started.baseUrl}/`)).text();
    expect(home).toContain('href="/board"');

    // /sessions redirects to /runs, so the pages below are every one that draws the sidebar.
    for (const path of ["/", "/runs", "/review", "/setup", "/usage", "/board"]) {
      const response = await get(`${started.baseUrl}${path}`);
      expect(response.status, path).toBe(200);
      const html = await response.text();
      const nav = html.split('<nav aria-label="Main navigation">')[1]?.split("</nav>")[0] ?? "";
      expect(nav, path).toMatch(/<a href="\/board"[^>]*>.*?<span>Board<\/span><\/a>/);
    }
    const board = await (await get(`${started.baseUrl}/board`)).text();
    expect(board).toContain('<a href="/board" aria-current="page">');
  });
});

describe("setup and usage web commands", () => {
  it("opens setup on its selected port without opening a browser", async () => {
    const launch = vi.fn(async () => 0);
    const program = new Command();
    registerSetupCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "setup", "--port", "32123", "--no-open"], { from: "node" });

    expect(launch).toHaveBeenCalledWith(
      { path: "/setup", query: {}, title: "CodeDeck setup", port: 32123, open: false },
      expect.anything(),
    );
    expect(process.exitCode).toBe(0);
  });

  it("opens aggregate usage with the resolved filters, breakdown, and interval", async () => {
    const cwd = "/web-current/repo";
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const launch = vi.fn(async () => 0);
    const program = new Command();
    registerUsageCommand(program, { launch });

    await program.parseAsync([
      "node", "codedeck", "usage", "--web", "--json", "--port", "32124", "--no-open",
      "--since", "2026-09-01", "--until", "2026-09-20", "--repo", "/selected/repo",
      "--current", "--model", "gpt-5", "--agent", "codex", "--by", "origin", "--interval", "0",
    ], { from: "node" });

    expect(launch).toHaveBeenCalledWith({
      path: "/usage",
      query: {
        repo: cwd,
        model: "gpt-5",
        agent: "codex",
        since: "2026-09-01",
        until: "2026-09-20",
        by: "origin",
        interval: "0",
      },
      title: "CodeDeck usage",
      port: 32124,
      open: false,
    });
  });

  it("rejects usage --web --tui without launching", async () => {
    const launch = vi.fn(async () => 0);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const program = new Command();
    registerUsageCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "usage", "--web", "--tui"], { from: "node" });

    expect(launch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("Options --web and --tui cannot be used together.");
    expect(process.exitCode).toBe(2);
  });

  it("keeps usage <run-id> --web --json on usage.get without launching", async () => {
    const summary = {
      runId: "run-web",
      inputTokens: 12,
      outputTokens: 3,
      cachedTokens: 1,
      costUsd: 0.1,
      sessionCount: 1,
      activeSessionCount: 0,
      costComplete: true,
      sessionsWithoutCost: 0,
      orchestrator: { costUsd: 0, costComplete: true, inputTokens: 0, outputTokens: 0, cachedTokens: 0, sources: [] },
      total: { costUsd: 0.1 },
    };
    usageIpc.ensureDaemonStarted.mockResolvedValue(undefined);
    usageIpc.request.mockResolvedValue(summary);
    const launch = vi.fn(async () => 0);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = new Command();
    registerUsageCommand(program, { launch });

    await program.parseAsync(["node", "codedeck", "usage", "run-web", "--web", "--json"], { from: "node" });

    expect(usageIpc.request).toHaveBeenCalledWith("usage.get", { runId: "run-web" });
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual(summary);
    expect(launch).not.toHaveBeenCalled();
  });
});

describe("web command --port help", () => {
  it.each([
    ["review", registerReviewCommand],
    ["setup", registerSetupCommand],
    ["usage", registerUsageCommand],
    ["ui", registerUiCommand],
  ] as const)("%s describes the console port", (name, register) => {
    const program = new Command();
    register(program);
    const command = program.commands.find((candidate) => candidate.name() === name)!;

    const option = command.options.find((candidate) => candidate.long === "--port")!;

    expect(option.description).toBe("port for a new console (default: web.port from config, else 7777)");
  });
});
