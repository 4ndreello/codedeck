import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createUiRoutes } from "../src/cli/commands/ui.js";
import { BRAND_CSS, renderLogoSvg } from "../src/web/brand.js";
import { ROLE_ICONS, icon } from "../src/web/icons.js";
import { renderSetupPage } from "../src/web/setup-page.js";
import { renderUsagePage } from "../src/web/usage-page.js";
import { startWebServer, type WebServerHandle } from "../src/web/server.js";
import { sessionFetch } from "./helpers/web-session.js";

const ipc = vi.hoisted(() => ({ ensureDaemonStarted: vi.fn(), request: vi.fn() }));
vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = ipc.ensureDaemonStarted;
    request = ipc.request;
  },
}));

const PAGES = ["/", "/runs", "/review", "/usage", "/setup"] as const;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g;
/** XML namespace names are identifiers, never fetched. */
const NAMESPACE = /http:\/\/www\.w3\.org\/[\w/.-]+/g;

/** Everything on the page that styles it: style blocks, style attributes and scripts, minus the token block. */
function styling(html: string): string {
  const blocks = [...html.matchAll(/<(style|script)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => match[2]);
  const attributes = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((match) => match[1]);
  return [...blocks, ...attributes].join("\n").replace(BRAND_CSS, "");
}

/**
 * Markup attributes that paint (fill, stroke, stop-color), outside the two
 * pieces of artwork that keep their own colours: the CodeDeck logo and the
 * harness logos of the Setup sprite.
 */
function paintedMarkup(html: string): string {
  const markup = html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<symbol\b[^>]*\bid="hi-[^"]*"[\s\S]*?<\/symbol>/g, "")
    .replaceAll(renderLogoSvg(20), "");
  return [...markup.matchAll(/\s(?:fill|stroke|stop-color|flood-color|color)="([^"]*)"/g)].map((match) => match[1]).join("\n");
}

function colorsOutsideTokens(html: string): string[] {
  return `${styling(html)}\n${paintedMarkup(html)}`.match(COLOR) ?? [];
}

function absoluteUrls(html: string): string[] {
  return html.replace(NAMESPACE, "").match(/(?:https?:)?\/\/[\w.-]+\.[a-z]{2,}[^\s"'`)<]*/gi) ?? [];
}

describe("console pages", () => {
  let handle: WebServerHandle;
  const html = new Map<string, string>();

  beforeAll(async () => {
    handle = await startWebServer({
      routes: createUiRoutes({
        sessions: { listSessions: async () => [], recentEvents: async () => [] },
        now: { sessionDiff: async () => ({ files: [] }) },
        shell: { detectHarnesses: async () => 0 },
        usage: { fetchUsageQuery: vi.fn(), cwd: "/repo" },
      }),
      port: 0, initialPath: "/", open: false, log: vi.fn(), signalTarget: new EventEmitter(), exit: vi.fn(),
    });
    for (const path of PAGES) {
      const response = await sessionFetch(handle)(`${handle.baseUrl}${path}`);
      expect(response.status).toBe(200);
      html.set(path, await response.text());
    }
  });

  afterAll(async () => {
    await handle.close();
  });

  it.each(PAGES)("%s takes every color from the tokens", (path) => {
    expect(html.get(path)).toContain(BRAND_CSS);
    expect(colorsOutsideTokens(html.get(path)!)).toEqual([]);
  });

  it.each(PAGES)("%s names no other origin", (path) => {
    expect(absoluteUrls(html.get(path)!)).toEqual([]);
  });

  it.each(PAGES)("%s loads its fonts from the console", (path) => {
    const fonts = [...html.get(path)!.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1].replace(/["']/g, ""));
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) expect(font).toMatch(/^\/assets\/fonts\/|^#/);
  });

  it.each(PAGES)("%s marks only itself current in the sidebar", (path) => {
    const current = [...html.get(path)!.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map((match) => match[1]);
    expect(current).toEqual([path]);
  });
});

describe("the page guards themselves", () => {
  const page = `<html><head><style>${BRAND_CSS}.x{color:var(--text)}</style></head><body><svg xmlns="http://www.w3.org/2000/svg">${renderLogoSvg(20)}<symbol id="hi-codex"><path fill="#B1A7FF"/></symbol></svg></body></html>`;

  it("accept a page that styles with tokens and draws a logo", () => {
    expect(colorsOutsideTokens(page)).toEqual([]);
    expect(absoluteUrls(page)).toEqual([]);
  });

  it("catch a color literal in a style block, a style attribute and a script", () => {
    expect(colorsOutsideTokens(page.replace(".x{color:var(--text)}", ".x{color:#ff0000}"))).toEqual(["#ff0000"]);
    expect(colorsOutsideTokens(page.replace("<body>", '<body><i style="background:rgba(0,0,0,.5)"></i>'))).toEqual(["rgba("]);
    expect(colorsOutsideTokens(page.replace("</body>", '<script>el.style.color = "#abc";</script></body>'))).toEqual(["#abc"]);
  });

  it("catch a color literal painted straight onto markup that is not a logo", () => {
    expect(colorsOutsideTokens(page.replace("<body>", '<body><svg><circle stroke="#3b82f6"/></svg>'))).toEqual(["#3b82f6"]);
    expect(colorsOutsideTokens(page.replace("<body>", '<body><svg><symbol id="icon-x"><path fill="#fff"/></symbol></svg>'))).toEqual(["#fff"]);
  });

  it("catch a stylesheet, a script and a font from another origin", () => {
    expect(absoluteUrls(page.replace("<body>", '<body><link rel="stylesheet" href="https://fonts.example.com/css">'))).toEqual(["https://fonts.example.com/css"]);
    expect(absoluteUrls(page.replace("<body>", '<body><script src="//cdn.example.com/x.js"></script>'))).toEqual(["//cdn.example.com/x.js"]);
  });
});

describe("pages that predate the shell", () => {
  it("do not reuse the shell's row class for their own layout", async () => {
    const { REVIEW_PAGE } = await import("../src/web/review-page.js");
    expect(REVIEW_PAGE).not.toMatch(/className = "row"/);
    expect(REVIEW_PAGE).toContain(".cbox .cbox-row {");
  });
});

describe("role and harness marks", () => {
  it("gives every role row of Setup the icon of its role", () => {
    const html = renderSetupPage();
    for (const [role, name] of Object.entries(ROLE_ICONS)) {
      const row = html.slice(html.indexOf(`id="role-row-${role}"`));
      expect(row.slice(0, row.indexOf("r-name")), role).toContain(`<span class="r-icon" aria-hidden="true">${icon(name, 16)}</span>`);
    }
  });

  it("puts the harness logo beside each harness of Usage and carries the sprite", () => {
    const html = renderUsagePage();
    expect(html).toContain('<symbol id="hi-claude"');
    expect(html).toContain('<use href="#hi-${escapeHtml(row.key)}"/>');
  });
});
