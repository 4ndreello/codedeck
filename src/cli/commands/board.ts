import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { IpcClient } from "../../daemon/ipc.js";
import type {
  AddCardResult,
  ArchiveCardResult,
  CardLogResult,
  EditCardResult,
  GetCardResult,
  ListCardsResult,
  MoveCardResult,
  NoteCardResult,
  WriteCardSpecResult,
} from "../../daemon/protocol.js";
import type { BoardCardView } from "../../daemon/protocol.js";
import { resolveProjectArg } from "../../git/project.js";

interface BoardCommandOptions {
  json?: boolean;
  session?: string;
  project?: string;
  ref?: string;
  title?: string;
  file?: string;
  spec?: string;
  specFile?: string;
  revision?: string;
  archived?: boolean;
  undo?: boolean;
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
    throw new BoardCommandError(`Invalid card id "${value}"`, "CARD_NOT_FOUND");
  }
  const cardId = Number(value);
  if (!Number.isSafeInteger(cardId) || cardId <= 0) {
    throw new BoardCommandError(`Invalid card id "${value}"`, "CARD_NOT_FOUND");
  }
  return cardId;
}

function parseRevision(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new BoardCommandError(`Invalid revision "${value}"`, "REVISION_NOT_FOUND");
  }
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision <= 0) {
    throw new BoardCommandError(`Invalid revision "${value}"`, "REVISION_NOT_FOUND");
  }
  return revision;
}

export function readSpecInput(input: { file?: string; stdin?: boolean }): string {
  if ((input.file !== undefined) === (input.stdin === true)) {
    throw new BoardCommandError(
      "Spec input needs exactly one of --file <path> or - (stdin)",
      "INVALID_SPEC_INPUT",
    );
  }
  if (input.stdin === true) return readFileSync(0, "utf8");
  try {
    return readFileSync(input.file!, "utf8");
  } catch (error) {
    throw new BoardCommandError(
      `Cannot read spec file "${input.file}": ${errorMessage(error)}`,
      "SPEC_UNREADABLE",
    );
  }
}

