import type { Command } from "commander";
import { IpcClient } from "../../daemon/ipc.js";
import type {
  AddCardResult,
  CardLogResult,
  EditCardResult,
  GetCardResult,
  ListCardsResult,
  MoveCardResult,
} from "../../daemon/protocol.js";
import type { BoardCardView } from "../../daemon/protocol.js";
import { resolveProjectArg } from "../../git/project.js";

interface BoardCommandOptions {
  json?: boolean;
  session?: string;
  project?: string;
  ref?: string;
  title?: string;
}

class BoardCommandError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "BoardCommandError";
  }
}

export function resolveAuthor(option: string | undefined, env: NodeJS.ProcessEnv): string {
  for (const value of [option, env.CODEDECK_SESSION_ID]) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "human";
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
  }
  return "BOARD_ERROR";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportError(error: unknown, json: boolean): void {
  const code = errorCode(error);
  const message = errorMessage(error);
  if (json) {
    console.error(JSON.stringify({ error: { code, message } }));
  } else {
    console.error(`Board error [${code}]: ${message}`);
  }
  process.exitCode = 1;
}

function parseCardId(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new BoardCommandError(`Invalid card id "${value}"`, "INVALID_CARD_ID");
  }
  const cardId = Number(value);
  if (!Number.isSafeInteger(cardId) || cardId <= 0) {
    throw new BoardCommandError(`Invalid card id "${value}"`, "INVALID_CARD_ID");
  }
  return cardId;
}

async function connect(): Promise<IpcClient> {
  const client = new IpcClient();
  try {
    await client.ensureDaemonStarted();
  } catch (error) {
    throw new BoardCommandError(
      `Daemon unreachable: ${errorMessage(error)}`,
      "DAEMON_UNAVAILABLE",
    );
  }
  return client;
}

async function projectFor(options: BoardCommandOptions, mode: "read" | "write"): Promise<string> {
  return resolveProjectArg(options.project ?? process.cwd(), mode);
}

function printCard(card: BoardCardView): void {
  console.log(`#${card.id} ${card.title}`);
  console.log(`stage: ${card.stage}`);
  console.log(`column: ${card.column}`);
  console.log(`attention: ${card.attention ? "yes" : "no"}`);
  console.log(`ref: ${card.ref ?? "-"}`);
  console.log(`sessions: ${card.sessions.length}`);
  console.log(`revision: ${card.revision}`);
}

export function registerBoardCommand(program: Command): void {
  const board = program
    .command("board")
    .description("Create, move and read the project's board cards");

  board
    .command("add")
    .description("Add a card in backlog and print its id")
    .argument("<title>", "card title")
    .option("--project <path>", "project to add the card to (defaults to the cwd)")
    .option("--ref <text>", "external tracker reference")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (title: string, options: BoardCommandOptions) => {
      try {
        const author = resolveAuthor(options.session, process.env);
        const project = await projectFor(options, "write");
        const client = await connect();
        const result = await client.request<AddCardResult>("board.add", {
          project,
          title,
          ...(options.ref !== undefined ? { ref: options.ref } : {}),
          author,
        });
        if (options.json) console.log(JSON.stringify({ card: result.card }));
        else console.log(String(result.card.id));
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("list")
    .description("List the project's cards, ordered by id")
    .option("--project <path>", "project to list (defaults to the cwd)")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (options: BoardCommandOptions) => {
      try {
        const project = await projectFor(options, "read");
        const client = await connect();
        const result = await client.request<ListCardsResult>("board.list", { project });
        if (options.json) console.log(JSON.stringify({ cards: result.cards }));
        else for (const card of result.cards) console.log(`#${card.id} ${card.column} ${card.title}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("show")
    .description("Show a card with its current spec")
    .argument("<id>", "card id")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const client = await connect();
        const result = await client.request<GetCardResult>("board.get", { cardId });
        if (options.json) {
          console.log(JSON.stringify({ card: result.card, spec: result.spec }));
          return;
        }
        printCard(result.card);
        if (result.spec !== null) console.log(result.spec);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("edit")
    .description("Change a card's title or ref")
    .argument("<id>", "card id")
    .option("--title <title>", "new title")
    .option("--ref <text>", "new tracker reference; empty clears it")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const author = resolveAuthor(options.session, process.env);
        const client = await connect();
        const result = await client.request<EditCardResult>("board.edit", {
          cardId,
          ...(options.title !== undefined ? { title: options.title } : {}),
          ...(options.ref !== undefined ? { ref: options.ref } : {}),
          author,
        });
        if (options.json) console.log(JSON.stringify({ card: result.card }));
        else console.log(`Edited card #${cardId}: ${result.card.title}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("move")
    .description("Move a card to backlog, doing, review or done")
    .argument("<id>", "card id")
    .argument("<stage>", "stage to move the card to")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, stage: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const author = resolveAuthor(options.session, process.env);
        const client = await connect();
        const result = await client.request<MoveCardResult>("board.move", {
          cardId,
          stage,
          author,
        });
        if (options.json) console.log(JSON.stringify({ card: result.card }));
        else console.log(`Moved card #${cardId} to ${result.card.stage}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("log")
    .description("List a card's audit log in commit order")
    .argument("<id>", "card id")
    .option("--json", "output the log envelope as JSON")
    .action(async (idValue: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const client = await connect();
        const result = await client.request<CardLogResult>("board.log", { cardId });
        if (options.json) {
          console.log(JSON.stringify({ log: result.log }));
          return;
        }
        for (const event of result.log) {
          console.log(`#${event.seq} ${event.type} ${event.author} ${event.createdAt}`);
        }
      } catch (error) {
        reportError(error, options.json === true);
      }
    });
}
