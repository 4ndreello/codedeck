// What the suite needs to run on Windows as well as on POSIX.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { windowsSystemBinary } from "../../src/utils/process.js";

export const onWindows = process.platform === "win32";

/**
 * The bash Claude Code runs hooks and the status line with. On Windows that is
 * Git Bash; the `bash` on PATH is often the WSL one, which reads no C:\ path.
 */
export const BASH = onWindows ? gitBash() : "bash";

function gitBash(): string {
  const { CLAUDE_CODE_GIT_BASH_PATH, ProgramFiles = "C:\\Program Files", LOCALAPPDATA = "" } = process.env;
  const systemWide = path.join(ProgramFiles, "Git", "bin", "bash.exe");
  const perUser = path.join(LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe");
  if (CLAUDE_CODE_GIT_BASH_PATH) return CLAUDE_CODE_GIT_BASH_PATH;
  return !fs.existsSync(systemWide) && fs.existsSync(perUser) ? perUser : systemWide;
}

/** SIGKILL for a harness SessionRuntime spawned, with everything it started. */
export function killHarness(pid: number): void {
  if (!onWindows) process.kill(-pid, "SIGKILL");
  // The pid is the hidden console launcher's; the harness is its child.
  else execFileSync(windowsSystemBinary("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
}
