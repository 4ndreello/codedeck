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

const { registerBoardCommand, resolveAuthor } = await import("../src/cli/commands/board.js");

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

describe("board add", () => {
  it("resolves the project and the author and prints the card id", async () => {
    request.mockResolvedValue({ card });

    await runProgram(["add", "Login flow", "--project", "/repo", "--ref", "LINEAR-1"]);

    expect(ensureDaemonStarted).toHaveBeenCalledOnce();
    expect(resolveProjectArg).toHaveBeenCalledWith("/repo", "write");
    expect(request).toHaveBeenCalledWith("board.add", {
      project: "resolved:/repo",
      title: "Login flow",
      ref: "LINEAR-1",
      author: "human",
    });
    expect(logs).toEqual(["7"]);
  });

  it("uses the cwd when --project is absent and prefers --session for the author", async () => {
    request.mockResolvedValue({ card });
    process.env.CODEDECK_SESSION_ID = "env-session";

    await runProgram(["add", "Login flow", "--session", " flag-session "]);

    expect(resolveProjectArg).toHaveBeenCalledWith(process.cwd(), "write");
    expect(request).toHaveBeenCalledWith(
      "board.add",
      expect.objectContaining({ author: "flag-session" }),
    );
  });

  it("writes the result as one JSON object under --json", async () => {
    request.mockResolvedValue({ card });

    await runProgram(["add", "Login flow", "--json"]);

    expect(JSON.parse(logs[0]!)).toEqual({ card });
    expect(logs).toHaveLength(1);
  });
});

describe("board list", () => {
  it("lists the resolved project and prints a line per card", async () => {
    request.mockResolvedValue({ cards: [card] });

    await runProgram(["list", "--project", "/repo"]);

    expect(resolveProjectArg).toHaveBeenCalledWith("/repo", "read");
    expect(request).toHaveBeenCalledWith("board.list", { project: "resolved:/repo" });
    expect(logs).toEqual([
      "#7 Login flow stage=backlog column=backlog attention=no ref=- sessions=0",
    ]);
  });

  it("prints the ref, attention and linked-session count of each card", async () => {
    request.mockResolvedValue({
      cards: [{
        ...card,
        column: "attention",
        attention: true,
        ref: "LINEAR-2",
        sessions: [
          { id: "session-a", role: "general", agent: "claude", status: "failed", createdAt: card.createdAt },
          { id: "session-b", role: null, agent: "codex", status: "working", createdAt: card.createdAt },
        ],
      }],
    });

    await runProgram(["list"]);

    expect(logs).toEqual([
      "#7 Login flow stage=backlog column=attention attention=yes ref=LINEAR-2 sessions=2",
    ]);
  });

  it("succeeds with an empty list", async () => {
    request.mockResolvedValue({ cards: [] });

    await runProgram(["list", "--json"]);

    expect(JSON.parse(logs[0]!)).toEqual({ cards: [] });
    expect(process.exitCode).toBeUndefined();
  });
});

describe("board show", () => {
  it("prints revision 0 and no spec for a card without one", async () => {
    request.mockResolvedValue({ card, spec: null });

    await runProgram(["show", "7"]);

    expect(request).toHaveBeenCalledWith("board.get", { cardId: 7 });
    expect(logs).toContain("#7 Login flow");
    expect(logs).toContain("stage: backlog");
    expect(logs).toContain("column: backlog");
    expect(logs).toContain("attention: no");
    expect(logs).toContain("ref: -");
    expect(logs).toContain("sessions: 0");
    expect(logs).toContain("revision: 0");
    expect(logs.join("\n")).not.toContain("spec");
  });

  it("prints the card, each linked session and the spec text", async () => {
    const linked = {
      ...card,
      stage: "review",
      column: "attention",
      attention: true,
      ref: "LINEAR-4",
      revision: 2,
      sessions: [
        {
          id: "session-a",
          role: "general",
          agent: "claude",
          status: "failed",
          createdAt: "2026-12-19T12:00:00.000Z",
        },
        {
          id: "session-b",
          role: null,
          agent: "codex",
          status: "working",
          createdAt: "2026-12-19T12:01:00.000Z",
        },
      ],
    };
    request.mockResolvedValue({ card: linked, spec: "Build search." });

    await runProgram(["show", "7"]);

    expect(logs).toEqual([
      "#7 Login flow",
      "stage: review",
      "column: attention",
      "attention: yes",
      "ref: LINEAR-4",
      "sessions: 2",
      "session: session-a role=general agent=claude status=failed",
      "session: session-b role=- agent=codex status=working",
      "revision: 2",
      "Build search.",
    ]);
  });

  it("prints a spec with leading spaces and a trailing blank line intact", async () => {
    const spec = "  Build search.\n\n";
    request.mockResolvedValue({ card: { ...card, revision: 1 }, spec });

    await runProgram(["show", "7"]);

    expect(logs.at(-1)).toBe(spec);
  });

  it("prints the card and null spec under --json", async () => {
    request.mockResolvedValue({ card, spec: null });

    await runProgram(["show", "7", "--json"]);

    expect(JSON.parse(logs[0]!)).toEqual({ card, spec: null });
  });
});

