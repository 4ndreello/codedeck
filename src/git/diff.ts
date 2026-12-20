import { GIT_MAX_BUFFER, git, isOutputOverflow } from "./exec.js";

export interface DiffResult {
  base: string | null;
  diff: string;
  stat: string;
  files: string[];
  /** The patch outgrew GIT_MAX_BUFFER: `diff` holds what was read up to it. */
  truncated: boolean;
}

export async function getDiff(options: {
  cwd: string;
  worktree?: string;
  baseCommit?: string | null;
  repository?: string;
}): Promise<DiffResult> {
  const cwd = options.worktree || options.cwd;
  const repoRoot = options.repository || cwd;

  let base = options.baseCommit ?? null;
  if (!base) {
    try {
      base = (await git(["rev-parse", "HEAD"], cwd)).trim();
    } catch { base = null; }
  }

  let diff = "";
  let stat = "";
  let files: string[] = [];
  let truncated = false;

  // A patch past the buffer keeps what was read up to it, and the patches
  // after it are skipped: the diff is cut either way.
  const readPatch = async (args: string[]): Promise<string> => {
    if (truncated) return "";
    try {
      return await git(args, cwd);
    } catch (error) {
      if (!isOutputOverflow(error)) throw error;
      truncated = true;
      return error.stdout;
    }
  };

  // Try diff against baseCommit if available in original repo
  // In worktree case, diff against origin branch or HEAD of base?
  // Simplified: git diff baseCommit..HEAD or git diff HEAD
  try {
    if (base) {
      // diff between base and current worktree HEAD plus unstaged
      // For worktree, base is the commit at creation time, so diff base -> HEAD + working dir
      const stdout = await readPatch(["diff", `${base}...HEAD`, "--patch"]);
      const wd = await readPatch(["diff", "--patch"]);
      const staged = await readPatch(["diff", "--cached", "--patch"]);
      const untracked = await git(["ls-files", "--others", "--exclude-standard"], cwd);
      diff = [stdout, wd, staged].filter(Boolean).join("\n");
      // also include untracked files content via git diff --no-index? simpler list
      if (untracked.trim()) {
        // Append untracked info
        diff += `\n# Untracked files:\n# ${untracked.trim().split("\n").join("\n# ")}`;
      }
    } else {
      diff = await readPatch(["diff", "HEAD", "--patch"]);
    }
    if (truncated) {
      diff += `\n# Diff truncated: the patch exceeds ${GIT_MAX_BUFFER / (1024 * 1024)} MB`;
    }
  } catch (e) {
    try {
      const stdout = await git(["status", "--porcelain"], cwd);
      diff = stdout ? `# git status:\n${stdout}` : "";
    } catch { diff = "No diff available"; }
  }

  const untrackedFilesArgs = [
    "ls-files",
    "--others",
    "--exclude-standard",
    "--full-name",
    "-z",
    ":/",
  ];
  let untrackedFiles = "";
  if (base) {
    try {
      const stdout = await git(untrackedFilesArgs, cwd);
      untrackedFiles = stdout;
    } catch {}
  }
  const untrackedPaths = untrackedFiles.split("\0").filter(Boolean);

  try {
    if (base) {
      const stdout = await git(["diff", "--stat", `${base}...HEAD`], cwd);
      const wdStat = await git(["diff", "--stat"], cwd);
      const stagedStat = await git(["diff", "--cached", "--stat"], cwd);
      const untrackedStat = untrackedPaths.map((file) => `${file} | untracked`).join("\n");
      stat = [stdout, wdStat, stagedStat, untrackedStat].filter(Boolean).join("\n");
    } else {
      const stdout = await git(["diff", "--stat", "HEAD"], cwd);
      stat = stdout;
    }
  } catch { stat = ""; }

  try {
    if (base) {
      const stdout = await git(["diff", "--name-only", "-z", `${base}...HEAD`], cwd);
      const wd = await git(["diff", "--name-only", "-z"], cwd);
      const staged = await git(["diff", "--cached", "--name-only", "-z"], cwd);
      const all = new Set([
        ...stdout.split("\0").filter(Boolean),
        ...wd.split("\0").filter(Boolean),
        ...staged.split("\0").filter(Boolean),
        ...untrackedPaths,
      ]);
      files = [...all];
    } else {
      const stdout = await git(["diff", "--name-only", "HEAD"], cwd);
      files = stdout.split("\n").filter(Boolean);
    }
  } catch { files = []; }

  // Fallback: if diff empty, show untracked diff via git status
  if (!diff.trim() && files.length === 0) {
    try {
      const stdout = await git(["status", "--short"], cwd);
      if (stdout.trim()) {
        diff = `# Working tree status:\n${stdout}`;
        stat = stdout;
      }
    } catch {}
  }

  return { base, diff, stat, files, truncated };
}
