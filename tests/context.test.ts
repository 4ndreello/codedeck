import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildContextSnapshot, registerContextCommand, renderContextText } from "../src/cli/commands/context.js";
import {
  BALANCED_PRESET,
  composeOrchestratorGuidance,
  DISPATCHER_PRESET,
  EXPLORER_PRESET,
} from "../src/config/orchestrator-mode.js";

const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;
const originalHome = process.env.HOME;
const originalXdg = process.env.XDG_CONFIG_HOME;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = originalXdg;
});

describe("codedeck context", () => {
  it("returns default snapshot without a config file", () => {
    process.env.CODEDECK_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ctx-empty-"));

    const snapshot = buildContextSnapshot();

    expect(snapshot.config.status).toBe("missing");
    expect(snapshot.defaultAgent).toBe("claude");
    expect(snapshot.orchestrator).toMatchObject({
      label: "dispatcher",
      investigate: "none",
      selfWork: "none",
      tools: "dispatch",
      parallelism: null,
    });
    expect(snapshot.orchestrator.guidance).toContain("investigate=none");
    expect(snapshot.orchestrator.guidance).toContain("parallelism=unlimited");
    expect(snapshot.sandbox).toBeNull();
    expect(snapshot.autocompact).toBeNull();
    expect(snapshot.roles.find((row) => row.role === "orchestrator")).toMatchObject({
      role: "orchestrator",
      optional: true,
      fallback: "claude",
    });
    expect(snapshot.roles.find((row) => row.role === "general")?.optional).toBe(false);
  });

  it("includes bound effort, policy, sandbox, and normalized autocompact", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ctx-full-"));
    process.env.CODEDECK_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      defaultAgent: "codex",
      defaultSandbox: "workspace-write",
      autocompact: { tokens: 200_000 },
      orchestrator: { ...BALANCED_PRESET, parallelism: 3 },
      agents: {
        general: { harness: "opencode", model: "opencode-go/deepseek-v4.1-flash-fast", effort: "high" },
        reviewer: { harness: "claude", model: "claude-opus-4-8", effort: "xhigh" },
      },
    }));

    const snapshot = buildContextSnapshot();

    expect(snapshot.config.status).toBe("ok");
    expect(snapshot.defaultAgent).toBe("codex");
    expect(snapshot.sandbox).toBe("workspace-write");
    expect(snapshot.autocompact).toEqual({ enabled: true });
    expect(snapshot.orchestrator).toMatchObject({
      label: "custom",
      investigate: "read",
      selfWork: "trivial",
      tools: "edit",
      parallelism: 3,
    });
    expect(snapshot.orchestrator.guidance).toContain("parallelism=3");
    expect(snapshot.roles.find((row) => row.role === "general")).toEqual({
      role: "general",
      harness: "opencode",
      model: "opencode-go/deepseek-v4.1-flash-fast",
      effort: "high",
      fallback: "codex",
      optional: false,
    });
  });

  it("reads legacy ~/.codedeck/config.json when canonical config is absent", () => {
    delete process.env.CODEDECK_CONFIG_DIR;
    delete process.env.XDG_CONFIG_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ctx-legacy-"));
    process.env.HOME = home;
    fs.mkdirSync(path.join(home, ".codedeck"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codedeck", "config.json"), JSON.stringify({
      orchestrator: EXPLORER_PRESET,
      autocompact: { enabled: false },
    }));

    const snapshot = buildContextSnapshot();

    expect(snapshot.config.source).toBe("legacy");
    expect(snapshot.orchestrator.label).toBe("explorer");
    expect(snapshot.autocompact).toEqual({ enabled: false });
  });

  it("fails loud on invalid config JSON instead of falling back to defaults", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ctx-bad-"));
    process.env.CODEDECK_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "config.json"), "{bad json");

    expect(() => buildContextSnapshot()).toThrow(/invalid JSON/);

    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`);
    }) as never);
    const program = new Command();
    registerContextCommand(program);

    await expect(program.parseAsync(["node", "codedeck", "context", "--json"])).rejects.toThrow("EXIT:1");
    expect(err.mock.calls[0]?.[0]).toContain("invalid JSON");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("renders concise text and non-empty guidance for every preset", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ctx-text-"));
    process.env.CODEDECK_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      agents: { general: { harness: "opencode", model: "prov/m", effort: "high" } },
    }));

    for (const preset of [DISPATCHER_PRESET, BALANCED_PRESET, EXPLORER_PRESET]) {
      expect(composeOrchestratorGuidance(preset).trim().length).toBeGreaterThan(0);
    }

    const snapshot = buildContextSnapshot();
    const text = renderContextText(snapshot);
    expect(text).toContain("Orchestrator policy");
    expect(text).toContain("Mode: dispatcher");
    expect(text).toContain("opencode / prov/m (high)");
    expect(text).toContain("optional headless role");

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = new Command();
    registerContextCommand(program);
    await program.parseAsync(["node", "codedeck", "context", "--json"]);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(snapshot);
  });
});