describe("board edit and move", () => {
  it("forwards the edit fields it was given", async () => {
    request.mockResolvedValue({ card: { ...card, title: "New title" } });

    await runProgram(["edit", "7", "--title", "New title", "--ref", "LINEAR-2"]);

    expect(request).toHaveBeenCalledWith("board.edit", {
      cardId: 7,
      title: "New title",
      ref: "LINEAR-2",
      author: "human",
    });
    expect(logs).toEqual(["Edited card #7: New title"]);
  });

  it("moves a card to the given stage", async () => {
    request.mockResolvedValue({ card: { ...card, stage: "review", column: "review" } });

    await runProgram(["move", "7", "review"]);

    expect(request).toHaveBeenCalledWith("board.move", {
      cardId: 7,
      stage: "review",
      author: "human",
    });
    expect(logs).toEqual(["Moved card #7 to review"]);
  });
});

describe("board log", () => {
  it("prints the events in the order the daemon returned them", async () => {
    request.mockResolvedValue({
      log: [
        {
          seq: 1,
          cardId: 7,
          type: "created",
          author: "human",
          createdAt: "2026-12-19T12:00:00.000Z",
          data: {},
        },
      ],
    });

    await runProgram(["log", "7"]);

    expect(request).toHaveBeenCalledWith("board.log", { cardId: 7 });
    expect(logs[0]).toContain("#1 created human");
  });

  it("prints the time and change data for every event", async () => {
    const changes = [
      { type: "created", data: {} },
      { type: "stage_changed", data: { from: "backlog", to: "doing" } },
      { type: "title_changed", data: { from: "Old", to: "New" } },
      { type: "ref_changed", data: { from: null, to: "REF-1" } },
      { type: "spec_revised", data: { revision: 2 } },
      { type: "note", data: { text: "Review complete" } },
      { type: "session_linked", data: { sessionId: "session-b" } },
      { type: "archived", data: {} },
      { type: "unarchived", data: {} },
    ];
    request.mockResolvedValue({
      log: changes.map((event, index) => ({
        ...event, seq: index + 1, cardId: 7, author: "session-a", createdAt: card.createdAt,
      })),
    });

    await runProgram(["log", "7"]);

    expect(logs).toEqual([
      "#1 created session-a 2026-12-19T12:00:00.000Z",
      "#2 stage_changed session-a 2026-12-19T12:00:00.000Z backlog -> doing",
      "#3 title_changed session-a 2026-12-19T12:00:00.000Z Old -> New",
      "#4 ref_changed session-a 2026-12-19T12:00:00.000Z - -> REF-1",
      "#5 spec_revised session-a 2026-12-19T12:00:00.000Z revision 2",
      "#6 note session-a 2026-12-19T12:00:00.000Z Review complete",
      "#7 session_linked session-a 2026-12-19T12:00:00.000Z session-b",
      "#8 archived session-a 2026-12-19T12:00:00.000Z",
      "#9 unarchived session-a 2026-12-19T12:00:00.000Z",
    ]);
  });

  it("writes the log as one JSON object under --json", async () => {
    const log = [
      {
        seq: 1,
        cardId: 7,
        type: "created",
        author: "human",
        createdAt: "2026-12-19T12:00:00.000Z",
        data: {},
      },
    ];
    request.mockResolvedValue({ log });

    await runProgram(["log", "7", "--json"]);

    expect(JSON.parse(logs[0]!)).toEqual({ log });
  });
});

describe("board errors", () => {
  it.each(["0", "-1", "abc"])("rejects card id %s in every card command", async (id) => {
    for (const [command, ...args] of [
      ["show"], ["spec", "-"], ["edit", "--title", "New"],
      ["move", "done"], ["log"], ["note", "text"], ["archive"],
    ]) {
      errors = [];
      await runProgram([command!, id, ...args, "--json"]);
      expect(JSON.parse(errors[0]!).error.code).toBe("CARD_NOT_FOUND");
      expect(process.exitCode).toBe(1);
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("writes the error envelope to stderr with a nonzero exit under --json", async () => {
    request.mockRejectedValue(Object.assign(new Error('Card "7" not found'), { code: "CARD_NOT_FOUND" }));

    await runProgram(["show", "7", "--json"]);

    expect(errors).toEqual([
      JSON.stringify({ error: { code: "CARD_NOT_FOUND", message: 'Card "7" not found' } }),
    ]);
    expect(logs).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("writes a readable line containing the code without --json", async () => {
    request.mockRejectedValue(Object.assign(new Error("Invalid card stage"), { code: "INVALID_STAGE" }));

    await runProgram(["move", "7", "blocked"]);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("INVALID_STAGE");
    expect(process.exitCode).toBe(1);
  });

  it("reports DAEMON_UNAVAILABLE when the daemon cannot be started", async () => {
    ensureDaemonStarted.mockRejectedValueOnce(new Error("Failed to start daemon"));

    await runProgram(["list", "--json"]);

    expect(request).not.toHaveBeenCalled();
    expect(JSON.parse(errors[0]!)).toEqual({
      error: {
        code: "DAEMON_UNAVAILABLE",
        message: expect.stringContaining("Failed to start daemon"),
      },
    });
    expect(process.exitCode).toBe(1);
  });
});

describe("resolveAuthor", () => {
  it("takes the first non-empty of the flag, the environment and human", () => {
    expect(resolveAuthor(" flag-session ", { CODEDECK_SESSION_ID: "env-session" })).toBe("flag-session");
    expect(resolveAuthor("   ", { CODEDECK_SESSION_ID: " env-session " })).toBe("env-session");
    expect(resolveAuthor(undefined, { CODEDECK_SESSION_ID: "  " })).toBe("human");
    expect(resolveAuthor(undefined, {})).toBe("human");
  });
});
