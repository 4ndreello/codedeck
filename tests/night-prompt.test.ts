import { describe, expect, it } from "vitest";
import { nightPrompt } from "../src/daemon/night.js";
import { resolvePluginDir } from "../src/core/roles.js";

const until = new Date(2026, 11, 27, 7, 0).toISOString();
const prompt = nightPrompt(resolvePluginDir(), { project: "/repo", until, cardId: 7, goal: "finish the export" });
const flat = prompt.replace(/\s+/g, " ");

describe("the night contract", () => {
  it("states tonight's facts", () => {
    expect(prompt).toContain("- Project: /repo");
    expect(prompt).toContain(`- Goes until: 07:00 (${until})`);
    expect(prompt).toContain("- Night card: 7");
    expect(prompt).toContain("- Goal: finish the export");
    expect(nightPrompt(resolvePluginDir(), { project: "/repo", until, cardId: 7 })).toContain("- Goal: none given; start from the board");
  });

  it("takes the goal, then the board, then looks for work, with a card for each finding (NIGHT-14)", () => {
    const [goal, board, scan] = ["The goal under \"Tonight\"", "Cards on the board", "Nothing left on the board"].map((text) => flat.indexOf(text));
    expect(goal).toBeGreaterThan(0);
    expect(board).toBeGreaterThan(goal);
    expect(scan).toBeGreaterThan(board);
    expect(flat).toContain("Every finding becomes a card before anyone works on it.");
    expect(flat).toContain("have the worker list the open pull requests, so that nothing is proposed twice");
  });

  it("never asks and never waits inside a turn (NIGHT-04, NIGHT-14)", () => {
    expect(flat).toContain("Never ask the human anything");
    expect(flat).toContain("Waiting for you:");
    expect(flat).toContain("go on with something that does not depend on it");
    expect(flat).toContain("End your turn and leave the workers running");
    expect(flat).toContain("Never use `codedeck wait`, sleep or polling");
    expect(flat).toContain("--bg --json");
  });

  it("lets only finished, tested and reviewed work out, as a draft (NIGHT-15)", () => {
    expect(flat).toContain("Pushing the branch of its own work, never the default branch.");
    expect(flat).toContain("Anything half done or doubtful stays a card with a note, not a pull request.");
    expect(flat).toContain("Opening a **draft** pull request from it, with no reviewer or assignee, only when the work is finished, its tests pass and a reviewer passed it.");
    expect(flat).toContain("Small unrelated fixes do not get a pull request each.");
    expect(flat).toContain("An optimisation becomes a pull request only with a measurement before and after");
    for (const type of ["feat", "fix", "refactor", "perf", "test", "docs", "chore"]) expect(flat).toContain(`\`${type}/...\``);
  });

  it("keeps writers out of the human's checkout (NIGHT-15)", () => {
    expect(flat).toContain("`codedeck run --role general --worktree --card <id> --bg --json");
    expect(flat).toContain("every worker that changes files gets `--worktree`");
    expect(flat).toContain("New work: fetch, and create the branch from the remote default branch.");
    expect(flat).toContain("Work that already has a branch, the human's or an earlier worker's: create the new branch from that one");
    expect(flat).toContain("When you cannot tell, first have a worker look at the checkout without changing it");
    expect(flat).toContain("What the human left uncommitted is not in the worktree.");
    expect(flat).toContain('goes back to the worker of tonight that wrote it, with `codedeck send <id> "<message>"`');
    expect(flat).toContain("Never send to a session from before tonight");
    expect(flat).toContain("--role reviewer --no-worktree --cwd <the worker's worktree>");
  });

  it("says what the human allowed, and that a refusal is final (PERM-09)", () => {
    expect(flat).toContain("installing in a worktree what its lockfile already pins (`npm ci` and the like)");
    expect(flat).toContain("with a message that starts with `CodeDeck night:`");
    expect(flat).toContain("a refusal is an answer, not an obstacle");
    expect(flat).toContain("When it says how to do the thing right, do that.");
    expect(flat).toContain("Nobody looks for another way to what it refuses, such as an alias, another tool, a direct API call or a change of PATH");
    expect(flat).toContain("note on the card what was refused, leave the work on its branch, and go on.");
    expect(flat).toContain("What is not enforced is still forbidden.");
    expect(prompt).not.toContain("Checked at the start");
  });

  it("forbids what cannot be undone (NIGHT-15)", () => {
    const never = flat.slice(flat.indexOf("## Never "), flat.indexOf("## The morning report"));
    for (const act of ["merge", "push to the default branch", "force-push", "delete a branch or data", "release", "deploy", "migration on a shared database", "add or upgrade a dependency"]) {
      expect(never).toContain(act);
    }
  });
});
