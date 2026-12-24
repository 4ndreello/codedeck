import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { defaultConfig, loadConfig, readConfigForLoad, readConfigForSetup } from "../src/config/config.js";
import { describeConfigRead } from "../src/cli/commands/doctor.js";

const saved = {
  home: process.env.HOME,
  configDir: process.env.CODEDECK_CONFIG_DIR,
  xdg: process.env.XDG_CONFIG_HOME,
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "codedeck-load-home-"));
  process.env.HOME = home;
  delete process.env.CODEDECK_CONFIG_DIR;
  delete process.env.XDG_CONFIG_HOME;
});

afterEach(() => {
  restore("HOME", saved.home);
  restore("CODEDECK_CONFIG_DIR", saved.configDir);
  restore("XDG_CONFIG_HOME", saved.xdg);
  vi.restoreAllMocks();
});

function writeJson(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, contents, "utf8");
}

const legacyFile = () => path.join(home, ".codedeck", "config.json");
const canonicalFile = () => path.join(home, ".config", "codedeck", "config.json");

const legacyConfig = {
  defaultAgent: "codex",
  agents: { reviewer: { harness: "codex", model: "gpt-5" } },
};

describe("loadConfig location", () => {
  it("honours a legacy-only config, as setup does", () => {
    writeJson(legacyFile(), JSON.stringify(legacyConfig));

    const loaded = loadConfig();
    expect(loaded).toMatchObject(legacyConfig);
    expect(readConfigForSetup().config).toEqual(loaded);
    expect(readConfigForLoad()).toMatchObject({ status: "ok", source: "legacy", path: legacyFile() });
  });

  it("prefers the canonical file over the legacy one", () => {
    writeJson(legacyFile(), JSON.stringify(legacyConfig));
    writeJson(canonicalFile(), JSON.stringify({ defaultAgent: "claude" }));

    expect(loadConfig().defaultAgent).toBe("claude");
    expect(loadConfig().agents).toBeUndefined();
  });

  it("ignores the legacy file under a config override", () => {
    writeJson(legacyFile(), JSON.stringify(legacyConfig));
    process.env.CODEDECK_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), "codedeck-load-override-"));

    expect(loadConfig()).toEqual(defaultConfig());
    expect(readConfigForLoad().source).toBe("none");
  });

  // Creating a file symlink takes a privilege on Windows.
  it.skipIf(process.platform === "win32")("follows a symlinked config file when only reading", () => {
    const target = path.join(home, "dotfiles", "codedeck.json");
    writeJson(target, JSON.stringify({ defaultAgent: "opencode" }));
    fs.mkdirSync(path.dirname(canonicalFile()), { recursive: true });
    fs.symlinkSync(target, canonicalFile());

    expect(loadConfig().defaultAgent).toBe("opencode");
  });
});

describe("loadConfig with an unreadable config", () => {
  it("warns once with the path and falls back to defaults", () => {
    writeJson(canonicalFile(), "{bad");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(loadConfig()).toEqual(defaultConfig());
    expect(loadConfig()).toEqual(defaultConfig());

    expect(stderr).toHaveBeenCalledTimes(1);
    const line = String(stderr.mock.calls[0]?.[0]);
    expect(line).toContain(canonicalFile());
    expect(line).toContain("using defaults");
    expect(line.trimEnd().split("\n")).toHaveLength(1);
  });

  it("warns for a legacy file that is not a JSON object", () => {
    writeJson(legacyFile(), "[1, 2]");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(loadConfig()).toEqual(defaultConfig());
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(String(stderr.mock.calls[0]?.[0])).toContain(legacyFile());
  });

  it("stays quiet when no config exists", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(loadConfig()).toEqual(defaultConfig());
    expect(stderr).not.toHaveBeenCalled();
  });
});

describe("describeConfigRead", () => {
  it("shows the path, where it came from and whether it applies", () => {
    expect(describeConfigRead({ path: "/c.json", source: "canonical", status: "ok" })).toBe("/c.json ✓");
    expect(describeConfigRead({ path: "/l.json", source: "legacy", status: "ok" })).toBe("/l.json ✓ (legacy location)");
    expect(describeConfigRead({ path: "/c.json", source: "canonical", status: "invalid" })).toBe(
      "/c.json ✗ invalid, using defaults",
    );
    expect(describeConfigRead({ path: "/c.json", source: "none", status: "missing" })).toBe(
      "/c.json (not found, using defaults)",
    );
  });
});
