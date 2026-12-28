import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { IpcClient } from "../src/daemon/ipc.js";
import { diffOpencodeSession } from "../src/cli/commands/open.js";
import * as repository from "../src/git/repository.js";
import * as worktree from "../src/git/worktree.js";
import * as claudeLauncher from "../src/open/launchers/claude.js";
import * as opencodeLauncher from "../src/open/launchers/opencode.js";
import * as runtime from "../src/open/runtime.js";
import { setupOpenHarness } from "./helpers/open-harness.js";

vi.mock("node:child_process", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:child_process")>();
  return { ...mod, execFileSync: vi.fn() };
});

const originalCwd = process.cwd();
const { runOpen } = setupOpenHarness({ prefix: "codedeck-action-", restoreCwd: true });

function writeConfig(config: Record<string, unknown>): void {
  const configDir = process.env.CODEDECK_CONFIG_DIR;
  if (!configDir) throw new Error("test config directory is missing");
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify(config));
}

function mockClaudeLaunch(): void {
  vi.spyOn(claudeLauncher, "preflightModel").mockResolvedValue(undefined);
  vi.spyOn(claudeLauncher, "resolveBinary").mockResolvedValue("/bin/claude");
  vi.spyOn(claudeLauncher, "assertSupport").mockResolvedValue(undefined);
}

