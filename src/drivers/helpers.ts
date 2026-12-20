import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { buildScopedSpawn } from "../utils/process.js";
import { resolveCommand, spawnTarget, type SpawnTarget } from "../utils/command.js";

const execFileAsync = promisify(execFile);

// Scope override for a detached worker. Absent = isolate when a systemd
// user manager is available (the default). false = plain spawn, for flows
// that must stay in this scope or assert exact argv.
export interface DetachedScope {
  memoryMax?: string;
  swapMax?: string;
  description?: string;
}

export interface DetachedSpawn {
  proc: ChildProcess;
  // Sizes of the log files captured BEFORE the harness could write: the
  // tailer starts exactly where the previous turn's output ended.
  stdoutOffset: number;
  stderrOffset: number;
}

// Spawn the harness DETACHED with stdout/stderr in FILES instead of pipes.
// This is the codedeck equivalent of the operator's `nohup … > file`:
// - `detached` gives the child its own process group, so it survives the
//   daemon (and anything that kills the daemon's group);
// - file output has no reader to lose — a restarting daemon cannot EPIPE the
//   child, and cannot apply pipe backpressure that freezes it;
// - the output stays on disk, so the next daemon reattaches by tailing the
//   same files from a persisted offset.
// - the worker is moved to a SIBLING systemd scope (MemoryMax/MemorySwapMax
//   caps) when a user manager is available: `detached` alone does NOT leave
//   the cgroup, so without this a runaway worker's oomd kill takes the whole
//   terminal scope — daemon, CLI and orchestrator with it. pid/pgid/exit/signal
//   behave as a direct spawn; a null return from buildScopedSpawn falls back
//   to the plain spawn (containers, macOS, CODEDECK_NO_SCOPE=1).
export function spawnDetached(opts: {
  cmd: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdoutPath: string;
  stderrPath: string;
  scope?: false | DetachedScope;
}): DetachedSpawn {
  fs.mkdirSync(path.dirname(opts.stdoutPath), { recursive: true });
  fs.mkdirSync(path.dirname(opts.stderrPath), { recursive: true });
  const sizeOf = (p: string): number => {
    try {
      return fs.statSync(p).size;
    } catch {
      return 0;
    }
  };
  const stdoutOffset = sizeOf(opts.stdoutPath);
  const stderrOffset = sizeOf(opts.stderrPath);

  const out = fs.openSync(opts.stdoutPath, "a");
  const err = fs.openSync(opts.stderrPath, "a");
  const scoped =
    opts.scope === false
      ? null
      : buildScopedSpawn({
          cmd: opts.cmd,
          args: opts.args,
          description: opts.scope?.description,
          memoryMax: opts.scope?.memoryMax,
          swapMax: opts.scope?.swapMax,
        });
  // Scoping is Linux-only, so a scoped spawn never needs the Windows target.
  const target: SpawnTarget = scoped ?? spawnTarget(opts.cmd, opts.args);
  try {
    const proc = spawn(target.cmd, target.args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: target.windowsVerbatimArguments,
      // stdin is "ignore", never a closed pipe: a closed pipe works for some
      // harnesses (they read EOF) but an OPEN one hangs forever waiting for
      // input that never comes. "ignore" removes the whole failure class.
      stdio: ["ignore", out, err],
    });
    return { proc, stdoutOffset, stderrOffset };
  } finally {
    try {
      fs.closeSync(out);
    } catch {}
    try {
      fs.closeSync(err);
    } catch {}
  }
}

