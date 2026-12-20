import { describe, expect, it } from "vitest";
import { BRAND_CSS, LOGO_FAVICON_HREF, renderLogoSvg, renderTopBar } from "../src/web/brand.js";

describe("web brand", () => {
  it("declares every design token with its exact value", () => {
    for (const token of [
      "--bg: #0a0a0a", "--surface-hover: #111111", "--surface-selected: #161616", "--hairline: #1a1a1a",
      "--line: #242424", "--control-line: #2e2e2e", "--text: #ededed", "--text-muted: #a1a1a1",
      "--text-dim: #8f8f8f", "--blue: #0070f3", "--link: #52a8ff", "--amber: #ff990a", "--red: #ff6166",
      "--green: #62c073", "--tint-amber: #2b1d05", "--tint-red: #2d1114", "--tint-green: #10251a",
      "--tint-blue: #0b1e3a", "--tint-grey: #1a1a1a",
    ]) expect(BRAND_CSS).toContain(`${token};`);
  });

  it("puts Inter and JetBrains Mono first in the font stacks", () => {
    expect(BRAND_CSS).toContain('--font-sans: "Inter",');
    expect(BRAND_CSS).toContain('--font-mono: "JetBrains Mono",');
  });

  it("loads fonts only from the console's own font path", () => {
    const urls = [...BRAND_CSS.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1]);
    expect(urls).toEqual([
      '"/assets/fonts/inter.woff2"',
      '"/assets/fonts/jetbrains-mono-400.woff2"',
      '"/assets/fonts/jetbrains-mono-500.woff2"',
    ]);
  });

  it("still defines every variable the existing pages read", async () => {
    const { readFileSync } = await import("node:fs");
    const declared = new Set([...BRAND_CSS.matchAll(/(--[a-z0-9-]+):/g)].map((match) => match[1]));
    for (const file of ["usage-page", "setup-page", "review-page"]) {
      const source = readFileSync(new URL(`../src/web/${file}.ts`, import.meta.url), "utf8");
      const local = new Set([...source.matchAll(/(--[a-z0-9-]+):/g)].map((match) => match[1]));
      for (const used of new Set([...source.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]))) {
        expect(declared.has(used) || local.has(used), `${file} reads ${used}`).toBe(true);
      }
    }
  });

  it("renders the stacked deck mark with a heavier stroke at smaller sizes", () => {
    const large = renderLogoSvg(64);
    expect(large).toContain("m13 25 34-8 6 4-34 8zM13 32l34-8 6 4-34 8zM13 39l34-8 6 4-34 8zM13 46l34-8 6 4-34 8z");
    expect(large).toContain('fill="#000" stroke="#ededed"');
    expect(large).toContain('fill="#0070f3" stroke="#0070f3"');
    expect(Number(renderLogoSvg(16).match(/stroke-width="([\d.]+)/)?.[1])).toBeGreaterThan(Number(large.match(/stroke-width="([\d.]+)/)?.[1]));
    expect(Number(renderLogoSvg(20).match(/stroke-width="([\d.]+)/)?.[1])).toBeGreaterThan(Number(large.match(/stroke-width="([\d.]+)/)?.[1]));
  });

  it("uses the logo data URI as a favicon", () => {
    expect(LOGO_FAVICON_HREF).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(LOGO_FAVICON_HREF)).toContain("#0070f3");
  });

  it("renders every nav link and escapes labels", () => {
    const html = renderTopBar({
      pages: [{ label: "Home", path: "/" }, { label: "Usage <today>", path: "/usage?x=1&y=2" }],
      activePath: "/usage?x=1&y=2",
      title: "Usage & analytics",
    });
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/usage?x=1&amp;y=2" aria-current="page" class="active"');
    expect(html).toContain("Usage &lt;today&gt;");
    expect(html).toContain("Usage &amp; analytics");
  });
});
