import { execFile, type ExecFileOptions } from "node:child_process";
import { promisify } from "node:util";

const execFileRaw = promisify(execFile);

/**
 * execFile that never shows a console window. The daemon has no console of
 * its own, so on Windows every console program it starts gets a new one, and
 * that one is visible unless asked otherwise: each `git` call popped a black
 * window over whatever the user was doing. A no-op elsewhere.
 */
export async function execFileAsync(
  file: string,
  args: readonly string[],
  options: ExecFileOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileRaw(file, args, { windowsHide: true, ...options });
  return { stdout: String(stdout), stderr: String(stderr) };
}
