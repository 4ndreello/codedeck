import type { UsageMetricBucket, UsageQueryResult } from "../daemon/protocol.js";
import type { WebPageLink } from "./brand.js";
import { createFoldStore, poll, type FoldStore } from "./console-client.js";
import { icon } from "./icons.js";
import { renderHarnessSprite } from "./setup-icons.js";
import { renderShell } from "./shell.js";

export type UsageBreakdown = "day" | "repo" | "model" | "agent" | "run" | "origin";
export interface UsagePageFilters { period: string; repo: string; model: string; agent: string; since: string; until: string; }
export interface UsagePageData extends Omit<UsageQueryResult, "byOrigin"> { byOrigin: UsageMetricBucket[]; }
export interface UsagePageState {
  filters: UsagePageFilters;
  result: UsagePageData | null;
  previous: UsagePageData | null;
  error?: string;
  loading: boolean;
  selectedBreakdown: UsageBreakdown;
  breakdowns: UsageBreakdown[];
  intervalSeconds: number;
}
export interface UsagePageFetchResponse { ok: boolean; status?: number; json(): Promise<unknown>; }
export interface UsagePageControllerOptions {
  initialFilters?: Partial<UsagePageFilters>;
  initialBy?: UsageBreakdown;
  interval?: unknown;
  fetch: (url: string) => Promise<UsagePageFetchResponse>;
  /** Calls `run` every `milliseconds` once the previous run settled; see poll in console-client. */
  poll: (run: () => Promise<unknown>, milliseconds: number) => { stop(): void };
  replaceUrl?: (search: string) => void;
  render: (state: UsagePageState) => void;
}
export interface UsagePageController {
  getState(): UsagePageState;
  refresh(userInitiated?: boolean): Promise<UsagePageState>;
  setFilter(name: keyof UsagePageFilters, value: string): Promise<UsagePageState>;
  setFilters(values: Partial<UsagePageFilters>): Promise<UsagePageState>;
  setBreakdown(name: UsageBreakdown): void;
  stop(): void;
  start(): Promise<void>;
}
export interface UsagePageOptions { by?: UsageBreakdown; interval?: unknown; filters?: Partial<UsagePageFilters>; pages?: WebPageLink[]; }
export interface UsagePageEnvironment {
  fetch: (url: string) => Promise<UsagePageFetchResponse>;
  poll: UsagePageControllerOptions["poll"];
  document: UsagePageDocument;
  location?: { search: string; href?: string };
  replaceUrl?: (search: string) => void;
  copyToClipboard?: (text: string) => void;
  window?: { addEventListener(type: string, listener: () => void): void };
  /** Where folded sections are remembered; left out, nothing folds across visits. */
  folds?: FoldStore;
  setTimeout?: (callback: () => void, milliseconds: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}
interface UsagePageElement {
  hidden: boolean; textContent: string | null; innerHTML: string; className: string; value: string;
  dataset: Record<string, string | undefined>;
  querySelector<T extends UsagePageElement = UsagePageElement>(selector: string): T | null;
  querySelectorAll<T extends UsagePageElement = UsagePageElement>(selector: string): T[];
  setAttribute(name: string, value: string): void;
  replaceChildren(...nodes: UsagePageElement[]): void;
  append(...nodes: UsagePageElement[]): void;
  addEventListener(type: string, listener: (event: UsagePageEvent) => void): void;
  closest<T extends UsagePageElement = UsagePageElement>(selector: string): T | null;
  focus(): void;
  click(): void;
  clientWidth: number;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  style: { left: string; top: string };
  selectionStart?: number | null;
  selectionEnd?: number | null;
  setSelectionRange?(start: number, end: number): void;
}
interface UsagePageDocument {
  getElementById(id: string): UsagePageElement | null;
  createElement(tagName: string): UsagePageElement;
  addEventListener(type: string, listener: (event: UsagePageEvent) => void): void;
  activeElement?: { tagName?: string } | null;
}
interface UsagePageEvent { target?: UsagePageElement | null; key?: string; clientX?: number; clientY?: number; preventDefault?(): void; }

/** Seconds between refreshes when no interval was asked for: each one runs two aggregations. */
export const USAGE_DEFAULT_INTERVAL_SECONDS = 30;
/** An interval that is not a number falls back to the page default, not `usage --watch`'s 2 s. Ships in the page script. */
export function normalizeUsageInterval(value: unknown): number { return Math.max(1, Number(value) || USAGE_DEFAULT_INTERVAL_SECONDS); }

export function buildUsageApiUrl(filters: UsagePageFilters): string {
  const params: string[] = [];
  for (const name of ["period", "repo", "model", "agent", "since", "until"] as const) {
    if (filters[name]) params.push(`${encodeURIComponent(name)}=${encodeURIComponent(filters[name])}`);
  }
  const query = params.join("&");
  return query ? `/api/usage?${query}` : "/api/usage";
}

export interface UsageUrlState { filters: UsagePageFilters; by: UsageBreakdown; }
export function buildUsagePageSearch(state: UsageUrlState): string {
  const params: string[] = [];
  for (const name of ["period", "repo", "model", "agent", "since", "until"] as const) {
    if (state.filters[name]) params.push(`${encodeURIComponent(name)}=${encodeURIComponent(state.filters[name])}`);
  }
  if (state.by !== "day") params.push(`by=${encodeURIComponent(state.by)}`);
  const query = params.join("&");
  return query ? `?${query}` : "";
}

export function formatCompact(value: number): string {
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (absolute >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (absolute >= 10_000) return `${(value / 1_000).toFixed(0)}K`;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}
export function formatUsd(value: number): string {
  return `$${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
}
export function formatAxisTick(value: number, currency = false): string {
  return currency
    ? `$${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)}`
    : formatCompact(value);
}
export function formatShare(value: number, base: "spend" | "sessions"): string {
  return `${value.toFixed(1)}% of ${base}`;
}
export function formatCost(value: number, complete: boolean, sessionsWithoutCost: number): string {
  return `${complete ? "" : "≥ "}${formatUsd(value)}${complete ? "" : ` <span class="pill" title="${sessionsWithoutCost}">${formatCompact(sessionsWithoutCost)} unpriced</span>`}`;
}
export function previousWindow(period: string, now: Date): { since: string; until: string } | undefined {
  const days = Number(period.replace(/d$/, ""));
  if (![3, 7, 30].includes(days) || !/^[0-9]+d$/.test(period)) return undefined;
  const currentStart = new Date(now);
  currentStart.setDate(currentStart.getDate() - days);
  const until = new Date(currentStart.getTime() - 1);
  const since = new Date(until);
  since.setDate(since.getDate() - days);
  return { since: since.toISOString(), until: until.toISOString() };
}
export function computeDelta(current: number, previous: number, period: string): { direction: "up" | "down"; percent: number } | undefined {
  if (!["3d", "7d", "30d"].includes(period) || previous === 0) return undefined;
  const difference = ((current - previous) / Math.abs(previous)) * 100;
  return { direction: difference >= 0 ? "up" : "down", percent: Math.abs(difference) };
}
/** The largest `limit` rows by spend, the rest folded into one "Other" row. */
export function topRows(rows: UsageMetricBucket[], limit = 6): UsageMetricBucket[] {
  const sorted = [...rows].sort((a, b) => b.costUsd - a.costUsd);
  const top = sorted.slice(0, limit);
  const remaining = sorted.slice(limit);
  if (!remaining.length) return top;
  const other: UsageMetricBucket = remaining.reduce((sum, row) => ({
    key: "other", label: "Other", sessionCount: sum.sessionCount + row.sessionCount,
    inputTokens: sum.inputTokens + row.inputTokens, outputTokens: sum.outputTokens + row.outputTokens,
    cachedTokens: sum.cachedTokens + row.cachedTokens, totalTokens: sum.totalTokens + row.totalTokens,
    costUsd: sum.costUsd + row.costUsd, costComplete: sum.costComplete && row.costComplete, trend: [],
  }), { key: "other", label: "Other", sessionCount: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0, costComplete: true, trend: [] });
  return [...top, other];
}

/** The chevron of a folding heading, the same mark Now and Runs use. */
export const USAGE_CHEVRON = icon("chevron", 14);

/**
 * A section heading that folds the section under it, in the markup the
 * console's other pages build. The section is left out while it is folded.
 */
export function renderUsageFoldHead(key: string, label: string, folded: boolean): string {
  return `<h3 class="fold-head"><button class="fold" type="button" aria-expanded="${folded ? "false" : "true"}" data-fold="${escapeHtml(key)}"><span class="fold-label">${escapeHtml(label)}</span><span class="icon">${USAGE_CHEVRON}</span></button></h3>`;
}

/** Icon markup per breakdown, written into the page script as a literal so the render functions stay self-contained. */
export const USAGE_ICONS: Record<"model" | "repo" | "run" | "origin" | "day", string> = {
  model: icon("cpu"), repo: icon("folder"), run: icon("layers"), origin: icon("user"), day: icon("clock"),
};

/** One `.lines` list (the console's list style) with a share bar per row; harness rows use the harness logos. */
export function renderUsageLines(rows: UsageMetricBucket[], total: number, kind: "model" | "repo" | "agent" | "run" | "origin" | "day", sessionTotal = 0): string {
  if (!rows.length) return '<p class="empty">No usage in this range</p>';
  return `<ul class="lines usage-lines">${rows.map((row) => {
    const label = row.label ?? row.key;
    const share = total ? row.costUsd / total * 100 : 0;
    const mark = kind === "agent"
      ? `<svg width="16" height="16" aria-hidden="true"><use href="#hi-${escapeHtml(row.key)}"/></svg>`
      : USAGE_ICONS[kind];
    const unpriced = !row.costComplete && row.costUsd === 0;
    const cost = unpriced ? '<span class="pill">unpriced</span>' : `${row.costComplete ? "" : "≥ "}${formatUsd(row.costUsd)}`;
    return `<li title="${escapeHtml(label)}"><span class="icon">${mark}</span><span class="name">${escapeHtml(label)}</span><span class="share-bar" title="${formatShare(share, "spend")}"><i style="width:${share}%"></i></span><span class="dim share-pct" title="${share}">${formatShare(share, "spend")}</span><span class="dim sessions" title="${row.sessionCount} sessions${sessionTotal ? `, ${(row.sessionCount / sessionTotal * 100).toFixed(1)}% of sessions` : ""}">${formatCompact(row.sessionCount)} sessions</span><span class="dim tokens" title="${row.totalTokens}">${formatCompact(row.totalTokens)} tokens</span><span class="num" title="${row.costUsd}">${cost}</span></li>`;
  }).join("")}</ul>`;
}
export function renderLineChartSvg(rows: UsageMetricBucket[], metric: "costUsd" | "totalTokens" | "sessionCount" = "costUsd", width = 880): string {
  if (!rows.length) return '<p class="empty">No usage in this range</p>';
  if (rows.length === 1) {
    const row = rows[0];
    const raw = row[metric] ?? 0;
    const masked = metric === "costUsd" ? formatUsd(raw) : formatCompact(raw);
    const center = width / 2;
    return `<div class="single-day-chart"><svg class="line-chart" width="${width}" height="248" viewBox="0 0 ${width} 248" role="img" aria-label="${metric} over time"><circle class="chart-point" cx="${center}" cy="124" r="4"><title>${escapeHtml(row.label ?? row.key)}: ${masked}</title></circle><text class="axis" x="${center}" y="110" text-anchor="middle" title="${raw}">${masked}</text></svg><p class="single-day-caption">Single day. Pick a longer range for a trend.</p></div>`;
  }
  const height = 248, right = 14, top = 12, bottom = 30;
  const values = rows.map((row) => row[metric] ?? 0), max = Math.max(...values, 1);
  const longestTick = Math.max(...[0, .25, .5, .75, 1].map((part) => formatAxisTick(max * part, metric === "costUsd").length));
  const left = Math.max(width < 500 ? 52 : 66, Math.ceil(longestTick * 6.7 + 8));
  const x = (index: number) => left + index * (width - left - right) / Math.max(values.length - 1, 1);
  const y = (value: number) => top + (height - top - bottom) * (1 - value / max);
  const hourly = rows[0].key.length > 10;
  const partial = rows[rows.length - 1].label?.endsWith("partial") ? 1 : 0;
  const path = values.slice(0, values.length - partial).map((value, index) => `${index ? "L" : "M"}${x(index)} ${y(value)}`).join(" ");
  const partialPath = partial ? `<path class="chart-line chart-partial" d="M${x(values.length - 2)} ${y(values[values.length - 2])} L${x(values.length - 1)} ${y(values[values.length - 1])}"/>` : "";
  const area = `${values.map((value, index) => `${index ? "L" : "M"}${x(index)} ${y(value)}`).join(" ")} L ${x(values.length - 1)} ${height - bottom} L ${left} ${height - bottom} Z`;
  const grid = [0, .25, .5, .75, 1].map((part) => {
    const yy = y(max * part);
    return `<line class="gridline" x1="${left}" y1="${yy}" x2="${width - right}" y2="${yy}"/><text class="axis" x="${left - 8}" y="${yy + 3}" text-anchor="end" title="${max * part}">${formatAxisTick(max * part, metric === "costUsd")}</text>`;
  }).join("");
  const points = rows.map((row, index) => `<circle class="chart-point" data-index="${index}" cx="${x(index)}" cy="${y(values[index])}" r="${hourly ? 0 : 4}" data-r="${hourly ? 0 : 4}" tabindex="0"><title>${escapeHtml(row.label ?? row.key)}: ${values[index]}</title></circle>`).join("");
  const labels = hourly ? rows.map((row, index) => {
    const hour = Number(row.key.slice(11));
    if (hour === 0) return `<line class="day-divider" x1="${x(index)}" y1="${top}" x2="${x(index)}" y2="${height - bottom}"/><text class="axis" x="${x(index) + 4}" y="${height - 7}">${escapeHtml(row.key.slice(5, 10))}</text>`;
    return hour % 6 === 0 && rows.length <= 72 ? `<text class="axis axis-hour" x="${x(index)}" y="${height - 7}" text-anchor="middle">${hour}h</text>` : "";
  }).join("") : rows.filter((_, index) => index % Math.max(1, Math.ceil(rows.length / 7)) === 0 || index === rows.length - 1).map((row) => {
    const index = rows.indexOf(row);
    const anchor = index === 0 && index !== rows.length - 1 ? "start" : index === rows.length - 1 && index !== 0 ? "end" : "middle";
    return `<text class="axis" x="${x(index)}" y="${height - 7}" text-anchor="${anchor}" title="${escapeHtml(row.label ?? row.key)}">${escapeHtml(row.key.slice(5))}</text>`;
  }).join("");
  return `<svg class="line-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${metric} over time"><defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--link)" stop-opacity=".16"/><stop offset="1" style="stop-color:var(--link)" stop-opacity="0"/></linearGradient></defs>${grid}${labels}<path class="chart-area" d="${area}"/><path class="chart-line" d="${path}"/>${partialPath}<line class="chart-crosshair" data-crosshair x1="0" y1="${top}" x2="0" y2="${height - bottom}" visibility="hidden"/>${points}</svg>`;
}

