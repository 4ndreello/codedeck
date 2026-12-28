import vm from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageMetricBucket, UsageQueryResult } from "../src/daemon/protocol.js";
import { createFoldStore } from "../src/web/console-client.js";
import {
  chartRows,
  createUsagePageController,
  buildUsagePageSearch,
  computeDelta,
  captureUsageSearchFocus,
  csvQuote,
  createUsageChartView,
  formatChartTooltip,
  formatCompact,
  formatCost,
  formatShare,
  formatUsd,
  filterAndSortUsageRows,
  normalizeUsageInterval,
  previousWindow,
  renderLineChartSvg,
  renderUsageLines,
  renderUsageFilterOptions,
  renderUsageTableRows,
  restoreUsageSearchFocus,
  renderUsagePage,
  renderUsageFoldHead,
  startUsagePage,
  USAGE_CHEVRON,
  USAGE_DEFAULT_INTERVAL_SECONDS,
  topRows,
  USAGE_CSS,
  toUsagePageData,
  USAGE_PAGE,
  type UsagePageControllerOptions,
  type UsagePageFetchResponse,
  type UsagePageState,
} from "../src/web/usage-page.js";

const totals = {
  sessionCount: 2,
  activeSessionCount: 1,
  completedSessionCount: 1,
  failedSessionCount: 0,
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 5,
  totalTokens: 125,
  costUsd: 0.25,
  costComplete: true,
  sessionsWithoutCost: 0,
};

const bucket: UsageMetricBucket = {
  key: "codex",
  label: "Codex",
  sessionCount: 2,
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 5,
  totalTokens: 125,
  costUsd: 0.25,
  costComplete: true,
  trend: [0.1, 0.15],
};

const usageResult: UsageQueryResult = {
  range: { period: "7d", since: "2026-09-16T00:00:00.000Z", until: "2026-09-22T23:59:59.999Z" },
  totals,
  byDay: [bucket],
  byRepository: [{ ...bucket, key: "/workspace" }],
  byModel: [{ ...bucket, key: "gpt-5.6-luna" }],
  byAgent: [bucket],
  byRun: [{ ...bucket, key: "run-1" }],
  byOrigin: [{ ...bucket, key: "orchestrator" }],
};

function response(value: unknown, ok = true): UsagePageFetchResponse {
  return { ok, json: async () => value };
}

function controllerOptions(overrides: Partial<UsagePageControllerOptions> = {}) {
  const fetch = vi.fn(async () => response(usageResult));
  const stop = vi.fn();
  const poll = vi.fn((_run: () => Promise<unknown>, _milliseconds: number) => ({ stop }));
  const render = vi.fn((_state: UsagePageState) => {});
  return {
    fetch,
    poll,
    stop,
    render,
    ...overrides,
  };
}

function createUsageDashboardDom() {
  let activeElement: Record<string, unknown> | null = null;
  let currentSearch: ReturnType<typeof makeElement> | null = null;
  let dashboardHtml = "";
  let writes = 0;
  let folds: ReturnType<typeof makeElement>[] = [];
  function makeElement() {
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const element = {
      hidden: false,
      textContent: "",
      className: "",
      value: "",
      dataset: {} as Record<string, string | undefined>,
      style: { left: "", top: "" },
      selectionStart: 0,
      selectionEnd: 0,
      addEventListener(type: string, listener: (event: Record<string, unknown>) => void) { listeners.set(type, listener); },
      dispatch(type: string) { listeners.get(type)?.({ target: element }); },
      focus() { activeElement = element; },
      setSelectionRange(start: number, end: number) { element.selectionStart = start; element.selectionEnd = end; },
      setAttribute() {},
      getAttribute() { return null; },
      replaceChildren() {},
      append() {},
      click() {},
      closest() { return element; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 880, height: 248 }; },
      querySelector(selector: string) { return selector === "[data-search]" ? currentSearch : null; },
      querySelectorAll() { return []; },
    };
    return element;
  }
  const dashboard = makeElement() as ReturnType<typeof makeElement> & { innerHTML: string };
  Object.defineProperty(dashboard, "innerHTML", {
    get: () => dashboardHtml,
    set: (html: string) => {
      writes += 1;
      dashboardHtml = html;
      const searchValue = html.match(/<input data-search[^>]* value="([^"]*)"/)?.[1];
      currentSearch = searchValue === undefined ? null : makeElement();
      if (currentSearch) currentSearch.value = searchValue ?? "";
      // One element per folding heading in the markup, so a test can press it.
      folds = [...html.matchAll(/data-fold="([^"]+)"/g)].map((match) => {
        const button = makeElement();
        button.dataset.fold = match[1];
        return button;
      });
    },
  });
  dashboard.querySelectorAll = ((selector: string) => selector === "[data-fold]" ? folds : []) as never;
  dashboard.querySelector = ((selector: string) => {
    if (selector === "[data-search]") return currentSearch;
    const fold = /^\[data-fold="(.+)"\]$/.exec(selector);
    return fold ? folds.find((button) => button.dataset.fold === fold[1]) ?? null : null;
  }) as never;
  currentSearch = makeElement();
  const root = makeElement();
  root.querySelector = (selector: string) => selector === "[data-dashboard]" ? dashboard : null;
  const keydown: ((event: Record<string, unknown>) => void)[] = [];
  const document = {
    get activeElement() { return activeElement; },
    getElementById: (id: string) => id === "usage-root" ? root : null,
    createElement: () => makeElement(),
    addEventListener(type: string, listener: (event: Record<string, unknown>) => void) { if (type === "keydown") keydown.push(listener); },
  };
  return {
    document,
    get html() { return dashboardHtml; },
    get writes() { return writes; },
    get search() { return currentSearch; },
    focusSearch() { currentSearch?.focus(); },
    pressFold(key: string) { folds.find((button) => button.dataset.fold === key)?.dispatch("click"); },
    pressKey(key: string) {
      let prevented = false;
      for (const listener of keydown) listener({ key, preventDefault() { prevented = true; } });
      return prevented;
    },
  };
}

