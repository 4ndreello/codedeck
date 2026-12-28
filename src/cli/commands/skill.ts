import type { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emitKeypressEvents } from "node:readline";
import { fileURLToPath } from "node:url";

export type SkillTargetId = "claude" | "antigravity" | "codex" | "opencode";

export interface SkillTargetSpec {
  id: SkillTargetId;
  label: string;
  baseDir: string;
  skillPath: string;
  detected: boolean;
}

export type SkillInstallState = "symlink" | "copy" | "other" | "missing";

export interface SkillTargetStatus extends SkillTargetSpec {
  state: SkillInstallState;
  installed: boolean;
  pointsToSource: boolean;
}

export interface SkillChecklistIO {
  input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(value: boolean): void };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}

export interface SkillActionOutcome {
  id: SkillTargetId;
  label: string;
  path: string;
  status: "installed" | "already-installed" | "conflict" | "removed" | "not-installed" | "skipped";
  method?: "symlink" | "copy";
  message?: string;
}

const TARGET_ALIASES: Record<string, SkillTargetId> = {
  claude: "claude",
  "claude-code": "claude",
  "claude-desktop": "claude",
  antigravity: "antigravity",
  agy: "antigravity",
  agents: "antigravity",
  codex: "codex",
  opencode: "opencode",
};

export const SKILL_NAME = "use-codedeck";

export function resolveUseCodedeckSkillDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, "../../../skills", SKILL_NAME),
    path.resolve(moduleDir, "../../skills", SKILL_NAME),
  ];
  const match = candidates.find((candidate) => fs.existsSync(path.join(candidate, "SKILL.md")));
  if (!match) {
    throw new Error(`Bundled ${SKILL_NAME} skill not found (checked ${candidates.join(", ")}).`);
  }
  return match;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveSkillTargets(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): SkillTargetSpec[] {
  const claudeHome = nonEmpty(env.CLAUDE_CONFIG_DIR)
    ? path.resolve(env.CLAUDE_CONFIG_DIR!)
    : path.join(homeDir, ".claude");
  const agentsHome = path.join(homeDir, ".agents");
  const geminiAgyHome = path.join(homeDir, ".gemini", "antigravity");
  const geminiCfgHome = path.join(homeDir, ".gemini", "config");
  const codexHome = nonEmpty(env.CODEX_HOME)
    ? path.resolve(env.CODEX_HOME!)
    : path.join(homeDir, ".codex");
  const xdgConfig = nonEmpty(env.XDG_CONFIG_HOME)
    ? path.resolve(env.XDG_CONFIG_HOME!)
    : path.join(homeDir, ".config");
  const opencodeHome = path.join(xdgConfig, "opencode");

  return [
    {
      id: "claude",
      label: "Claude Code / Desktop Code",
      baseDir: claudeHome,
      skillPath: path.join(claudeHome, "skills", SKILL_NAME),
      detected: fs.existsSync(claudeHome),
    },
    {
      id: "antigravity",
      label: "Antigravity / Shared (.agents)",
      baseDir: agentsHome,
      skillPath: path.join(agentsHome, "skills", SKILL_NAME),
      detected: fs.existsSync(agentsHome) || fs.existsSync(geminiAgyHome) || fs.existsSync(geminiCfgHome),
    },
    {
      id: "codex",
      label: "Codex",
      baseDir: codexHome,
      skillPath: path.join(codexHome, "skills", SKILL_NAME),
      detected: fs.existsSync(codexHome),
    },
    {
      id: "opencode",
      label: "OpenCode",
      baseDir: opencodeHome,
      skillPath: path.join(opencodeHome, "skills", SKILL_NAME),
      detected: fs.existsSync(opencodeHome),
    },
  ];
}

function safeRealpath(targetPath: string): string | undefined {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return undefined;
  }
}

function inspectTarget(spec: SkillTargetSpec, sourceDir?: string): SkillTargetStatus {
  const sourceReal = sourceDir ? safeRealpath(sourceDir) ?? path.resolve(sourceDir) : undefined;
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(spec.skillPath);
  } catch {
    return { ...spec, state: "missing", installed: false, pointsToSource: false };
  }

  if (stat.isSymbolicLink()) {
    const targetReal = safeRealpath(spec.skillPath);
    const pointsToSource = Boolean(sourceReal && targetReal === sourceReal);
    return {
      ...spec,
      state: "symlink",
      installed: fs.existsSync(path.join(spec.skillPath, "SKILL.md")),
      pointsToSource,
    };
  }

  if (stat.isDirectory() && fs.existsSync(path.join(spec.skillPath, "SKILL.md"))) {
    return { ...spec, state: "copy", installed: true, pointsToSource: false };
  }

  return { ...spec, state: "other", installed: false, pointsToSource: false };
}