/** Hourly rows (gaps zero-filled, current hour flagged partial) for ranges up to 7 days, daily rows otherwise. */
export function chartRows(data: Pick<UsageQueryResult, "byDay" | "byHour">, now = new Date()): UsageMetricBucket[] {
  if (!data.byHour?.length || !data.byDay.length || data.byDay.length > 7) return data.byDay;
  const pad = (value: number) => String(value).padStart(2, "0");
  const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const byKey = new Map(data.byHour.map((row) => [row.key, row]));
  const [year, month, day] = data.byDay[0].key.split("-").map(Number);
  const cursor = new Date(year, month - 1, day);
  const lastDay = data.byDay[data.byDay.length - 1].key;
  const currentKey = `${dayKey(now)} ${pad(now.getHours())}`;
  const rows: UsageMetricBucket[] = [];
  while (dayKey(cursor) <= lastDay) {
    const key = `${dayKey(cursor)} ${pad(cursor.getHours())}`;
    const partial = key === currentKey;
    const label = `${key.slice(5, 10)} ${key.slice(11)}:00${partial ? " · partial" : ""}`;
    rows.push({ ...(byKey.get(key) ?? { key, sessionCount: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0, costComplete: true }), key, label });
    if (partial) break;
    cursor.setHours(cursor.getHours() + 1);
  }
  return rows;
}

