import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  loadConfig,
  resolveProjectAliases,
  saveConfig,
  type CodedeckConfig,
} from "../src/config/config.js";
import { getPaths } from "../src/config/paths.js";
import { buildSetupPlan } from "../src/config/setup.js";

const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

beforeEach(() => {
  process.env.CODEDECK_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), "codedeck-config-aliases-test-"));
});

afterEach(() => {
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
  vi.restoreAllMocks();
});

function writeConfig(value: unknown): void {
  const file = getPaths().configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

// Deliberately out of alphabetical order: setup sorts object keys on write,
// and the list must come back in the order it was written.
const aliases = [
  { name: "web-app", match: ["web-app", "9f8e7d6c"] },
  { name: "api", match: ["api-server"] },
];

describe("projectAliases config", () => {
  it("loads the key and resolves it in file order", () => {
    writeConfig({ projectAliases: aliases });

    const warn = vi.fn();
    expect(resolveProjectAliases(loadConfig(), warn)).toEqual(aliases);
    expect(warn).not.toHaveBeenCalled();
  });

  it("resolves to no aliases when the key is absent", () => {
    writeConfig({ defaultAgent: "claude" });
    expect(resolveProjectAliases(loadConfig(), vi.fn())).toEqual([]);
  });

  it("ignores a value that is not a list, with a warning", () => {
    writeConfig({ projectAliases: { api: ["api-server"] } });

    const warn = vi.fn();
    expect(resolveProjectAliases(loadConfig(), warn)).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toMatch(/ignoring projectAliases/);
  });

  it("skips malformed entries with a warning each and keeps the good ones", () => {
    writeConfig({
      projectAliases: [
        "api",
        { name: "no-match" },
        { name: "numbers", match: ["ok", 7] },
        { name: "blank", match: ["  "] },
        { name: "", match: ["x"] },
        { name: "empty", match: [] },
        aliases[1],
      ],
    });

    const warn = vi.fn();
    expect(resolveProjectAliases(loadConfig(), warn)).toEqual([aliases[1]]);
    expect(warn.mock.calls.map(([message]) => message)).toEqual(
      [0, 1, 2, 3, 4, 5].map((index) => expect.stringContaining(`projectAliases[${index}]`)),
    );
  });

  it("warns on stderr once per problem by default, without throwing", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const config = { projectAliases: "web-app" } as unknown as CodedeckConfig;

    expect(resolveProjectAliases(config)).toEqual([]);
    expect(resolveProjectAliases(config)).toEqual([]);

    const lines = stderr.mock.calls.map(([chunk]) => String(chunk)).filter((line) => line.includes("projectAliases"));
    expect(lines).toEqual([expect.stringMatching(/^codedeck: ignoring projectAliases/)]);
  });

  it("survives a setup save with its order intact", () => {
    writeConfig({ defaultAgent: "claude", projectAliases: aliases });

    const plan = buildSetupPlan(loadConfig(), {
      agents: { reviewer: { harness: "codex", model: "gpt-5" } },
    });
    saveConfig(plan.proposedConfig);

    const saved = JSON.parse(fs.readFileSync(getPaths().configFile, "utf8")) as CodedeckConfig;
    expect(saved.agents?.reviewer).toEqual({ harness: "codex", model: "gpt-5" });
    expect(saved.projectAliases).toEqual(aliases);
    expect(resolveProjectAliases(loadConfig(), vi.fn())).toEqual(aliases);
  });
});
