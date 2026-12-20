import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const skill = fs.readFileSync(path.join(root, "skills", "use-codedeck", "SKILL.md"), "utf8");

/** The body of one `## ` section, up to the next one. */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + heading.length);
  return text.slice(start, next < 0 ? undefined : next);
}

describe("use-codedeck skill: the board flow", () => {
  it("teaches the five steps in the order the spec gives", () => {
    const board = section(skill, "## The board");

    const steps = [
      "Find or create the card",
      "Write the spec to it",
      "Dispatch with `run --card`",
      "read `codedeck board show <id>`",
      "Move it to `review` or `done` after verifying the diff",
    ];
    let cursor = -1;
    for (const step of steps) {
      const at = board.indexOf(step);
      expect(at, step).toBeGreaterThan(cursor);
      cursor = at;
    }
  });

  it("lists the board commands in the quick reference", () => {
    const quick = section(skill, "## Quick reference");

    for (const command of [
      'codedeck board add "<title>"',
      "codedeck board list --json",
      "codedeck board spec <id> --file <path>",
      "codedeck board show <id>",
      "codedeck board log <id>",
      "codedeck board move <id> <stage>",
      'codedeck board note <id> "<text>"',
      "codedeck board archive <id>",
      "codedeck run --role <r> --card <id>",
    ]) {
      expect(quick, command).toContain(command);
    }
  });

  it("drops the --no-worktree rule for a spec stored on a card", () => {
    const worktree = section(skill, "## Worktree is a choice");

    // BOARD-39: a draft spec is no longer a reason for --no-worktree.
    expect(worktree).not.toMatch(/draft spec/i);
    expect(worktree).toMatch(/spec (stored )?on (the |a )card/i);
    expect(worktree).toMatch(/card spec[^.]*worktree|worktree[^.]*card spec/i);
    // The untracked-file rule itself stays for files that are not on a card.
    expect(worktree).toContain("always runs `--no-worktree`");
    expect(worktree).toContain("`.specs/`");
  });
});