export function createUsageChartView(initialSeries: "costUsd" | "totalTokens" | "sessionCount" = "costUsd") {
  let series = initialSeries;
  return {
    getSeries: () => series,
    select: (next: "costUsd" | "totalTokens" | "sessionCount") => { series = next; },
    render: (rows: UsageMetricBucket[], width: number) => renderLineChartSvg(rows, series, width),
  };
}

export function formatChartTooltip(row: UsageMetricBucket, series: "costUsd" | "totalTokens" | "sessionCount"): { text: string; title: string } {
  const value = row[series] ?? 0;
  return {
    text: `${row.label ?? row.key} · ${series === "costUsd" ? formatUsd(value) : formatCompact(value)}`,
    title: String(value),
  };
}

export function attachChartInteractions(wrapper: UsagePageElement, rows: UsageMetricBucket[], series: "costUsd" | "totalTokens" | "sessionCount"): void {
  const points = wrapper.querySelectorAll(".chart-point");
  const crosshair = wrapper.querySelector("[data-crosshair]");
  const tooltip = wrapper.querySelector("[data-chart-tooltip]");
  if (!points.length || !crosshair || !tooltip) return;
  const show = (event: UsagePageEvent) => {
    const bounds = wrapper.getBoundingClientRect();
    const x = Math.min(bounds.width, Math.max(0, (event.clientX ?? bounds.left) - bounds.left));
    const nearest = points.reduce((best, point) => {
      const pointX = Number(point.getAttribute("cx") ?? 0);
      return Math.abs(pointX - x) < Math.abs(Number(best.getAttribute("cx") ?? 0) - x) ? point : best;
    }, points[0]);
    const index = Number(nearest.getAttribute("data-index") ?? 0);
    const pointX = Number(nearest.getAttribute("cx") ?? 0);
    const row = rows[index];
    if (!row) return;
    const formatted = formatChartTooltip(row, series);
    points.forEach((point) => point.setAttribute("r", point === nearest ? "4" : point.getAttribute("data-r") ?? "4"));
    crosshair.setAttribute("x1", String(pointX));
    crosshair.setAttribute("x2", String(pointX));
    crosshair.setAttribute("visibility", "visible");
    tooltip.textContent = formatted.text;
    tooltip.setAttribute("title", formatted.title);
    tooltip.hidden = false;
    tooltip.style.left = `${Math.min(bounds.width - 170, Math.max(0, pointX))}px`;
    tooltip.style.top = `${Math.max(0, (event.clientY ?? bounds.top) - bounds.top - 38)}px`;
  };
  wrapper.addEventListener("pointermove", show);
  wrapper.addEventListener("pointerdown", show);
  wrapper.addEventListener("pointerleave", () => { points.forEach((point) => point.setAttribute("r", point.getAttribute("data-r") ?? "4")); crosshair.setAttribute("visibility", "hidden"); tooltip.hidden = true; });
}

export function toUsagePageData(result: UsageQueryResult): UsagePageData {
  return {
    range: { ...result.range }, totals: { ...result.totals }, byDay: [...result.byDay], byHour: [...(result.byHour ?? [])],
    byRepository: [...result.byRepository], byModel: [...result.byModel], byAgent: [...result.byAgent],
    byRun: [...result.byRun], byOrigin: [...(result.byOrigin ?? [])],
  };
}

