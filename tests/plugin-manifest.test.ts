import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { describe, expect, it } from "vitest";

import { buildSettings } from "../src/cli/commands/open.js";
import { BASH, onWindows } from "./helpers/platform.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = (...parts: string[]) => join(root, "plugin", ...parts);

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
const readText = (path: string) => readFileSync(path, "utf8");

const frontmatter = (path: string) => {
  const match = readText(path).match(/^---\n([\s\S]*?)\n---/);
  expect(match, `${path} must have YAML frontmatter`).not.toBeNull();
  return match?.[1] ?? "";
};

const field = (source: string, name: string) =>
  source.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1] ?? "";

const agentBody = (path: string) =>
  readText(path).replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");

// Drives the real session-name hook against a stubbed `claude` on PATH. Both the
// success and the fallback case need the same wiring, so it lives here once.
const spawnNameHook = (options: { sessionId: string; claudeStub: string }) => {
  const tempDir = mkdtempSync(join(os.tmpdir(), "codedeck-session-name-"));
  const binDir = mkdtempSync(join(os.tmpdir(), "codedeck-session-name-bin-"));
  const sessionFile = join(tempDir, "session");
  const sidecar = `${sessionFile}.${options.sessionId}.name`;
  writeFileSync(join(binDir, "claude"), options.claudeStub, { mode: 0o755 });

  const run = (prompt: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(BASH, [plugin("hooks", "session-name.sh")], {
        env: {
          ...process.env,
          CLAUDE_PLUGIN_ROOT: plugin(),
          CODEDECK_SESSION_FILE: sessionFile,
          PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer | string) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer | string) => { stderr += chunk.toString(); });
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(JSON.stringify({ prompt, session_id: options.sessionId }));
    });

  const waitForSidecar = async () => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (existsSync(sidecar)) return readFileSync(sidecar, "utf8");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("session name sidecar was not written");
  };

  const cleanup = () => {
    rmSync(tempDir, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  };

  return { run, waitForSidecar, sidecar, cleanup };
};

