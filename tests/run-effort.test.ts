import { Command } from "commander";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessModels } from "../src/core/models.js";

const request = vi.fn();

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = vi.fn(async () => {});
    request = request;
  },
}));

const { registerRunCommand } = await import("../src/cli/commands/run.js");

class Exited extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function runProgram(argv: string[]) {
  const program = new Command();
  program.exitOverride();
  registerRunCommand(program);
  return program.parseAsync(["node", "codedeck", "run", ...argv]);
}

let errors: string[];
let configDir: string;
let dataDir: string;
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;
const originalDataDir = process.env.CODEDECK_DIR;

// The grouped antigravity catalog as the parser produces it (EFF-01, EFF-02).
const catalog: HarnessModels[] = [
  {
    agent: "antigravity",
    available: true,
    cachedAt: new Date().toISOString(),
    providers: [
      {
        provider: "google",
        models: [
          {
            id: "gemini-4-neon",
            name: "Gemini 4 Neon",
            provider: "google",
            reasoningEfforts: ["low", "medium", "high", "xhigh"],
            aliases: ["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-high", "gemini-4-neon-xhigh"],
          },
          {
            id: "gemini-4-carbon",
            name: "Gemini 4 Carbon",
            provider: "google",
            reasoningEfforts: ["low", "medium", "high"],
            aliases: ["gemini-4-carbon-low", "gemini-4-carbon-medium", "gemini-4-carbon-high"],
          },
          { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", provider: "google", reasoningEfforts: [] },
        ],
      },
    ],
  },
];

beforeEach(() => {
  errors = [];
  configDir = mkdtempSync(path.join(tmpdir(), "codedeck-run-effort-config-"));
  dataDir = mkdtempSync(path.join(tmpdir(), "codedeck-run-effort-data-"));
  process.env.CODEDECK_CONFIG_DIR = configDir;
  process.env.CODEDECK_DIR = dataDir;
  mkdirSync(path.join(dataDir, "cache"), { recursive: true });
  writeFileSync(path.join(dataDir, "cache", "models.json"), JSON.stringify(catalog), "utf-8");
  request.mockReset();
  request.mockResolvedValue({ session: { id: "abcd", agent: "antigravity" } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.join(" "));
  });
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Exited(code ?? 0);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(configDir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
  if (originalDataDir === undefined) delete process.env.CODEDECK_DIR;
  else process.env.CODEDECK_DIR = originalDataDir;
});

function bind(harness: string, model: string, effort?: string): void {
  const reviewer = { harness, model, ...(effort === undefined ? {} : { effort }) };
  writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ agents: { reviewer } }), "utf-8");
}

async function created(argv: string[]): Promise<Record<string, unknown>> {
  await expect(runProgram([...argv, "--bg"])).rejects.toThrow(Exited);
  const call = request.mock.calls.find(([method]) => method === "session.create");
  expect(call).toBeDefined();
  return call![1] as Record<string, unknown>;
}

describe("codedeck run fits the effort to the model", () => {
  it("EFF-09: clamps a bound effort the model does not list, warns once naming both levels, stores the applied level", async () => {
    bind("antigravity", "gemini-4-carbon", "max");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("gemini-4-carbon");
    expect(params.effort).toBe("high");
    const warnings = errors.filter((line) => line.includes('"max"'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"high"');
  });

  it("EFF-06: starts a model that takes no effort without one", async () => {
    bind("antigravity", "gemini-pro-orchestrator");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("gemini-pro-orchestrator");
    expect(params.effort).toBeUndefined();
    expect(errors.join("\n")).not.toContain("No effort bound");
  });

  it("EFF-07: drops a given effort for a model that takes none, with one warning naming the model", async () => {
    bind("antigravity", "gemini-pro-orchestrator");

    const params = await created(["review", "--role", "reviewer", "--effort", "high"]);

    expect(params.effort).toBeUndefined();
    const warnings = errors.filter((line) => line.includes("gemini-pro-orchestrator") && line.includes("high"));
    expect(warnings).toHaveLength(1);
  });

  it("EFF-08: an old suffixed binding with no effort runs as the base id and the suffix level", async () => {
    bind("antigravity", "gemini-4-neon-medium");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("gemini-4-neon");
    expect(params.effort).toBe("medium");
  });

  it("EFF-10: passes a model the catalog does not list through unchanged", async () => {
    bind("antigravity", "gemini-9-unknown-max", "max");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("gemini-9-unknown-max");
    expect(params.effort).toBe("max");
  });

  it("still requires an effort for a model whose levels the catalog lists", async () => {
    bind("antigravity", "gemini-4-neon");

    await expect(runProgram(["review", "--role", "reviewer", "--bg"])).rejects.toThrow(expect.objectContaining({ code: 3 }));
    expect(request).not.toHaveBeenCalled();
  });

  it("EFF-11: forwards an opencode effort to the session", async () => {
    bind("opencode", "prov/m", "max");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("prov/m");
    expect(params.effort).toBe("max");
    expect(errors.join("\n")).not.toContain("has no effect on opencode");
  });

  it("EFF-14: starts opencode without an effort", async () => {
    bind("opencode", "prov/m");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.effort).toBeUndefined();
  });

  it("EFF-13: drops the effort with one warning when the opencode model already names a variant", async () => {
    bind("opencode", "prov/m#low", "high");

    const params = await created(["review", "--role", "reviewer"]);

    expect(params.model).toBe("prov/m#low");
    expect(params.effort).toBeUndefined();
    expect(errors.filter((line) => line.includes('"prov/m#low"'))).toHaveLength(1);
  });
});