export function createUsagePageController(options: UsagePageControllerOptions): UsagePageController {
  const breakdowns: UsageBreakdown[] = ["day", "repo", "model", "agent", "run", "origin"];
  const state: UsagePageState = {
    filters: {
      period: options.initialFilters?.period ?? (options.initialFilters?.since ? "" : "today"),
      repo: options.initialFilters?.repo ?? "", model: options.initialFilters?.model ?? "", agent: options.initialFilters?.agent ?? "",
      since: options.initialFilters?.since ?? "", until: options.initialFilters?.until ?? "",
    }, result: null, previous: null, error: undefined, loading: false,
    selectedBreakdown: breakdowns.includes(options.initialBy as UsageBreakdown) ? options.initialBy as UsageBreakdown : "day",
    breakdowns, intervalSeconds: normalizeUsageInterval(options.interval),
  };
  let poller: { stop(): void } | undefined;
  let started = false;
  let hasLoaded = false;
  let requestSequence = 0;
  const snapshot = (): UsagePageState => ({ ...state, filters: { ...state.filters }, breakdowns: [...state.breakdowns] });
  const publish = () => options.render(snapshot());
  const query = async (url: string): Promise<UsagePageData> => {
    const response = await options.fetch(url);
    let payload: unknown;
    try { payload = await response.json(); } catch { payload = undefined; }
    if (!response.ok) {
      const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
        ? payload.error : `Usage query failed with HTTP ${response.status ?? 500}`;
      throw new Error(message);
    }
    return toUsagePageData(payload as UsageQueryResult);
  };
  const updateUrl = () => options.replaceUrl?.(buildUsagePageSearch({ filters: state.filters, by: state.selectedBreakdown }));
  async function refresh(userInitiated = true): Promise<UsagePageState> {
    const sequence = ++requestSequence;
    state.loading = userInitiated;
    publish();
    try {
      const result = await query(buildUsageApiUrl(state.filters));
      if (sequence !== requestSequence) return snapshot();
      state.result = result;
      state.error = undefined;
      hasLoaded = true;
      const previous = previousWindow(state.filters.period, new Date(result.range.until));
      const previousResult = previous ? await query(buildUsageApiUrl({ ...state.filters, period: "", ...previous })) : null;
      if (sequence !== requestSequence) return snapshot();
      state.previous = previousResult;
    } catch (error) {
      if (sequence !== requestSequence) return snapshot();
      state.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (sequence === requestSequence) {
        state.loading = false;
        publish();
      }
    }
    return snapshot();
  }
  async function setFilter(name: keyof UsagePageFilters, value: string): Promise<UsagePageState> {
    return setFilters({ [name]: String(value) });
  }
  async function setFilters(values: Partial<UsagePageFilters>): Promise<UsagePageState> {
    let changed = false;
    for (const name of Object.keys(values) as (keyof UsagePageFilters)[]) {
      if (!(name in state.filters) || state.filters[name] === String(values[name] ?? "")) continue;
      state.filters[name] = String(values[name] ?? "");
      changed = true;
    }
    if (!changed) return snapshot();
    updateUrl();
    return refresh(true);
  }
  function setBreakdown(name: UsageBreakdown): void {
    if (!breakdowns.includes(name)) return;
    state.selectedBreakdown = name;
    updateUrl();
    publish();
  }
  async function start(): Promise<void> {
    if (started) return;
    started = true;
    await refresh(true);
    if (started && !poller) poller = options.poll(() => refresh(false), state.intervalSeconds * 1000);
  }
  function stop(): void {
    if (!started) return;
    started = false;
    poller?.stop();
    poller = undefined;
  }
  return { getState: snapshot, refresh, setFilter, setFilters, setBreakdown, start, stop };
}

export function startUsagePage(options: UsagePageOptions, environment: UsagePageEnvironment): UsagePageController | undefined {
  const root = environment.document.getElementById("usage-root");
  if (!root) return;
  const params = new URLSearchParams(environment.location?.search ?? "");
  const filters = { ...options.filters };
  for (const key of ["period", "repo", "model", "agent", "since", "until"] as const) {
    if (params.has(key)) filters[key] = params.get(key) ?? "";
  }
  const requestedBy = params.get("by") as UsageBreakdown | null;
  const initialBy = requestedBy ?? options.by;
  const tableView = { sortKey: "costUsd", direction: -1, expanded: false, search: "" };
  const chartView = createUsageChartView();
  const folds = environment.folds ?? createFoldStore({});
  let resizeTimer: unknown;
  let rendered = "";
  const controller = createUsagePageController({
    initialFilters: filters, initialBy, interval: options.interval,
    fetch: environment.fetch, poll: environment.poll,
    replaceUrl: environment.replaceUrl,
    render: (state) => {
      // A poll that brings the same figures leaves the dashboard alone, so the
      // hover, the tooltip and the table's scroll survive. The range, which
      // moves with the clock and is not drawn, is left out; the current hour
      // stays in, as it marks the partial point of the chart.
      const stable = (data: UsagePageData | null) => data && { ...data, range: undefined };
      const hour = new Date();
      hour.setMinutes(0, 0, 0);
      const key = JSON.stringify([{ ...state, result: stable(state.result), previous: stable(state.previous) }, hour.getTime()]);
      if (key === rendered) return;
      rendered = key;
      renderUsageDashboard(root, state, environment.document, controller, tableView, chartView, folds);
    },
  });
  environment.window?.addEventListener("resize", () => {
    if (resizeTimer !== undefined) environment.clearTimeout?.(resizeTimer);
    resizeTimer = environment.setTimeout?.(() => {
      renderActiveUsageChart(root, controller.getState(), chartView);
      resizeTimer = undefined;
    }, 150);
  });
  const range = root.querySelector("[data-range]");
  if (range) range.value = controller.getState().filters.period;
  for (const name of ["since", "until"] as const) {
    const input = root.querySelector(`[data-filter="${name}"]`);
    if (input) input.value = controller.getState().filters[name];
  }
  const dateFields = root.querySelectorAll("[data-date-field]");
  for (const field of dateFields) field.hidden = Boolean(controller.getState().filters.period);
  range?.addEventListener("change", (event) => {
    const value = event.target?.value ?? "";
    for (const field of dateFields) field.hidden = Boolean(value);
    void controller.setFilters(value ? { period: value, since: "", until: "" } : { period: value });
  });
  root.addEventListener("change", (event) => {
    const target = event.target ?? null;
    const name = target?.dataset.filter as keyof UsagePageFilters | undefined;
    if (name) void controller.setFilter(name, target?.value ?? "");
  });
  root.querySelector("[data-add-filter]")?.addEventListener("click", () => {
    const menu = root.querySelector("[data-filter-menu]");
    if (menu) menu.hidden = !menu.hidden;
  });
  for (const button of root.querySelectorAll("[data-filter-kind]")) button.addEventListener("click", () => {
    const kind = button.dataset.filterKind as "repo" | "model" | "agent" | undefined;
    const menu = root.querySelector("[data-filter-menu]");
    const result = controller.getState().result;
    if (!kind || !menu || !result) return;
    const groups = { repo: result.byRepository, model: result.byModel, agent: result.byAgent };
    const field = environment.document.createElement("select");
    field.dataset.filterChoice = kind;
    field.innerHTML = renderUsageFilterOptions(groups[kind], kind);
    menu.replaceChildren(field);
    field.addEventListener("change", (event) => {
      const value = event.target?.value ?? "";
      if (value) void controller.setFilter(kind, value);
      menu.hidden = true;
    });
  });
  root.querySelector("[data-live]")?.addEventListener("click", (event) => {
    const target = event.target?.closest("[data-live]");
    if (!target) return;
    target.className = target.className.includes(" on") ? "live" : "live on";
    if (target.className.includes(" on")) void controller.start();
    else controller.stop();
  });
  root.querySelector("[data-dismiss-error]")?.addEventListener("click", () => {
    const banner = root.querySelector("[data-error]");
    if (banner) banner.hidden = true;
  });
  root.querySelector("[data-copy]")?.addEventListener("click", () => {
    environment.copyToClipboard?.(environment.location?.href ?? "");
  });
  root.querySelector("[data-export]")?.addEventListener("click", () => {
    const result = controller.getState().result;
    if (!result) return;
    const rows = selectedRows(result, controller.getState().selectedBreakdown);
    const csv = ["name,sessions,spend,tokens", ...rows.map((row) => [csvQuote(row.label ?? row.key), row.sessionCount, row.costUsd, row.totalTokens].join(","))].join("\n");
    const anchor = environment.document.createElement("a");
    anchor.setAttribute("href", `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`);
    anchor.setAttribute("download", `usage-${controller.getState().filters.period}.csv`);
    anchor.click();
  });
  environment.document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || ["INPUT", "TEXTAREA"].includes(environment.document.activeElement?.tagName ?? "")) return;
    // The search sits in All rows; a folded All rows opens to show it.
    if (folds.isFolded("usage:rows") && controller.getState().result) {
      folds.setFolded("usage:rows", false);
      renderUsageDashboard(root, controller.getState(), environment.document, controller, tableView, chartView, folds);
    }
    const search = root.querySelector("[data-dashboard]")?.querySelector("[data-search]");
    if (!search) return;
    event.preventDefault?.();
    search.focus();
  });
  void controller.start();
  return controller;
}

