import path from "node:path";
import type { RoleTier } from "../config/config.js";
import type { CodexSandbox } from "../core/driver.js";
import { resolveCommand } from "../utils/command.js";
import { execFileAsync } from "../utils/exec.js";

/** For the whole check: the CLI waits 15 seconds for `night.start`. */
export const CHECK_TIMEOUT_MS = 8000;
const GUARD_DIR = "night-guard";
const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"];

/**
 * What a session of a night in progress gets on top of the daemon's
 * environment: `git`, `gh` and the package managers behind plugin/night-guard.
 * Nothing on Windows, where PowerShell would find a shell script it cannot run
 * before the real command.
 */
export function nightGuardEnv(
  pluginDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform === "win32") return {};
  const guard = path.join(pluginDir, GUARD_DIR);
  // One directory each, because `command -v pnpm` must not find a pnpm that is
  // not installed. git and gh always: a login profile may bring one of its own.
  const tools = ["git", "gh", ...PACKAGE_MANAGERS.filter((tool) => resolveCommand(tool, { env, platform }))];
  const dirs = tools.map((tool) => path.join(guard, "bin", tool)).join(path.delimiter);
  return {
    PATH: [dirs, env.PATH].filter(Boolean).join(path.delimiter),
    CODEDECK_NIGHT_PATH: dirs,
    BASH_ENV: path.join(guard, "env.sh"),
    // The user's own, which env.sh reads too.
    ...(env.BASH_ENV ? { CODEDECK_NIGHT_BASH_ENV: env.BASH_ENV } : {}),
  };
}

/** Takes the guard out of an environment, for a daemon that a worker of a night brought up. */
export function dropNightGuard(env: NodeJS.ProcessEnv): void {
  if (env.CODEDECK_NIGHT_PATH === undefined) return;
  const guard = env.CODEDECK_NIGHT_PATH.split(path.delimiter);
  env.PATH = (env.PATH ?? "").split(path.delimiter).filter((dir) => !guard.includes(dir)).join(path.delimiter);
  if (env.CODEDECK_NIGHT_BASH_ENV) env.BASH_ENV = env.CODEDECK_NIGHT_BASH_ENV;
  else delete env.BASH_ENV;
  delete env.CODEDECK_NIGHT_PATH;
  delete env.CODEDECK_NIGHT_BASH_ENV;
  // What guard.sh leaves to itself.
  delete env.CODEDECK_NIGHT_SEEN;
}

/** What the program itself said, in one line that is safe to show. */
function reason(error: unknown): string {
  const { stderr, message } = error as { stderr?: unknown; message?: string };
  const lines = `${typeof stderr === "string" ? stderr : ""}\n${message ?? String(error)}`.split("\n").map((line) => line.trim());
  const line = lines.find((text) => text && !/^(\*\*|warning)/i.test(text)) ?? "no reason given";
  return line.replace(/\/\/[^/@\s]+@/g, "//").slice(0, 200);
}

/** Runs a check. Gives up on time even when a child, such as ssh, keeps the output open. */
async function run(file: string, args: string[], cwd: string, deadline: number): Promise<string> {
  const abort = new AbortController();
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    abort.abort();
    timeout.reject(new Error("no answer in time"));
  }, Math.max(0, deadline - Date.now()));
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
async function checkRemote(cwd: string, deadline: number): Promise<string[]> {
  let remotes: string[];
  try {
    remotes = (await run("git", ["remote"], cwd, deadline)).split("\n").filter(Boolean);
  } catch (error) {
    return [`This is not a git repository the daemon can use, so nothing can be pushed: ${reason(error)}`];
  }
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) return ["The repository has no remote: the work stays on local branches."];

  const push = async (): Promise<string[]> => {
    try {
      // --no-verify: the user's own pre-push hook may run a whole test suite.
      await run("git", ["push", "--dry-run", "--no-verify", remote, "HEAD:refs/heads/chore/codedeck-night-check"], cwd, deadline);
      return [];
    } catch (error) {
      return [`A push to ${remote} does not work from the daemon, so the work stays on local branches: ${reason(error)}`];
    }
  };
  const pullRequests = async (): Promise<string[]> => {
    try {
      if (!/github\.com[:/]/i.test(await run("git", ["remote", "get-url", remote], cwd, deadline))) return [];
      await run("gh", ["api", "repos/{owner}/{repo}", "--silent"], cwd, deadline);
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
  const warnings = await checkRemote(cwd, Date.now() + timeoutMs);
  if (process.platform === "win32") {
    warnings.push("On Windows nothing enforces the limits of the night: the agents only have the contract. Protect the default branch.");
  }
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