describe("opencode dispatch", () => {
  it("passes the resume value to session.adopt", async () => {
    await runOpen(["reviewer", "--no-theme", "--resume", "native-session-789"]);

    const adopt = vi.mocked(IpcClient.prototype.request).mock.calls.find(
      ([method]) => method === "session.adopt",
    );
    expect(adopt?.[1]).toMatchObject({ resume: "native-session-789" });
  });

  it("guarantees the daemon before spawning, in order", async () => {
    await runOpen(["reviewer", "--no-theme"]);

    const ensureOrder = vi.mocked(IpcClient.prototype.ensureDaemonStarted).mock
      .invocationCallOrder[0];
    const spawnOrder = vi.mocked(runtime.spawnHarness).mock.invocationCallOrder[0];
    expect(ensureOrder).toBeLessThan(spawnOrder);
  });

  it("spawns opencode with the inline contract and wires the farewell", async () => {
    await runOpen(["reviewer", "--no-theme"]);

    const [bin, args, opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(bin).toBe("/bin/opencode");
    expect(args.slice(0, 5)).toEqual(["--agent", "codedeck-reviewer", "--model", "prov/m", "--auto"]);
    const inline = JSON.parse((opts.envExtra as Record<string, string>).OPENCODE_CONFIG_CONTENT);
    expect(Object.keys(inline).sort()).toEqual(["agent", "command", "instructions"]);
    expect(typeof opts.onClose).toBe("function");

    opts.onClose();
    expect(runtime.finishOpenSession).toHaveBeenCalledWith(
      "reviewer",
      expect.stringContaining("codedeck-session-"),
    );
  });

  it("uses the top-level role binding when legacy setup data disagrees", async () => {
    const pointerKey = "activeProfile";
    const savedSetsKey = "profiles";
    writeConfig({
      agents: { reviewer: { harness: "opencode", model: "prov/top-level" } },
      [pointerKey]: "x",
      [savedSetsKey]: {
        x: { agents: { reviewer: { harness: "codex", model: "legacy" } } },
      },
    });

    await runOpen(["reviewer", "--no-theme"]);

    const [bin, args] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(bin).toBe("/bin/opencode");
    expect(args.slice(0, 5)).toEqual(["--agent", "codedeck-reviewer", "--model", "prov/top-level", "--auto"]);
  });

  // OP-13 retires OO-20: --worktree isolates through a CodeDeck-side
  // checkout instead of warning and continuing.
  it("isolates --worktree in a fresh checkout", async () => {
    vi.spyOn(repository, "getGitInfo").mockResolvedValue({ root: "/repo", head: "abc", branch: "main" });
    const create = vi
      .spyOn(worktree, "createWorktree")
      .mockResolvedValue({ path: "/wt/123", branch: "ra/reviewer-x", baseCommit: "abc" });

    await runOpen(["reviewer", "--no-theme", "--worktree"]);

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ repoRoot: "/repo", name: "reviewer" }),
    );
    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(opts.cwd).toBe("/wt/123");
  });

  it("aborts before spawn when the checkout fails", async () => {
    vi.spyOn(repository, "getGitInfo").mockResolvedValue({ root: "/repo", head: "abc", branch: "main" });
    vi.spyOn(worktree, "createWorktree").mockRejectedValue(new Error("git blew up"));

    await expect(runOpen(["reviewer", "--no-theme", "--worktree"])).rejects.toThrow(
      "git blew up",
    );
    expect(runtime.spawnHarness).not.toHaveBeenCalled();
  });

  it("aborts before spawn when outside a git repository", async () => {
    vi.spyOn(repository, "getGitInfo").mockResolvedValue(null);
    const create = vi.spyOn(worktree, "createWorktree");

    await expect(runOpen(["reviewer", "--no-theme", "--worktree"])).rejects.toThrow(
      /git repository/,
    );
    expect(create).not.toHaveBeenCalled();
    expect(runtime.spawnHarness).not.toHaveBeenCalled();
  });

  it("accepts --no-theme without touching the inline contract", async () => {
    await runOpen(["reviewer", "--no-theme"]);

    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    const inline = JSON.parse((opts.envExtra as Record<string, string>).OPENCODE_CONFIG_CONTENT);
    expect(Object.keys(inline).sort()).toEqual(["agent", "command", "instructions"]);
  });

  it("never spawns when the contract cannot be built", async () => {
    vi.spyOn(opencodeLauncher, "buildInlineConfig").mockImplementationOnce(() => {
      throw new Error("no contract");
    });

    await expect(runOpen(["reviewer", "--no-theme"])).rejects.toThrow("no contract");
    expect(runtime.spawnHarness).not.toHaveBeenCalled();
  });

  it("starts outside a git repo without complaint", async () => {
    process.chdir(os.tmpdir());

    await runOpen(["reviewer", "--no-theme"]);

    expect(runtime.spawnHarness).toHaveBeenCalledTimes(1);
  });

  it("selects the managed theme through an ephemeral dir unless --no-theme", async () => {
    vi.spyOn(runtime, "playBoot").mockResolvedValue(undefined);
    vi.spyOn(opencodeLauncher, "ensureOpencodeTheme").mockReturnValue(true);
    vi.spyOn(opencodeLauncher, "createEphemeralTuiDir").mockReturnValue("/tmp/fake-tui");
    const remove = vi.spyOn(opencodeLauncher, "removeEphemeralTuiDir").mockImplementation(() => {});

    await runOpen(["reviewer"]);

    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    const envExtra = opts.envExtra as Record<string, string>;
    expect(envExtra.OPENCODE_CONFIG_CONTENT).toContain("codedeck-reviewer");
    expect(envExtra.OPENCODE_CONFIG_DIR).toBe("/tmp/fake-tui");
    expect(typeof opts.onClose).toBe("function");

    opts.onClose();
    expect(remove).toHaveBeenCalledWith("/tmp/fake-tui");
    expect(runtime.finishOpenSession).toHaveBeenCalled();
  });

  it("leaves the user theme alone with --no-theme", async () => {
    const ensure = vi.spyOn(opencodeLauncher, "ensureOpencodeTheme");
    const create = vi.spyOn(opencodeLauncher, "createEphemeralTuiDir");

    await runOpen(["reviewer", "--no-theme"]);

    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(ensure).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(opts.envExtra as Record<string, string>).not.toHaveProperty("OPENCODE_CONFIG_DIR");
  });

  it("launches unthemed when the theme cannot be ensured", async () => {
    vi.spyOn(runtime, "playBoot").mockResolvedValue(undefined);
    vi.spyOn(opencodeLauncher, "ensureOpencodeTheme").mockReturnValue(false);
    const create = vi.spyOn(opencodeLauncher, "createEphemeralTuiDir");

    await runOpen(["reviewer"]);

    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(create).not.toHaveBeenCalled();
    expect(opts.envExtra as Record<string, string>).not.toHaveProperty("OPENCODE_CONFIG_DIR");
    expect(runtime.spawnHarness).toHaveBeenCalledTimes(1);
  });
});