// execFile through the platform spawn target: on Windows a bare name gains
// its PATHEXT spelling and an npm .cmd shim runs without EINVAL.
export async function execCommand(
  cmd: string,
  args: string[],
  opts: Parameters<typeof execFileAsync>[2] = {},
): Promise<{ stdout: string; stderr: string }> {
  const target = spawnTarget(cmd, args);
  const { stdout, stderr } = await execFileAsync(target.cmd, target.args, {
    windowsHide: true,
    ...opts,
    ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  return { stdout: String(stdout), stderr: String(stderr) };
}

const LOGIN_PATH_TTL_MS = 60_000;
const LOGIN_PATH_MARKER = "__codedeck_path__";
let loginPathCache: { at: number; value: Promise<string | undefined> } | undefined;

// The login shell's PATH, asked once and shared: a login shell runs the whole
// profile (mise, nvm), and every harness that is not on PATH used to pay for
// its own. The marker skips whatever the profile prints before it.
function loginShellPath(): Promise<string | undefined> {
  const now = Date.now();
  if (loginPathCache && now - loginPathCache.at < LOGIN_PATH_TTL_MS) return loginPathCache.value;
  const value = execFileAsync("bash", ["-lc", `printf '%s%s' ${LOGIN_PATH_MARKER} "$PATH"`], { timeout: 3000 }).then(
    ({ stdout }) => {
      const text = String(stdout);
      const at = text.lastIndexOf(LOGIN_PATH_MARKER);
      return at < 0 ? undefined : text.slice(at + LOGIN_PATH_MARKER.length).trim() || undefined;
    },
    () => undefined,
  );
  loginPathCache = { at: now, value };
  return value;
}

export async function detectBinary(
  cmd: string,
  versionArgs: string[] = ["--version"],
): Promise<{ installed: boolean; path?: string; version?: string; error?: string }> {
  // In-process PATH lookup instead of `which`: Windows has no `which`, and on
  // POSIX this saves a process per harness.
  let resolved = resolveCommand(cmd);
  if (!resolved && process.platform !== "win32") {
    // Login-shell fallback for installs only the user's shell profile puts on
    // PATH (the daemon may have started with a minimal environment).
    const loginPath = await loginShellPath();
    if (loginPath) resolved = resolveCommand(cmd, { env: { ...process.env, PATH: loginPath } });
    if (resolved) return { installed: true, path: resolved, version: undefined };
  }
  if (!resolved) return { installed: false, error: `${cmd} not found on PATH` };

  let version: string | undefined;
  try {
    const { stdout } = await execCommand(resolved, versionArgs, { timeout: 5000 });
    version = stdout.trim().split("\n")[0].slice(0, 200);
  } catch {
    try {
      const { stdout } = await execCommand(resolved, ["--help"], { timeout: 5000 });
      version = stdout.trim().split("\n")[0].slice(0, 200);
    } catch {
      version = undefined;
    }
  }
  return { installed: true, path: resolved, version };
}

export function safeJsonParse(s: string): unknown | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * Extracts and parses JSON even if output contains banners (e.g. from mise, asdf, shell inits)
 * before or after the JSON payload.
 */
export function extractCleanJson<T>(raw: string): T {
  const trimmed = raw.trim();

  // Try direct parse first
  try {
    return JSON.parse(trimmed) as T;
  } catch {}

  // Look for JSON object or array candidates
  const startCandidates: { idx: number; char: string }[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "{" || ch === "[") {
      startCandidates.push({ idx: i, char: ch });
    }
  }

  // First pass: look for balanced JSON structures by scanning forward with a bracket stack
  for (const { idx } of startCandidates) {
    const stack: string[] = [];
    let inString = false;
    let escape = false;

    for (let i = idx; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (c === "\\") {
        if (inString) escape = true;
        continue;
      }
      if (c === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;

      if (c === "{" || c === "[") {
        stack.push(c);
      } else if (c === "}" || c === "]") {
        if (stack.length === 0) break;
        const top = stack[stack.length - 1];
        if ((c === "}" && top === "{") || (c === "]" && top === "[")) {
          stack.pop();
          if (stack.length === 0) {
            const candidate = trimmed.slice(idx, i + 1);
            try {
              return JSON.parse(candidate) as T;
            } catch {}
            break;
          }
        } else {
          break; // Mismatched brackets
        }
      }
    }
  }

  // Second pass fallback: lastIndexOf
  for (const { idx, char } of startCandidates) {
    const closingChar = char === "{" ? "}" : "]";
    const lastIdx = trimmed.lastIndexOf(closingChar);
    if (lastIdx > idx) {
      const candidate = trimmed.slice(idx, lastIdx + 1);
      try {
        return JSON.parse(candidate) as T;
      } catch {}
    }
  }

  throw new Error(`Failed to locate valid JSON envelope in CLI output: ${trimmed.slice(0, 100)}`);
}

export interface RunCommandOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export async function runCommandWithTimeout(
  cmd: string,
  args: string[],
  opts?: RunCommandOptions,
): Promise<string> {
  const { stdout } = await execCommand(cmd, args, {
    cwd: opts?.cwd ?? os.tmpdir(),
    timeout: opts?.timeoutMs ?? 10000,
    maxBuffer: opts?.maxBuffer ?? 10 * 1024 * 1024,
    env: {
      ...process.env,
      MISE_QUIET: "1",
      NO_COLOR: "1",
      CI: "1",
      ...opts?.env,
    },
  });
  return stdout;
}

