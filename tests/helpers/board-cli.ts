import { Command } from "commander";
import { afterEach, beforeEach, vi } from "vitest";

export const ensureDaemonStarted = vi.fn(async () => {});
export const request = vi.fn();
export const resolveProjectArg = vi.fn();

vi.mock("../../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = ensureDaemonStarted;
    request = request;
  },
}));

vi.mock("../../src/git/project.js", () => ({
  resolveProjectArg: (...args: unknown[]) => resolveProjectArg(...args),
}));

const board = await import("../../src/cli/commands/board.js");
export const resolveAuthor = board.resolveAuthor;

export const card = {
  id: 7,
  project: "/project",
  title: "Login flow",
  stage: "backlog",
  column: "backlog",
  attention: false,
  ref: null,
  revision: 0,
  archived: false,
  createdAt: "2026-12-19T12:00:00.000Z",
  updatedAt: "2026-12-19T12:00:00.000Z",
  sessions: [],
};

export function runProgram(argv: string[]) {
  const program = new Command();
  program.exitOverride();
  board.registerBoardCommand(program);
  return program.parseAsync(["node", "codedeck", "board", ...argv], { from: "node" });
}

/** What the command printed in the current test; both are emptied before each one. */
export const logs: string[] = [];
export const errors: string[] = [];

/** Registers the per-test reset of the mocks, the captured output, the exit code and the session id. */
export function useBoardCli(): void {
  const originalExitCode = process.exitCode;
  const originalSessionId = process.env.CODEDECK_SESSION_ID;

  beforeEach(() => {
    process.exitCode = undefined;
    delete process.env.CODEDECK_SESSION_ID;
    logs.length = 0;
    errors.length = 0;
    ensureDaemonStarted.mockClear();
    request.mockReset();
    resolveProjectArg.mockReset();
    resolveProjectArg.mockImplementation(async (target: string) => `resolved:${target}`);
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    if (originalSessionId === undefined) delete process.env.CODEDECK_SESSION_ID;
    else process.env.CODEDECK_SESSION_ID = originalSessionId;
    vi.restoreAllMocks();
  });
}