export function filterAndSortUsageRows(rows: UsageMetricBucket[], search: string, sortKey: string, direction: number): UsageMetricBucket[] {
  const matches = rows.filter((row) => (row.label ?? row.key).toLowerCase().includes(search.toLowerCase()));
  const key = sortKey === "share" ? "costUsd" : sortKey;
  return matches.sort((left, right) => {
    const first = key === "key" ? left.label ?? left.key : left[key as keyof UsageMetricBucket];
    const second = key === "key" ? right.label ?? right.key : right[key as keyof UsageMetricBucket];
    return (typeof first === "number" && typeof second === "number" ? first - second : String(first).localeCompare(String(second))) * direction;
  });
}

export interface UsageSearchFocus { focused: boolean; value?: string; selectionStart?: number | null; selectionEnd?: number | null; }
export function captureUsageSearchFocus(document: UsagePageDocument, input: UsagePageElement | null): UsageSearchFocus {
  if (!input || document.activeElement !== input) return { focused: false };
  return { focused: true, value: input.value, selectionStart: input.selectionStart, selectionEnd: input.selectionEnd };
}
export function restoreUsageSearchFocus(input: UsagePageElement | null, focus: UsageSearchFocus): void {
  if (!input || !focus.focused) return;
  if (focus.value !== undefined) input.value = focus.value;
  input.focus();
  if (focus.selectionStart != null && focus.selectionEnd != null) input.setSelectionRange?.(focus.selectionStart, focus.selectionEnd);
}

export function csvQuote(value: string): string { return `"${value.replaceAll('"', '""')}"`; }
export function renderUsageFilterOptions(rows: UsageMetricBucket[], kind: "repo" | "model" | "agent"): string {
  return `<option value="">Select ${kind}</option>${rows.map((row) => `<option value="${escapeHtml(row.key)}">${escapeHtml(row.label ?? row.key)}</option>`).join("")}`;
}
export function renderUsageTableRows(rows: UsageMetricBucket[], tableSpend: number, expanded: boolean): string {
  return rows.map((row, index) => {
    const label = row.label ?? row.key;
    const share = tableSpend ? row.costUsd / tableSpend * 100 : 0;
    return `<tr${index >= 10 && !expanded ? " hidden" : ""}><td title="${escapeHtml(label)}">${escapeHtml(label)}</td><td title="${row.sessionCount}">${formatCompact(row.sessionCount)}</td><td title="${row.costUsd}">${row.costComplete ? "" : "≥ "}${formatUsd(row.costUsd)}</td><td title="${row.totalTokens}">${formatCompact(row.totalTokens)}</td><td title="${share}"><span class="share"><i style="width:${share}%"></i></span>${formatShare(share, "spend")}</td></tr>`;
  }).join("");
}

