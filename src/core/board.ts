import { CodedeckError } from "./errors.js";
import type { LiveSessionStatus } from "./session.js";

export const CARD_STAGES = ["backlog", "doing", "review", "done"] as const;
export type CardStage = (typeof CARD_STAGES)[number];
export type CardColumn = CardStage | "attention";

export const MAX_TITLE_LENGTH = 200;
export const MAX_SPEC_BYTES = 262144;
export const MAX_NOTE_BYTES = 16384;
export const MAX_REF_LENGTH = 500;

export class InvalidTitleError extends CodedeckError {
  constructor() {
    super(`Title must be between 1 and ${MAX_TITLE_LENGTH} characters`, "INVALID_TITLE");
  }
}

export class InvalidStageError extends CodedeckError {
  constructor(stage: string) {
    super(`Invalid card stage "${stage}"`, "INVALID_STAGE", { stage });
  }
}

export class InvalidNoteError extends CodedeckError {
  constructor() {
    super(`Note must be between 1 and ${MAX_NOTE_BYTES} bytes`, "INVALID_NOTE");
  }
}

export class InvalidRefError extends CodedeckError {
  constructor() {
    super(`Ref must be at most ${MAX_REF_LENGTH} characters`, "INVALID_REF");
  }
}

export class SpecTooLargeError extends CodedeckError {
  constructor() {
    super(`Spec must be at most ${MAX_SPEC_BYTES} bytes`, "SPEC_TOO_LARGE");
  }
}

export function parseStage(value: string): CardStage {
  if (!(CARD_STAGES as readonly string[]).includes(value)) {
    throw new InvalidStageError(value);
  }
  return value as CardStage;
}

export function normalizeTitle(raw: string): string {
  const title = raw.trim();
  // Count Unicode code points, not UTF-16 units, so an emoji is one character.
  const length = Array.from(title).length;
  if (length === 0 || length > MAX_TITLE_LENGTH) {
    throw new InvalidTitleError();
  }
  return title;
}

export function normalizeNote(raw: string): string {
  const note = raw.trim();
  if (note.length === 0 || Buffer.byteLength(note, "utf8") > MAX_NOTE_BYTES) {
    throw new InvalidNoteError();
  }
  return note;
}

export function checkRef(raw: string): string | null {
  const ref = raw.trim();
  if (ref.length === 0) return null;
  if (Array.from(ref).length > MAX_REF_LENGTH) throw new InvalidRefError();
  return ref;
}

export function checkSpecSize(body: string): void {
  if (Buffer.byteLength(body, "utf8") > MAX_SPEC_BYTES) {
    throw new SpecTooLargeError();
  }
}

const ATTENTION_STATUSES: ReadonlySet<LiveSessionStatus> = new Set([
  "needs_input",
  "dead",
  "failed",
  "orphaned",
  "interrupted",
]);

export function cardColumn(
  stage: CardStage,
  liveStatuses: readonly LiveSessionStatus[],
): { column: CardColumn; attention: boolean } {
  const attention =
    stage !== "done" && liveStatuses.some((status) => ATTENTION_STATUSES.has(status));
  return attention
    ? { column: "attention", attention: true }
    : { column: stage, attention: false };
}