describe("diffOpencodeSession", () => {
  it("returns the one session that appeared between snapshots", () => {
    expect(
      diffOpencodeSession(
        [{ id: "ses_old1", created: 1 }],
        [
          { id: "ses_old1", created: 1 },
          { id: "ses_f87425ee9ffejNZXkRaHKoEc3G", created: 2 },
        ],
      ),
    ).toBe("ses_f87425ee9ffejNZXkRaHKoEc3G");
  });

  it("returns undefined when zero or several sessions are new", () => {
    const same = [{ id: "ses_old1", created: 1 }];
    expect(diffOpencodeSession(same, same)).toBeUndefined();
    expect(
      diffOpencodeSession(same, [
        ...same,
        { id: "ses_new1", created: 2 },
        { id: "ses_new2", created: 3 },
      ]),
    ).toBeUndefined();
  });

  it("identifies an existing session whose updated timestamp moved forward when no session is new", () => {
    const baseline = [
      { id: "ses_a", created: 1, updated: 10 },
      { id: "ses_b", created: 1, updated: 10 },
    ];
    expect(
      diffOpencodeSession(baseline, [
        { id: "ses_a", created: 1, updated: 20 },
        baseline[1],
      ]),
    ).toBe("ses_a");
  });

  it("picks the strictly newest updated session when multiple existing sessions were touched", () => {
    const baseline = [
      { id: "ses_a", created: 1, updated: 10 },
      { id: "ses_b", created: 1, updated: 10 },
    ];
    expect(
      diffOpencodeSession(baseline, [
        { id: "ses_a", created: 1, updated: 30 },
        { id: "ses_b", created: 1, updated: 20 },
      ]),
    ).toBe("ses_a");
  });

  it("returns undefined when multiple sessions share the same latest updated timestamp", () => {
    const baseline = [
      { id: "ses_a", created: 1, updated: 10 },
      { id: "ses_b", created: 1, updated: 10 },
    ];
    expect(
      diffOpencodeSession(baseline, [
        { id: "ses_a", created: 1, updated: 20 },
        { id: "ses_b", created: 1, updated: 20 },
      ]),
    ).toBeUndefined();
  });

  it("ignores rows without string ids on either side", () => {
    expect(
      diffOpencodeSession(
        [{ id: 42, created: 1 }],
        [{ id: 42, created: 1 }, { id: "ses_new1", created: 2 }],
      ),
    ).toBe("ses_new1");
    expect(diffOpencodeSession([], [{ created: 2 }])).toBeUndefined();
  });
});

