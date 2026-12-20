// Cheap definition of `ui`: the CLI registers it on every start, so it must
// not load the web console. The console modules load when the command runs.
import { isIP } from "node:net";
import type { Command } from "commander";
import type { UiCommandDependencies, UiCommandOptions } from "../commands/ui.js";

export function registerUiCommand(program: Command, dependencies: UiCommandDependencies = {}): void {
  program
    .command("ui")
    .description("Open the local CodeDeck console")
    .option("--port <n>", "port for a new console (default: web.port from config, else 7777)")
    .option("--host <addr>", "IP address for the console to bind")
    .option("--no-open", "print the console URL without opening a browser")
    .action(async (opts: UiCommandOptions) => {
      const [{ parseOptionalWebPort }, { launchWebPage }] = await Promise.all([
        import("../../web/server.js"),
        import("../web-launch.js"),
      ]);
      if (opts.host !== undefined && isIP(opts.host) === 0) {
        console.error("--host must be an IP address");
        process.exitCode = 1;
        return;
      }

      let port: number | undefined;
      try {
        port = parseOptionalWebPort(opts.port);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
        return;
      }

      const code = await (dependencies.launch ?? launchWebPage)({
        path: "/",
        title: "CodeDeck UI",
        port,
        ...(opts.host === undefined ? {} : { host: opts.host }),
        open: opts.open !== false,
      });
      if (code !== 0) process.exitCode = code;
    });
}
