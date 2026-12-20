import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Node's execFile default is 1 MB of stdout and no timeout: a larger patch
// rejects (and reads as "no diff"), and a wedged git holds its caller forever.
// The buffer is only a safety net; callers that read patches set their own,
// smaller budget. The timeout stays under IpcClient's 15 s request timeout so
// a slow git surfaces as a git error, not as "IPC request timeout".
export const GIT_MAX_BUFFER = 64 * 1024 * 1024;
export const GIT_TIMEOUT_MS = 10_000;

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

/**
 * True when execFile killed git because it ran past its timeout. The error
 * still carries the output read before the kill in `stdout`.
 */
export function isTimeout(error: unknown): error is Error & { stdout: string } {
  return (
    error instanceof Error
    && !isOutputOverflow(error)
    && (error as { killed?: unknown }).killed === true
    && typeof (error as { stdout?: unknown }).stdout === "string"
  );
}
