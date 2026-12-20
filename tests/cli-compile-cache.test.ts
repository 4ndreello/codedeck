import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The entry enables Node's compile cache. Left to Node's default it lands in
// the shared temp directory, where another local user could plant entries the
// CLI would load, so it must live under CodeDeck's own dir. Only the built
// entry runs that code (it is gated on being argv[1]), so this drives dist/,
// which `npm run build` produces before the suite runs in CI.
const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli/index.js");

function runVersion(codedeckDir: string): string {
  const env = { ...process.env, CODEDECK_DIR: codedeckDir };
  delete env.NODE_COMPILE_CACHE;
  delete env.NODE_DISABLE_COMPILE_CACHE;
  return execFileSync(process.execPath, [entry, "--version"], { env, encoding: "utf-8" }).trim();
}

describe("CLI compile cache", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(!fs.existsSync(entry))("keeps the cache under the CodeDeck dir", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-compile-cache-"));
    dirs.push(root);
    const deck = path.join(root, "deck");

    expect(runVersion(deck)).toMatch(/^\d+\.\d+\.\d+/);
    expect(fs.readdirSync(path.join(deck, "cache", "compile")).length).toBeGreaterThan(0);
  });

  it.skipIf(!fs.existsSync(entry))("still runs when the cache dir cannot be created", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-compile-cache-"));
    dirs.push(root);
    const blocker = path.join(root, "not-a-dir");
    fs.writeFileSync(blocker, "");

    expect(runVersion(path.join(blocker, "deck"))).toMatch(/^\d+\.\d+\.\d+/);
  });
});