describe("opencode resume capture", () => {
  // sessionsDir() derives from CODEDECK_DIR, so the temp dir must cover
  // runOpen (which computes sessionFile) as well as onClose (which writes).
  async function withTempCodedeckDir(body: () => Promise<void>): Promise<void> {
    const previous = process.env.CODEDECK_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-state-"));
    process.env.CODEDECK_DIR = dir;
    try {
      await body();
    } finally {
      if (previous === undefined) delete process.env.CODEDECK_DIR;
      else process.env.CODEDECK_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async function captureOpenSession(args: string[] = ["reviewer", "--no-theme"]): Promise<string | undefined> {
    let captured: string | undefined;
    await withTempCodedeckDir(async () => {
      await runOpen(args);
      const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
      opts.onClose();
      const sessionFile = vi.mocked(runtime.finishOpenSession).mock.calls[0][1] as string;
      if (fs.existsSync(sessionFile)) {
        captured = fs.readFileSync(sessionFile, "utf8");
      }
    });
    return captured;
  }

  // probe-session-id-2026-09-07: snapshot before spawn, diff after close,
  // exactly one new session or no hint.
  it("leaves the captured id where the farewell reads it", async () => {
    vi.mocked(execFileSync)
      .mockReturnValueOnce(JSON.stringify([{ id: "ses_old1", created: 1 }]))
      .mockReturnValueOnce(
        JSON.stringify([
          { id: "ses_old1", created: 1 },
          { id: "ses_f87425ee9ffejNZXkRaHKoEc3G", created: 2 },
        ]),
      );

    expect(await captureOpenSession()).toBe("ses_f87425ee9ffejNZXkRaHKoEc3G");
  });

  it("captures an existing session id when it was continued and updated", async () => {
    vi.mocked(execFileSync)
      .mockReturnValueOnce(
        JSON.stringify([
          { id: "ses_f82b88106ffeB9yHJu47iWswnC", created: 1, updated: 10 },
          { id: "ses_other", created: 1, updated: 10 },
        ]),
      )
      .mockReturnValueOnce(
        JSON.stringify([
          { id: "ses_f82b88106ffeB9yHJu47iWswnC", created: 1, updated: 20 },
          { id: "ses_other", created: 1, updated: 10 },
        ]),
      );

    expect(await captureOpenSession()).toBe("ses_f82b88106ffeB9yHJu47iWswnC");
  });

  it("preserves explicit --resume id when diff is ambiguous or empty", async () => {
    const same = JSON.stringify([{ id: "ses_f82b88106ffeB9yHJu47iWswnC", created: 1, updated: 10 }]);
    vi.mocked(execFileSync).mockReturnValueOnce(same).mockReturnValueOnce(same);

    expect(
      await captureOpenSession(["reviewer", "--no-theme", "--resume", "ses_f82b88106ffeB9yHJu47iWswnC"]),
    ).toBe("ses_f82b88106ffeB9yHJu47iWswnC");
  });

  it("opens normally when the snapshot itself fails", async () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error("no opencode here");
    });

    const captured = await captureOpenSession();
    expect(runtime.spawnHarness).toHaveBeenCalledTimes(1);
    expect(captured).toBeUndefined();
  });

  it("leaves no id behind when the diff is ambiguous", async () => {
    const same = JSON.stringify([{ id: "ses_old1", created: 1 }]);
    vi.mocked(execFileSync).mockReturnValueOnce(same).mockReturnValueOnce(same);

    expect(await captureOpenSession()).toBeUndefined();
  });
});

describe("opencode session name", () => {
  // probe-name-2026-09-07 came back negative: no launch-time name channel
  // on the TUI, so the open sends nothing and the banner stays the surface.
  it("sends no name and keeps the banner as the guaranteed surface", async () => {
    await runOpen(["reviewer", "--no-theme"]);

    const [, args, opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args).not.toContain("--title");
    expect(Object.keys(opts.envExtra as Record<string, string>).join(" ")).not.toMatch(
      /title/i,
    );
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith(
      "reviewer",
      "prov/m",
      "default",
    );
  });
});

