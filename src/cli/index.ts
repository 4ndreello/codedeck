#!/usr/bin/env node
import { Command } from "commander";
import { enableCompileCache } from "node:module";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { registerRunCommand } from "./commands/run.js";
import { registerPsCommand } from "./commands/ps.js";
import { registerClaimsCommand } from "./commands/claims.js";
import { registerBoardCommand } from "./commands/board.js";
import { registerShowCommand } from "./commands/show.js";
import { registerRenameCommand } from "./commands/rename.js";
import { registerLogsCommand } from "./commands/logs.js";
import { registerWaitCommand } from "./commands/wait.js";
import { registerSendCommand } from "./commands/send.js";
import { registerStopCommand } from "./commands/stop.js";
import { registerDoneCommand } from "./commands/done.js";
import { registerDiffCommand } from "./commands/diff.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerServiceCommand } from "./commands/service.js";
import { registerModelsCommand } from "./commands/models.js";
import { registerOpenCommand } from "./definitions/open.js";
import { registerSetupCommand } from "./definitions/setup.js";
import { registerUsageCommand } from "./commands/usage.js";
import { registerReviewCommand } from "./definitions/review.js";
import { registerUiCommand } from "./definitions/ui.js";
import { getCliInvocation, getCliName } from "./cli-name.js";
import { getPaths } from "../config/paths.js";

// Commands load their heavy modules on demand (src/cli/definitions/), and the
// compile cache keeps those loads cheap on the next run. The static imports
// above are compiled before this runs, so only on-demand loads benefit. The
// cache lives under CodeDeck's own dir rather than Node's default in the
// shared temp directory, where another local user could plant entries that
// this CLI would then load.
if (isCliEntryPoint()) {
  try {
    enableCompileCache?.(path.join(getPaths().cacheDir, "compile"));
  } catch {
    // A cache that cannot be enabled only costs speed.
  }
}

function getVersion(): string {
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export function createCliProgram(): Command {
  const program = new Command();

  // CODEDECK_CLI_NAME renames the tool (for example a `codedeck-dev`
  // alias), so the help below shows that name instead of `npx codedeck`.
  const cliName = getCliName();
  const cli = getCliInvocation();

  program
    .name(cliName)
    .description("CodeDeck — local runtime for coding agents\nManage Claude, Codex, OpenCode, OMP, Antigravity and Grok through a single session interface")
    .version(getVersion())
    .helpOption("-h, --help", "display help for command")
    .showHelpAfterError("(add --help for details)")
    .showSuggestionAfterError(true)
    .addHelpText("after", `
Examples:
  $ ${cli} run "implement authentication" --agent claude --worktree
  $ ${cli} run "fix the tests" --agent codex --bg
  $ ${cli} wait a83f
  $ ${cli} ps
  $ ${cli} ps --json
  $ ${cli} show a83f
  $ ${cli} rename a83f "fix auth tests"
  $ ${cli} logs a83f --follow
  $ ${cli} logs a83f --json
  $ ${cli} send a83f "add tests"
  $ ${cli} stop a83f
  $ ${cli} diff a83f --stat
  $ ${cli} doctor
  $ ${cli} models
  $ ${cli} models codex
  $ ${cli} models --search sonnet

Recommended flow:
  $ ${cli} run "task"                 # blocks and follows logs
  $ ${cli} run "task" --bg --json     # starts in background
  $ ${cli} wait <id>                  # waits without ps/show loop
  $ ${cli} logs <id> --follow         # inspect progress
  $ ${cli} review                       # review current git changes in the browser

Run '${cli} <command> --help' for command-specific options.
Docs: https://github.com/4ndreello/codedeck
`);

  registerRunCommand(program);
  registerPsCommand(program);
  registerClaimsCommand(program);
  registerBoardCommand(program);
  registerShowCommand(program);
  registerRenameCommand(program);
  registerLogsCommand(program);
  registerWaitCommand(program);
  registerSendCommand(program);
  registerStopCommand(program);
  registerDoneCommand(program);
  registerDiffCommand(program);
  registerDoctorCommand(program);
  registerServiceCommand(program);
  registerModelsCommand(program);
  registerOpenCommand(program);
  registerSetupCommand(program);
  registerUsageCommand(program);
  registerReviewCommand(program);
  registerUiCommand(program);

  // Make `codedeck help` behave like `codedeck --help`.
  program.command("help", { hidden: true }).action(() => program.outputHelp());
  return program;
}

function isCliEntryPoint(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    return realpathSync(entryPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entryPath) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isCliEntryPoint()) {
  createCliProgram().parseAsync(process.argv).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
