import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import type { NightView } from "../src/daemon/protocol.js";

const client = vi.hoisted(() => ({ request: vi.fn(), ensureDaemonStarted: vi.fn(async () => {}) }));
vi.mock("../src/daemon/ipc.js", () => ({ IpcClient: class { request = client.request; ensureDaemonStarted = client.ensureDaemonStarted; } }));
vi.mock("../src/git/project.js", () => ({ resolveProject: async (cwd: string) => `project of ${cwd}` }));

const { formatNight, parseUntil, registerNightCommand } = await import("../src/cli/commands/night.js");

const view = (extra: Partial<NightView> = {}): NightView => ({
  night: {
    sessionId: "aaaa1111bbbb2222", project: "/repo", cardId: 7, until: new Date(Date.now() + 3_600_000).toISOString(),
    startedAt: new Date().toISOString(), turnAt: new Date().toISOString(), turns: 4, idleTurns: 0,
  },
  session: { id: "aaaa1111bbbb2222", agent: "opencode", model: "p/m", status: "working" },
  workers: [], cards: [], notes: [], ...extra,
});

let out: string[];
let err: string[];
beforeEach(() => {
  out = []; err = [];
  vi.spyOn(console, "log").mockImplementation((line) => { out.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line) => { err.push(String(line)); });
  client.request.mockReset().mockResolvedValue(view());
});
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });

async function run(...args: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerNightCommand(program);
  await program.parseAsync(["node", "codedeck", "night", ...args]);
}

describe("parseUntil", () => {
  const at = (hours: number, minutes: number) => new Date(2026, 11, 27, hours, minutes);
  it("takes the next time the clock shows it", () => {
    expect(parseUntil("07:00", at(23, 30))).toEqual(new Date(2026, 11, 28, 7, 0));
    expect(parseUntil("7:05", at(2, 0))).toEqual(at(7, 5));
    expect(parseUntil("07:00", at(7, 0))).toEqual(new Date(2026, 11, 28, 7, 0));
  });
  it.each(["", "7", "24:00", "07:60", "7am", "07:00:00", "-1:00"])("refuses %j", (value) => {
    expect(parseUntil(value, at(2, 0))).toBeUndefined();
  });
});

describe("codedeck night", () => {
  it("starts with the goal, until 07:00 unless told otherwise", async () => {
    await run("finish the export", "--cwd", "/work");
    const [method, params] = client.request.mock.calls[0]!;
    expect(method).toBe("night.start");
    expect(params).toMatchObject({ goal: "finish the export", project: expect.stringMatching(/^project of .*work$/) });
    expect(new Date(params.until)).toEqual(parseUntil("07:00", new Date()));
    expect(out[0]).toMatch(/^Night started: opencode orchestrator \S+ goes until \d\d:\d\d\.$/);
    expect(out.join("\n")).toContain("card #7");
    expect(process.exitCode).toBeUndefined();
  });

  it("shows what will not work tonight before the human leaves (PERM-07)", async () => {
    client.request.mockResolvedValue(view({ warnings: ["The repository has no remote."] }));
    await run("finish the export");
    expect(out).toContain("Warning: The repository has no remote.");
    out.length = 0;
    await run("finish the export", "--json");
    expect(JSON.parse(out[0]!).warnings).toEqual(["The repository has no remote."]);
  });

  it("refuses a bad time without calling the daemon", async () => {
    await run("--until", "late", "--json");
    expect(client.request).not.toHaveBeenCalled();
    expect(JSON.parse(err[0]!)).toEqual({ error: { code: "INVALID_REQUEST", message: 'Invalid --until "late": expected HH:MM' } });
    expect(process.exitCode).toBe(1);
  });

  it("takes a mistyped subcommand for what it is, not for a goal", async () => {
    await run("staus");
    expect(client.request).not.toHaveBeenCalled();
    expect(err[0]).toContain('"staus" is not a command');
    expect(process.exitCode).toBe(1);
  });

  it("points at setup when nobody plays the orchestrator", async () => {
    client.request.mockRejectedValue(Object.assign(new Error("the orchestrator role has no harness bound to it"), { code: "ROLE_NOT_BOUND" }));
    await run();
    expect(err[0]).toContain("[ROLE_NOT_BOUND]");
    expect(err[1]).toMatch(/setup/);
    expect(process.exitCode).toBe(1);
  });

  it.each([["status", "night.get"], ["stop", "night.stop"]])("%s asks about the project, options on either side", async (command, method) => {
    await run(command, "--cwd", "/work", "--json");
    await run("--cwd", "/work", "--json", command);
    for (const call of client.request.mock.calls) {
      expect(call).toEqual([method, { project: expect.stringMatching(/^project of .*work$/) }]);
    }
    expect(client.request).toHaveBeenCalledTimes(2);
    expect(out.map((line) => JSON.parse(line).night.cardId)).toEqual([7, 7]);
  });
});

describe("formatNight", () => {
  it("shows the state, who works, the cards and the report", () => {
    const text = formatNight(view({
      night: { ...view().night, goal: "finish the export" },
      workers: [{ id: "w1", status: "completed" }, { id: "w2", status: "completed" }, { id: "w3", status: "working" }],
      cards: [{ id: 9, title: "Fix the export", stage: "review", ref: "PR 12" }],
      notes: [{ at: new Date(2026, 11, 27, 3, 5).toISOString(), author: "x", text: "Export fixed\nand tested" }],
    }));
    expect(text).toMatch(/^Night going until \d\d:\d\d\nGoal: finish the export\nOrchestrator: \S+ opencode \/ p\/m, working\nTurns: 4\nWorkers: 3 \(2 completed, 1 working\)/);
    expect(text).toContain("  #9 review  Fix the export (PR 12)");
    expect(text).toMatch(/Report \(card #7\):\n {2}.*03:05 {2}Export fixed\n {9}and tested$/);
  });

  it("says when it closes, waits for quota, is over or lost its session", () => {
    const now = new Date().toISOString();
    expect(formatNight(view({ night: { ...view().night, until: now } }))).toContain("Night closing");
    expect(formatNight(view({ session: { ...view().session!, status: "idle", retryAt: now } }))).toMatch(/waiting for quota until \d\d:\d\d/);
    expect(formatNight(view({ night: { ...view().night, endedAt: now, outcome: "stopped" } }))).toMatch(/^Night over since \d\d:\d\d \(stopped\)/);
    expect(formatNight(view({ session: null }))).toContain("Orchestrator: gone");
  });
});