describe("usage page data", () => {
  it("exposes every total and all available breakdown buckets", () => {
    const data = toUsagePageData(usageResult);

    expect(data.totals).toEqual(totals);
    expect(data.byDay).toEqual([bucket]);
    expect(data.byRepository).toEqual([{ ...bucket, key: "/workspace" }]);
    expect(data.byModel).toEqual([{ ...bucket, key: "gpt-5.6-luna" }]);
    expect(data.byAgent).toEqual([bucket]);
    expect(data.byRun).toEqual([{ ...bucket, key: "run-1" }]);
    expect(data.byOrigin).toEqual([{ ...bucket, key: "orchestrator" }]);
  });

  it("uses an empty origin breakdown for a result from an older daemon", () => {
    const olderResult = { ...usageResult } as UsageQueryResult & { byOrigin?: UsageMetricBucket[] };
    delete olderResult.byOrigin;

    const data = toUsagePageData(olderResult);

    expect(data.byOrigin).toEqual([]);
    expect(data.byDay).toEqual([bucket]);
    expect(data.totals).toEqual(totals);
  });
});

describe("usage page behavior", () => {
  it("ignores a stale response when overlapping refreshes resolve out of order", async () => {
    let resolveFirst!: (value: UsagePageFetchResponse) => void;
    const first = new Promise<UsagePageFetchResponse>((resolve) => { resolveFirst = resolve; });
    const secondResult = { ...usageResult, totals: { ...totals, sessionCount: 22 } };
    const fetch = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(response(secondResult));
    const controller = createUsagePageController(controllerOptions({ fetch }));
    const staleRefresh = controller.refresh();
    await controller.refresh();
    resolveFirst(response(usageResult));
    await staleRefresh;
    expect(controller.getState().result?.totals.sessionCount).toBe(22);
  });

  it("ignores an older previous-window response after a newer refresh", async () => {
    let resolveOldPrevious!: (value: UsagePageFetchResponse) => void;
    const oldPrevious = new Promise<UsagePageFetchResponse>((resolve) => { resolveOldPrevious = resolve; });
    const currentNew = { ...usageResult, totals: { ...totals, sessionCount: 22 } };
    const previousNew = { ...usageResult, totals: { ...totals, sessionCount: 11 } };
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return response(usageResult);
      if (calls === 2) return oldPrevious;
      if (calls === 3) return response(currentNew);
      return response(previousNew);
    });
    const controller = createUsagePageController(controllerOptions({ fetch, initialFilters: { period: "3d" } }));
    const older = controller.refresh();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const newer = controller.refresh();
    await newer;
    resolveOldPrevious(response(usageResult));
    await older;
    expect(controller.getState().result?.totals.sessionCount).toBe(22);
    expect(controller.getState().previous?.totals.sessionCount).toBe(11);
  });

  it("re-queries when period, repo, model, agent, since, and until change", async () => {
    const options = controllerOptions({
      initialFilters: { period: "3d", repo: "/old", model: "", agent: "", since: "", until: "" },
    });
    const controller = createUsagePageController(options);

    for (const [field, value] of [
      ["period", "all"],
      ["repo", "/new"],
      ["model", "gpt-5.6-luna"],
      ["agent", "codex"],
      ["since", "2026-09-01"],
      ["until", "2026-09-22"],
    ] as const) {
      await controller.setFilter(field, value);
      const requested = new URL(String(options.fetch.mock.lastCall?.[0]), "http://localhost");
      expect(requested.searchParams.get(field)).toBe(value);
      expect(controller.getState().filters[field]).toBe(value);
    }

    expect(options.fetch).toHaveBeenCalledTimes(6);
  });

  it("keeps an explicit since filter out of the default today period", async () => {
    const options = controllerOptions({ initialFilters: { since: "2026-09-01" } });
    const controller = createUsagePageController(options);

    await controller.refresh();

    expect(controller.getState().filters.period).toBe("");
    expect(options.fetch).toHaveBeenCalledWith("/api/usage?since=2026-09-01");
  });

  it("polls using the normalized interval and the active filter set", async () => {
    let poll: (() => Promise<unknown>) | undefined;
    const stop = vi.fn();
    const options = controllerOptions({
      initialFilters: { period: "7d", repo: "", model: "", agent: "", since: "", until: "" },
      interval: "2",
      poll: vi.fn((run: () => Promise<unknown>, milliseconds: number) => {
        poll = run;
        expect(milliseconds).toBe(2000);
        return { stop };
      }),
    });
    const controller = createUsagePageController(options);

    await controller.start();
    await controller.setFilter("model", "gpt-5.6-luna");
    poll?.();
    await vi.waitFor(() => expect(options.fetch).toHaveBeenCalledTimes(6));

    const lastUrl = new URL(String(options.fetch.mock.lastCall?.[0]), "http://localhost");
    expect(options.fetch).toHaveBeenCalledTimes(6);
    expect(lastUrl.searchParams.get("period")).toBeNull();
    expect(lastUrl.searchParams.get("model")).toBe("gpt-5.6-luna");
    controller.stop();
    expect(stop).toHaveBeenCalledOnce();
  });

  it.each([
    ["0", 30],
    ["not-a-number", 30],
    ["-1", 1],
    ["0.5", 1],
    ["2", 2],
  ])("normalizes interval %s to %s seconds", (value, seconds) => {
    expect(normalizeUsageInterval(value)).toBe(seconds);
  });

  it("selects origin initially and keeps every breakdown available", () => {
    const controller = createUsagePageController(controllerOptions({ initialBy: "origin" }));

    expect(controller.getState().selectedBreakdown).toBe("origin");
    expect(controller.getState().breakdowns).toEqual(["day", "repo", "model", "agent", "run", "origin"]);

    controller.setBreakdown("run");
    expect(controller.getState().selectedBreakdown).toBe("run");
  });

  it("keeps the last good result visible and stores an error after a failed query", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(usageResult))
      .mockResolvedValueOnce(response({ error: "daemon unavailable" }, false));
    const render = vi.fn((_state: UsagePageState) => {});
    const controller = createUsagePageController(controllerOptions({ fetch, render }));

    await controller.refresh();
    const successfulResult = controller.getState().result;
    await controller.refresh();

    expect(controller.getState().result).toEqual(successfulResult);
    expect(controller.getState().error).toBe("daemon unavailable");
    expect(render.mock.lastCall?.[0].result).toEqual(successfulResult);
    expect(render.mock.lastCall?.[0].error).toBe("daemon unavailable");
  });

  it("writes the active filters and breakdown to the shareable URL", async () => {
    const replaceUrl = vi.fn();
    const options = controllerOptions({ replaceUrl });
    const controller = createUsagePageController(options);
    await controller.setFilter("period", "7d");
    await controller.setFilter("repo", "/workspace");
    controller.setBreakdown("repo");
    expect(replaceUrl).toHaveBeenLastCalledWith("?period=7d&repo=%2Fworkspace&by=repo");
  });

  it("does not show loading for a background poll and stops polling when stopped", async () => {
    let poll: (() => Promise<unknown>) | undefined;
    const render = vi.fn((_state: UsagePageState) => {});
    const stop = vi.fn();
    const options = controllerOptions({
      render,
      poll: vi.fn((run: () => Promise<unknown>) => { poll = run; return { stop }; }),
    });
    const controller = createUsagePageController(options);
    await controller.start();
    render.mockClear();
    poll?.();
    await vi.waitFor(() => expect(options.fetch).toHaveBeenCalledTimes(2));
    expect(render.mock.calls.every(([state]) => !state.loading)).toBe(true);
    controller.stop();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("injects executable behavior functions into the standalone page", async () => {
    const script = [...USAGE_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    if (!script) throw new Error("usage page inline script is missing");

    const document = { getElementById: () => null };
    const context = vm.createContext({
      fetch: vi.fn(),
      document,
    });
    vm.runInContext(script, context);

    const pageFunctions = context as unknown as {
      createUsagePageController: typeof createUsagePageController;
      fetch: UsagePageControllerOptions["fetch"];
    };
    const fetch = vi.fn(async () => response({ ...usageResult, byOrigin: undefined }));
    const render = vi.fn((_state: UsagePageState) => {});
    const controller = pageFunctions.createUsagePageController({
      initialBy: "origin",
      fetch,
      poll: () => ({ stop() {} }),
      render,
    });

    await controller.refresh();

    const state = JSON.parse(JSON.stringify(controller.getState())) as UsagePageState;
    expect(state.selectedBreakdown).toBe("origin");
    expect(state.error).toBeUndefined();
    expect(state.result).not.toBeNull();
    expect(state.result?.byOrigin).toEqual([]);
    expect(state.result?.byDay).toEqual([bucket]);
    expect(state.result?.totals).toEqual(totals);
  });

  it("renders the filter controls and every breakdown section", () => {
    const html = renderUsagePage({ by: "origin" });

    expect(html.match(/data-range(?=\s)/g)).toHaveLength(1);
    expect(html.match(/data-live(?=\s)/g)).toHaveLength(1);
    expect(html).not.toContain('data-action="refresh"');
    expect([...html.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((match) => match[1])).toEqual(["/usage"]);
    expect(html).not.toContain('class="topbar"');
    expect(html).toContain('<h1>Usage</h1>');
    expect(html).toContain('class="usage-actions"');
    expect(html).toContain('data-copy>Copy link</button>');
    expect(html).toContain('data-export>Export CSV</button>');
    expect(html.indexOf('class="usage-header"')).toBeLessThan(html.indexOf('class="filterbar"'));
    expect(html).toContain('href="/"');
    expect(html).toContain('data-filter="period"');
    expect(html).toContain('data-filter-kind="repo"');
    expect(html).toContain('data-filter-kind="model"');
    expect(html).toContain('data-filter-kind="agent"');
    expect(html).toContain('data-filter="since"');
    expect(html).toContain('data-filter="until"');
    expect(html).toContain('data-breakdown="${name}"');
    for (const breakdown of ["day", "repo", "model", "agent", "run", "origin"]) expect(html).toContain(`"${breakdown}"`);
    expect(html).toContain('"by":"origin"');
    expect(html).toContain("sessionsWithoutCost");
  });

  it("binds native browser functions to the global receiver", async () => {
    const context = vm.createContext({
      fetchCalls: 0,
      document: { getElementById: () => null },
    });
    vm.runInContext(`
      fetch = function() { if (this !== globalThis) throw new TypeError("Illegal invocation"); fetchCalls += 1; return Promise.resolve({}); };
      setTimeout = function() { if (this !== globalThis) throw new TypeError("Illegal invocation"); return 19; };
      clearTimeout = function(handle) { if (this !== globalThis || (handle !== 19 && handle !== undefined)) throw new TypeError("Illegal invocation"); };
    `, context);
    const script = [...USAGE_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    if (!script) throw new Error("usage page inline script is missing");
    vm.runInContext(script, context);
    await vm.runInContext("usageEnvironment.fetch('/api/usage').then(() => { const poller=usageEnvironment.poll(async () => {},20); poller.stop(); const timer=usageEnvironment.setTimeout(() => {},20); usageEnvironment.clearTimeout(timer); })", context);
    expect((context as unknown as { fetchCalls: number }).fetchCalls).toBe(1);
  });
});

describe("usage page shipped script", () => {
  it("renders the totals, breakdown lines and table from the serialized script", async () => {
    const dom = createUsageDashboardDom();
    const script = [...USAGE_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    if (!script) throw new Error("usage page inline script is missing");
    const previous = { ...usageResult, totals: { ...totals, sessionCount: totals.sessionCount * 2 } };
    let calls = 0;
    const context = vm.createContext({
      document: dom.document,
      fetch: async () => response(calls++ === 0 ? usageResult : previous),
      setTimeout: () => 0, clearTimeout() {},
      URLSearchParams, Intl, location: { search: "?period=7d", pathname: "/usage" }, history: { replaceState() {} }, navigator: { clipboard: { writeText() {} } },
      addEventListener() {},
    });
    vm.runInContext(script, context);
    await vi.waitFor(() => expect(dom.html).toContain('class="figures"'));
    expect(dom.html).toContain('<span class="label">Sessions</span>');
    expect(dom.html).toContain("vs previous 7d");
    expect(dom.html).toContain('<ul class="lines usage-lines">');
    expect(dom.html).toContain('href="#hi-');
    expect(dom.html).toContain("<table>");
    expect(dom.html).not.toContain("kpi");
    expect(dom.html).toContain("pts vs previous 7d");
    expect(dom.html).toContain("−50.0% vs previous 7d");
    // The four breakdowns share one grid, so they can sit two by two on a wide screen.
    const grid = dom.html.slice(dom.html.indexOf('<div class="breakdowns">'), dom.html.lastIndexOf('<div class="section-head">'));
    expect(dom.html.slice(dom.html.lastIndexOf('<div class="section-head">'))).toContain('<span class="fold-label">All rows</span>');
    expect(grid.match(/<div class="breakdown">/g)).toHaveLength(4);
    for (const title of ["By model", "By repository", "By harness", "By origin"]) expect(grid).toContain(`<span class="fold-label">${title}</span>`);
    // The grid closes before All rows: every div it opens is closed again.
    expect(grid.match(/<div\b/g)?.length).toBe(grid.match(/<\/div>/g)?.length);
    // With the percentage column hidden, the bar's tooltip still says the share.
    expect(grid).toMatch(/<span class="share-bar" title="[0-9.]+% of spend">/);
  });
});

describe("usage page folding sections", () => {
  function memoryStore() {
    const storage = new Map<string, string>();
    return { storage, folds: createFoldStore({ localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); } } }) };
  }

  it("draws a folding heading in the markup Now and Runs use", () => {
    expect(renderUsageFoldHead("usage:model", "By model", false)).toBe(
      `<h3 class="fold-head"><button class="fold" type="button" aria-expanded="true" data-fold="usage:model"><span class="fold-label">By model</span><span class="icon">${USAGE_CHEVRON}</span></button></h3>`,
    );
    expect(renderUsageFoldHead("usage:rows", "All rows", true)).toContain('aria-expanded="false"');
  });

  it("gives every section a folding heading, all open by default", async () => {
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, { fetch: async () => response(usageResult), poll: () => ({ stop() {} }), document: dom.document as never, folds: memoryStore().folds });
    await vi.waitFor(() => expect(dom.html).toContain('class="figures"'));
    const keys = [...dom.html.matchAll(/data-fold="([^"]+)"/g)].map((match) => match[1]);
    expect(keys).toEqual(["usage:chart", "usage:model", "usage:repo", "usage:agent", "usage:origin", "usage:rows"]);
    expect(dom.html).not.toContain('aria-expanded="false"');
  });

  it("folds a section on a press, leaves out what it holds and remembers it for the next visit", async () => {
    const { storage, folds } = memoryStore();
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, { fetch: async () => response(usageResult), poll: () => ({ stop() {} }), document: dom.document as never, folds });
    await vi.waitFor(() => expect(dom.html).toContain("<table>"));
    expect(dom.html).toContain('class="chart-wrap"');

    dom.pressFold("usage:chart");
    expect(dom.html).not.toContain('class="chart-wrap"');
    expect(dom.html).not.toContain("series-switch");
    expect(dom.html).toContain('aria-expanded="false" data-fold="usage:chart"');

    dom.pressFold("usage:rows");
    expect((dom.document.activeElement as { dataset: Record<string, string> }).dataset.fold).toBe("usage:rows");
    expect(dom.html).not.toContain("<table>");
    expect(dom.html).not.toContain("data-search");
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "usage:chart": 1, "usage:rows": 1 });

    const again = createUsageDashboardDom();
    const reread = createFoldStore({ localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); } } });
    startUsagePage({ by: "run" }, { fetch: async () => response(usageResult), poll: () => ({ stop() {} }), document: again.document as never, folds: reread });
    await vi.waitFor(() => expect(again.html).toContain('class="figures"'));
    expect(again.html).not.toContain('class="chart-wrap"');
    expect(again.html).not.toContain("<table>");
    again.pressFold("usage:chart");
    expect(again.html).toContain('class="chart-wrap"');
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "usage:rows": 1 });
  });

  it("opens a folded All rows to focus its search on /", async () => {
    const { folds } = memoryStore();
    folds.setFolded("usage:rows", true);
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, { fetch: async () => response(usageResult), poll: () => ({ stop() {} }), document: dom.document as never, folds });
    await vi.waitFor(() => expect(dom.html).toContain('class="figures"'));
    expect(dom.search).toBeNull();
    expect(dom.pressKey("/")).toBe(true);
    expect(dom.html).toContain("<table>");
    expect(dom.document.activeElement).toBe(dom.search);
    expect(folds.isFolded("usage:rows")).toBe(false);
  });

  it("keeps the folds of Now and Runs when it folds a Usage section", () => {
    const { storage, folds } = memoryStore();
    storage.set("codedeck.folded", JSON.stringify({ "now:running": 1 }));
    folds.setFolded("usage:model", true);
    expect(JSON.parse(storage.get("codedeck.folded")!)).toEqual({ "now:running": 1, "usage:model": 1 });
  });

  it("folds a breakdown down to its heading", async () => {
    const { folds } = memoryStore();
    folds.setFolded("usage:model", true);
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, { fetch: async () => response(usageResult), poll: () => ({ stop() {} }), document: dom.document as never, folds });
    await vi.waitFor(() => expect(dom.html).toContain('class="figures"'));
    const model = dom.html.slice(dom.html.indexOf('data-fold="usage:model"'), dom.html.indexOf('data-fold="usage:repo"'));
    expect(model).not.toContain("usage-lines");
    expect(dom.html.slice(dom.html.indexOf('data-fold="usage:repo"'))).toContain("usage-lines");
  });
});

