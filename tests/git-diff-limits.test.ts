import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { DIFF_PATCH_MAX_BYTES, DIFF_PATCH_TIMEOUT_MS, DIFF_TIMEOUT_MS, getDiff } from "../src/git/diff.js";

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

  it("leaves diff and stat empty for filesOnly even when the status fallback runs", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
    // A base git cannot resolve fails every file list, leaving files empty,
    // which is when the git status fallback kicks in.
    const baseCommit = "0".repeat(40);

    const full = await getDiff({ cwd: dir, baseCommit, repository: dir });
    const filesOnly = await getDiff({ cwd: dir, baseCommit, repository: dir, filesOnly: true });

    expect(full.files).toEqual([]);
    expect(full.diff).toContain("a.txt");
    expect(filesOnly.files).toEqual([]);
    expect(filesOnly.diff).toBe("");
    expect(filesOnly.stat).toBe("");
  });
});

describe.skipIf(process.platform === "win32")("getDiff when git is slow", () => {
  const originalPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = originalPath;
  });

  // Puts a git first on PATH that hangs on any of these flags and passes
  // every other call through.
  function slowGit(...flags: string[]): void {
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ra-slow-git-"));
    const hangs = flags.map((flag) => `[ "$arg" = "${flag}" ] && exec sleep 30`).join("\n  ");
    fs.writeFileSync(
      path.join(binDir, "git"),
      `#!/bin/sh\nfor arg in "$@"; do\n  ${hangs}\ndone\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;
  }

  it("returns truncated with a timeout note instead of a git status listing", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "b.txt", "b\n");

    slowGit("--patch");

    const started = Date.now();
    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, patchTimeoutMs: 300 });

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(diff.truncated).toBe(true);
    expect(diff.diff).toContain("# Diff timed out after 0.3 s");
    expect(diff.diff).not.toContain("# git status");
    expect(diff.files).toEqual(["b.txt"]);
  });

  // Each slow git call used to get its own 10 s timeout after the patch
  // timed out (ls-files, three --stat, three --name-only), so a slow repo ran
  // past IpcClient's 15 s and the client saw "IPC request timeout".
  it("keeps the deadline for the whole call when patch and stat both hang", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "b.txt", "b\n");
    slowGit("--patch", "--stat");

    const started = Date.now();
    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, patchTimeoutMs: 300, timeoutMs: 1_500 });

    expect(Date.now() - started).toBeLessThan(3_000);
    expect(diff.truncated).toBe(true);
    expect(diff.diff).toContain("# Diff timed out after 0.3 s");
    expect(diff.stat).toBe("");
    expect(diff.files).toEqual(["b.txt"]);
  });

  it("stops at the deadline when only the stat hangs", async () => {
    const dir = makeRepo();
    const baseCommit = head(dir);
    commitFile(dir, "b.txt", "b\n");
    slowGit("--stat");

    const started = Date.now();
    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir, timeoutMs: 1_000 });

    expect(Date.now() - started).toBeLessThan(3_000);
    expect(diff.truncated).toBe(true);
    expect(diff.diff).toContain("+b");
    expect(diff.diff.endsWith("# Diff timed out after 1 s")).toBe(true);
    expect(diff.stat).toBe("");
  });

  it("fits the patch budget inside a whole-call deadline under the IPC timeout", () => {
    expect(DIFF_PATCH_TIMEOUT_MS).toBeLessThan(DIFF_TIMEOUT_MS);
    expect(DIFF_TIMEOUT_MS).toBeLessThanOrEqual(12_000);
  });
});