function renderUsageDashboard(
  root: UsagePageElement,
  state: UsagePageState,
  document: UsagePageDocument,
  controller: UsagePageController,
  tableView: { sortKey: string; direction: number; expanded: boolean; search: string },
  chartView: ReturnType<typeof createUsageChartView>,
  folds: FoldStore,
): void {
  const loading = root.querySelector("[data-loading]");
  if (loading) { loading.textContent = state.loading ? "Loading usage…" : ""; loading.hidden = !state.loading; }
  const error = root.querySelector("[data-error]");
  if (error) {
    error.hidden = !state.error;
    const message = error.querySelector("span");
    if (message) message.textContent = state.error ?? "";
  }
  const content = root.querySelector("[data-dashboard]");
  if (!content) return;
  const priorSearch = content.querySelector("[data-search]");
  const focus = captureUsageSearchFocus(document, priorSearch);
  for (const button of root.querySelectorAll("[data-breakdown]")) button.setAttribute("aria-pressed", String(button.dataset.breakdown === state.selectedBreakdown));
  if (!state.result) return;
  const data = state.result;
  const rows = chartRows(data);
  const totals = data.totals;
  const chips = root.querySelector("[data-chips]");
  if (chips) {
    const activeFilters = (["repo", "model", "agent"] as const).filter((name) => state.filters[name]);
    chips.innerHTML = activeFilters.map((name) => `<span class="filter-chip">${name === "repo" ? "Repository" : name === "agent" ? "Harness" : "Model"}: ${escapeHtml(state.filters[name])}<button data-remove-filter="${name}" aria-label="Remove ${name} filter">×</button></span>`).join("");
    chips.querySelectorAll("[data-remove-filter]").forEach((button) => button.addEventListener("click", () => {
      void controller.setFilter(button.dataset.removeFilter as "repo" | "model" | "agent", "");
    }));
  }
  const periodLabel = state.filters.period;
  const previous = state.previous?.totals;
  const cacheShare = (part: { cachedTokens: number; inputTokens: number }) => part.cachedTokens / (part.inputTokens + part.cachedTokens || 1) * 100;
  const deltaLine = (current: number, prior: number | undefined) => {
    const delta = prior === undefined ? undefined : computeDelta(current, prior, periodLabel);
    return delta ? `${delta.direction === "up" ? "+" : "−"}${delta.percent.toFixed(1)}% vs previous ${escapeHtml(periodLabel)}` : "";
  };
  const otherSessions = Math.max(0, totals.sessionCount - totals.completedSessionCount - totals.failedSessionCount - totals.activeSessionCount);
  const outcome = ([[totals.completedSessionCount, "completed", ""], [totals.failedSessionCount, "failed", "failed"], [totals.activeSessionCount, "active", ""], [otherSessions, "other", ""]] as const)
    .filter(([count]) => count).map(([count, name, tone]) => `<span${tone ? ` class="${tone}"` : ""}>${formatCompact(count)} ${name}</span>`).join(" · ");
  const cache = cacheShare(totals);
  const figures = [
    ["Spend", formatCost(totals.costUsd, totals.costComplete, totals.sessionsWithoutCost), formatUsd(totals.costUsd), [deltaLine(totals.costUsd, previous?.costUsd)]],
    ["Sessions", escapeHtml(formatCompact(totals.sessionCount)), new Intl.NumberFormat("en-US").format(totals.sessionCount), [deltaLine(totals.sessionCount, previous?.sessionCount), outcome]],
    ["Tokens", escapeHtml(formatCompact(totals.totalTokens)), new Intl.NumberFormat("en-US").format(totals.totalTokens), [deltaLine(totals.totalTokens, previous?.totalTokens), `${formatCompact(totals.inputTokens)} in · ${formatCompact(totals.outputTokens)} out`]],
    ["Cache hit", `${cache.toFixed(1)}%`, `${cache.toFixed(2)}%`, [previous && ["3d", "7d", "30d"].includes(periodLabel) ? `${cache - cacheShare(previous) >= 0 ? "+" : "−"}${Math.abs(cache - cacheShare(previous)).toFixed(1)} pts vs previous ${escapeHtml(periodLabel)}` : "", "of input + cached tokens"]],
  ] as const;
  const figureHtml = figures.map(([label, value, raw, subs]) => `<div class="figure-cell"><span class="label">${label}</span><strong class="value" title="${raw}">${value}</strong>${subs.filter(Boolean).map((sub) => `<span class="sub">${sub}</span>`).join("")}</div>`).join("");
  // Every section folds under its heading, and the choice is kept for the
  // next visit with the folds of Now and Runs.
  const folded = (key: string) => folds.isFolded(`usage:${key}`);
  const sections = ([
    ["model", "By model", () => renderUsageLines(topRows(data.byModel), totals.costUsd, "model", totals.sessionCount)],
    ["repo", "By repository", () => renderUsageLines(topRows(data.byRepository), totals.costUsd, "repo", totals.sessionCount)],
    ["agent", "By harness", () => renderUsageLines([...data.byAgent].sort((a, b) => b.costUsd - a.costUsd), totals.costUsd, "agent", totals.sessionCount)],
    ["origin", "By origin", () => renderUsageLines([...data.byOrigin].sort((a, b) => b.costUsd - a.costUsd), totals.costUsd, "origin", totals.sessionCount)],
  ] as const).map(([key, title, body]) => `<div class="breakdown"><div class="section-head">${renderUsageFoldHead(`usage:${key}`, title, folded(key))}</div>${folded(key) ? "" : body()}</div>`).join("");
  const sourceRows = selectedRows(data, state.selectedBreakdown);
  const tableSpend = sourceRows.reduce((sum, row) => sum + row.costUsd, 0);
  const allRows = filterAndSortUsageRows(sourceRows, tableView.search, tableView.sortKey, tableView.direction);
  const sortHead = (key: string, label: string) => `<th><button data-sort="${key}">${label}${tableView.sortKey === key ? (tableView.direction < 0 ? " ↓" : " ↑") : ""}</button></th>`;
  const table = allRows.length ? `<div class="table-scroll"><table><thead><tr>${sortHead("key", "Name")}${sortHead("sessionCount", "Sessions")}${sortHead("costUsd", "Spend")}${sortHead("totalTokens", "Tokens")}${sortHead("share", "Share of spend")}</tr></thead><tbody>${renderUsageTableRows(allRows, tableSpend, tableView.expanded)}</tbody></table></div>` : '<p class="empty">No usage in this range</p>';
  const seriesSwitch = (["costUsd", "totalTokens", "sessionCount"] as const).map((series) => `<button data-series="${series}" aria-pressed="${chartView.getSeries() === series}">${series === "costUsd" ? "Spend" : series === "totalTokens" ? "Tokens" : "Sessions"}</button>`).join("");
  const tabs = state.breakdowns.map((name) => `<button data-breakdown="${name}" aria-pressed="${name === state.selectedBreakdown}">${name === "repo" ? "Repository" : name === "agent" ? "Harness" : name[0].toUpperCase() + name.slice(1)}</button>`).join("");
  const chartFolded = folded("chart");
  const rowsFolded = folded("rows");
  content.innerHTML = `<section class="figures" aria-label="Totals">${figureHtml}</section>`
    + `<div class="section-head">${renderUsageFoldHead("usage:chart", "Over time", chartFolded)}${chartFolded ? "" : `<div class="segmented series-switch" role="group" aria-label="Chart series">${seriesSwitch}</div>`}</div>`
    + (chartFolded ? "" : `<div class="chart-wrap"><div data-chart-svg>${renderLineChartSvg(rows, chartView.getSeries(), 880)}</div><div class="chart-tooltip" data-chart-tooltip hidden></div></div>`)
    + `<div class="breakdowns">${sections}</div>`
    + `<div class="section-head">${renderUsageFoldHead("usage:rows", "All rows", rowsFolded)}${rowsFolded ? "" : `<input data-search type="search" placeholder="Search rows" aria-label="Search rows" value="${escapeHtml(tableView.search)}">`}</div>`
    + (rowsFolded ? "" : `<nav class="segmented tabs" aria-label="Usage breakdowns">${tabs}</nav>${table}`
      + (allRows.length > 10 ? `<button class="btn show-all" data-show-all>${tableView.expanded ? "Show top 10" : `Show all ${allRows.length}`}</button>` : ""));
  restoreUsageSearchFocus(content.querySelector("[data-search]"), focus);
  renderActiveUsageChart(root, state, chartView);
  content.querySelectorAll("[data-breakdown]").forEach((button) => button.addEventListener("click", () => controller.setBreakdown(button.dataset.breakdown as UsageBreakdown)));
  content.querySelectorAll("[data-series]").forEach((button) => button.addEventListener("click", () => {
    chartView.select(button.dataset.series as "costUsd" | "totalTokens" | "sessionCount");
    renderActiveUsageChart(root, state, chartView);
    content.querySelectorAll("[data-series]").forEach((seriesButton) => seriesButton.setAttribute("aria-pressed", String(seriesButton.dataset.series === chartView.getSeries())));
  }));
  const search = content.querySelector("[data-search]");
  search?.addEventListener("input", () => {
    tableView.search = search.value ?? "";
    renderUsageDashboard(root, state, document, controller, tableView, chartView, folds);
  });
  content.querySelectorAll("[data-sort]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.sort ?? "costUsd";
    tableView.direction = tableView.sortKey === key ? tableView.direction * -1 : -1;
    tableView.sortKey = key;
    renderUsageDashboard(root, state, document, controller, tableView, chartView, folds);
  }));
  content.querySelector("[data-show-all]")?.addEventListener("click", () => {
    tableView.expanded = !tableView.expanded;
    renderUsageDashboard(root, state, document, controller, tableView, chartView, folds);
  });
  content.querySelectorAll("[data-fold]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.fold ?? "";
    folds.setFolded(key, !folds.isFolded(key));
    renderUsageDashboard(root, state, document, controller, tableView, chartView, folds);
    // The repaint replaced the heading; give the keyboard focus back to it.
    content.querySelector(`[data-fold="${key}"]`)?.focus();
  }));
}
function renderActiveUsageChart(root: UsagePageElement, state: UsagePageState, chartView: ReturnType<typeof createUsageChartView>): void {
  const wrapper = root.querySelector(".chart-wrap");
  const target = wrapper?.querySelector("[data-chart-svg]");
  if (!wrapper || !target || !state.result) return;
  const width = wrapper.clientWidth || 880;
  const rows = chartRows(state.result);
  target.innerHTML = chartView.render(rows, width);
  attachChartInteractions(wrapper, rows, chartView.getSeries());
}

