import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BASH } from "./helpers/platform.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const statusline = path.join(root, "plugin", "statusline.sh");
const project = path.basename(root);
const stripAnsi = (value: string) => value.replace(/\u001b\[[0-9;]*m/g, "");

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function basePayload(): Record<string, unknown> {
  return {
    session_name: "CodeDeck · codedeck · builder",
    workspace: { current_dir: root },
    worktree: { branch: "main" },
    context_window: { remaining_percentage: 68 },
    cost: { total_cost_usd: 0.25 },
  };
}

async function runStatusline(payload: Record<string, unknown>, codedeckDir: string): Promise<{
  output: string;
  stderr: string;
  exitCode: number | null;
}> {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEDECK_DIR: codedeckDir };
  delete env.CODEDECK_RUN_ID;
  return new Promise((resolve, reject) => {
    const child = spawn(BASH, [statusline], {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer | string) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer | string) => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ output, stderr, exitCode }));
    child.stdin.end(JSON.stringify(payload));
  });
}

describe("statusline Claude quota snapshot", () => {
  it("writes { capturedAt, rate_limits } atomically without changing the status line", async () => {
    const dir = tempDir("codedeck-statusline-quota-");
    const payload = {
      ...basePayload(),
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
        seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
        spend_limit: { used_percentage: 62.8, resets_at: 1740787200, period: "monthly" },
        unrecognised: { used_percentage: 99, resets_at: 1 },
      },
    };
    const result = await runStatusline(payload, dir);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(stripAnsi(result.output)).toBe(`builder · ${project}/main · ctx 68% · $0.25`);

    const quotaDir = path.join(dir, "quota");
    expect(readdirSync(quotaDir)).toEqual(["claude.json"]);
    const snapshot = JSON.parse(readFileSync(path.join(quotaDir, "claude.json"), "utf8"));
    expect(snapshot.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Number.isFinite(Date.parse(snapshot.capturedAt))).toBe(true);
    expect(snapshot.rate_limits).toEqual({
      five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
      seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
    });
  });

  it("accepts one window and ignores malformed or unrecognised windows", async () => {
    const dir = tempDir("codedeck-statusline-quota-");
    const result = await runStatusline({
      ...basePayload(),
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: 1738425600 },
        seven_day: { used_percentage: "bad", resets_at: 1738857600 },
      },
    }, dir);

    expect(result.exitCode).toBe(0);
    const snapshot = JSON.parse(readFileSync(path.join(dir, "quota", "claude.json"), "utf8"));
    expect(snapshot.rate_limits).toEqual({
      five_hour: { used_percentage: 10, resets_at: 1738425600 },
    });
  });

  it("does not write a snapshot when rate_limits is absent and still prints the status line", async () => {
    const dir = tempDir("codedeck-statusline-quota-");
    const result = await runStatusline(basePayload(), dir);

    expect(result.exitCode).toBe(0);
    expect(stripAnsi(result.output)).toBe(`builder · ${project}/main · ctx 68% · $0.25`);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("swallows snapshot write errors and keeps printing the status line", async () => {
    const dir = tempDir("codedeck-statusline-quota-");
    const blocked = path.join(dir, "not-a-directory");
    writeFileSync(blocked, "file");
    const result = await runStatusline({
      ...basePayload(),
      rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1738425600 } },
    }, blocked);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(stripAnsi(result.output)).toBe(`builder · ${project}/main · ctx 68% · $0.25`);
  });
});