describe("createFoldStore", () => {
  const map = (storage: Map<string, string>) => JSON.parse(storage.get("codedeck.folded") ?? "null");
  function store(storage: Map<string, string>) {
    return { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } };
  }

  it("folds for the visit when there is no storage, or storage throws", () => {
    const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    const blocked = Object.defineProperty({}, "localStorage", { get: () => { throw new Error("SecurityError"); } });
    for (const environment of [{}, { localStorage: refusing }, blocked]) {
      const folds = createFoldStore(environment);
      folds.setFolded("a", true);
      folds.setFolded("b", true);
      expect([folds.isFolded("a"), folds.isFolded("b"), folds.isFolded("c")]).toEqual([true, true, false]);
      folds.setFolded("a", false);
      expect(folds.isFolded("a")).toBe(false);
    }
  });

  it.each(["not json", "[1]", "null", "7"])("reads %s as no folds", (stored) => {
    const storage = new Map([["codedeck.folded", stored]]);
    expect(createFoldStore({ localStorage: store(storage) }).isFolded("0")).toBe(false);
  });

  it("keeps a fold made in another tab and an unfold done there", () => {
    const storage = new Map([["codedeck.folded", JSON.stringify({ "now:running": 1 })]]);
    const here = createFoldStore({ localStorage: store(storage) });
    const there = createFoldStore({ localStorage: store(storage) });
    there.setFolded("runs:older", true);
    here.setFolded("usage:chart", true);
    expect(map(storage)).toEqual({ "now:running": 1, "runs:older": 1, "usage:chart": 1 });
    there.setFolded("now:running", false);
    there.setFolded("runs:older", false);
    there.setFolded("usage:chart", false);
    expect(map(storage)).toEqual({});
    here.setFolded("usage:model", true);
    expect(map(storage)).toEqual({ "usage:model": 1 });
  });
});