function readAddSpec(options: BoardCommandOptions): string | undefined {
  if (options.specFile === undefined && options.spec === undefined) return undefined;
  if (options.specFile !== undefined && options.spec !== undefined) {
    throw new BoardCommandError(
      "Give either --spec-file or --spec, not both",
      "INVALID_SPEC_INPUT",
    );
  }
  if (options.specFile !== undefined) return readSpecInput({ file: options.specFile });
  if (options.spec !== "-") {
    throw new BoardCommandError(
      `Spec source must be - (stdin), got "${options.spec}"`,
      "INVALID_SPEC_INPUT",
    );
  }
  return readSpecInput({ stdin: true });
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

function formatSession(session: BoardCardView["sessions"][number]): string {
  return `session: ${session.id} role=${session.role ?? "-"} agent=${session.agent} status=${session.status}`;
}

function printCard(card: BoardCardView, revision = card.revision): void {
  console.log(`#${card.id} ${card.title}`);
  console.log(`stage: ${card.stage}`);
  console.log(`column: ${card.column}`);
  console.log(`attention: ${card.attention ? "yes" : "no"}`);
  console.log(`ref: ${card.ref ?? "-"}`);
  console.log(`sessions: ${card.sessions.length}`);
  for (const session of card.sessions) {
    console.log(formatSession(session));
  }
  console.log(`revision: ${revision}`);
}

function formatLogEvent(event: CardLogResult["log"][number]): string {
  const prefix = `#${event.seq} ${event.type} ${event.author} ${event.createdAt}`;
  switch (event.type) {
    case "stage_changed":
    case "title_changed":
    case "ref_changed":
      return `${prefix} ${event.data.from ?? "-"} -> ${event.data.to ?? "-"}`;
    case "spec_revised":
      return `${prefix} revision ${event.data.revision}`;
    case "note":
      return `${prefix} ${event.data.text}`;
    case "session_linked":
      return `${prefix} ${event.data.sessionId}`;
    default:
      return prefix;
  }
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
    .option("--spec-file <path>", "read the initial spec from a file")
    .option("--spec <source>", "initial spec source; - reads stdin")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (title: string, options: BoardCommandOptions) => {
      try {
        const author = resolveAuthor(options.session, process.env);
        const spec = readAddSpec(options);
        const project = await projectFor(options, "write");
        const client = await connect();
        const result = await client.request<AddCardResult>("board.add", {
          project,
          title,
          ...(options.ref !== undefined ? { ref: options.ref } : {}),
          ...(spec !== undefined ? { spec } : {}),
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
    .option("--archived", "include archived cards, marked as such")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (options: BoardCommandOptions) => {
      try {
        const project = await projectFor(options, "read");
        const client = await connect();
        const result = await client.request<ListCardsResult>(
          "board.list",
          options.archived === true ? { project, archived: true } : { project },
        );
        if (options.json) {
          console.log(JSON.stringify({ cards: result.cards }));
          return;
        }
        for (const card of result.cards) {
          const marker = card.archived ? " [archived]" : "";
          console.log(
            `#${card.id} ${card.title} stage=${card.stage} column=${card.column} `
            + `attention=${card.attention ? "yes" : "no"} ref=${card.ref ?? "-"} `
            + `sessions=${card.sessions.length}${marker}`,
          );
        }
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("show")
    .description("Show a card with its current spec")
    .argument("<id>", "card id")
    .option("--revision <n>", "print this spec revision instead of the current one")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const revision = options.revision === undefined ? undefined : parseRevision(options.revision);
        const client = await connect();
        const result = await client.request<GetCardResult>(
          "board.get",
          revision === undefined ? { cardId } : { cardId, revision },
        );
        if (options.json) {
          console.log(JSON.stringify({ card: result.card, spec: result.spec }));
          return;
        }
        printCard(result.card, revision ?? result.card.revision);
        if (result.spec !== null) console.log(result.spec);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("spec")
    .description("Store a card's next spec revision from a file or stdin")
    .argument("<id>", "card id")
    .argument("[source]", "read the spec from stdin when it is -")
    .option("--file <path>", "read the spec from a file")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, source: string | undefined, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const author = resolveAuthor(options.session, process.env);
        const body = readSpecInput({
          ...(options.file !== undefined ? { file: options.file } : {}),
          stdin: source === "-",
        });
        const client = await connect();
        const result = await client.request<WriteCardSpecResult>("board.spec", {
          cardId,
          body,
          author,
        });
        if (options.json) {
          console.log(JSON.stringify({
            card: result.card,
            revision: result.revision,
            changed: result.changed,
          }));
          return;
        }
        console.log(
          result.changed
            ? `Wrote card #${cardId} spec revision ${result.revision}`
            : `Card #${cardId} spec unchanged at revision ${result.revision}`,
        );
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
          console.log(formatLogEvent(event));
        }
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("note")
    .description("Append a note to a card's audit log")
    .argument("<id>", "card id")
    .argument("<text>", "note text")
    .option("--session <id>", "author of the write")
    .option("--json", "output the event envelope as JSON")
    .action(async (idValue: string, text: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const author = resolveAuthor(options.session, process.env);
        const client = await connect();
        const result = await client.request<NoteCardResult>("board.note", {
          cardId,
          text,
          author,
        });
        if (options.json) console.log(JSON.stringify({ event: result.event }));
        else console.log(`Noted card #${cardId}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  board
    .command("archive")
    .description("Hide a card from list, or restore it with --undo")
    .argument("<id>", "card id")
    .option("--undo", "restore an archived card")
    .option("--session <id>", "author of the write")
    .option("--json", "output the card envelope as JSON")
    .action(async (idValue: string, options: BoardCommandOptions) => {
      try {
        const cardId = parseCardId(idValue);
        const archived = options.undo !== true;
        const author = resolveAuthor(options.session, process.env);
        const client = await connect();
        const result = await client.request<ArchiveCardResult>("board.archive", {
          cardId,
          archived,
          author,
        });
        if (options.json) console.log(JSON.stringify({ card: result.card }));
        else console.log(archived ? `Archived card #${cardId}` : `Restored card #${cardId}`);
      } catch (error) {
        reportError(error, options.json === true);
      }
    });

  // Commander treats a negative positional number as an unknown option.
  // Let the card ID validator report it using the board error envelope.
  for (const command of board.commands.filter((command) => command.registeredArguments[0]?.name() === "id")) {
    const parseOptions = command.parseOptions.bind(command);
    command.parseOptions = (argv) => {
      const parsed = parseOptions(argv);
      if (/^-\d+$/.test(parsed.unknown[0] ?? "")
        && parsed.unknown.slice(1).every((arg) => arg === "-" || !arg.startsWith("-"))) {
        parsed.operands.push(...parsed.unknown);
        parsed.unknown = [];
      }
      return parsed;
    };
  }
}
