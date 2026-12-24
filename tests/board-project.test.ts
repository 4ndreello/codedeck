import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProject, resolveProjectArg } from "../src/git/project.js";

let root: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Board Test",
      GIT_AUTHOR_EMAIL: "board@example.com",
      GIT_COMMITTER_NAME: "Board Test",
      GIT_COMMITTER_EMAIL: "board@example.com",
    },
  });
}

function initRepo(name: string): string {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  return repo;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "board-project-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("resolveProject", () => {
  it("gives a main checkout, its worktree and symlinks to either one key", async () => {
    const repo = initRepo("main-checkout");
    const worktree = path.join(root, "linked-worktree");
    git(repo, "worktree", "add", "-q", "--detach", worktree, "HEAD");
    const repoSymlink = path.join(root, "repo-link");
    const worktreeSymlink = path.join(root, "worktree-link");
    fs.symlinkSync(repo, repoSymlink, "junction");
    fs.symlinkSync(worktree, worktreeSymlink, "junction");

    const expected = fs.realpathSync(repo);
    expect(await resolveProject(repo)).toBe(expected);
    expect(await resolveProject(worktree)).toBe(expected);
    expect(await resolveProject(repoSymlink)).toBe(expected);
    expect(await resolveProject(worktreeSymlink)).toBe(expected);
  });

  it("gives a bare repo and its worktree the bare directory, distinct per bare repo", async () => {
    const source = initRepo("source");
    const bareOne = path.join(root, "one.git");
    const bareTwo = path.join(root, "two.git");
    git(root, "clone", "-q", "--bare", source, bareOne);
    git(root, "clone", "-q", "--bare", source, bareTwo);
    const bareWorktree = path.join(root, "bare-worktree");
    git(bareOne, "worktree", "add", "-q", "--detach", bareWorktree, "HEAD");

    const expected = fs.realpathSync(bareOne);
    expect(await resolveProject(bareOne)).toBe(expected);
    expect(await resolveProject(bareWorktree)).toBe(expected);
    expect(await resolveProject(bareTwo)).not.toBe(expected);
  });

  it("gives a directory outside git its real path", async () => {
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    const link = path.join(root, "plain-link");
    fs.symlinkSync(plain, link, "junction");

    expect(await resolveProject(plain)).toBe(fs.realpathSync(plain));
    expect(await resolveProject(link)).toBe(fs.realpathSync(plain));
  });
});

describe("resolveProjectArg", () => {
  it("resolves an existing path like resolveProject", async () => {
    const repo = initRepo("arg-repo");
    const worktree = path.join(root, "arg-worktree");
    git(repo, "worktree", "add", "-q", "--detach", worktree, "HEAD");

    expect(await resolveProjectArg(worktree, "read")).toBe(fs.realpathSync(repo));
    expect(await resolveProjectArg(worktree, "write")).toBe(fs.realpathSync(repo));
  });

  it("returns a missing path in absolute form for reads", async () => {
    const missing = path.join(root, "gone", "checkout");

    expect(await resolveProjectArg(missing, "read")).toBe(path.resolve(missing));
    const relative = path.relative(process.cwd(), missing);
    expect(await resolveProjectArg(relative, "read")).toBe(path.resolve(relative));
  });

  it("rejects a missing path for writes with INVALID_PROJECT", async () => {
    const missing = path.join(root, "gone", "checkout");

    await expect(resolveProjectArg(missing, "write")).rejects.toMatchObject({
      code: "INVALID_PROJECT",
    });
  });
});
