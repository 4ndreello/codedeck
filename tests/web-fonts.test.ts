import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BRAND_CSS } from "../src/web/brand.js";
import { FONT_FILES, createFontRoutes } from "../src/web/font-routes.js";
import { listenWebServer } from "../src/web/server.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function serve(files: readonly string[]) {
  const dir = mkdtempSync(join(tmpdir(), "codedeck-fonts-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of files) writeFileSync(join(dir, name), `bytes of ${name}`);
  const listening = await listenWebServer({ routes: createFontRoutes(dir), port: 0 });
  cleanups.push(() => listening.close());
  return listening;
}

describe("font routes", () => {
  it("serves exactly the files the brand CSS references", () => {
    const referenced = [...BRAND_CSS.matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]);
    expect(createFontRoutes("/nowhere").map((route) => route.path)).toEqual(referenced);
    expect(createFontRoutes("/nowhere").every((route) => route.kind === "asset")).toBe(true);
  });

  it("answers each font as woff2 with a one-year immutable cache, without a cookie", async () => {
    const listening = await serve(FONT_FILES);
    for (const name of FONT_FILES) {
      const response = await fetch(`${listening.baseUrl}/assets/fonts/${name}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("font/woff2");
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await response.text()).toBe(`bytes of ${name}`);
    }
  });

  it("answers 404 when a font file is missing on disk", async () => {
    const listening = await serve(["inter.woff2"]);
    const response = await fetch(`${listening.baseUrl}/assets/fonts/jetbrains-mono-400.woff2`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("never serves a path that is not in the fixed list", async () => {
    const listening = await serve([...FONT_FILES, "secret.txt"]);
    for (const path of ["/assets/fonts/secret.txt", "/assets/fonts/..%2Fsecret.txt", "/assets/fonts/"]) {
      // Unknown paths fall to the dispatcher: no cookie, no route.
      expect((await fetch(`${listening.baseUrl}${path}`)).status).toBe(404);
    }
  });
});
