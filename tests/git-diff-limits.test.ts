import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

// Shrink the read buffer to 1 MB so a 2.5 MB patch overflows it without
// writing 64 MB to disk.
vi.mock("../src/git/exec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/git/exec.js")>();
  const SMALL = 1024 * 1024;
  return {
    ...actual,
    GIT_MAX_BUFFER: SMALL,
    git: (args: string[], cwd: string, options: { maxBuffer?: number; timeout?: number } = {}) =>
      actual.git(args, cwd, { ...options, maxBuffer: options.maxBuffer ?? SMALL }),
  };
});

const { getDiff } = await import("../src/git/diff.js");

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

describe("getDiff past the read buffer", () => {
  it("returns the patch read so far with truncated: true instead of an empty diff", async () => {
    const dir = makeRepo();
    const baseCommit = execSync("git rev-parse HEAD", { cwd: dir, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(dir, "big.txt"), ("z".repeat(99) + "\n").repeat(25_000)); // 2.5 MB
    execSync("git add big.txt", { cwd: dir });
    execSync('git commit -qm "add big.txt"', { cwd: dir });
    fs.writeFileSync(path.join(dir, "a.txt"), "hello again\n");

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir });

    expect(diff.truncated).toBe(true);
    expect(diff.diff.startsWith("diff --git a/big.txt b/big.txt")).toBe(true);
    expect(diff.diff.length).toBeGreaterThan(1_000_000);
    expect(diff.diff).toContain("# Diff truncated: the patch exceeds 1 MB");
    expect([...diff.files].sort()).toEqual(["a.txt", "big.txt"]);
    expect(diff.stat).toContain("big.txt");
  });

  it("leaves truncated false when the patch fits", async () => {
    const dir = makeRepo();
    const baseCommit = execSync("git rev-parse HEAD", { cwd: dir, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");

    const diff = await getDiff({ cwd: dir, baseCommit, repository: dir });

    expect(diff.truncated).toBe(false);
    expect(diff.diff).toContain("+changed");
  });
});
