import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/core/errors.js";
import { withHiddenConsole } from "../src/drivers/helpers.js";

const root = path.resolve(import.meta.dirname, "..");
const launcher = fileURLToPath(new URL("../src/drivers/hidden-console.ts", import.meta.url));

function launch(...args: string[]) {
  return spawnSync(process.execPath, [launcher, ...args], { encoding: "utf8", windowsHide: true });
}

describe("no console windows on Windows", () => {
  // The daemon has no console, so a child spawned without windowsHide opens a
  // visible one. src/utils/exec.ts is the one place that may call execFile.
  it("runs every git call through the hidden execFile", () => {
    for (const file of fs.readdirSync(path.join(root, "src", "git"))) {
      const source = fs.readFileSync(path.join(root, "src", "git", file), "utf8");
      expect(source, file).not.toContain("node:child_process");
    }
    const daemon = fs.readFileSync(path.join(root, "src", "daemon", "daemon.ts"), "utf8");
    expect(daemon).not.toContain("node:child_process");
  });

  it("puts a Windows harness behind the launcher that owns a hidden console", () => {
    const target = { cmd: "C:\\npm\\claude.exe", args: ["-p", "oi"] };

    expect(withHiddenConsole(target, "win32")).toEqual({
      cmd: process.execPath,
      args: [launcher, "quoted", "C:\\npm\\claude.exe", "-p", "oi"],
    });
    expect(withHiddenConsole({ ...target, windowsVerbatimArguments: true }, "win32")).toEqual({
      cmd: process.execPath,
      args: [launcher, "verbatim", "C:\\npm\\claude.exe", "-p", "oi"],
    });
    expect(withHiddenConsole(target, "linux")).toBe(target);
  });

  it("leaves an unresolved command alone, so the spawn itself reports ENOENT", () => {
    const target = { cmd: "claude", args: [] };
    expect(withHiddenConsole(target, "win32")).toBe(target);
  });
});

describe("hidden-console launcher", () => {
  it("forwards arguments, output and the exit code", () => {
    const script = "console.log(JSON.stringify(process.argv.slice(1))); console.error('err'); process.exit(7)";
    const args = ["two words", 'a "quote"', "100% & done", "olá\nmundo", ""];

    const result = launch("quoted", process.execPath, "-e", script, "--", ...args);

    expect(JSON.parse(result.stdout)).toEqual(args);
    expect(result.stderr).toContain("err");
    expect(result.status).toBe(7);
  });

  it("reports a harness that cannot start as infra, not as a failed task", () => {
    const result = launch("quoted", path.join(root, "no-such-harness"));

    expect(result.status).toBe(1);
    expect(classifyFailure(result.stderr, result.status)).toMatchObject({ code: "SPAWN_FAILED", blame: "infra" });
  });
});
