import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  detectSkillStatuses,
  parseSkillTargets,
  resolveSkillTargets,
  resolveUseCodedeckSkillDir,
  runSkillChecklist,
  runSkillInstall,
  runSkillUninstall,
  type ChecklistItem,
} from "../src/cli/commands/skill.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("codedeck skill", () => {
  it("resolves the bundled use-codedeck skill directory", () => {
    const dir = resolveUseCodedeckSkillDir();
    expect(fs.existsSync(path.join(dir, "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "references", "orchestrator.md"))).toBe(true);
  });

  it("detects installed harnesses and respects env overrides", () => {
    const home = makeTempDir("codedeck-skill-home-");
    const claudeDir = path.join(home, "custom-claude");
    const codexDir = path.join(home, "custom-codex");
    const xdgDir = path.join(home, "xdg");
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(path.join(home, ".gemini", "antigravity"), { recursive: true });
    fs.mkdirSync(path.join(xdgDir, "opencode"), { recursive: true });

    const targets = resolveSkillTargets(home, {
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: codexDir,
      XDG_CONFIG_HOME: xdgDir,
    });

    expect(targets.find((item) => item.id === "claude")).toMatchObject({
      detected: true,
      skillPath: path.join(claudeDir, "skills", "use-codedeck"),
    });
    expect(targets.find((item) => item.id === "antigravity")).toMatchObject({
      detected: true,
      skillPath: path.join(home, ".agents", "skills", "use-codedeck"),
    });
    expect(targets.find((item) => item.id === "codex")).toMatchObject({
      detected: false,
      skillPath: path.join(codexDir, "skills", "use-codedeck"),
    });
    expect(targets.find((item) => item.id === "opencode")).toMatchObject({
      detected: true,
      skillPath: path.join(xdgDir, "opencode", "skills", "use-codedeck"),
    });
  });

  it("parses targets, aliases, and rejects unknown targets", () => {
    expect(parseSkillTargets(["claude-code,agents", "codex"])).toEqual(["claude", "antigravity", "codex"]);
    expect(parseSkillTargets(["all"])).toEqual(["claude", "antigravity", "codex", "opencode"]);
    expect(() => parseSkillTargets(["wat"])).toThrow(/Unknown skill target/);
  });

  it("installs via symlink, stays idempotent, handles conflicts, and uninstalls safely", async () => {
    const home = makeTempDir("codedeck-skill-install-");
    const sourceDir = resolveUseCodedeckSkillDir();
    const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
    const logs: string[] = [];

    const code = await runSkillInstall(
      { target: ["claude", "antigravity"] },
      { homeDir: home, env, sourceDir, log: (line) => logs.push(line) },
    );
    expect(code).toBe(0);

    const claudeSkill = path.join(home, ".claude", "skills", "use-codedeck");
    const agentsSkill = path.join(home, ".agents", "skills", "use-codedeck");
    expect(fs.lstatSync(claudeSkill).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(claudeSkill)).toBe(fs.realpathSync(sourceDir));
    expect(fs.lstatSync(agentsSkill).isSymbolicLink()).toBe(true);

    // Re-running is idempotent.
    logs.length = 0;
    expect(
      await runSkillInstall(
        { target: ["claude"] },
        { homeDir: home, env, sourceDir, log: (line) => logs.push(line) },
      ),
    ).toBe(0);
    expect(logs[0]).toContain("already linked");

    // Non-CodeDeck conflict refuses without --force.
    const codexSkill = path.join(home, ".codex", "skills", "use-codedeck");
    fs.mkdirSync(codexSkill, { recursive: true });
    fs.writeFileSync(path.join(codexSkill, "SKILL.md"), "custom");

    expect(
      await runSkillInstall(
        { target: ["codex"] },
        { homeDir: home, env, sourceDir, log: () => {} },
      ),
    ).toBe(1);
    expect(fs.lstatSync(codexSkill).isSymbolicLink()).toBe(false);

    // Uninstall skips non-CodeDeck copy unless --force is passed.
    await runSkillUninstall(
      { target: ["claude", "codex"] },
      { homeDir: home, env, sourceDir, log: () => {} },
    );
    expect(fs.existsSync(claudeSkill)).toBe(false);
    expect(fs.existsSync(codexSkill)).toBe(true);

    // --force replaces conflict with symlink, and --copy creates a directory copy.
    expect(
      await runSkillInstall(
        { target: ["codex"], force: true },
        { homeDir: home, env, sourceDir, log: () => {} },
      ),
    ).toBe(0);
    expect(fs.lstatSync(codexSkill).isSymbolicLink()).toBe(true);

    expect(
      await runSkillInstall(
        { target: ["opencode"], copy: true },
        { homeDir: home, env, sourceDir, log: () => {} },
      ),
    ).toBe(0);
    const opencodeSkill = path.join(home, ".config", "opencode", "skills", "use-codedeck");
    expect(fs.lstatSync(opencodeSkill).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(opencodeSkill, "SKILL.md"))).toBe(true);

    const statuses = detectSkillStatuses(home, env, sourceDir);
    expect(statuses.find((s) => s.id === "codex")?.pointsToSource).toBe(true);
    expect(statuses.find((s) => s.id === "opencode")?.state).toBe("copy");
  });

  it("requires --target or --all in non-interactive mode", async () => {
    const home = makeTempDir("codedeck-skill-nontty-");
    const errors: string[] = [];
    const input = new PassThrough() as PassThrough & { isTTY?: boolean };
    const output = new PassThrough() as PassThrough & { isTTY?: boolean };
    input.isTTY = false;
    output.isTTY = false;

    const code = await runSkillInstall(
      {},
      { homeDir: home, env: {}, io: { input, output }, error: (line) => errors.push(line) },
    );

    expect(code).toBe(2);
    expect(errors[0]).toContain("--target");
  });

  it("pre-selects detected harnesses in interactive TUI and installs picked ones", async () => {
    const home = makeTempDir("codedeck-skill-tui-");
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    const sourceDir = resolveUseCodedeckSkillDir();
    const input = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?(v: boolean): void };
    const output = new PassThrough() as PassThrough & { isTTY?: boolean };
    input.isTTY = true;
    input.setRawMode = () => input;
    output.isTTY = true;

    let seenItems: ChecklistItem[] = [];
    const code = await runSkillInstall(
      {},
      {
        homeDir: home,
        env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
        sourceDir,
        io: { input, output },
        log: () => {},
        promptChecklist: async (_title, items) => {
          seenItems = items;
          return ["claude", "codex"];
        },
      },
    );

    expect(code).toBe(0);
    expect(seenItems.find((i) => i.id === "claude")?.checked).toBe(true);
    expect(seenItems.find((i) => i.id === "codex")?.checked).toBe(true);
    expect(seenItems.find((i) => i.id === "opencode")?.checked).toBe(false);
    expect(fs.existsSync(path.join(home, ".claude", "skills", "use-codedeck", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".codex", "skills", "use-codedeck", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".agents", "skills", "use-codedeck"))).toBe(false);
  });

  it("drives raw-mode checklist keys for toggle and confirm", async () => {
    const input = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?(v: boolean): void };
    const output = new PassThrough() as PassThrough & { isTTY?: boolean };
    input.isTTY = true;
    input.setRawMode = () => input;
    output.isTTY = true;

    const items: ChecklistItem[] = [
      { id: "claude", label: "Claude", detail: "/c", checked: true },
      { id: "codex", label: "Codex", detail: "/x", checked: false },
    ];

    const promise = runSkillChecklist("Install", items, { input, output });
    // Move down to Codex, toggle it on with Space, then press Enter.
    setImmediate(() => {
      input.write("\x1b[B");
      setImmediate(() => {
        input.write(" ");
        setImmediate(() => input.write("\r"));
      });
    });

    await expect(promise).resolves.toEqual(["claude", "codex"]);
  });
});
