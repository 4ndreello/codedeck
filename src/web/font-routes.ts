import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { WebRoute } from "./server.js";

/** The only files the console serves as fonts; BRAND_CSS references these names. */
export const FONT_FILES = ["inter.woff2", "jetbrains-mono-400.woff2", "jetbrains-mono-500.woff2"] as const;

const DEFAULT_FONT_DIR = fileURLToPath(new URL("./fonts/", import.meta.url));

export function createFontRoutes(dir: string = DEFAULT_FONT_DIR): WebRoute[] {
  return FONT_FILES.map((name): WebRoute => ({
    path: `/assets/fonts/${name}`,
    kind: "asset",
    handler: async (_request, response) => {
      let body: Buffer;
      try {
        body = await readFile(join(dir, name));
      } catch {
        response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "not found" }));
        return;
      }
      response.writeHead(200, {
        "content-type": "font/woff2",
        "content-length": body.length,
        "cache-control": "public, max-age=31536000, immutable",
      });
      response.end(body);
    },
  }));
}
