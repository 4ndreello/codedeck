import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { DIFF_PATCH_MAX_BYTES, getDiff } from "../src/git/diff.js";

const MB = 1024 * 1024;

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ra-git-limits-"));
  execSync("git init -q", { cwd: dir });
  execSync('git config user.email "t@t.com"', { cwd: dir });
  execSync('git config user.name "t"', { cwd: dir });
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  execSync("git add .", { cwd: dir });
  execSync("git commit -qm init", { cwd: dir });
  return dir;
}

function head(dir: string): string {
  return execSync("git rev-parse HEAD", { cwd: dir, encoding: "utf8" }).trim();
}

function commitFile(dir: string, name: string, content: string): void {
  fs.writeFileSync(path.join(dir, name), content);
  execSync(`git add ${name}`, { cwd: dir });
  execSync(`git commit -qm "add ${name}"`, { cwd: dir });
}

const lines = (char: string, count: number) => (char.repeat(99) + "\n").repeat(count);

describe("getDiff past the patch budget", () => {
  it("caps the whole patch at 16 MB by default", () => {
    expect(DIFF_PATCH_MAX_BYTES).toBe(16 * MB);
  });

  it("returns the patch read so far with truncated: true instead of an empty diff", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "big.txt", lines("z", 25_000)); // 2.5 MB
    fs.writeFileSync(path.join(dir, "a.txt"), "hello again\n");

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, patchMaxBytes: MB });

    expect(diff.truncated).toBe(true);
    expect(diff.diff.startsWith("diff --git a/big.txt b/big.txt")).toBe(true);
    expect(diff.diff.length).toBeGreaterThan(1_000_000);
    expect(diff.diff.length).toBeLessThan(MB + 1000);
    expect(diff.diff).toContain("# Diff truncated: the patch exceeds 1 MB");
    expect([...diff.files].sort()).toEqual(["a.txt", "big.txt"]);
    expect(diff.stat).toContain("big.txt");
  });

  it("spends one budget across the committed, worktree and staged parts", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    // Each part fits 1 MB on its own; together they do not.
    commitFile(dir, "committed.txt", lines("c", 4_000)); // ~400 KB committed patch
    fs.writeFileSync(path.join(dir, "committed.txt"), lines("w", 4_000)); // ~800 KB worktree patch
    fs.writeFileSync(path.join(dir, "staged.txt"), lines("s", 4_000));
    execSync("git add staged.txt", { cwd: dir }); // ~400 KB staged patch

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, patchMaxBytes: MB });

    expect(diff.truncated).toBe(true);
    expect(diff.diff.length).toBeLessThan(MB + 1000);
    expect(diff.diff).toContain("# Diff truncated: the patch exceeds 1 MB");
    expect([...diff.files].sort()).toEqual(["committed.txt", "staged.txt"]);
  });

  it("leaves truncated false when the patch fits", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir });

    expect(diff.truncated).toBe(false);
    expect(diff.diff).toContain("+changed");
  });

  it("skips the patch and stat when only files are asked for", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "b.txt", "b\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, filesOnly: true });

    expect(diff.diff).toBe("");
    expect(diff.stat).toBe("");
    expect(diff.truncated).toBe(false);
    expect([...diff.files].sort()).toEqual(["a.txt", "b.txt"]);
  });
});

describe.skipIf(process.platform === "win32")("getDiff when git is slow", () => {
  const originalPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = originalPath;
  });

  it("returns truncated with a timeout note instead of a git status listing", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "b.txt", "b\n");

    // A git that hangs on patch reads and passes every other call through.
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ra-slow-git-"));
    fs.writeFileSync(
      path.join(binDir, "git"),
      `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--patch" ] && exec sleep 30; done\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;

    const started = Date.now();
    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, patchTimeoutMs: 300 });

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(diff.truncated).toBe(true);
    expect(diff.diff).toContain("# Diff timed out after 0.3 s");
    expect(diff.diff).not.toContain("# git status");
    expect(diff.files).toEqual(["b.txt"]);
  });
});