export function detectSkillStatuses(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  sourceDir?: string,
): SkillTargetStatus[] {
  let resolvedSource = sourceDir;
  if (resolvedSource === undefined) {
    try {
      resolvedSource = resolveUseCodedeckSkillDir();
    } catch {
      resolvedSource = undefined;
    }
  }
  return resolveSkillTargets(homeDir, env).map((spec) => inspectTarget(spec, resolvedSource));
}

export function parseSkillTargets(rawTargets: string[]): SkillTargetId[] {
  const tokens = rawTargets
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.includes("all")) {
    return ["claude", "antigravity", "codex", "opencode"];
  }

  const seen = new Set<SkillTargetId>();
  const validIds = Object.keys(TARGET_ALIASES);
  for (const token of tokens) {
    const mapped = TARGET_ALIASES[token];
    if (!mapped) {
      throw new Error(
        `Unknown skill target "${token}". Valid targets: claude, antigravity, codex, opencode, all (aliases: ${validIds.join(", ")}).`,
      );
    }
    seen.add(mapped);
  }
  return [...seen];
}

export function installSkillTarget(
  sourceDir: string,
  spec: SkillTargetSpec,
  options: { copy?: boolean; force?: boolean } = {},
): SkillActionOutcome {
  const current = inspectTarget(spec, sourceDir);

  if (current.state !== "missing") {
    if (!options.copy && current.state === "symlink" && current.pointsToSource && !options.force) {
      return {
        id: spec.id,
        label: spec.label,
        path: spec.skillPath,
        status: "already-installed",
        method: "symlink",
      };
    }
    if (!options.force) {
      return {
        id: spec.id,
        label: spec.label,
        path: spec.skillPath,
        status: "conflict",
        message: `Already exists (${current.state}); pass --force to replace.`,
      };
    }
    fs.rmSync(spec.skillPath, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(spec.skillPath), { recursive: true });
  if (options.copy) {
    fs.cpSync(sourceDir, spec.skillPath, { recursive: true });
    return { id: spec.id, label: spec.label, path: spec.skillPath, status: "installed", method: "copy" };
  }

  try {
    fs.symlinkSync(sourceDir, spec.skillPath, "dir");
    return { id: spec.id, label: spec.label, path: spec.skillPath, status: "installed", method: "symlink" };
  } catch (err) {
    // Windows without symlink privilege falls back to copying.
    if (process.platform === "win32") {
      fs.cpSync(sourceDir, spec.skillPath, { recursive: true });
      return { id: spec.id, label: spec.label, path: spec.skillPath, status: "installed", method: "copy" };
    }
    throw err;
  }
}

export function uninstallSkillTarget(
  sourceDir: string,
  spec: SkillTargetSpec,
  options: { force?: boolean } = {},
): SkillActionOutcome {
  const current = inspectTarget(spec, sourceDir);
  if (current.state === "missing") {
    return { id: spec.id, label: spec.label, path: spec.skillPath, status: "not-installed" };
  }

  if (current.state === "symlink" && current.pointsToSource) {
    fs.rmSync(spec.skillPath, { recursive: true, force: true });
    return { id: spec.id, label: spec.label, path: spec.skillPath, status: "removed" };
  }

  if (!options.force) {
    return {
      id: spec.id,
      label: spec.label,
      path: spec.skillPath,
      status: "skipped",
      message: "Not symlinked to CodeDeck; pass --force to remove.",
    };
  }

  fs.rmSync(spec.skillPath, { recursive: true, force: true });
  return { id: spec.id, label: spec.label, path: spec.skillPath, status: "removed" };
}

export interface ChecklistItem {
  id: SkillTargetId;
  label: string;
  detail: string;
  badge?: string;
  checked: boolean;
}

export async function runSkillChecklist(
  title: string,
  items: ChecklistItem[],
  io: SkillChecklistIO = { input: process.stdin, output: process.stdout },
): Promise<SkillTargetId[] | null> {
  if (items.length === 0) return [];
  const { input, output } = io;
  let cursor = 0;
  const selected = new Set<SkillTargetId>(items.filter((item) => item.checked).map((item) => item.id));
  let renderedLines = 0;

  const paint = () => {
    if (renderedLines > 0) {
      output.write(`\x1b[${renderedLines}A\r\x1b[J`);
    }
    const lines = [
      `${title}`,
      "↑/↓ move · Space toggle · a all · Enter confirm · Esc cancel",
      "",
      ...items.map((item, idx) => {
        const pointer = idx === cursor ? "›" : " ";
        const box = selected.has(item.id) ? "[x]" : "[ ]";
        const badge = item.badge ? ` (${item.badge})` : "";
        return `${pointer} ${box} ${item.label.padEnd(28)} ${item.detail}${badge}`;
      }),
    ];
    output.write(`${lines.join("\n")}\n`);
    renderedLines = lines.length;
  };

  return new Promise((resolve) => {
    emitKeypressEvents(input);
    const wasRaw = (input as { isRaw?: boolean }).isRaw;
    input.setRawMode?.(true);
    input.resume();
    paint();

    const cleanup = () => {
      input.removeListener("keypress", onKeypress);
      if (!wasRaw) input.setRawMode?.(false);
      input.pause();
    };

    const onKeypress = (_str: string, key: { name?: string; ctrl?: boolean; sequence?: string }) => {
      if (key.ctrl && key.name === "c") {
        cleanup();
        output.write("\n");
        resolve(null);
        return;
      }
      if (key.name === "escape" || key.name === "q") {
        cleanup();
        output.write("\n");
        resolve(null);
        return;
      }
      if (key.name === "up" || key.name === "k") {
        cursor = (cursor - 1 + items.length) % items.length;
        paint();
        return;
      }
      if (key.name === "down" || key.name === "j") {
        cursor = (cursor + 1) % items.length;
        paint();
        return;
      }
      if (key.name === "space") {
        const item = items[cursor]!;
        if (selected.has(item.id)) selected.delete(item.id);
        else selected.add(item.id);
        paint();
        return;
      }
      if (key.name === "a") {
        if (selected.size === items.length) selected.clear();
        else items.forEach((item) => selected.add(item.id));
        paint();
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        cleanup();
        output.write("\n");
        resolve(items.filter((item) => selected.has(item.id)).map((item) => item.id));
      }
    };

    input.on("keypress", onKeypress);
  });
}

function renderStatusLines(statuses: SkillTargetStatus[]): string[] {
  return statuses.map((row) => {
    const icon = row.installed ? "✓" : row.detected ? "✗" : "-";
    const detail = row.installed
      ? `${row.state === "symlink" ? (row.pointsToSource ? "linked" : "symlink") : "copied"} (${row.skillPath})`
      : row.detected
        ? `not installed (${row.skillPath})`
        : `not detected (${row.baseDir})`;
    return `  ${row.id.padEnd(14)} ${icon} ${detail}`;
  });
}

export function renderDoctorSkillsSection(statuses: SkillTargetStatus[]): string {
  return [
    "Skills (/use-codedeck)",
    ...renderStatusLines(statuses),
  ].join("\n");
}

function formatOutcomeLine(outcome: SkillActionOutcome): string {
  switch (outcome.status) {
    case "installed":
      return `✓ ${outcome.label}: installed (${outcome.method}) -> ${outcome.path}`;
    case "already-installed":
      return `✓ ${outcome.label}: already linked -> ${outcome.path}`;
    case "conflict":
      return `✗ ${outcome.label}: ${outcome.message} (${outcome.path})`;
    case "removed":
      return `✓ ${outcome.label}: removed (${outcome.path})`;
    case "not-installed":
      return `- ${outcome.label}: not installed (${outcome.path})`;
    case "skipped":
      return `! ${outcome.label}: ${outcome.message} (${outcome.path})`;
  }
}

export interface SkillCommandDeps {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  sourceDir?: string;
  io?: SkillChecklistIO;
  promptChecklist?: typeof runSkillChecklist;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

export async function runSkillInstall(
  opts: { target?: string[]; all?: boolean; copy?: boolean; force?: boolean; json?: boolean },
  deps: SkillCommandDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const error = deps.error ?? ((line: string) => console.error(line));
  const sourceDir = deps.sourceDir ?? resolveUseCodedeckSkillDir();
  const statuses = detectSkillStatuses(deps.homeDir, deps.env, sourceDir);

  let chosenIds: SkillTargetId[];
  if (opts.all) {
    chosenIds = statuses.map((item) => item.id);
  } else if (opts.target && opts.target.length > 0) {
    chosenIds = parseSkillTargets(opts.target);
  } else {
    const io = deps.io ?? { input: process.stdin, output: process.stdout };
    if (!io.input.isTTY || !io.output.isTTY) {
      error("Non-interactive terminal: pass --target <claude,antigravity,codex,opencode> or --all.");
      return 2;
    }
    const items: ChecklistItem[] = statuses.map((row) => ({
      id: row.id,
      label: row.label,
      detail: row.skillPath,
      badge: row.installed ? "installed" : row.detected ? "detected" : undefined,
      checked: row.detected || row.installed,
    }));
    const prompt = deps.promptChecklist ?? runSkillChecklist;
    const picked = await prompt("Install /use-codedeck skill", items, io);
    if (picked === null) {
      log("Cancelled.");
      return 0;
    }
    chosenIds = picked;
  }

  const chosen = statuses.filter((row) => chosenIds.includes(row.id));
  if (chosen.length === 0) {
    if (opts.json) log(JSON.stringify({ skill: SKILL_NAME, outcomes: [] }, null, 2));
    else log("No skill targets selected.");
    return 0;
  }

  const outcomes = chosen.map((target) =>
    installSkillTarget(sourceDir, target, { copy: opts.copy, force: opts.force }),
  );
  const hasConflict = outcomes.some((item) => item.status === "conflict");

  if (opts.json) {
    log(JSON.stringify({ skill: SKILL_NAME, source: sourceDir, outcomes }, null, 2));
  } else {
    for (const outcome of outcomes) log(formatOutcomeLine(outcome));
  }
  return hasConflict ? 1 : 0;
}

export async function runSkillUninstall(
  opts: { target?: string[]; all?: boolean; force?: boolean; json?: boolean },
  deps: SkillCommandDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const error = deps.error ?? ((line: string) => console.error(line));
  const sourceDir = deps.sourceDir ?? resolveUseCodedeckSkillDir();
  const statuses = detectSkillStatuses(deps.homeDir, deps.env, sourceDir);

  let chosenIds: SkillTargetId[];
  if (opts.all) {
    chosenIds = statuses.map((item) => item.id);
  } else if (opts.target && opts.target.length > 0) {
    chosenIds = parseSkillTargets(opts.target);
  } else {
    const installed = statuses.filter((row) => row.state !== "missing");
    if (installed.length === 0) {
      if (opts.json) log(JSON.stringify({ skill: SKILL_NAME, outcomes: [] }, null, 2));
      else log("The /use-codedeck skill is not installed in any detected harness.");
      return 0;
    }
    const io = deps.io ?? { input: process.stdin, output: process.stdout };
    if (!io.input.isTTY || !io.output.isTTY) {
      error("Non-interactive terminal: pass --target <claude,antigravity,codex,opencode> or --all.");
      return 2;
    }
    const items: ChecklistItem[] = installed.map((row) => ({
      id: row.id,
      label: row.label,
      detail: row.skillPath,
      badge: row.state === "symlink" ? (row.pointsToSource ? "linked" : "symlink") : row.state,
      checked: true,
    }));
    const prompt = deps.promptChecklist ?? runSkillChecklist;
    const picked = await prompt("Uninstall /use-codedeck skill", items, io);
    if (picked === null) {
      log("Cancelled.");
      return 0;
    }
    chosenIds = picked;
  }

  const chosen = statuses.filter((row) => chosenIds.includes(row.id));
  const outcomes = chosen.map((target) =>
    uninstallSkillTarget(sourceDir, target, { force: opts.force }),
  );
  if (opts.json) {
    log(JSON.stringify({ skill: SKILL_NAME, outcomes }, null, 2));
  } else if (outcomes.length === 0) {
    log("No skill targets selected.");
  } else {
    for (const outcome of outcomes) log(formatOutcomeLine(outcome));
  }
  return 0;
}

export function registerSkillCommand(program: Command): void {
  const skill = program
    .command("skill")
    .alias("skills")
    .description("Install, inspect, or remove the /use-codedeck host skill");

  skill
    .command("install")
    .description("Install /use-codedeck into host skill directories (Claude, Antigravity, Codex, OpenCode)")
    .option("-t, --target <targets...>", "target harnesses (claude, antigravity, codex, opencode, all)")
    .option("-a, --all", "install into all supported harnesses")
    .option("--copy", "copy skill files instead of creating a symlink")
    .option("-f, --force", "overwrite an existing non-CodeDeck entry")
    .option("--json", "output JSON")
    .action(async (opts: { target?: string[]; all?: boolean; copy?: boolean; force?: boolean; json?: boolean }) => {
      try {
        const code = await runSkillInstall(opts);
        if (code !== 0) process.exit(code);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  skill
    .command("uninstall")
    .description("Remove /use-codedeck from host skill directories")
    .option("-t, --target <targets...>", "target harnesses (claude, antigravity, codex, opencode, all)")
    .option("-a, --all", "remove from all supported harnesses")
    .option("-f, --force", "also remove non-symlink or custom entries")
    .option("--json", "output JSON")
    .action(async (opts: { target?: string[]; all?: boolean; force?: boolean; json?: boolean }) => {
      try {
        const code = await runSkillUninstall(opts);
        if (code !== 0) process.exit(code);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  skill
    .command("status")
    .description("Show where /use-codedeck is installed")
    .option("--json", "output JSON")
    .action((opts: { json?: boolean }) => {
      const statuses = detectSkillStatuses();
      if (opts.json) {
        console.log(JSON.stringify({ skill: SKILL_NAME, targets: statuses }, null, 2));
        return;
      }
      console.log(renderDoctorSkillsSection(statuses));
    });
}