describe("opencode effort", () => {
  // Opencode takes effort as the model variant, provider/model#effort
  // (docs/harness-behaviour.md, measured 2026-12-17).
  const spawnedModel = () => {
    const [, args] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    return (args as string[])[(args as string[]).indexOf("--model") + 1];
  };
  const adoptParams = () =>
    vi.mocked(IpcClient.prototype.request).mock.calls.find(([method]) => method === "session.adopt")?.[1];

  it("EFF-12: sends an explicit --effort as the model variant and names it in the banner", async () => {
    await runOpen(["reviewer", "--no-theme", "--effort", "high"]);

    expect(spawnedModel()).toBe("prov/m#high");
    expect(adoptParams()).toHaveProperty("effort", "high");
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith("reviewer", "prov/m", "high");
  });

  it("EFF-12: sends a role-bound effort as the model variant and persists it", async () => {
    writeConfig({ agents: { reviewer: { harness: "opencode", model: "prov/m", effort: "high" } } });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme"]);

    expect(spawnedModel()).toBe("prov/m#high");
    expect(adoptParams()).toHaveProperty("effort", "high");
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("open` is deprecated");
  });

  it("EFF-14: opens without an effort, unchanged and silent", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme"]);

    expect(spawnedModel()).toBe("prov/m");
    expect(adoptParams()).not.toHaveProperty("effort");
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith("reviewer", "prov/m", "default");
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("open` is deprecated");
  });

  it("EFF-13: keeps a model that names a variant, drops the effort with one warning", async () => {
    writeConfig({ agents: { reviewer: { harness: "opencode", model: "prov/m#low", effort: "high" } } });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme"]);

    expect(spawnedModel()).toBe("prov/m#low");
    expect(adoptParams()).not.toHaveProperty("effort");
    expect(err).toHaveBeenCalledTimes(2);
    expect(String(err.mock.calls[1][0])).toContain('"prov/m#low"');
  });
  it("forwards explicit --effort as #variant, updates banner, and persists it", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme", "--effort", "high"]);

    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("open` is deprecated");
    const [, args, opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args.slice(0, 5)).toEqual(["--agent", "codedeck-reviewer", "--model", "prov/m#high", "--auto"]);
    const inline = JSON.parse((opts.envExtra as Record<string, string>).OPENCODE_CONFIG_CONTENT);
    expect(inline.agent["codedeck-reviewer"].model).toBe("prov/m#high");
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith(
      "reviewer",
      "prov/m",
      "high",
    );
    const adopt = vi.mocked(IpcClient.prototype.request).mock.calls.find(([method]) => method === "session.adopt");
    expect(adopt?.[1]).toMatchObject({ effort: "high" });
  });

  it("stays silent and keeps default without --effort or bound effort", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme"]);

    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("open` is deprecated");
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith(
      "reviewer",
      "prov/m",
      "default",
    );
    const adopt = vi.mocked(IpcClient.prototype.request).mock.calls.find(([method]) => method === "session.adopt");
    expect(adopt?.[1]).not.toHaveProperty("effort");
  });

  it("forwards a role-bound effort as #variant and persists it", async () => {
    writeConfig({ agents: { reviewer: { harness: "opencode", model: "prov/m", effort: "high" } } });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await runOpen(["reviewer", "--no-theme"]);

    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("open` is deprecated");
    const [, args, opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args.slice(0, 5)).toEqual(["--agent", "codedeck-reviewer", "--model", "prov/m#high", "--auto"]);
    const inline = JSON.parse((opts.envExtra as Record<string, string>).OPENCODE_CONFIG_CONTENT);
    expect(inline.agent["codedeck-reviewer"].model).toBe("prov/m#high");
    const adopt = vi.mocked(IpcClient.prototype.request).mock.calls.find(([method]) => method === "session.adopt");
    expect(adopt?.[1]).toMatchObject({ effort: "high" });
  });
});

