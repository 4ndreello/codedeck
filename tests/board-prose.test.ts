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
    expect(worktree).toContain(
      "A spec stored on a card is not such a file: the worker reads it with `codedeck board show <id>` from any worktree, so a card spec never forces `--no-worktree`.",
    );
    // The untracked-file rule itself stays for files that are not on a card.
    expect(worktree).toContain("always runs `--no-worktree`");
    expect(worktree).toContain("`.specs/`");
  });
});
describe("role prompts: dispatching roles require a card", () => {
  const agent = (role: string) =>
    fs.readFileSync(path.join(root, "plugin", "agents", `${role}.md`), "utf8");

  it.each([
    "general",
    "orchestrator",
    "orchestrator-edit",
    "orchestrator-read",
    "auditor",
  ])("requires a card for every dispatched slice in %s", (role) => {
    const body = agent(role);

    expect(body).toContain("Every slice you dispatch has a card");
    expect(body).toContain("--card <id>");
  });

  it("keeps the dispatch rule out of the reviewer, which does not dispatch", () => {
    expect(agent("reviewer")).not.toContain("Every slice you dispatch has a card");
  });
});

describe("role prompts: the reviewer reads its card", () => {
  const reviewer = () =>
    fs.readFileSync(path.join(root, "plugin", "agents", "reviewer.md"), "utf8");

  it("names the three allowed board commands", () => {
    const body = reviewer();

    expect(body).toContain("codedeck board show <id>");
    expect(body).toContain("codedeck board log <id>");
    expect(body).toContain('codedeck board note <id> "<text>"');
  });

  it.each(["prompts/roles", "agents"])("pins the reviewer board write limit in %s", (directory) => {
    const body = fs.readFileSync(path.join(root, "plugin", directory, "reviewer.md"), "utf8");

    expect(body).toContain("## Your card\n\nWhen the briefing names a board card, read it first:");
    expect(body).toContain('Your only board write is `codedeck board note <id> "<text>"`, for a finding that must outlive the review.');
    expect(body).toContain("Do not create, edit, move, spec or archive a card: those are the owner's decisions, and moving a card to `review` before the owner has read this review defeats the board.");
  });

  it("allows no board write besides note", () => {
    const body = reviewer();

    for (const forbidden of [
      "board add",
      "board spec",
      "board move",
      "board archive",
      "board edit",
    ]) {
      expect(body, forbidden).not.toContain(`codedeck ${forbidden}`);
    }
  });
});
