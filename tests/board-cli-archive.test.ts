import { describe, expect, it } from "vitest";
import { card, errors, logs, request, runProgram, useBoardCli } from "./helpers/board-cli.js";

useBoardCli();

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
