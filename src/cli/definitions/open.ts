// Cheap definition of `open`: the CLI registers it on every start, so it must
// not load the launchers, drivers and runtime. Those load when the command runs.
import type { Command } from "commander";
import type { OpenFlags } from "../../open/contract.js";
import { DEFAULT_MODEL } from "../../open/launchers/claude-defaults.js";
import { REASONING_EFFORTS } from "../../core/driver.js";
import { ROLES, type Role } from "../../core/roles.js";

export const DEFAULT_ROLE: Role = "orchestrator";

export function registerOpenCommand(program: Command): void {
  program
    .command("open [role]")
    .description(`Open a configured agent session (roles: ${ROLES.join(" | ")}, default: ${DEFAULT_ROLE}, 3-letter prefixes accepted)`)
    .option("--model <model>", `model to use (default: ${DEFAULT_MODEL})`)
    .option("--effort <level>", `reasoning effort (${REASONING_EFFORTS.join(" | ")}, required unless the role binds one; optional on opencode)`)
    .option("--autocompact [value]", "native auto-compact: Claude window size is auto or 100000-1000000 tokens; OpenCode toggles its native setting")
    .option("--no-autocompact", "disable native auto-compaction in Claude and OpenCode")
    .option("--resume <session>", "resume an interactive session")
    .option("--worktree", "open the session in an isolated git worktree")
    .option("--no-worktree", "open in the current directory without asking")
    .option("--no-bypass", "do not skip Claude Code permission prompts")
    .option("--no-theme", "keep only the CodeDeck status line, without the theme or the renderer")
    .option("--no-pty", "do not run the session under a pty, which also drops the automatic rename")
    .allowUnknownOption()
    .action(async (roleArg: string | undefined, opts: OpenFlags, command: Command) => {
      const { runOpenCommand } = await import("../commands/open.js");
      await runOpenCommand(roleArg, opts, command);
    });
}
