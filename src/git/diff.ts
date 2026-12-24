import { git, GIT_TIMEOUT_MS, isOutputOverflow, isTimeout } from "./exec.js";

/**
 * One budget for the whole patch (base...HEAD, worktree and staged parts
 * together): the result crosses the IPC socket, and the client re-parses its
 * buffer per chunk, so tens of MB would run past its 15 s request timeout.
 */
export const DIFF_PATCH_MAX_BYTES = 16 * 1024 * 1024;
/** Wall-clock budget for all patch parts together, under the IPC timeout. */
export const DIFF_PATCH_TIMEOUT_MS = 10_000;
/**
 * Wall-clock deadline for the whole getDiff call (base, patch, stat, files),
 * under IpcClient's 15 s request timeout. The patch budget fits inside it,
 * leaving time for the cheap file list.
 */
export const DIFF_TIMEOUT_MS = 12_000;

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

/** Thrown instead of starting a git call once the deadline has passed. */
class DiffDeadlineError extends Error {}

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
  /** Overrides DIFF_TIMEOUT_MS (tests). */
  timeoutMs?: number;
}): Promise<DiffResult> {
  const cwd = options.worktree || options.cwd;
  const repoRoot = options.repository || cwd;
  const patchMaxBytes = options.patchMaxBytes ?? DIFF_PATCH_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DIFF_TIMEOUT_MS;
  const patchTimeoutMs = Math.min(options.patchTimeoutMs ?? DIFF_PATCH_TIMEOUT_MS, timeoutMs);

  let diff = "";
  let stat = "";
  let files: string[] = [];
  let truncatedNote: string | null = null;

  // One deadline for every git call below: each gets what is left of it
  // (at most its usual timeout), and none starts once it has passed, so the
  // call ends within the deadline plus one kill's latency.
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  const noteTimeout = (budgetMs: number): void => {
    timedOut = true;
    truncatedNote ??= `# Diff timed out after ${budgetMs / 1000} s`;
  };
  const run = async (args: string[], until = deadline, budgetMs = timeoutMs, maxBuffer?: number): Promise<string> => {
    const timeLeft = Math.min(until, deadline) - Date.now();
    if (timeLeft <= 0) {
      noteTimeout(budgetMs);
      throw new DiffDeadlineError("git diff deadline passed");
    }
    try {
      return await git(args, cwd, { maxBuffer, timeout: Math.min(GIT_TIMEOUT_MS, timeLeft) });
    } catch (error) {
      if (isTimeout(error)) noteTimeout(budgetMs);
      throw error;
    }
  };

  let base = options.baseCommit ?? null;
  if (!base) {
    try {
      base = (await run(["rev-parse", "HEAD"])).trim();
    } catch { base = null; }
  }

  // Every patch part draws on the same byte and time budgets. A part that
  // spends one keeps what was read up to then, and the parts after it are
  // skipped: the diff is cut either way.
  let patchBytesLeft = patchMaxBytes;
  const patchDeadline = Date.now() + patchTimeoutMs;
  const readPatch = async (args: string[]): Promise<string> => {
    if (truncatedNote) return "";
    try {
      const out = await run(args, patchDeadline, patchTimeoutMs, patchBytesLeft);
      patchBytesLeft -= Buffer.byteLength(out);
      return out;
    } catch (error) {
      if (error instanceof DiffDeadlineError) return "";
      if (isOutputOverflow(error)) {
        truncatedNote = `# Diff truncated: the patch exceeds ${patchMaxBytes / (1024 * 1024)} MB`;
        return error.stdout;
      }
      if (isTimeout(error)) return error.stdout;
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
        diff = [stdout, wd, staged].filter(Boolean).join("\n");
        const untracked = await run(["ls-files", "--others", "--exclude-standard"]);
        // also include untracked files content via git diff --no-index? simpler list
        if (untracked.trim()) {
          // Append untracked info
          diff += `\n# Untracked files:\n# ${untracked.trim().split("\n").join("\n# ")}`;
        }
      } else {
        diff = await readPatch(["diff", "HEAD", "--patch"]);
      }
    } catch (e) {
      // Out of time: keep the patch read so far, noted as truncated below.
      if (!timedOut) {
        try {
          const stdout = await run(["status", "--porcelain"]);
          diff = stdout ? `# git status:\n${stdout}` : "";
        } catch { diff = "No diff available"; }
      }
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
      const stdout = await run(untrackedFilesArgs);
      untrackedFiles = stdout;
    } catch {}
  }
  const untrackedPaths = untrackedFiles.split("\0").filter(Boolean);

  // A stat costs as much as a patch: after a timeout, skip what is left of it.
  if (!options.filesOnly && !timedOut) {
    try {
      if (base) {
        // Asked at once: starting a process is slow on Windows.
        const [stdout, wdStat, stagedStat] = await Promise.all([
          run(["diff", "--stat", `${base}...HEAD`]),
          run(["diff", "--stat"]),
          run(["diff", "--cached", "--stat"]),
        ]);
        const untrackedStat = untrackedPaths.map((file) => `${file} | untracked`).join("\n");
        stat = [stdout, wdStat, stagedStat, untrackedStat].filter(Boolean).join("\n");
      } else {
        const stdout = await run(["diff", "--stat", "HEAD"]);
        stat = stdout;
      }
    } catch { stat = ""; }
  }

  try {
    if (base) {
      const [stdout, wd, staged] = await Promise.all([
        run(["diff", "--name-only", "-z", `${base}...HEAD`]),
        run(["diff", "--name-only", "-z"]),
        run(["diff", "--cached", "--name-only", "-z"]),
      ]);
      const all = new Set([
        ...stdout.split("\0").filter(Boolean),
        ...wd.split("\0").filter(Boolean),
        ...staged.split("\0").filter(Boolean),
        ...untrackedPaths,
      ]);
      files = [...all];
    } else {
      const stdout = await run(["diff", "--name-only", "HEAD"]);
      files = stdout.split("\n").filter(Boolean);
    }
  } catch { files = []; }

  // Fallback: if diff empty, show untracked diff via git status. Not for
  // filesOnly callers, who get an empty diff and stat, and not once out of
  // time, where an empty diff is the truncated one.
  if (!options.filesOnly && !timedOut && !diff.trim() && files.length === 0) {
    try {
      const stdout = await run(["status", "--short"]);
      if (stdout.trim()) {
        diff = `# Working tree status:\n${stdout}`;
        stat = stdout;
      }
    } catch {}
  }

  if (truncatedNote && !options.filesOnly) diff += `\n${truncatedNote}`;

  return { base, diff, stat, files, truncated: truncatedNote !== null };
}
