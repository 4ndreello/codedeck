import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SHELL_CSS, SHELL_SCRIPT, renderShell } from "../src/web/shell.js";
import { FakeElement, jsonResponse, runPageScript, type FakeFetch } from "./helpers/page-script.js";

const SELECTORS = ['[data-count="needsYou"]', '[data-count="runningRuns"]', "[data-daemon]"];

function sidebar(html: string): string {
  return html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
}

class QuotaElement extends FakeElement {
  declare children: QuotaElement[];
  parent?: QuotaElement;
  style = { left: "", top: "" };
  rect = { left: 20, right: 48, top: 720, bottom: 748 };
  offsetWidth = 320;
  offsetHeight = 150;

  getBoundingClientRect() { return this.rect; }
  insertBefore(child: QuotaElement, next: QuotaElement | null) {
    child.remove();
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
    child.parent = this;
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  contains(target: unknown): boolean {
    return target === this || this.children.some((child) => child.contains(target));
  }
  fire(type: string, event: unknown = { target: this }) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function runQuotaScript(fetch: FakeFetch) {
  const quota = new QuotaElement();
  const pop = new QuotaElement();
  pop.hidden = true;
  const side = new QuotaElement();
  side.rect.right = 224;
  const elements = new Map([["[data-quota]", quota], ["#quota-popover", pop], [".sidebar", side]]);
  const doc = Object.assign(new QuotaElement(), {
    querySelector: (selector: string) => elements.get(selector) ?? null,
    createElement: (tag: string) => new QuotaElement(tag),
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    activeElement: null as QuotaElement | null,
  });
  const win = new QuotaElement();
  let refresh!: () => void;
  let nextTimer = 0;
  const timeouts = new Map<number, { fn: () => void; ms: number }>();
  vm.runInNewContext(SHELL_SCRIPT, {
    document: doc, window: win, fetch, Date,
    setInterval: (fn: () => void) => { refresh = fn; },
    setTimeout: (fn: () => void, ms: number) => {
      timeouts.set(++nextTimer, { fn, ms });
      return nextTimer;
    },
    clearTimeout: (id: number) => timeouts.delete(id),
  });
  return {
    quota, pop, side, doc, win, timeouts,
    refresh: () => refresh(),
    settle: async () => { await new Promise((resolve) => setImmediate(resolve)); },
    flushTimeouts() {
      for (const [id, timer] of timeouts) {
        timeouts.delete(id);
        timer.fn();
      }
    },
  };
}

describe("sidebar script", () => {
  it("shows the daemon line without the harness count until detection answers, and asks again", async () => {
    // The fake setTimeout runs at once, so the second answer is the retry.
    const seen: string[] = [];
    let calls = 0;
    const page = runPageScript(SHELL_SCRIPT, { selectors: SELECTORS, fetch: async () => {
      calls += 1;
      if (calls > 1) seen.push(page.elements.get("[data-daemon]")!.textContent);
      return jsonResponse({ needsYou: 2, runningRuns: 1, harnesses: calls === 1 ? null : { detected: 5, total: 6 } });
    } });
    await page.settle();
    expect(seen).toEqual(["Daemon running"]);
    expect(page.elements.get('[data-count="needsYou"]')!.textContent).toBe("2");
    expect(page.elements.get("[data-daemon]")!.textContent).toBe("Daemon running \u00b7 5/6 harnesses");
  });
});

describe("renderShell", () => {
  it("lists Now, Runs, Board, Review, Usage and Setup in that order", () => {
    const links = [...sidebar(renderShell({ active: "/", title: "Now", detail: "" })).matchAll(/<nav[^>]*>(.*)<\/nav>/gs)][0][1];
    expect([...links.matchAll(/<a href="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span>/g)].map((match) => [match[2], match[1]])).toEqual([
      ["Now", "/"], ["Runs", "/runs"], ["Board", "/board"], ["Review", "/review"], ["Usage", "/usage"], ["Setup", "/setup"],
    ]);
  });

  it.each(["/", "/runs", "/board", "/review", "/usage", "/setup"] as const)("marks only %s as the current page", (active) => {
    const html = sidebar(renderShell({ active, title: "x", detail: "" }));
    expect([...html.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map((match) => match[1])).toEqual([active]);
  });

  it("shows the logo and a disabled New run control", () => {
    const html = sidebar(renderShell({ active: "/", title: "Now", detail: "" }));
    expect(html).toContain('aria-label="CodeDeck home"');
    expect(html).toMatch(/aria-disabled="true"[^>]*>.*New run/s);
  });

  it("places an empty quota widget above the daemon line and carries the harness logos", () => {
    const html = sidebar(renderShell({ active: "/", title: "Now", detail: "" }));
    const quota = html.indexOf('<div class="quota" data-quota></div>');
    const daemon = html.indexOf('<p class="daemon" data-daemon></p>');
    expect(quota).toBeGreaterThan(-1);
    expect(daemon).toBeGreaterThan(quota);
    expect(html).toContain('id="hi-claude"');
    expect(html).toContain('id="hi-codex"');
  });

  it("mounts a hidden fixed quota card outside the shell columns", () => {
    const html = renderShell({ active: "/", title: "Now", detail: "" });
    expect(html).toContain('</main></div>\n<div id="quota-popover" class="quota-pop" role="region" aria-labelledby="quota-title" hidden></div>');
    expect(sidebar(html)).not.toContain('id="quota-popover"');
    expect(SHELL_CSS).toMatch(/\.quota-pop \{ position: fixed;/);
  });

  it("renders the list column only when a list is given", () => {
    const withList = renderShell({ active: "/", title: "Now", list: "<p>LIST</p>", detail: "<p>DETAIL</p>" });
    expect(withList).toContain('<section class="list-col" aria-label="List"><p>LIST</p></section>');
    expect(withList).toContain('<main class="detail-col"><p>DETAIL</p></main>');
    const without = renderShell({ active: "/usage", title: "Usage", detail: "<p>DETAIL</p>" });
    expect(without).not.toContain('class="list-col"');
    expect(without).toContain('class="shell no-list"');
  });

  it("does not duplicate the harness sprite when the page already carries one", () => {
    const page = renderShell({
      active: "/",
      title: "Now",
      list: '<svg class="sprite"><symbol id="hi-claude"></symbol></svg>',
      detail: "",
    });
    expect(page.split('id="hi-claude"')).toHaveLength(2);
  });

  it("stacks the columns below 768 px", () => {
    expect(SHELL_CSS).toMatch(/@media \(max-width: 767px\) \{\s*\.shell, \.shell\.no-list \{ grid-template-columns: minmax\(0, 1fr\);/);
    // On a phone the sidebar is one sticky bar with the destinations in a row.
    const phone = SHELL_CSS.slice(SHELL_CSS.indexOf("@media (max-width: 767px)"));
    expect(phone).toContain(".sidebar { position: sticky; top: 0;");
    expect(phone).toContain(".sidebar nav { flex: 1; flex-direction: row;");
    expect(phone).toContain(".sidebar .brand span, .sidebar .new-run, .sidebar .sidebar-foot { display: none; }");
    expect(SHELL_SCRIPT).toContain(`current.scrollIntoView({ block: "nearest", inline: "center" })`);
  });

  it("references no other origin", () => {
    expect(renderShell({ active: "/", title: "Now", list: "", detail: "" })).not.toMatch(/https?:\/\//);
  });

  it("escapes the title", () => {
    expect(renderShell({ active: "/", title: "<b>", detail: "" })).toContain("<title>&lt;b&gt; · CodeDeck</title>");
  });
});

describe("shell script", () => {
  it("fills the counts and the daemon line from /api/shell", async () => {
    const urls: string[] = [];
    const page = runPageScript(SHELL_SCRIPT, {
      selectors: SELECTORS,
      fetch: async (url) => {
        urls.push(url);
        return jsonResponse({ needsYou: 3, runningRuns: 2, harnesses: { detected: 4, total: 6 } });
      },
    });
    await page.settle();
    expect(urls).toEqual(["/api/shell"]);
    expect(page.elements.get('[data-count="needsYou"]')?.textContent).toBe("3");
    expect(page.elements.get('[data-count="runningRuns"]')?.textContent).toBe("2");
    expect(page.elements.get("[data-daemon]")?.textContent).toBe("Daemon running · 4/6 harnesses");
  });

  it("renders quota icons with rings, window rows, cooldowns and the updated footer", async () => {
    const now = Date.now();
    const fiveResets = Math.floor((now + ((4 * 3600 + 12 * 60 + 5) * 1000)) / 1000);
    const weekResets = Math.floor((now + ((3 * 86400 + 13 * 3600 + 5) * 1000)) / 1000);
    const page = runQuotaScript(async () => jsonResponse({
      needsYou: 0,
      runningRuns: 0,
      harnesses: { detected: 2, total: 6 },
      quota: [
        {
          harness: "codex",
          windows: {
            fiveHour: { usedPercent: 67, resetsAt: fiveResets },
            weekly: { usedPercent: 26, resetsAt: weekResets },
          },
          capturedAt: new Date(now - 120_000).toISOString(),
        },
        {
          harness: "claude",
          windows: {
            fiveHour: { usedPercent: 95, resetsAt: fiveResets },
            weekly: { usedPercent: 80, resetsAt: weekResets },
          },
          capturedAt: new Date(now - 5_000).toISOString(),
        },
        {
          harness: "opencode",
          windows: {},
          cooldown: {
            until: new Date(now + ((1 * 3600 + 12 * 60 + 5) * 1000)).toISOString(),
            reason: "USAGE_LIMIT",
          },
        },
        {
          harness: "grok",
          windows: { fiveHour: { usedPercent: 90, resetsAt: Math.floor((now - 60_000) / 1000) } },
          capturedAt: new Date(now - 5_000).toISOString(),
        },
      ],
    }));
    await page.settle();
    const [codex, claude, opencode, grok] = page.quota.children;
    expect(codex.getAttribute("data-harness")).toBe("codex");
    expect(codex.className).toBe("quota-icon tone-green");
    expect(codex.innerHTML).toContain('stroke-dasharray="33 100"');
    expect(codex.innerHTML).toContain('href="#hi-codex"');
    codex.click();
    expect(page.pop.innerHTML).toContain('<strong id="quota-title">Codex</strong>');
    expect(page.pop.innerHTML).toContain(
      '<div class="quota-row"><span class="quota-label">5-hour</span>'
      + '<div class="quota-bar"><i class="tone-green" style="width:33%"></i></div>'
      + '<span class="quota-left tone-green">33% left</span><div class="quota-reset">4h 12m</div></div>',
    );
    expect(page.pop.innerHTML).toContain("Weekly");
    expect(page.pop.innerHTML).toContain("74% left");
    expect(page.pop.innerHTML).toContain("3d 13h");
    expect(page.pop.innerHTML).toContain("updated 2m ago");

    expect(claude.getAttribute("data-harness")).toBe("claude");
    expect(claude.className).toBe("quota-icon tone-red");
    claude.click();
    expect(page.pop.innerHTML).toContain('class="quota-left tone-red">5% left');
    expect(page.pop.innerHTML).toContain('class="quota-left tone-amber">20% left');

    expect(opencode.getAttribute("data-harness")).toBe("opencode");
    expect(opencode.getAttribute("aria-label")).toBe("OpenCode quota, usage limit");
    expect(opencode.className).toBe("quota-icon tone-red");
    opencode.click();
    expect(page.pop.innerHTML).toContain("Usage limit");
    expect(page.pop.innerHTML).toContain("back in 1h 12m");
    expect(page.pop.innerHTML).toContain("USAGE_LIMIT");

    expect(grok.getAttribute("data-harness")).toBe("grok");
    grok.click();
    expect(page.pop.innerHTML).toContain("100% left");
  });

  it("renders no quota markup when the list is empty", async () => {
    const page = runQuotaScript(async () => jsonResponse({ needsYou: 0, runningRuns: 0, harnesses: { detected: 2, total: 6 }, quota: [] }));
    await page.settle();
    expect(page.quota.children).toEqual([]);
    expect(page.pop.hidden).toBe(true);
  });

  it("keeps a clicked popover open across the 10 s refresh and ignores popover clicks", async () => {
    const now = Date.now();
    const quota = [{
      harness: "codex",
      windows: { fiveHour: { usedPercent: 67, resetsAt: Math.floor((now + 3_600_000) / 1000) } },
      capturedAt: new Date(now).toISOString(),
    }];
    const page = runQuotaScript(async () => jsonResponse({ needsYou: 0, runningRuns: 0, harnesses: { detected: 1, total: 6 }, quota }));
    await page.settle();
    const trigger = page.quota.children[0];
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(page.pop.hidden).toBe(false);
    page.doc.fire("click", { target: page.pop });
    expect(page.pop.hidden).toBe(false);
    quota[0].windows.fiveHour.usedPercent = 80;
    page.refresh();
    await page.settle();
    expect(page.quota.children[0]).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.className).toBe("quota-icon tone-amber");
    expect(page.pop.hidden).toBe(false);
    expect(page.pop.innerHTML).toContain("20% left");
    quota.length = 0;
    page.refresh();
    await page.settle();
    expect(page.quota.children).toEqual([]);
    expect(page.pop.hidden).toBe(true);
  });

  it("opens on delayed hover and focus, supports dismissal, and positions outside the sidebar", async () => {
    const quota = [{ harness: "codex", windows: { fiveHour: { usedPercent: 67, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } }];
    const page = runQuotaScript(async () => jsonResponse({ harnesses: { detected: 1, total: 6 }, quota }));
    await page.settle();
    const trigger = page.quota.children[0];
    trigger.fire("pointerenter");
    expect(page.pop.hidden).toBe(true);
    expect([...page.timeouts.values()].map((timer) => timer.ms)).toEqual([140]);
    trigger.fire("pointerleave");
    page.flushTimeouts();
    expect(page.pop.hidden).toBe(true);
    trigger.fire("pointerenter");
    page.flushTimeouts();
    expect(page.pop.hidden).toBe(false);
    expect(page.pop.style).toEqual({ left: "234px", top: "598px" });
    trigger.fire("pointerleave");
    page.pop.fire("pointerenter");
    page.flushTimeouts();
    expect(page.pop.hidden).toBe(false);
    page.pop.fire("pointerleave");
    page.flushTimeouts();
    expect(page.pop.hidden).toBe(true);
    page.doc.activeElement = trigger;
    trigger.fire("focus");
    expect(page.pop.hidden).toBe(false);
    expect(trigger.getAttribute("aria-controls")).toBe("quota-popover");
    trigger.rect = { left: 20, right: 48, top: 672, bottom: 700 };
    page.doc.fire("scroll");
    expect(page.pop.style.top).toBe("550px");
    page.doc.documentElement.clientWidth = 350;
    page.doc.documentElement.clientHeight = 640;
    page.side.rect.right = 350;
    trigger.rect = { left: 50, right: 78, top: 672, bottom: 700 };
    page.win.fire("resize");
    expect(page.pop.style).toEqual({ left: "22px", top: "482px" });
    page.doc.fire("keydown", { key: "Escape" });
    expect(page.pop.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.click();
    expect(page.pop.hidden).toBe(false);
    page.doc.fire("click", { target: page.side });
    expect(page.pop.hidden).toBe(true);
  });

  it("refreshes every 10 s", async () => {
    let calls = 0;
    const page = runPageScript(SHELL_SCRIPT, {
      selectors: SELECTORS,
      fetch: async () => { calls++; return jsonResponse({ needsYou: calls, runningRuns: 0, harnesses: { detected: 1, total: 6 } }); },
    });
    await page.settle();
    expect(page.timers.map((timer) => timer.ms)).toEqual([10000]);
    page.timers[0].fn();
    await page.settle();
    expect(page.elements.get('[data-count="needsYou"]')?.textContent).toBe("2");
  });

  it.each([
    ["a rejected fetch", async () => { throw new Error("down"); }],
    ["an error status", async () => jsonResponse({ error: "x" }, 500)],
  ])("shows that the daemon is not reachable on %s", async (_name, fetch) => {
    const page = runPageScript(SHELL_SCRIPT, { selectors: SELECTORS, fetch });
    await page.settle();
    expect(page.elements.get("[data-daemon]")?.textContent).toBe("Daemon not reachable");
  });
});
