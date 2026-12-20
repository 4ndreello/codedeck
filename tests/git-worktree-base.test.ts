import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

// Runs right after each git call createWorktree makes, so a test can land a
// commit between its `rev-parse HEAD` and its `worktree add`.
const afterGit = vi.hoisted(() => ({ hook: undefined as ((args: string[]) => void) | undefined }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const realExecFile = promisify(actual.execFile);
  const execFile = ((...args: Parameters<typeof actual.execFile>) => actual.execFile(...args)) as typeof actual.execFile;
  Object.defineProperty(execFile, promisify.custom, {
    value: async (file: string, args: string[], options: object) => {
      const result = await realExecFile(file, args, options);
      if (file === "git") afterGit.hook?.(args);
      return result;
    },
  });
  return { ...actual, execFile };
});

const { execFileSync } = await import("node:child_process");
const { createWorktree, removeWorktree } = await import("../src/git/worktree.js");

const originalCodedeckDir = process.env.CODEDECK_DIR;
let codedeckDir: string | undefined;

afterEach(() => {
  afterGit.hook = undefined;
  if (codedeckDir) fs.rmSync(codedeckDir, { recursive: true, force: true });
  if (originalCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
  else process.env.CODEDECK_DIR = originalCodedeckDir;
  codedeckDir = undefined;
});

function commit(repo: string, message: string): void {
  execFileSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-q", "--allow-empty", "-m", message], { cwd: repo });
}

function head(cwd: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
}

describe("createWorktree base commit", () => {
  it("branches from the commit it records, even when HEAD moves in between", async () => {
    codedeckDir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-base-"));
    process.env.CODEDECK_DIR = codedeckDir;
    const repo = path.join(codedeckDir, "repo");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    commit(repo, "init");

    afterGit.hook = (args) => {
      if (args[0] === "rev-parse" && args[1] === "HEAD") commit(repo, "lands mid-create");
    };
    const created = await createWorktree({ repoRoot: repo, sessionId: "wtbase0001", prompt: "task" });
    afterGit.hook = undefined;

    try {
      expect(created.baseCommit).not.toBe(head(repo));
      expect(head(created.path)).toBe(created.baseCommit);
    } finally {
      await removeWorktree(created.path, repo);
    }
  });
});
