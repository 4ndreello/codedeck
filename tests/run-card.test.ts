import { Command } from "commander";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

beforeEach(() => {
  errors = [];
  configDir = mkdtempSync(path.join(tmpdir(), "codedeck-run-card-"));
  process.env.CODEDECK_CONFIG_DIR = configDir;
  request.mockReset();
  request.mockResolvedValue({ session: { id: "abcd", agent: "claude" } });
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
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
});

async function created(argv: string[]): Promise<Record<string, unknown>> {
  await expect(runProgram([...argv, "--bg"])).rejects.toThrow(Exited);
  const call = request.mock.calls.find(([method]) => method === "session.create");
  expect(call).toBeDefined();
  return call![1] as Record<string, unknown>;
}

describe("codedeck run --card", () => {
  it("sends the card id on session.create", async () => {
    const params = await created(["do the thing", "--agent", "claude", "--effort", "high", "--card", "12"]);

    expect(params.cardId).toBe(12);
  });

  it("sends no card id when --card is absent", async () => {
    const params = await created(["do the thing", "--agent", "claude", "--effort", "high"]);

    expect(params).not.toHaveProperty("cardId");
  });

  it.each(["abc", "1.5", "0", "-2"])(
    "rejects a non-integer --card %s before any request",
    async (value) => {
      await expect(
        runProgram(["do the thing", "--agent", "claude", "--effort", "high", "--card", value, "--bg"]),
      ).rejects.toThrow(expect.objectContaining({ code: 3 }));

      expect(request).not.toHaveBeenCalled();
      expect(errors).toEqual([`[CARD_NOT_FOUND] Invalid --card "${value}": expected a positive integer card id.`]);
    },
  );

  it("prints the daemon's code when card creation is refused", async () => {
    request.mockRejectedValue(Object.assign(new Error('Card "99" not found'), { code: "CARD_NOT_FOUND" }));

    await expect(
      runProgram(["do the thing", "--agent", "claude", "--effort", "high", "--card", "99", "--bg"]),
    ).rejects.toThrow(expect.objectContaining({ code: 3 }));

    expect(errors.join("\n")).toContain("CARD_NOT_FOUND");
    expect(errors.join("\n")).toContain('Card "99" not found');
  });
});
