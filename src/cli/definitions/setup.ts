// Cheap definition of `setup`: the CLI registers it on every start, so it
// must not load the drivers, the picker or the web console. Those load when
// the command runs.
import type { Command } from "commander";
import type { SetupCommandDependencies } from "../commands/setup.js";

export function registerSetupCommand(program: Command, dependencies: SetupCommandDependencies = {}): void {
  program
    .command("setup")
    .description("Choose the harness and model each agent should run on")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .option("--refresh", "ignore the cached catalog and rediscover")
    .option("--tui", "use the frozen terminal setup wizard")
    .option("--port <n>", "port for a new console (default: web.port from config, else 7777)")
    .option("--no-open", "print the setup URL without opening a browser")
    .option("--non-interactive", "run setup without the picker")
    .option("--json", "output one machine-readable envelope")
    .option("--dry-run", "show the proposed config without writing it")
    .option(
      "--bind [binding]",
      "bind a role to a harness and model",
      (value: string | true, previous: Array<string | true> = []) => [...previous, value],
      [],
    )
    .action(async (opts: Record<string, unknown>, command: Command) => {
      const { commandTokens, executeSetupAction } = await import("../commands/setup.js");
      const result = await executeSetupAction(commandTokens(opts, command), dependencies);
      process.exitCode = result.code;
    });
}
