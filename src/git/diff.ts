import { git, isOutputOverflow, isTimeout } from "./exec.js";

/**
 * One budget for the whole patch (base...HEAD, worktree and staged parts
 * together): the result crosses the IPC socket, and the client re-parses its
 * buffer per chunk, so tens of MB would run past its 15 s request timeout.
 */
export const DIFF_PATCH_MAX_BYTES = 16 * 1024 * 1024;
/** Wall-clock budget for all patch parts together, under the IPC timeout. */
export const DIFF_PATCH_TIMEOUT_MS = 10_000;

export interface DiffResult {
  base: string | null;
  diff: string;
  stat: string;
  files: string[];
  /**
   * The patch outgrew its byte budget or git ran past its time budget:
   * `diff` holds what was read up to then, followed by a note saying which.
   */
  truncated: boolean;
}

export async function getDiff(options: {
  cwd: string;
  worktree?: string;
  baseCommit?: string | null;
  repository?: string;
  /** Skip the patch and stat, for callers that only need `files`. */
  filesOnly?: boolean;
  /** Overrides DIFF_PATCH_MAX_BYTES (tests). */
  patchMaxBytes?: number;
  /** Overrides DIFF_PATCH_TIMEOUT_MS (tests). */
  patchTimeoutMs?: number;
}): Promise<DiffResult> {
  const cwd = options.worktree || options.cwd;
  const repoRoot = options.repository || cwd;
  const patchMaxBytes = options.patchMaxBytes ?? DIFF_PATCH_MAX_BYTES;
  const patchTimeoutMs = options.patchTimeoutMs ?? DIFF_PATCH_TIMEOUT_MS;

  let base = options.baseCommit ?? null;
  if (!base) {
    try {
      base = (await git(["rev-parse", "HEAD"], cwd)).trim();
    } catch { base = null; }
  }

  let diff = "";
  let stat = "";
  let files: string[] = [];
  let truncatedNote: string | null = null;

  // Every patch part draws on the same byte and time budgets. A part that
  // spends one keeps what was read up to then, and the parts after it are
  // skipped: the diff is cut either way.
  let patchBytesLeft = patchMaxBytes;
  const patchDeadline = Date.now() + patchTimeoutMs;
  const readPatch = async (args: string[]): Promise<string> => {
    if (truncatedNote) return "";
    const timeLeft = patchDeadline - Date.now();
    if (timeLeft <= 0) {
      truncatedNote = `# Diff timed out after ${patchTimeoutMs / 1000} s`;
      return "";
    }
    try {
      const out = await git(args, cwd, { maxBuffer: patchBytesLeft, timeout: timeLeft });
      patchBytesLeft -= Buffer.byteLength(out);
      return out;
    } catch (error) {
      if (isOutputOverflow(error)) {
        truncatedNote = `# Diff truncated: the patch exceeds ${patchMaxBytes / (1024 * 1024)} MB`;
        return error.stdout;
      }
      if (isTimeout(error)) {
        truncatedNote = `# Diff timed out after ${patchTimeoutMs / 1000} s`;
        return error.stdout;
      }
      throw error;
    }
  };

  // Try diff against baseCommit if available in original repo
  // In worktree case, diff against origin branch or HEAD of base?
  // Simplified: git diff baseCommit..HEAD or git diff HEAD
  if (!options.filesOnly) {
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
      if (truncatedNote) diff += `\n${truncatedNote}`;
    } catch (e) {
      try {
        const stdout = await git(["status", "--porcelain"], cwd);
        diff = stdout ? `# git status:\n${stdout}` : "";
      } catch { diff = "No diff available"; }
    }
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

  if (!options.filesOnly) {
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
  }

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

  return { base, diff, stat, files, truncated: truncatedNote !== null };
}
