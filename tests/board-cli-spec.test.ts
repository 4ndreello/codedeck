import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ensureDaemonStarted = vi.fn(async () => {});
const request = vi.fn();
const { resolveProjectArg } = vi.hoisted(() => ({ resolveProjectArg: vi.fn() }));
const { stdinText } = vi.hoisted(() => ({ stdinText: { value: "" } }));

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = ensureDaemonStarted;
    request = request;
  },
}));

vi.mock("../src/git/project.js", () => ({ resolveProjectArg }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    default: { ...actual.default, readFileSync: actual.readFileSync },
    readFileSync: (target: unknown, encoding?: unknown) =>
      target === 0
        ? stdinText.value
        : (actual.readFileSync as (t: unknown, e?: unknown) => unknown)(target, encoding),
  };
});

const { registerBoardCommand } = await import("../src/cli/commands/board.js");

const card = {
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

function runProgram(argv: string[]) {
  const program = new Command();
  program.exitOverride();
  registerBoardCommand(program);
  return program.parseAsync(["node", "codedeck", "board", ...argv], { from: "node" });
}

let logs: string[];
let errors: string[];
let dir: string;
const originalExitCode = process.exitCode;
const originalSessionId = process.env.CODEDECK_SESSION_ID;

beforeEach(() => {
  process.exitCode = undefined;
  delete process.env.CODEDECK_SESSION_ID;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-cli-spec-"));
  stdinText.value = "";
  logs = [];
  errors = [];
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
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function writeSpecFile(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

describe("board spec", () => {
  it("sends the file contents byte for byte", async () => {
    const body = "line one\r\nline two\n\tindented é\n";
    request.mockResolvedValue({ card: { ...card, revision: 1 }, revision: 1, changed: true });

    await runProgram(["spec", "7", "--file", writeSpecFile("spec.md", body), "--json"]);

    expect(request).toHaveBeenCalledWith("board.spec", { cardId: 7, body, author: "human" });
    expect(JSON.parse(logs[0]!)).toMatchObject({ revision: 1, changed: true });
  });

  it("reads stdin when the input is -", async () => {
    const body = "from stdin é\n";
    stdinText.value = body;
    request.mockResolvedValue({ card: { ...card, revision: 1 }, revision: 1, changed: true });

    await runProgram(["spec", "7", "-"]);

    expect(request).toHaveBeenCalledWith("board.spec", { cardId: 7, body, author: "human" });
  });

  it("fails with INVALID_SPEC_INPUT when both --file and - are given, before any request", async () => {
    await runProgram(["spec", "7", "-", "--file", "ignored.md", "--json"]);

    expect(ensureDaemonStarted).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(JSON.parse(errors[0]!)).toMatchObject({ error: { code: "INVALID_SPEC_INPUT" } });
    expect(process.exitCode).toBe(1);
  });

  it("fails with INVALID_SPEC_INPUT when neither --file nor - is given, before any request", async () => {
    await runProgram(["spec", "7"]);

    expect(ensureDaemonStarted).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(errors[0]).toContain("INVALID_SPEC_INPUT");
    expect(process.exitCode).toBe(1);
  });

  it("fails with SPEC_UNREADABLE for a missing file, before any request", async () => {
    await runProgram(["spec", "7", "--file", path.join(dir, "missing.md"), "--json"]);

    expect(ensureDaemonStarted).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(JSON.parse(errors[0]!)).toMatchObject({ error: { code: "SPEC_UNREADABLE" } });
    expect(process.exitCode).toBe(1);
  });
});

describe("board add with a spec", () => {
  it("creates the card and revision 1 from --spec-file", async () => {
    const body = "initial spec\n";
    request.mockResolvedValue({ card: { ...card, revision: 1 } });

    await runProgram(["add", "Login flow", "--spec-file", writeSpecFile("initial.md", body)]);

    expect(request).toHaveBeenCalledWith(
      "board.add",
      expect.objectContaining({ title: "Login flow", spec: body, author: "human" }),
    );
  });

  it("creates the card and revision 1 from stdin with --spec -", async () => {
    stdinText.value = "from stdin";
    request.mockResolvedValue({ card: { ...card, revision: 1 } });

    await runProgram(["add", "Login flow", "--spec", "-"]);

    expect(request).toHaveBeenCalledWith(
      "board.add",
      expect.objectContaining({ spec: "from stdin" }),
    );
  });

  it("fails with INVALID_SPEC_INPUT when both --spec-file and --spec are given", async () => {
    await runProgram(["add", "Login flow", "--spec-file", "a.md", "--spec", "-"]);

    expect(request).not.toHaveBeenCalled();
    expect(errors[0]).toContain("INVALID_SPEC_INPUT");
    expect(process.exitCode).toBe(1);
  });
});

describe("board show --revision", () => {
  it.each(["0", "-1", "abc"])("rejects revision %s with REVISION_NOT_FOUND", async (revision) => {
    await runProgram(["show", "7", "--revision", revision, "--json"]);

    expect(JSON.parse(errors[0]!).error.code).toBe("REVISION_NOT_FOUND");
    expect(process.exitCode).toBe(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("asks for the revision and prints its text", async () => {
    request.mockResolvedValue({ card: { ...card, revision: 2 }, spec: "first text" });

    await runProgram(["show", "7", "--revision", "1"]);

    expect(request).toHaveBeenCalledWith("board.get", { cardId: 7, revision: 1 });
    expect(logs).toContain("first text");
    expect(logs).toContain("revision: 1");
  });

  it("prints the revision text under --json", async () => {
    request.mockResolvedValue({ card: { ...card, revision: 2 }, spec: "first text" });

    await runProgram(["show", "7", "--revision", "1", "--json"]);

    expect(JSON.parse(logs[0]!)).toEqual({ card: { ...card, revision: 2 }, spec: "first text" });
  });

  it("reads back byte for byte what was written from a file and from stdin", async () => {
    const fileBody = "file body\r\né\n";
    const stdinBody = "stdin body\r\né\n";
    const revisions = new Map<number, string>();
    request.mockImplementation(async (method: string, params: any) => {
      if (method === "board.spec") {
        revisions.set(revisions.size + 1, params.body);
        return {
          card: { ...card, revision: revisions.size },
          revision: revisions.size,
          changed: true,
        };
      }
      const revision = params.revision ?? revisions.size;
      return { card: { ...card, revision: revisions.size }, spec: revisions.get(revision) ?? null };
    });

    await runProgram(["spec", "7", "--file", writeSpecFile("file.md", fileBody)]);
    stdinText.value = stdinBody;
    await runProgram(["spec", "7", "-"]);

    logs = [];
    await runProgram(["show", "7", "--json"]);
    expect(JSON.parse(logs[0]!).spec).toBe(stdinBody);

    logs = [];
    await runProgram(["show", "7", "--revision", "1", "--json"]);
    expect(JSON.parse(logs[0]!).spec).toBe(fileBody);
  });
});

describe("author precedence on board writes", () => {
  it.each([
    ["move", "7", "review"],
    ["spec", "7", "-"],
    ["edit", "7", "--title", "New"],
    ["archive", "7"],
    ["note", "7", "Note"],
  ])("uses flag, environment and human for %s", async (...argv) => {
    request.mockResolvedValue({ card, revision: 1, changed: true, event: {} });
    for (const [env, flag, author] of [
      [" env-session ", " flag-session ", "flag-session"],
      [" env-session ", " ", "env-session"],
      [" env-session ", undefined, "env-session"],
      [" ", undefined, "human"],
      [undefined, undefined, "human"],
    ] as const) {
      if (env === undefined) delete process.env.CODEDECK_SESSION_ID;
      else process.env.CODEDECK_SESSION_ID = env;
      request.mockClear();
      await runProgram([...argv, ...(flag === undefined ? [] : ["--session", flag])]);
      expect(request).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledWith(
        `board.${argv[0]}`, expect.objectContaining({ author }),
      );
      expect(process.exitCode).toBeUndefined();
    }
  });
});

it("rejects an unreadable add spec file before contacting the daemon", async () => {
  await runProgram(["add", "Card", "--spec-file", path.join(dir, "missing.md"), "--json"]);
  expect(ensureDaemonStarted).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(JSON.parse(errors[0]!).error.code).toBe("SPEC_UNREADABLE");
  expect(process.exitCode).toBe(1);
});
