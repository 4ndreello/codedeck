import { describe, expect, it } from "vitest";
import { SHELL_CSS, SHELL_SCRIPT, renderShell } from "../src/web/shell.js";
import { jsonResponse, runPageScript } from "./helpers/page-script.js";

const SELECTORS = ['[data-count="needsYou"]', '[data-count="runningRuns"]', "[data-daemon]"];

function sidebar(html: string): string {
  return html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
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
    const page = runPageScript(SHELL_SCRIPT, {
      selectors: [...SELECTORS, "[data-quota]"],
      fetch: async () => jsonResponse({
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
            windows: { fiveHour: { usedPercent: 95, resetsAt: fiveResets } },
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
      }),
    });
    await page.settle();
    const html = page.elements.get("[data-quota]")!.innerHTML;

    expect(html).toContain('data-harness="codex"');
    expect(html).toContain('class="quota-icon tone-green"');
    expect(html).toContain('stroke-dasharray="33 100"');
    expect(html).toContain("5-hour");
    expect(html).toContain("Weekly");
    expect(html).toContain("33% left");
    expect(html).toContain("74% left");
    expect(html).toContain("4h 12m");
    expect(html).toContain("3d 13h");
    expect(html).toContain("updated 2m ago");
    expect(html).toContain('href="#hi-codex"');

    expect(html).toContain('data-harness="claude"');
    expect(html).toContain('class="quota-icon tone-red"');
    expect(html).toContain("5% left");

    expect(html).toContain('data-harness="opencode"');
    expect(html).toContain("Usage limit");
    expect(html).toContain("back in 1h 12m");
    expect(html).toContain("USAGE_LIMIT");
    expect(html).toContain('aria-label="OpenCode quota, usage limit"');
    expect(html).not.toContain("OpenCode quota, 100% left");

    expect(html).toContain('data-harness="grok"');
    expect(html).toContain("100% left");
  });

  it("renders no quota markup when the list is empty", async () => {
    const page = runPageScript(SHELL_SCRIPT, {
      selectors: [...SELECTORS, "[data-quota]"],
      fetch: async () => jsonResponse({ needsYou: 0, runningRuns: 0, harnesses: { detected: 2, total: 6 }, quota: [] }),
    });
    await page.settle();
    expect(page.elements.get("[data-quota]")!.innerHTML).toBe("");
  });

  it("keeps a clicked popover open across the 10 s refresh and ignores popover clicks", async () => {
    const now = Date.now();
    const quota = [{
      harness: "codex",
      windows: { fiveHour: { usedPercent: 67, resetsAt: Math.floor((now + 3_600_000) / 1000) } },
      capturedAt: new Date(now).toISOString(),
    }];
    const page = runPageScript(SHELL_SCRIPT, {
      selectors: [...SELECTORS, "[data-quota]"],
      fetch: async () => jsonResponse({ needsYou: 0, runningRuns: 0, harnesses: { detected: 1, total: 6 }, quota }),
    });
    await page.settle();
    const quotaEl = page.elements.get("[data-quota]")!;
    expect(quotaEl.innerHTML).toContain('data-open="false"');
    const item = {
      open: "false",
      getAttribute(name: string) {
        if (name === "data-quota-item") return "";
        if (name === "data-harness") return "codex";
        if (name === "data-open") return this.open;
        return null;
      },
      setAttribute(name: string, value: string) {
        if (name === "data-open") this.open = value;
      },
    };
    const trigger = {
      className: "quota-icon",
      getAttribute: () => null,
      parentNode: item,
    };
    const click = quotaEl.listeners.get("click")![0]!;
    // A click inside the popover is not a trigger.
    click({ target: { className: "quota-pop", getAttribute: () => null, parentNode: item } });
    expect(item.open).toBe("false");
    click({ target: trigger });
    expect(item.open).toBe("true");
    page.timers[0]!.fn();
    await page.settle();
    expect(quotaEl.innerHTML).toContain('data-harness="codex" data-open="true"');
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