describe("claude dispatch", () => {
  it("flushes native ids before finishing and releasing a Claude session", async () => {
    const previousCodedeckDir = process.env.CODEDECK_DIR;
    const codedeckDir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-claude-close-"));
    process.env.CODEDECK_DIR = codedeckDir;
    vi.useFakeTimers();

    try {
      writeConfig({
        agents: { general: { harness: "claude", model: "m", effort: "high" } },
      });
      mockClaudeLaunch();

      await runOpen(["general", "--no-theme"]);

      const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
      const nativeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      fs.writeFileSync(opts.sessionFile, `${nativeId}\n`);
      await opts.onClose();

      const request = vi.mocked(IpcClient.prototype.request);
      const linkIndex = request.mock.calls.findIndex(
        ([method, params]) =>
          method === "session.linkNative" &&
          (params as { nativeId?: string }).nativeId === nativeId,
      );
      const releaseIndex = request.mock.calls.findIndex(
        ([method]) => method === "session.release",
      );
      expect(linkIndex).toBeGreaterThanOrEqual(0);
      expect(releaseIndex).toBeGreaterThanOrEqual(0);
      expect(runtime.finishOpenSession).toHaveBeenCalledTimes(1);

      const linkOrder = request.mock.invocationCallOrder[linkIndex]!;
      const finishOrder = vi.mocked(runtime.finishOpenSession).mock.invocationCallOrder[0]!;
      const releaseOrder = request.mock.invocationCallOrder[releaseIndex]!;
      expect(linkOrder).toBeLessThan(finishOrder);
      expect(finishOrder).toBeLessThan(releaseOrder);
    } finally {
      vi.useRealTimers();
      if (previousCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
      else process.env.CODEDECK_DIR = previousCodedeckDir;
      fs.rmSync(codedeckDir, { recursive: true, force: true });
    }
  });

  it("omits --remote-control when config disables it", async () => {
    const configDir = process.env.CODEDECK_CONFIG_DIR;
    if (!configDir) throw new Error("test config directory is missing");
    fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ remoteControl: false, agents: { general: { harness: "claude", model: "m", effort: "high" } } }));
    mockClaudeLaunch();

    await runOpen(["general", "--no-theme"]);

    const [, args] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args).not.toContain("--remote-control");
  });

  it("passes the resolved orchestrator mode through to Claude", async () => {
    writeConfig({
      agents: { orchestrator: { harness: "claude", model: "m", effort: "high" } },
      orchestrator: {
        investigate: "read",
        selfWork: "trivial",
        tools: "edit",
        parallelism: 2,
      },
    });
    mockClaudeLaunch();

    await runOpen(["orchestrator", "--no-theme"]);

    const [, args] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args.slice(args.indexOf("--agent"), args.indexOf("--agent") + 2)).toEqual([
      "--agent",
      "codedeck:orchestrator-edit",
    ]);
    expect(args).toContain("--append-system-prompt");
    expect(args[args.indexOf("--append-system-prompt") + 1]).toContain(
      "Run at most 2 workers concurrently.",
    );
  });

  it("launches a bound role with its own effort and persists it on adopt", async () => {
    writeConfig({
      agents: { general: { harness: "claude", model: "m", effort: "max" } },
    });
    mockClaudeLaunch();

    await runOpen(["general", "--no-theme"]);

    const [, args] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual([
      "--effort",
      "max",
    ]);
    expect(vi.mocked(runtime.renderBanner)).toHaveBeenCalledWith("general", "m", "max");
    const adopt = vi.mocked(IpcClient.prototype.request).mock.calls.find(([method]) => method === "session.adopt");
    expect(adopt?.[1]).toMatchObject({ agent: "claude", model: "m", effort: "max" });
  });

  it("passes the resolved orchestrator mode through to OpenCode", async () => {
    writeConfig({
      orchestrator: {
        investigate: "read",
        selfWork: "trivial",
        tools: "read",
      },
      agents: { orchestrator: { harness: "opencode", model: "prov/m" } },
    });

    await runOpen(["orchestrator", "--no-theme"]);

    const [, , opts] = vi.mocked(runtime.spawnHarness).mock.calls[0];
    const agent = JSON.parse((opts.envExtra as Record<string, string>).OPENCODE_CONFIG_CONTENT)
      .agent["codedeck-orchestrator"];
    expect(agent.permission).toEqual({
      read: "allow",
      edit: "deny",
      write: "deny",
      task: "deny",
      bash: "allow",
    });
    expect(agent.prompt).toContain("Investigation allowance: read.");
  });
});

describe("currentWorkingDirectory", () => {
  // Windows refuses to delete a directory that is a process's cwd.
  it.skipIf(process.platform === "win32")("throws when the cwd was deleted underneath", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-dead-cwd-"));
    process.chdir(dir);
    fs.rmdirSync(dir);
    try {
      expect(() => runtime.currentWorkingDirectory()).toThrow(/no longer exists/);
    } finally {
      process.chdir(originalCwd);
    }
  });
});
