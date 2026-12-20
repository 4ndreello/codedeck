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

  it("renders the list column only when a list is given", () => {
    const withList = renderShell({ active: "/", title: "Now", list: "<p>LIST</p>", detail: "<p>DETAIL</p>" });
    expect(withList).toContain('<section class="list-col" aria-label="List"><p>LIST</p></section>');
    expect(withList).toContain('<main class="detail-col"><p>DETAIL</p></main>');
    const without = renderShell({ active: "/usage", title: "Usage", detail: "<p>DETAIL</p>" });
    expect(without).not.toContain('class="list-col"');
    expect(without).toContain('class="shell no-list"');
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
