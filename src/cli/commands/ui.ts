import { isIP } from "node:net";
import type { Command } from "commander";
import { createReviewRoutes } from "./review.js";
import { fetchUsageQuery } from "./usage.js";
import { createBoardRoutes, type BoardRoutesOptions } from "../../web/board-routes.js";
import { createSetupRoutes, type SetupRoutesDependencies } from "../../web/setup-routes.js";
import { parseOptionalWebPort, type WebRoute } from "../../web/server.js";
import { createUsageRoutes, type UsageRoutesOptions } from "../../web/usage-routes.js";
import { createSessionsRoutes, type SessionsRoutesOptions } from "../../web/sessions-routes.js";
import { createNowLoader, createNowRoutes, type NowDependencies } from "../../web/now-routes.js";
import { createShellRoutes, type ShellRoutesOptions } from "../../web/shell-routes.js";
import { createSessionActionRoutes } from "../../web/session-actions-routes.js";
import { createFontRoutes } from "../../web/font-routes.js";
import { renderNowPage } from "../../web/now-page.js";
import { renderRunsPage } from "../../web/runs-page.js";
import { launchWebPage } from "../web-launch.js";

export interface UiCommandOptions {
  port?: string;
  host?: string;
  open?: boolean;
}

export interface UiRoutesDependencies {
  setup?: SetupRoutesDependencies;
  usage?: UsageRoutesOptions;
  sessions?: SessionsRoutesOptions;
  board?: BoardRoutesOptions;
  /** Extra sources of the Now snapshot; sessions and events default to the ones in `sessions`. */
  now?: NowDependencies;
  shell?: Omit<ShellRoutesOptions, "loadNow">;
  /** Sends a request to the daemon for the send, stop and dismiss routes. */
  daemonRequest?: Parameters<typeof createSessionActionRoutes>[0];
  fontDir?: string;
}

export interface UiCommandDependencies {
  launch?: typeof launchWebPage;
}

function page(path: string, render: () => string): WebRoute {
  return {
    path,
    kind: "page",
    handler: (_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(render());
    },
  };
}

export function createUiRoutes(dependencies: UiRoutesDependencies = {}): WebRoute[] {
  // One loader for /api/now, /api/shell and /api/sessions, so the three share
  // the per-session cache of last messages and diffs.
  const loadNow = createNowLoader({
    listSessions: dependencies.sessions?.listSessions,
    recentEvents: dependencies.sessions?.recentEvents,
    now: dependencies.sessions?.now,
    ...dependencies.now,
  });
  const sessionsRedirect: WebRoute = {
    path: "/sessions",
    kind: "page",
    handler: (_request, response) => {
      response.writeHead(303, { Location: "/runs" });
      response.end();
    },
  };
  return [
    page("/", renderNowPage),
    page("/runs", renderRunsPage),
    sessionsRedirect,
    ...createSessionsRoutes({ ...dependencies.sessions, loadNow }).filter((route) => route.path !== "/sessions"),
    ...createNowRoutes(loadNow),
    ...createShellRoutes({ ...dependencies.shell, loadNow }),
    // An accepted action changes what the next poll must show: drop the reused snapshot.
    ...createSessionActionRoutes(dependencies.daemonRequest, loadNow.invalidate),
    ...createBoardRoutes(dependencies.board),
    ...createFontRoutes(dependencies.fontDir),
    ...createReviewRoutes().filter((route) => route.path !== "/"),
    ...createSetupRoutes(dependencies.setup),
    ...createUsageRoutes(dependencies.usage ?? { fetchUsageQuery }),
  ];
}

export function registerUiCommand(program: Command, dependencies: UiCommandDependencies = {}): void {
  program
    .command("ui")
    .description("Open the local CodeDeck console")
    .option("--port <n>", "port for a new console (default: web.port from config, else 7777)")
    .option("--host <addr>", "IP address for the console to bind")
    .option("--no-open", "print the console URL without opening a browser")
    .action(async (opts: UiCommandOptions) => {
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
