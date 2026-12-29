import path from "node:path";
import { git } from "./exec.js";

export interface GitInfo {
  root: string;
  head: string | null;
  branch: string | null;
  remoteUrl?: string;
}

export async function getGitInfo(cwd: string): Promise<GitInfo | null> {
  try {
    // git prints C:/repo on Windows; every other path here is C:\repo.
    const repoRoot = path.resolve((await git(["rev-parse", "--show-toplevel"], cwd)).trim());

    const [head, branch] = await Promise.all([
      git(["rev-parse", "HEAD"], cwd).then((out) => out.trim(), () => null),
      git(["rev-parse", "--abbrev-ref", "HEAD"], cwd).then((out) => {
        const b = out.trim();
        return b === "HEAD" ? null : b;
      }, () => null),
    ]);

    return { root: repoRoot, head, branch };
  } catch {
    return null;
  }
}

export async function getBaseCommit(cwd: string): Promise<string | null> {
  try {
    return (await git(["rev-parse", "HEAD"], cwd)).trim();
  } catch {
    return null;
  }
}
