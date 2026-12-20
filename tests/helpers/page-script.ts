import vm from "node:vm";

/** A DOM just big enough for the console's page scripts: elements found by selector, text and attributes. */
export class FakeElement {
  textContent = "";
  innerHTML = "";
  value = "";
  disabled = false;
  hidden = false;
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  className = "";
  constructor(readonly tagName = "div") {}
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  appendChild(child: FakeElement) { this.children.push(child); return child; }
  append(...nodes: FakeElement[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeElement[]) { this.children = nodes; this.textContent = ""; }
  click() { for (const listener of this.listeners.get("click") ?? []) listener({ preventDefault() {}, target: this }); }
  /** Own text plus every descendant's, in order. */
  get text(): string { return this.textContent + this.children.map((child) => child.text).join(" "); }
  find(predicate: (element: FakeElement) => boolean): FakeElement | undefined {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find(predicate);
      if (nested) return nested;
    }
    return undefined;
  }
  findAll(predicate: (element: FakeElement) => boolean): FakeElement[] {
    return this.children.flatMap((child) => [...(predicate(child) ? [child] : []), ...child.findAll(predicate)]);
  }
}

export interface FakeResponse { ok: boolean; status: number; json(): Promise<unknown> }
export type FakeFetch = (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => Promise<FakeResponse>;

export function jsonResponse(body: unknown, status = 200): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

export interface PageRun {
  elements: Map<string, FakeElement>;
  /** Pending timers: setInterval ones, and with deferTimeouts the setTimeout ones until they fire or are cleared. */
  timers: { fn: () => void; ms: number }[];
  context: Record<string, unknown>;
  /** Let every pending promise callback run. */
  settle(): Promise<void>;
  /** Sets document.hidden and dispatches visibilitychange. */
  setHidden(hidden: boolean): void;
}

export function runPageScript(script: string, options: {
  fetch: FakeFetch;
  selectors?: readonly string[];
  search?: string;
  confirm?: (message: string) => boolean;
  /** Keep setTimeout callbacks in `timers` until fired, instead of running them at once. */
  deferTimeouts?: boolean;
  /** Backs window.localStorage; left out, the page has no storage at all. */
  storage?: Map<string, string>;
}): PageRun {
  const elements = new Map<string, FakeElement>();
  for (const selector of options.selectors ?? []) elements.set(selector, new FakeElement());
  const timers: { fn: () => void; ms: number }[] = [];
  const location = { search: options.search ?? "", pathname: "/" };
  const visibility: (() => void)[] = [];
  const document = {
    hidden: false,
    addEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") visibility.push(listener); },
    querySelector: (selector: string) => elements.get(selector) ?? null,
    getElementById: (id: string) => elements.get(`#${id}`) ?? null,
    createElement: (tag: string) => new FakeElement(tag),
  };
  const context: Record<string, unknown> = {
    document,
    fetch: options.fetch,
    setInterval: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; },
    setTimeout: (fn: () => void, ms: number) => {
      if (!options.deferTimeouts) { fn(); return 0; }
      const timer = { fn: () => { timers.splice(timers.indexOf(timer), 1); fn(); }, ms };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer: unknown) => {
      const index = timers.indexOf(timer as { fn: () => void; ms: number });
      if (index >= 0) timers.splice(index, 1);
    },
    confirm: options.confirm ?? (() => true),
    location,
    history: {
      replaced: [] as string[],
      replaceState(_state: unknown, _title: string, url: string) {
        this.replaced.push(url);
        location.search = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      },
    },
    URLSearchParams,
    console,
    Date,
  };
  if (options.storage) {
    const storage = options.storage;
    context.localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, String(value)); },
      removeItem: (key: string) => { storage.delete(key); },
    };
  }
  context.window = context;
  // Run the project-rendered page script in an isolated VM context inside a unit test.
  vm.runInNewContext(script, context); // NOSONAR
  return {
    elements,
    timers,
    context,
    settle: async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); },
    setHidden: (hidden: boolean) => {
      document.hidden = hidden;
      for (const listener of visibility) listener();
    },
  };
}
