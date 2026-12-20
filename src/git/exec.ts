import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Node's execFile default is 1 MB of stdout and no timeout: a larger patch
// rejects (and reads as "no diff"), and a wedged git holds its caller forever.
export const GIT_MAX_BUFFER = 64 * 1024 * 1024;
export const GIT_TIMEOUT_MS = 30_000;

export interface GitExecOptions {
  maxBuffer?: number;
  timeout?: number;
}

/** Run git in cwd and return its stdout. Rejects like execFile does. */
export async function git(args: string[], cwd: string, options: GitExecOptions = {}): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: options.maxBuffer ?? GIT_MAX_BUFFER,
    timeout: options.timeout ?? GIT_TIMEOUT_MS,
  });
  return stdout;
}

/**
 * True when execFile rejected because stdout outgrew maxBuffer. The error
 * still carries the output read up to the limit in `stdout`.
 */
export function isOutputOverflow(error: unknown): error is Error & { stdout: string } {
  return (
    error instanceof Error
    && (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    && typeof (error as { stdout?: unknown }).stdout === "string"
  );
}
