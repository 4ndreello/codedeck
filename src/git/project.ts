import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { CodedeckError } from "../core/errors.js";

const execFileAsync = promisify(execFile);

export class InvalidProjectError extends CodedeckError {
  constructor(value: string) {
    super(`Project path "${value}" does not exist`, "INVALID_PROJECT", { path: value });
  }
}

async function gitCommonDir(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--git-common-dir"], { cwd });
    const value = stdout.trim();
    return value ? path.resolve(cwd, value) : null;
  } catch {
    return null;
  }
}

// The key a board shares across a main checkout, its worktrees and symlinks
// to either: the directory that holds the git common dir, or the common dir
// itself when it is not named `.git` (a bare repo).
export async function resolveProject(cwd: string): Promise<string> {
  const commonDir = await gitCommonDir(cwd);
  if (commonDir === null) return fs.promises.realpath(cwd);
  const resolved = await fs.promises.realpath(commonDir);
  return path.basename(resolved) === ".git" ? path.dirname(resolved) : resolved;
}

export async function resolveProjectArg(
  target: string,
  mode: "read" | "write",
): Promise<string> {
  const absolute = path.resolve(target);
  let exists = false;
  try {
    await fs.promises.access(absolute);
    exists = true;
  } catch {}
  if (!exists) {
    if (mode === "write") throw new InvalidProjectError(target);
    return absolute;
  }
  return resolveProject(absolute);
}
