// Cheap definition of `review`: the CLI registers it on every start, so it
// must not load the web server. That loads when the command runs.
import type { Command } from "commander";
import type { ReviewCommandDependencies, ReviewCommandOptions } from "../commands/review.js";

export function registerReviewCommand(program: Command, dependencies: ReviewCommandDependencies = {}): void {
  program
    .command("review")
    .description("Open a local review of the current git changes")
    .option("--port <n>", "port for a new console (default: web.port from config, else 7777)")
    .option("--no-open", "print the review URL without opening a browser")
    .action(async (opts: ReviewCommandOptions) => {
      const [{ parseOptionalWebPort }, { launchWebPage }] = await Promise.all([
        import("../../web/server.js"),
        import("../web-launch.js"),
      ]);
      let port: number | undefined;
      try {
        port = parseOptionalWebPort(opts.port);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
        return;
      }

      const code = await (dependencies.launch ?? launchWebPage)({
        path: "/review",
        query: { repo: process.cwd() },
        title: "CodeDeck review",
        port,
        open: opts.open !== false,
      });
      if (code !== 0) process.exitCode = code;
    });
}