function selectedRows(data: UsagePageData, by: UsageBreakdown): UsageMetricBucket[] {
  const groups: Record<UsageBreakdown, UsageMetricBucket[]> = { day: data.byDay, repo: data.byRepository, model: data.byModel, agent: data.byAgent, run: data.byRun, origin: data.byOrigin };
  return [...groups[by]].sort((a, b) => b.costUsd - a.costUsd);
}
function escapeHtml(value: string): string { return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char); }

export function renderUsagePage(options: UsagePageOptions = {}): string {
  const pageOptions = { by: options.by ?? "day", interval: options.interval ?? USAGE_DEFAULT_INTERVAL_SECONDS, filters: options.filters ?? {} };
  const serializedOptions = JSON.stringify(pageOptions).replaceAll("<", "\\u003c");
  const behaviorSource = [normalizeUsageInterval, buildUsageApiUrl, buildUsagePageSearch, formatCompact, formatUsd, formatAxisTick, formatShare, formatCost, previousWindow, computeDelta, topRows, renderUsageLines, renderLineChartSvg, chartRows, createUsageChartView, formatChartTooltip, attachChartInteractions, toUsagePageData, poll, createFoldStore, renderUsageFoldHead, createUsagePageController, startUsagePage, filterAndSortUsageRows, captureUsageSearchFocus, restoreUsageSearchFocus, csvQuote, renderUsageFilterOptions, renderUsageTableRows, renderUsageDashboard, renderActiveUsageChart, selectedRows, escapeHtml]
    .map((behavior) => Function.prototype.toString.call(behavior)).join("\n\n");
  const ranges = [["today", "Today"], ["3d", "Last 3 days"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"], ["", "Custom"]]
    .map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  const detail = `${renderHarnessSprite()}<div id="usage-root" class="usage-main">`
    + `<header class="usage-header"><div><h1>Usage</h1><p>Where the tokens and the money went</p></div>`
    + `<div class="usage-actions"><label class="range-picker"><span class="sr-only">Range</span><select data-range data-filter="period">${ranges}</select><span class="icon" aria-hidden="true">${icon("clock")}</span></label>`
    + `<label class="date-picker" data-date-field>Since<input data-filter="since" type="date"></label><label class="date-picker" data-date-field>Until<input data-filter="until" type="date"></label>`
    + `<button class="btn" data-copy>Copy link</button><button class="btn" data-export>Export CSV</button></div></header>`
    + `<section class="filterbar"><div class="filter-tools"><button class="btn" data-add-filter>${icon("plus")}Add filter</button><div data-filter-menu hidden><button data-filter-kind="repo" data-filter="repo">Repository</button><button data-filter-kind="model" data-filter="model">Model</button><button data-filter-kind="agent" data-filter="agent">Harness</button></div><div data-chips></div><button data-live class="live on" title="Refresh on a timer">Live</button></div></section>`
    + `<div data-loading role="status" hidden></div><div data-error class="error" role="alert" hidden><span></span><button class="btn" data-dismiss-error>Dismiss</button></div><div data-dashboard class="dashboard"></div></div>`;
  const script = `
const USAGE_ICONS=${JSON.stringify(USAGE_ICONS)};
const USAGE_CHEVRON=${JSON.stringify(USAGE_CHEVRON)};
const USAGE_DEFAULT_INTERVAL_SECONDS=${USAGE_DEFAULT_INTERVAL_SECONDS};
${behaviorSource}
const usageScript=document.currentScript;
const usageEnvironment={fetch:(...args)=>globalThis.fetch(...args),poll:(run,ms)=>poll(run,ms,globalThis,true),setTimeout:(...args)=>globalThis.setTimeout(...args),clearTimeout:(...args)=>globalThis.clearTimeout(...args),document:globalThis.document,location:globalThis.location,window:globalThis,replaceUrl:(search)=>globalThis.history.replaceState(null,"",globalThis.location.pathname+search),copyToClipboard:(text)=>globalThis.navigator.clipboard.writeText(text),folds:createFoldStore(globalThis)};
startUsagePage(${serializedOptions},usageEnvironment);
`;
  return renderShell({ active: "/usage", title: "Usage", detail, css: USAGE_CSS, script });
}

/** Usage on top of SHELL_CSS: the shell's type scale, section heads and lines, no cards. Colors only from BRAND_CSS. */
export const USAGE_CSS = `
/* The page takes the width it is given, up to 1600px, centered past that. */
.usage-main { max-width: 1600px; margin: 0 auto; padding: 32px 40px 64px; }
.usage-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px; }
.usage-header h1 { margin: 0; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.03em; }
.usage-header p { margin: 2px 0 0; color: var(--text-dim); font-size: 13px; }
.usage-actions, .filter-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.range-picker { position: relative; display: inline-flex; align-items: center; }
.range-picker .icon { position: absolute; left: 10px; color: var(--text-muted); pointer-events: none; }
.range-picker select, .date-picker input, .usage-main input[type="search"] { height: 32px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--bg); color: var(--text); font-size: 13px; }
.range-picker select { appearance: none; padding: 0 12px 0 32px; font-weight: 500; cursor: pointer; }
.range-picker select:hover, .date-picker input:hover { border-color: var(--text-dim); }
.date-picker { display: inline-flex; align-items: center; gap: 8px; color: var(--text-muted); font-size: 13px; }
.date-picker input { padding: 0 8px; }
.filterbar { margin: 16px 0 0; }
.filter-tools { position: relative; }
[data-filter-menu] { position: absolute; z-index: 4; top: 38px; left: 0; display: flex; flex-direction: column; gap: 2px; min-width: 160px; padding: 4px; border: 1px solid var(--control-line); border-radius: var(--radius-tile); background: var(--surface-raised); }
[data-filter-menu] button { height: 32px; padding: 0 10px; border: 0; border-radius: var(--radius-control); background: none; color: var(--text); font-size: 13px; text-align: left; cursor: pointer; }
[data-filter-menu] button:hover { background: var(--surface-hover); }
[data-filter-menu] select { height: 32px; min-width: 180px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--bg); color: var(--text); font-size: 13px; }
[data-chips] { display: flex; flex-wrap: wrap; gap: 6px; }
.filter-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 6px 0 10px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--surface-hover); color: var(--text); font-size: 13px; }
.filter-chip button { border: 0; background: none; color: var(--text-dim); font-size: 15px; cursor: pointer; }
.filter-chip button:hover { color: var(--text); }
.live { display: inline-flex; align-items: center; gap: 7px; height: 32px; margin-left: auto; padding: 0 10px; border: 0; border-radius: var(--radius-control); background: none; color: var(--text-dim); font-size: 13px; cursor: pointer; }
.live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--text-dim); }
.live.on { color: var(--text-muted); }
.live.on::before { background: var(--green); }
.live:hover { background: var(--surface-hover); color: var(--text); }
.pill { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--radius-control); background: var(--tint-grey); color: var(--text-muted); font-family: var(--font-sans); font-size: 12px; white-space: nowrap; }
[hidden] { display: none !important; }
[data-loading] { margin: 16px 0 0; color: var(--text-muted); font-size: 13px; }
.error { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 16px 0 0; padding: 8px 8px 8px 12px; border-radius: var(--radius-tile); background: var(--tint-red); color: var(--red); font-size: 13px; }
.figures { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 24px 0 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.figure-cell { min-width: 0; padding: 16px 20px 16px 0; }
.figure-cell + .figure-cell { padding-left: 20px; box-shadow: -1px 0 0 var(--hairline); }
.figure-cell .label { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.figure-cell .sub { display: block; }
.figure-cell .sub .failed { color: var(--red); }
.usage-main .empty { padding: 12px 0; }
.figure-cell .label { color: var(--text-dim); font-size: 13px; }
.figure-cell .value { display: block; margin-top: 4px; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.figure-cell .sub { margin-top: 2px; color: var(--text-muted); font-size: 12px; }
.chart-wrap { position: relative; width: 100%; margin: 12px 0 0; overflow: hidden; }
.line-chart { display: block; width: 100%; height: auto; }
.single-day-caption { margin: 0; color: var(--text-dim); font-size: 13px; text-align: center; }
.gridline { stroke: var(--hairline); }
.axis { font: 12px var(--font-mono); fill: var(--text-dim); }
.axis-hour { opacity: 0.7; }
.day-divider { stroke: var(--line); }
.chart-area { fill: url(#chart-fill); }
.chart-line { fill: none; stroke: var(--link); stroke-width: 2; }
.chart-partial { stroke-dasharray: 4 4; }
.chart-point { fill: var(--link); stroke: var(--bg); stroke-width: 2; }
.chart-crosshair { stroke: var(--text-dim); stroke-width: 1; stroke-dasharray: 3 3; pointer-events: none; }
.chart-tooltip { position: absolute; z-index: 2; padding: 6px 10px; border: 1px solid var(--control-line); border-radius: var(--radius-control); background: var(--surface-raised); color: var(--text); font: 12px var(--font-mono); white-space: nowrap; pointer-events: none; }
.usage-lines { margin: 8px 0 0; }
.usage-lines .icon { color: var(--text-dim); }
.usage-lines .name { flex: 1; min-width: 0; overflow: hidden; color: var(--text); text-overflow: ellipsis; white-space: nowrap; }
.share-bar { flex: none; width: 120px; height: 4px; border-radius: 2px; background: var(--hairline); overflow: hidden; }
.share-bar i { display: block; height: 100%; border-radius: 2px; background: var(--link); }
.usage-lines .dim { flex: none; width: 104px; color: var(--text-dim); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.usage-lines .num { flex: none; width: 88px; font-family: var(--font-mono); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.section-head input[type="search"] { width: 200px; padding: 0 10px; }
/* A folding heading keeps its focus ring, which the clipped h3 would cut, and
   its chevron brightens on hover since the label is already full text colour. */
.section-head .fold-head { overflow: visible; }
.section-head .fold:hover .icon { color: var(--text); }
/* Model, repository, harness and origin sit two by two when there is room. */
.breakdowns { display: grid; grid-template-columns: minmax(0, 1fr); }
@media (min-width: 1440px) {
  .breakdowns { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 48px; }
  .breakdowns .usage-lines .share-pct, .breakdowns .usage-lines .tokens { display: none; }
  .breakdowns .share-bar { width: 96px; }
  .breakdowns .usage-lines .sessions { width: 88px; }
}
.tabs { margin: 12px 0 0; }
.table-scroll { width: 100%; margin: 8px 0 0; overflow-x: auto; }
.usage-main table { width: 100%; border-collapse: collapse; font-size: 13px; }
.usage-main th { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; font-weight: 500; white-space: nowrap; }
.usage-main th button { padding: 0; border: 0; background: none; color: var(--text-dim); font: inherit; font-size: 12px; cursor: pointer; }
.usage-main th button:hover { color: var(--text); }
.usage-main td { padding: 0 10px; height: 36px; border-bottom: 1px solid var(--hairline); color: var(--text-muted); white-space: nowrap; }
.usage-main td:first-child { max-width: 320px; overflow: hidden; color: var(--text); text-overflow: ellipsis; }
.usage-main td:nth-child(2), .usage-main td:nth-child(3), .usage-main td:nth-child(4) { font-family: var(--font-mono); font-size: 12px; font-variant-numeric: tabular-nums; }
.usage-main tr:hover td { background: var(--surface-hover); }
.share { display: inline-block; width: 64px; height: 4px; margin-right: 8px; border-radius: 2px; background: var(--hairline); vertical-align: middle; overflow: hidden; }
.share i { display: block; height: 100%; background: var(--link); }
.show-all { margin: 12px 0 0; }
@media (max-width: 1100px) {
  .usage-lines .share-pct, .usage-lines .tokens { display: none; }
}
@media (max-width: 900px) {
  .usage-main { padding: 24px 20px 48px; }
  .figures { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .figure-cell:nth-child(3) { padding-left: 0; box-shadow: none; }
  .figure-cell:nth-child(n+3) { border-top: 1px solid var(--hairline); }
}
@media (max-width: 600px) {
  .usage-actions { width: 100%; }
  .share-bar { display: none; }
  .section-head input[type="search"] { width: 140px; }
}
`;

export const USAGE_PAGE = renderUsagePage();