describe("CodeDeck plugin manifest contract", () => {
  it("pins the plugin identity and experimental theme directory", () => {
    const manifest = readJson(plugin(".claude-plugin", "plugin.json"));

    expect(manifest.name).toBe("codedeck");
    expect(manifest.version).toEqual(expect.any(String));
    expect(manifest.description).toEqual(expect.any(String));
    expect(manifest.author).toEqual(expect.objectContaining({ name: expect.any(String) }));
    expect(manifest.experimental?.themes).toBe("./themes");
  });

  it("paints the keys the session spinner reads", () => {
    const theme = readJson(plugin("themes", "codedeck-ultra.json"));

    expect(theme.base).toBe("dark");
    expect(theme.overrides).toEqual(expect.objectContaining({
      promptBorder: expect.any(String),
      promptBorderShimmer: expect.any(String),
      // The spinner takes `claude`/`claudeShimmer` normally but swaps to these
      // two while a hook runs or a compaction is under way. Leaving them unset
      // dropped the palette at exactly the moments the spinner is on screen
      // longest.
      claudeBlue_FOR_SYSTEM_SPINNER: expect.any(String),
      claudeBlueShimmer_FOR_SYSTEM_SPINNER: expect.any(String),
      // The mascot is the one thing on the opening screen that keeps its stock
      // colour unless these two are set, and it is drawn from filled blocks, so
      // it reads as a foreign object rather than as a detail.
      clawd_body: expect.any(String),
      clawd_background: expect.any(String),
    }));
  });

  // The sweep that animates every shimmering surface advances on a 50ms timer
  // and is switched off only by prefersReducedMotion. Every one of these keys
  // is a colour it sweeps toward, so an unset one animates in stock colours.
  it("sets every colour the shimmer animation sweeps toward", () => {
    const { overrides } = readJson(plugin("themes", "codedeck-ultra.json"));
    const shimmering = Object.keys(overrides).filter((key) => key.endsWith("Shimmer"));

    expect(shimmering.sort()).toEqual([
      "autoAcceptShimmer",
      "claudeShimmer",
      "fastModeShimmer",
      "inactiveShimmer",
      "permissionShimmer",
      "promptBorderShimmer",
      "warningShimmer",
    ]);
  });

  // The slug in the theme ref is the FILE BASENAME, not the theme's `name`
  // field: `zzz-alpha.json` named "Bravo Theme" answers to zzz-alpha and
  // ignores bravo-theme. Getting this wrong costs the whole visual identity
  // with no error anywhere, not even under --debug, so the ref is derived
  // from the filesystem here instead of being compared to a second literal.
  it("resolves the theme ref to a file that actually exists", () => {
    const settings = buildSettings("/opt/codedeck/plugin", {}, "general", "m", "xhigh");
    const [prefix, pluginName, slug] = String(settings.theme).split(":");
    const manifest = readJson(plugin(".claude-plugin", "plugin.json"));

    expect(prefix).toBe("custom");
    expect(pluginName).toBe(manifest.name);

    const themeFiles = readdirSync(plugin("themes"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(/\.json$/, ""));

    expect(themeFiles).toContain(slug);
  });

  // The plugin used to ship a settings.json that `open` passed to --settings.
  // Its status line never ran, because ${CLAUDE_PLUGIN_ROOT} is expanded only
  // for hooks in hooks/hooks.json, and nothing exercised the file. The payload
  // is built at launch now, and a second copy on disk would be free to drift
  // back out of sync in the same silence.
  it("ships no settings file for the launcher to fall back to", () => {
    expect(existsSync(plugin("settings.json"))).toBe(false);
  });

  // ${CLAUDE_PLUGIN_ROOT} is expanded for hooks declared here and nowhere else,
  // which is the whole reason the status line had to stop using it. A hook that
  // spelled the path any other way would not find its own script.
  it("names its hook script through the plugin root", () => {
    const hooks = readJson(plugin("hooks", "hooks.json"));
    const [entry] = hooks.hooks.SessionStart;
    const [promptEntry] = hooks.hooks.UserPromptSubmit;

    expect(entry.hooks[0].command).toContain("${CLAUDE_PLUGIN_ROOT}");
    expect(entry.hooks[0].command).toContain("session-id.sh");
    expect(existsSync(plugin("hooks", "session-id.sh"))).toBe(true);
    expect(promptEntry.hooks[0].command).toContain("${CLAUDE_PLUGIN_ROOT}");
    expect(promptEntry.hooks[0].command).toContain("session-name.sh");
    expect(existsSync(plugin("hooks", "session-name.sh"))).toBe(true);
    if (!onWindows) expect(statSync(plugin("hooks", "session-name.sh")).mode & 0o111).not.toBe(0);
  });

  // The worker looks for a file named exactly `claude`. Windows has none, and no
  // pty to type the title into either, so there the slug is the whole feature.
  it.skipIf(onWindows)("dispatches the first prompt once, stays silent, and writes the worker title", async () => {
    const hook = spawnNameHook({
      sessionId: "92d88cce-bdbc-46db-8573-916afd32f6f7",
      claudeStub: "#!/bin/sh\nprintf '%s\\n' 'Stub title'\n",
    });

    try {
      const first = await hook.run("summarize this prompt");
      expect(first.status).toBe(0);
      expect(first.stdout).toBe("");
      expect(first.stderr).toBe("");
      await expect(hook.waitForSidecar()).resolves.toBe("Stub title");

      writeFileSync(hook.sidecar, "keep-this-name");
      const second = await hook.run("replace this name");
      expect(second.status).toBe(0);
      expect(second.stdout).toBe("");
      expect(second.stderr).toBe("");
      expect(readFileSync(hook.sidecar, "utf8")).toBe("keep-this-name");
    } finally {
      hook.cleanup();
    }
  });

  it("falls back to the slug when the title worker fails", async () => {
    const hook = spawnNameHook({
      sessionId: "a3b4c5d6-e7f8-4901-abcd-234567890123",
      claudeStub: "#!/bin/sh\nexit 1\n",
    });

    try {
      const result = await hook.run("Fix the PTY bug");
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      await expect(hook.waitForSidecar()).resolves.toBe("fix-the-pty-bug");
    } finally {
      hook.cleanup();
    }
  });

  // The hook runs on the startup path someone is already waiting through, so it
  // stays in the shell. Reaching for node here would cost more than the read.
  it("captures the session id without spawning an interpreter", () => {
    const script = readText(plugin("hooks", "session-id.sh"));
    // Comments name the interpreters to say why they are not used, so the
    // assertion reads what actually runs.
    const code = script
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");

    expect(code).toContain("CODEDECK_SESSION_FILE");
    expect(code).not.toMatch(/\bnode\b|\bpython3?\b|\bjq\b/);
  });

  it("ships an agent file for every role", () => {
    const agents = readdirSync(plugin("agents"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(/\.md$/, ""))
      .sort();

    expect(agents).toEqual([
      "auditor",
      "general",
      "orchestrator",
      "orchestrator-edit",
      "orchestrator-read",
      "reviewer",
    ]);
    for (const agent of agents) {
      expect(field(frontmatter(plugin("agents", `${agent}.md`)), "name")).toBe(agent);
    }
  });

  // An agent file with neither `tools:` nor `disallowedTools:` inherits the
  // whole toolset, which is the only way general keeps Edit and Write. Adding
  // either key would silently take tools away, so their absence is the contract.
  it("leaves general's toolset inherited", () => {
    expect(frontmatter(plugin("agents", "general.md"))).not.toMatch(/^(tools|disallowedTools):/m);
  });

  // A `tools:` allowlist hides every MCP tool, Skill and deferred tool the
  // user has, so the restricted roles deny instead of allow.
  it("restricts every non-general role by denylist", () => {
    const agents = readdirSync(plugin("agents")).filter((file) => file.endsWith(".md") && file !== "general.md");
    for (const file of agents) {
      const source = frontmatter(plugin("agents", file));
      expect(source, file).not.toMatch(/^tools:/m);
      expect(field(source, "disallowedTools"), file).not.toBe("");
    }
  });

  it("pins tool restrictions for the three constrained roles", () => {
    const denied = (name: string) => field(frontmatter(plugin("agents", `${name}.md`)), "disallowedTools");

    for (const name of ["reviewer", "orchestrator", "auditor"]) {
      expect(denied(name), name).toMatch(/\bEdit\b/);
      expect(denied(name), name).toMatch(/\bWrite\b/);
      expect(denied(name), name).not.toMatch(/\bBash\b/);
    }

    // The reviewer is the single pass. Dispatching is what separates it from
    // the auditor, so the denylist has to carry that and not just the prose.
    expect(denied("reviewer")).toMatch(/\bAgent\b/);
    expect(denied("orchestrator")).toMatch(/\bRead\b/);
    expect(denied("orchestrator")).toMatch(/\bAgent\b/);
    expect(denied("auditor")).not.toMatch(/\bAgent\b/);
  });

  it("requires --role on every dispatching role", () => {
    const agents = readdirSync(plugin("agents")).filter((file) => file.endsWith(".md") && file !== "general.md");
    for (const file of agents) {
      const name = file.replace(/\.md$/, "");
      const path = plugin("agents", `${name}.md`);
      if (!/\bAgent\b/.test(field(frontmatter(path), "disallowedTools"))) {
        expect(agentBody(path), name).toContain("codedeck run --role");
      }
    }
  });

  // ultra.md is appended to every role, so anything role-specific in it
  // contradicts one of them. It carries only what holds for all four.
  it("keeps the shared system prompt universal", () => {
    const ultra = readText(plugin("ultra.md"));

    expect(ultra).toMatch(/never round failure to success/i);
    expect(ultra).toMatch(/evidence over assertion/i);
    expect(ultra).toMatch(/the scope asked for is the deliverable/i);
    expect(ultra).not.toMatch(/\bcodedeck run\b/);
  });

  it("pins the orchestration and review boundaries", () => {
    const orchestrator = readText(plugin("agents", "orchestrator.md"));
    const general = readText(plugin("agents", "general.md"));
    const reviewer = readText(plugin("agents", "reviewer.md"));
    const auditor = readText(plugin("agents", "auditor.md"));
    const statusline = readText(plugin("statusline.sh"));

    expect(orchestrator).toContain('codedeck run --role <role> "<briefing>" --bg --json');
    expect(orchestrator).toContain("Always dispatch in the background.");
    expect(orchestrator).toContain("codedeck diff <id> --stat");
    // The shared proof partial ships the canonical run-worker diff sentence to
    // every dispatching role, so the only bare `codedeck diff <id>` the
    // orchestrator may carry is that sentence. Its own proof contract still
    // reads `--stat` snapshots, never the full diff.
    expect(orchestrator).toContain("Read `codedeck diff <id>` yourself before believing any worker.");
    const bare = orchestrator.match(/codedeck diff <id>(?! --stat)/g) ?? [];
    expect(bare).toHaveLength(1);
    expect(orchestrator).toContain("codedeck stop <id>");
    expect(general).toContain('codedeck run --role reviewer --no-worktree "<briefing>"');

    // Both review roles owe the same third list. A shallow pass reported as a
    // complete one is the failure mode neither prompt may drop.
    expect(reviewer).toMatch(/what you did not cover/i);
    expect(auditor).toMatch(/what was not covered/i);
    expect(reviewer).toMatch(/you do not dispatch/i);

    expect(statusline).toContain("JSON.parse");
    expect(statusline).toContain("git");
  });
});
