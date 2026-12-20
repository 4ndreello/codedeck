import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ensureDaemonStarted = vi.fn(async () => {});
const request = vi.fn();
const { resolveProjectArg } = vi.hoisted(() => ({ resolveProjectArg: vi.fn() }));

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = ensureDaemonStarted;
    request = request;
  },
}));

vi.mock("../src/git/project.js", () => ({ resolveProjectArg }));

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
const originalExitCode = process.exitCode;
const originalSessionId = process.env.CODEDECK_SESSION_ID;

beforeEach(() => {
  process.exitCode = undefined;
  delete process.env.CODEDECK_SESSION_ID;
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
  vi.restoreAllMocks();
});

describe("board note", () => {
  it("sends the note with the author and prints one JSON object", async () => {
    const event = {
      seq: 2,
      cardId: 7,
      type: "note",
      author: "human",
      createdAt: "2026-12-19T12:00:00.000Z",
      data: { text: "Waiting on design" },
    };
    request.mockResolvedValue({ event });

    await runProgram(["note", "7", "  Waiting on design  ", "--json"]);

    expect(request).toHaveBeenCalledWith("board.note", {
      cardId: 7,
      text: "  Waiting on design  ",
      author: "human",
    });
    expect(JSON.parse(logs[0]!)).toEqual({ event });
  });

  it("attributes the note to the CODEDECK_SESSION_ID and shows it in board log --json", async () => {
    const events = [
      {
        seq: 1,
        cardId: 7,
        type: "created",
        author: "human",
        createdAt: "2026-12-19T12:00:00.000Z",
        data: {},
      },
      {
        seq: 2,
        cardId: 7,
        type: "note",
        author: "session-a",
        createdAt: "2026-12-19T12:01:00.000Z",
        data: { text: "Waiting on design" },
      },
    ];
    process.env.CODEDECK_SESSION_ID = "session-a";
    request.mockImplementation(async (method: string) => {
      if (method === "board.note") return { event: events[1] };
      return { log: events };
    });

    await runProgram(["note", "7", "Waiting on design"]);
    await runProgram(["log", "7", "--json"]);

    expect(request).toHaveBeenCalledWith(
      "board.note",
      expect.objectContaining({ author: "session-a" }),
    );
    expect(JSON.parse(logs[1]!).log[1]).toMatchObject({
      type: "note",
      author: "session-a",
      data: { text: "Waiting on design" },
    });
  });

  it("writes the error envelope under --json when the card is archived", async () => {
    request.mockRejectedValue(
      Object.assign(new Error('Card "7" is archived'), { code: "CARD_ARCHIVED" }),
    );

    await runProgram(["note", "7", "text", "--json"]);

    expect(JSON.parse(errors[0]!)).toEqual({
      error: { code: "CARD_ARCHIVED", message: 'Card "7" is archived' },
    });
    expect(process.exitCode).toBe(1);
  });
});

describe("board archive", () => {
  it("archives and prints the card under --json", async () => {
    request.mockResolvedValue({ card: { ...card, archived: true } });

    await runProgram(["archive", "7", "--json"]);

    expect(request).toHaveBeenCalledWith("board.archive", {
      cardId: 7,
      archived: true,
      author: "human",
    });
    expect(JSON.parse(logs[0]!).card.archived).toBe(true);
  });

  it("restores with --undo", async () => {
    request.mockResolvedValue({ card });

    await runProgram(["archive", "7", "--undo"]);

    expect(request).toHaveBeenCalledWith("board.archive", {
      cardId: 7,
      archived: false,
      author: "human",
    });
    expect(logs).toEqual(["Restored card #7"]);
  });

  it("prints the code when archiving is refused", async () => {
    request.mockRejectedValue(
      Object.assign(new Error('Card "7" has active sessions'), {
        code: "CARD_HAS_ACTIVE_SESSIONS",
      }),
    );

    await runProgram(["archive", "7"]);

    expect(errors[0]).toContain("CARD_HAS_ACTIVE_SESSIONS");
    expect(process.exitCode).toBe(1);
  });
});

describe("board list --archived", () => {
  it("asks for archived cards and marks them in the printed line", async () => {
    request.mockResolvedValue({
      cards: [card, { ...card, id: 8, title: "Old flow", archived: true }],
    });

    await runProgram(["list", "--archived"]);

    expect(request).toHaveBeenCalledWith("board.list", {
      project: `resolved:${process.cwd()}`,
      archived: true,
    });
    expect(logs).toEqual([
      "#7 Login flow stage=backlog column=backlog attention=no ref=- sessions=0",
      "#8 Old flow stage=backlog column=backlog attention=no ref=- sessions=0 [archived]",
    ]);
  });

  it("sends archived false by default", async () => {
    request.mockResolvedValue({ cards: [] });

    await runProgram(["list"]);

    expect(request).toHaveBeenCalledWith("board.list", { project: expect.any(String) });
  });
});

describe("board ref", () => {
  it("passes --ref on add", async () => {
    request.mockResolvedValue({ card: { ...card, ref: "LINEAR-1" } });

    await runProgram(["add", "Login flow", "--ref", "LINEAR-1"]);

    expect(request).toHaveBeenCalledWith(
      "board.add",
      expect.objectContaining({ ref: "LINEAR-1" }),
    );
  });

  it("passes an empty --ref on edit, which clears it", async () => {
    request.mockResolvedValue({ card });

    await runProgram(["edit", "7", "--ref", ""]);

    expect(request).toHaveBeenCalledWith("board.edit", {
      cardId: 7,
      ref: "",
      author: "human",
    });
  });
});
