import path from "node:path";
import type { RoleTier } from "../config/config.js";
import type { CodexSandbox } from "../core/driver.js";
import { execFileAsync } from "../utils/exec.js";

const CHECK_TIMEOUT_MS = 8000;
const GUARD_DIR = "night-guard";
/** Holds the user's own BASH_ENV while the guard takes its place. */
const USER_BASH_ENV = "CODEDECK_NIGHT_BASH_ENV";

/** The one spelling of PATH in use: Windows has `Path`, and two entries would compete. */
function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * What a session of a night in progress gets on top of the daemon's
 * environment: `git`, `gh` and the package managers behind plugin/night-guard.
 */
export function nightGuardEnv(pluginDir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const guard = path.join(pluginDir, GUARD_DIR);
  const key = pathKey(env);
  return {
    [key]: [path.join(guard, "bin"), env[key]].filter(Boolean).join(path.delimiter),
    BASH_ENV: path.join(guard, "env.sh").replaceAll("\\", "/"),
    ...(env.BASH_ENV ? { [USER_BASH_ENV]: env.BASH_ENV } : {}),
  };
}

/** Takes the guard out of an environment, for a daemon that a worker of a night brought up. */
export function dropNightGuard(env: NodeJS.ProcessEnv): void {
  const key = pathKey(env);
  const entries = env[key]?.split(path.delimiter);
  const kept = entries?.filter((entry) => !entry.replaceAll("\\", "/").endsWith(`/${GUARD_DIR}/bin`));
  if (entries && kept && kept.length < entries.length) env[key] = kept.join(path.delimiter);
  if (env.BASH_ENV?.endsWith(`/${GUARD_DIR}/env.sh`)) {
    if (env[USER_BASH_ENV]) env.BASH_ENV = env[USER_BASH_ENV];
    else delete env.BASH_ENV;
  }
  delete env[USER_BASH_ENV];
}

/** What the program itself said, in one line that is safe to show. */
function reason(error: unknown): string {
  const { stderr, message } = error as { stderr?: unknown; message?: string };
  const lines = `${typeof stderr === "string" ? stderr : ""}\n${message ?? String(error)}`.split("\n").map((line) => line.trim());
  const line = lines.find((text) => text && !/^warning/i.test(text)) ?? "no reason given";
  return line.replace(/\/\/[^/@\s]+@/g, "//").slice(0, 200);
}

/** Runs a check. Gives up on time even when a child, such as ssh, keeps the output open. */
async function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  const abort = new AbortController();
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    abort.abort();
    timeout.reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)} seconds`));
  }, timeoutMs);
  try {
    const running = execFileAsync(file, args, {
      cwd,
      signal: abort.signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
    });
    return (await Promise.race([running, timeout.promise])).stdout.trim();
  } finally {
    clearTimeout(timer);
  }
}

/** What would leave the human without pull requests in the morning, tried from where the workers run. */
async function checkRemote(cwd: string, timeoutMs: number): Promise<string[]> {
  let remotes: string[];
  try {
    remotes = (await run("git", ["remote"], cwd, timeoutMs)).split("\n").filter(Boolean);
  } catch (error) {
    return [`This is not a git repository the daemon can use, so nothing can be pushed: ${reason(error)}`];
  }
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) return ["The repository has no remote: the work stays on local branches."];

  const push = async (): Promise<string[]> => {
    try {
      // --no-verify: the user's own pre-push hook may run a whole test suite.
      await run("git", ["push", "--dry-run", "--no-verify", remote, "HEAD:refs/heads/chore/codedeck-night-check"], cwd, timeoutMs);
      return [];
    } catch (error) {
      return [`A push to ${remote} does not work from the daemon, so the work stays on local branches: ${reason(error)}`];
    }
  };
  const pullRequests = async (): Promise<string[]> => {
    try {
      if (!/github\.com[:/]/i.test(await run("git", ["remote", "get-url", remote], cwd, timeoutMs))) return [];
      await run("gh", ["api", "repos/{owner}/{repo}", "--silent"], cwd, timeoutMs);
      return [];
    } catch (error) {
      const missing = (error as { code?: unknown }).code === "ENOENT";
      return [`gh does not work from the daemon, so there will be no pull requests: ${missing ? "gh is not installed" : reason(error)}`];
    }
  };
  return (await Promise.all([push(), pullRequests()])).flat();
}

export interface NightCheck {
  cwd: string;
  tiers: { orchestrator: readonly RoleTier[]; general: readonly RoleTier[] };
  codexSandbox: CodexSandbox | undefined;
}

/** What the human should know before going to sleep. Empty when all is well. */
export async function checkNight({ cwd, tiers, codexSandbox }: NightCheck, timeoutMs = CHECK_TIMEOUT_MS): Promise<string[]> {
  const warnings = await checkRemote(cwd, timeoutMs);
  if (codexSandbox === "danger-full-access") return warnings;
  const onCodex = (role: readonly RoleTier[]) => role.some((tier) => tier.harness === "codex");
  const fix = "Change the sandbox or the harness with `codedeck setup`.";
  if (onCodex(tiers.orchestrator)) {
    warnings.push(`The orchestrator may run on codex, whose sandbox keeps it from reaching CodeDeck: it could not dispatch any work. ${fix}`);
  }
  if (onCodex(tiers.general)) {
    warnings.push(`Workers may run on codex, whose sandbox keeps them from committing in a worktree and from pushing. ${fix}`);
  }
  return warnings;
}