describe("usage page formatting and chart helpers", () => {
  it("escapes hostile labels in SVG titles, breakdown lines and table rows", () => {
    const hostile = { ...bucket, key: '<img src=x onerror=alert(1)>', label: '<img src=x onerror=alert(1)>' };
    const line = renderLineChartSvg([hostile]);
    const lines = renderUsageLines([hostile], hostile.costUsd, "model");
    const harness = renderUsageLines([hostile], hostile.costUsd, "agent");
    const table = renderUsageTableRows([hostile], hostile.costUsd, false);
    for (const html of [line, lines, harness, table]) expect(html).not.toMatch(/<img\b/i);
    expect(line).toContain("&lt;img");
    expect(lines).toContain("&lt;img");
    expect(harness).toContain('href="#hi-&lt;img');
  });

  it("filters rows before applying the top ten limit", () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ ...bucket, key: `row-${index + 1}`, label: `row-${index + 1}` }));
    const filtered = filterAndSortUsageRows(rows, "row-15", "costUsd", -1);
    const html = renderUsageTableRows(filtered, filtered[0].costUsd, false);
    expect(filtered).toHaveLength(1);
    expect(html).toContain(">row-15</td>");
    expect(html).not.toContain("hidden");
  });

  it("restores search focus and its selection after a render", () => {
    const selection = vi.fn();
    const focus = vi.fn();
    const input = { value: "row-15", selectionStart: 3, selectionEnd: 5, focus, setSelectionRange: selection };
    const state = captureUsageSearchFocus({ activeElement: input } as never, input as never);
    const replacement = { value: "", focus, setSelectionRange: selection };
    restoreUsageSearchFocus(replacement as never, state);
    expect(state.focused).toBe(true);
    expect(replacement.value).toBe("row-15");
    expect(focus).toHaveBeenCalledOnce();
    expect(selection).toHaveBeenCalledWith(3, 5);
  });

  it("keeps search focus and selection through a dashboard render", async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ ...bucket, key: `run-${index + 1}`, label: `row-${index + 1}` }));
    const result = { ...usageResult, byRun: rows };
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, {
      fetch: async () => response(result), poll: () => ({ stop() {} }), document: dom.document as never,
    });
    await vi.waitFor(() => expect(dom.html).toContain('data-search'));
    const search = dom.search!;
    search.value = "row-15";
    search.selectionStart = 3;
    search.selectionEnd = 5;
    dom.focusSearch();
    search.dispatch("input");
    expect(dom.document.activeElement).toBe(dom.search);
    expect(dom.search?.selectionStart).toBe(3);
    expect(dom.search?.selectionEnd).toBe(5);
  });

  it("leaves the dashboard alone when a poll brings the same figures under a later range end", async () => {
    const dom = createUsageDashboardDom();
    let tick: (() => Promise<unknown>) | undefined;
    let answer: UsageQueryResult = usageResult;
    startUsagePage({ by: "run" }, {
      fetch: async () => response(answer),
      poll: (run) => { tick = run; return { stop() {} }; },
      document: dom.document as never,
    });
    await vi.waitFor(() => expect(tick).toBeDefined());
    const settled = dom.writes;
    expect(settled).toBeGreaterThan(0);

    answer = { ...usageResult, range: { ...usageResult.range, until: "2026-09-22T23:59:58.000Z" } };
    await tick!();
    expect(dom.writes).toBe(settled);

    answer = { ...usageResult, totals: { ...totals, sessionCount: totals.sessionCount + 1 } };
    await tick!();
    expect(dom.writes).toBeGreaterThan(settled);
  });

  it("refreshes every 30 s unless an interval was asked for", () => {
    const options = (html: string) => JSON.parse(/startUsagePage\((\{.*?\}),usageEnvironment\)/.exec(html)![1]) as { interval: unknown };
    expect(USAGE_DEFAULT_INTERVAL_SECONDS).toBe(30);
    expect(normalizeUsageInterval(options(renderUsagePage()).interval)).toBe(30);
    expect(normalizeUsageInterval(options(renderUsagePage({ interval: "5" })).interval)).toBe(5);
  });

  it("falls back to 30 s in the shipped script when the interval is invalid", () => {
    // The page normalizes in the browser, so the fallback must hold in the
    // serialized script too, not only in this module.
    for (const interval of ["0", "not-a-number"]) {
      const script = [...renderUsagePage({ interval }).matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
      if (!script) throw new Error("usage page inline script is missing");
      const context = vm.createContext({ document: { getElementById: () => null } });
      vm.runInContext(script.replace(/^startUsagePage\(.*$/m, ""), context);
      expect(vm.runInContext(`normalizeUsageInterval(${JSON.stringify(interval)})`, context)).toBe(USAGE_DEFAULT_INTERVAL_SECONDS);
    }
  });

  it("filters dashboard rows before applying the top ten limit", async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ ...bucket, key: `run-${index + 1}`, label: `row-${index + 1}` }));
    const result = { ...usageResult, byRun: rows };
    const dom = createUsageDashboardDom();
    startUsagePage({ by: "run" }, {
      fetch: async () => response(result), poll: () => ({ stop() {} }), document: dom.document as never,
    });
    await vi.waitFor(() => expect(dom.html).toContain("row-10"));
    const search = dom.search!;
    search.value = "row-15";
    search.dispatch("input");
    expect(dom.html).toContain('<tr><td title="row-15">row-15</td>');
    expect(dom.html).not.toContain(">row-1</td>");
    expect(dom.html.match(/<tbody><tr/g)).toHaveLength(1);
  });

  it("quotes CSV fields by doubling embedded quotes", () => {
    expect(csvQuote('model "fast", v2')).toBe('"model ""fast"", v2"');
  });

  it("uses a stable key for filter option values and the label for display", () => {
    const options = renderUsageFilterOptions([{ ...bucket, key: "model-id", label: "Friendly model" }], "model");
    expect(options).toContain('<option value="model-id">Friendly model</option>');
  });

  it.each([[999, "999"], [10_000, "10K"], [842_310, "842K"], [16_756_717, "16.8M"], [1_193_095_059, "1.19B"]])(
    "formats %s as %s", (value, expected) => expect(formatCompact(value)).toBe(expected),
  );
  it("formats currency, shares, incomplete cost and deltas", () => {
    expect(formatUsd(1865.421706)).toBe("$1,865.42");
    expect(formatShare(47.84, "spend")).toBe("47.8% of spend");
    expect(formatCost(1865.421706, false, 104)).toContain("≥ $1,865.42");
    expect(formatCost(1865.421706, false, 104)).toContain("104 unpriced");
    expect(formatCost(1865.421706, false, 104)).not.toContain("?");
    expect(computeDelta(10, 0, "7d")).toBeUndefined();
    expect(computeDelta(10, 5, "today")).toBeUndefined();
    expect(computeDelta(10, 5, "7d")).toEqual({ direction: "up", percent: 100 });
  });
  it("uses calendar days for a 30d previous window across the New York DST change", () => {
    const priorTimezone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const window = previousWindow("30d", new Date("2026-04-01T12:00:00.000Z"))!;
      expect(window.until).toBe("2026-03-02T12:59:59.999Z");
      expect(window.since).toBe("2026-01-31T12:59:59.999Z");
      const crossing = previousWindow("30d", new Date("2026-04-10T12:00:00.000Z"))!;
      expect(crossing.until).toBe("2026-03-11T11:59:59.999Z");
      expect(crossing.since).toBe("2026-02-09T12:59:59.999Z");
    } finally {
      if (priorTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = priorTimezone;
    }
  });
  it("folds rows past the top six into Other and lists them with their share of spend", () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ ...bucket, key: `model-${index}`, label: `model-${index}`, costUsd: 8 - index }));
    const top = topRows(rows);
    expect(top).toHaveLength(7);
    expect(top.at(-1)?.label).toBe("Other");
    expect(top.reduce((sum, row) => sum + row.costUsd, 0)).toBe(rows.reduce((sum, row) => sum + row.costUsd, 0));
    const lines = renderUsageLines(top, 36, "model");
    expect(lines.match(/<li /g)).toHaveLength(7);
    expect(lines).toContain("model-5");
    expect(lines).toContain("Other");
    expect(lines).toContain("22.2% of spend");
    expect(lines).toContain("$8.00");
    expect(renderUsageLines([{ ...bucket, costUsd: 0, costComplete: false }], 0, "repo")).toContain('<span class="pill">unpriced</span>');
    expect(renderUsageLines([], 0, "repo")).toContain("No usage in this range");
    expect(formatChartTooltip({ ...bucket, totalTokens: 16_756_717 }, "totalTokens")).toEqual({ text: "Codex · 16.8M", title: "16756717" });
  });
  it("renders measured-width charts with stable axis text and a crosshair", () => {
    const rows = [bucket, { ...bucket, key: "2026-09-23", costUsd: 0.3 }];
    const narrow = renderLineChartSvg(rows, "costUsd", 360);
    const wide = renderLineChartSvg(rows, "costUsd", 1200);
    expect(narrow).toContain('width="360" height="248" viewBox="0 0 360 248"');
    expect(wide).toContain('width="1200" height="248" viewBox="0 0 1200 248"');
    expect(USAGE_CSS.match(/\.axis \{ font: (\d+)px/)?.[1]).toBe("12");
    expect(narrow).toContain('class="chart-crosshair" data-crosshair');
    expect(narrow).not.toContain('preserveAspectRatio="none"');
    expect(renderLineChartSvg([])).toContain("No usage in this range");
  });
  it("renders one day as a masked point with a trend caption", () => {
    const svg = renderLineChartSvg([{ ...bucket, key: "2026-04-01", label: "Apr 1", costUsd: 12.5 }]);

    expect(svg).toContain('<circle class="chart-point" cx="440" cy="124" r="4">');
    expect(svg).toContain('title="12.5">$12.50</text>');
    expect(svg).toContain("Single day. Pick a longer range for a trend.");
    expect(svg).not.toContain('class="chart-area"');
  });
  it("reserves enough chart space for the longest y-axis tick", () => {
    const svg = renderLineChartSvg([{ ...bucket, costUsd: 565.47 }, { ...bucket, key: "2026-09-23", costUsd: 500 }], "costUsd", 360);
    const ticks = [...svg.matchAll(/<text class="axis" x="([\d.]+)" y="[\d.]+" text-anchor="end" title="[\d.]+">(.*?)<\/text>/g)];

    expect(ticks).toHaveLength(5);
    for (const [, x, label] of ticks) expect(Number(x)).toBeGreaterThanOrEqual(label.length * 6.7);
  });
  it("keeps the last x-axis label inside the chart width", () => {
    const rows = [
      { ...bucket, key: "2026-09-22", costUsd: 10 },
      { ...bucket, key: "2026-09-23", costUsd: 20 },
    ];
    const width = 360;
    const svg = renderLineChartSvg(rows, "costUsd", width);
    const labels = [...svg.matchAll(/<text class="axis" x="([\d.]+)" y="[\d.]+" text-anchor="(start|middle|end)"[^>]*>(.*?)<\/text>/g)];
    const [, x, anchor, label] = labels.at(-1)!;

    expect(label).toBe("09-23");
    expect(anchor).toBe("end");
    expect(Number(x)).toBeLessThanOrEqual(width);
  });
  it("keeps the selected chart series when a resize renders at a new width", () => {
    const chart = createUsageChartView();
    chart.select("totalTokens");
    const before = chart.render([bucket], 360);
    const after = chart.render([bucket], 1200);
    expect(before).toContain('aria-label="totalTokens over time"');
    expect(after).toContain('aria-label="totalTokens over time"');
    expect(chart.getSeries()).toBe("totalTokens");
  });
  it("builds stable shareable query strings", () => {
    expect(buildUsagePageSearch({ filters: { period: "7d", repo: "a/b", model: "", agent: "codex", since: "", until: "" }, by: "repo" }))
      .toBe("?period=7d&repo=a%2Fb&agent=codex&by=repo");
  });
});

