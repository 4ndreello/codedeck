import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCliProgram, exitCodeForCliError, overrideCliExits } from "../src/cli/index.js";

// README "Exit codes": 1 means the task failed and 3 covers usage and infra
// errors, so a mistyped command line must never exit 1.

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function exitCodeFor(args: string[]): Promise<number> {
  const program = overrideCliExits(createCliProgram());
  try {
    await program.parseAsync(["node", "codedeck", ...args]);
  } catch (err) {
    return exitCodeForCliError(err);
  }
  throw new Error(`expected "${args.join(" ")}" to end the parse`);
}

describe("CLI exit codes", () => {
  it("exits 3 for an unknown option", async () => {
    expect(await exitCodeFor(["run", "x", "--agnet", "claude"])).toBe(3);
  });

  it("exits 3 for a missing argument", async () => {
    expect(await exitCodeFor(["run"])).toBe(3);
    expect(await exitCodeFor(["wait"])).toBe(3);
  });

  it("exits 3 for an unknown command", async () => {
    expect(await exitCodeFor(["bogus"])).toBe(3);
  });

  it("reaches nested subcommands", async () => {
    expect(await exitCodeFor(["board", "add"])).toBe(3);
  });

  it("exits 3 when help is shown as an error for a missing command", async () => {
    expect(await exitCodeFor([])).toBe(3);
    expect(await exitCodeFor(["board"])).toBe(3);
    expect(await exitCodeFor(["claims"])).toBe(3);
  });

  it("exits 0 for --help and --version", async () => {
    expect(await exitCodeFor(["--help"])).toBe(0);
    expect(await exitCodeFor(["run", "--help"])).toBe(0);
    expect(await exitCodeFor(["--version"])).toBe(0);
  });

  it("exits 3 for an unexpected error, never 1", () => {
    expect(exitCodeForCliError(new Error("daemon unavailable"))).toBe(3);
    expect(exitCodeForCliError("boom")).toBe(3);
  });
});