describe("hourly chart", () => {
  // Per test: another one switches TZ, and Windows does not switch back.
  let now: Date;
  beforeEach(() => { now = new Date(2026, 8, 24, 3, 40); });

  it("zero-fills hours from the first day through the current hour and flags it partial", () => {
    const rows = chartRows({
      byDay: [{ ...bucket, key: "2026-09-23" }, { ...bucket, key: "2026-09-24" }],
      byHour: [{ ...bucket, key: "2026-09-23 14", costUsd: 2 }, { ...bucket, key: "2026-09-24 03", costUsd: 1 }],
    }, now);
    expect(rows).toHaveLength(28);
    expect(rows[14]).toMatchObject({ key: "2026-09-23 14", label: "09-23 14:00", costUsd: 2 });
    expect(rows[0]).toMatchObject({ key: "2026-09-23 00", costUsd: 0, sessionCount: 0 });
    expect(rows[27]).toMatchObject({ label: "09-24 03:00 · partial", costUsd: 1 });
  });

  it("keeps daily rows past 7 days or without hourly data", () => {
    const byDay = Array.from({ length: 8 }, (_, day) => ({ ...bucket, key: `2026-09-${String(day + 10).padStart(2, "0")}` }));
    expect(chartRows({ byDay, byHour: [{ ...bucket, key: "2026-09-10 01" }] }, now)).toBe(byDay);
    expect(chartRows({ byDay: [bucket] }, now)).toEqual([bucket]);
  });

  it("draws day dividers and a dashed partial segment", () => {
    const rows = chartRows({ byDay: [{ ...bucket, key: "2026-09-23" }, { ...bucket, key: "2026-09-24" }], byHour: [] }, now);
    const svg = renderLineChartSvg(chartRows({ byDay: [{ ...bucket, key: "2026-09-23" }, { ...bucket, key: "2026-09-24" }], byHour: [{ ...bucket, key: "2026-09-23 01" }] }, now));
    expect(rows).toEqual([{ ...bucket, key: "2026-09-23" }, { ...bucket, key: "2026-09-24" }]);
    expect(svg.match(/class="day-divider"/g)).toHaveLength(2);
    expect(svg).toContain("chart-partial");
    expect(svg).toContain(">6h<");
  });
});

describe("usage page in the console shell", () => {
  it("declares no color of its own and no top bar", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/web/usage-page.ts", import.meta.url), "utf8");
    expect(source.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)).toBeNull();
    expect(source).not.toContain("renderTopBar");
  });

  it("fills the width it is given up to 1600px and centers past that", () => {
    expect(USAGE_CSS).toMatch(/\.usage-main \{ max-width: 1600px; margin: 0 auto;/);
    expect(USAGE_CSS).not.toContain("max-width: 1080px");
    expect(USAGE_CSS).toMatch(/@media \(min-width: 1440px\) \{\n  \.breakdowns \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  });
});
