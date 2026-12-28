import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), isDaemonRunning: vi.fn() }));

vi.mock("../src/daemon/ipc.js", () => ({
  IpcClient: class {
    ensureDaemonStarted = vi.fn(async () => {});
    request = mocks.request;
  },
  isDaemonRunning: mocks.isDaemonRunning,
}));

import {
  registerDoctorCommand,
  renderCooldownsSection,
  renderRolesSection,
  resolveRoleReadiness,
} from "../src/cli/commands/doctor.js";
import { ROLES } from "../src/core/roles.js";

const strip = (value: string) => value.replace(/\x1b\[[0-9;]*m/g, "");
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalConfigDir === undefined) delete process.env.CODEDECK_CONFIG_DIR;
  else process.env.CODEDECK_CONFIG_DIR = originalConfigDir;
});

function mockDoctor(agents: Record<string, { installed: boolean }>) {
  const result = {
    node: { version: "v24" },
    git: { installed: true, version: "git" },
    agents,
    daemon: { running: true, pid: 1, uptime: 1000 },
    database: { path: "/tmp/db", exists: true },
    power: { serviceInstalled: false },
  };
  mocks.isDaemonRunning.mockResolvedValue(true);
  mocks.request.mockResolvedValue(result);
  return result;
}

async function runDoctor(...args: string[]) {
  const program = new Command();
  registerDoctorCommand(program);
  await program.parseAsync(["node", "codedeck", "doctor", ...args]);
}

describe("doctor roles section", () => {
  it("reports every role, bound or not", () => {
    const rows = resolveRoleReadiness({
      defaultAgent: "claude",
      agents: { auditor: { harness: "opencode", model: "meta/muse" } },
    });

    expect(rows.map((row) => row.role)).toEqual([...ROLES]);
    expect(rows.find((row) => row.role === "auditor")).toEqual({
      role: "auditor",
      harness: "opencode",
      model: "meta/muse",
      fallback: "claude",
    });
    expect(rows.find((row) => row.role === "reviewer")).toEqual({
      role: "reviewer",
      fallback: "claude",
    });
  });

  // A half-written entry is already rejected by resolveRoleBinding, and doctor
  // has to agree with it: reporting a harness the run would not use is worse
  // than reporting none.
  it("treats a half-written binding as unbound, the way run does", () => {
    const rows = resolveRoleReadiness({
      agents: {
        general: { harness: "wat" as never, model: "m" },
        reviewer: { harness: "codex", model: "  " },
      },
    });

    expect(rows.find((row) => row.role === "general")?.harness).toBeUndefined();
    expect(rows.find((row) => row.role === "reviewer")?.harness).toBeUndefined();
  });

  it("falls back to claude when no default agent is configured", () => {
    expect(resolveRoleReadiness({}).every((row) => row.fallback === "claude")).toBe(true);
    expect(
      resolveRoleReadiness({ defaultAgent: "codex" }).every((row) => row.fallback === "codex"),
    ).toBe(true);
  });

  // The whole point of the section is that an unbound role is visibly a
  // problem: it is what let an auditor bound to opencode run on claude with
  // nothing on screen to say so.
  it("names where an unbound worker role lands and keeps unbound orchestrator informational", () => {
    const lines = strip(
      renderRolesSection(
        resolveRoleReadiness({
          defaultAgent: "claude",
          agents: { general: { harness: "opencode", model: "prov/m", effort: "high" } },
        }),
      ),
    ).split("\n");

    expect(lines[0]).toBe("Roles");
    expect(lines.find((line) => line.includes("general"))).toContain(
      "✓ opencode / prov/m (high)",
    );
    expect(lines.find((line) => line.includes("orchestrator"))).toContain(
      "optional headless role, runs on claude",
    );
    expect(lines.find((line) => line.includes("orchestrator"))).not.toContain("✗");
    expect(lines.find((line) => line.includes("auditor"))).toContain("✗ unbound, runs on claude");
  });

  it("uses top-level bindings and omits legacy setup keys from doctor output", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "codedeck-doctor-config-"));
    process.env.CODEDECK_CONFIG_DIR = configDir;
    const pointerKey = "activeProfile";
    const savedSetsKey = "profiles";
    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      agents: { reviewer: { harness: "codex", model: "top-level" } },
      [pointerKey]: "x",
      [savedSetsKey]: { x: { agents: { reviewer: { harness: "omp", model: "legacy" } } } },
    }));
    const doctorResult = mockDoctor({});

    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctor("--json");
    const payload = JSON.parse(String(output.mock.calls[0]?.[0]));
    const errorKey = pointerKey + "Error";

    expect(payload.roles.find((row: { role: string }) => row.role === "reviewer")).toMatchObject({
      harness: "codex",
      model: "top-level",
    });
    expect(payload.defaultAgent).toBe("claude");
    expect(payload.orchestrator).toEqual({
      label: "dispatcher",
      investigate: "none",
      selfWork: "none",
      tools: "dispatch",
      parallelism: null,
    });
    expect(Array.isArray(payload.skills["use-codedeck"])).toBe(true);
    expect(payload).not.toHaveProperty(pointerKey);
    expect(payload).not.toHaveProperty(errorKey);

    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor();
    const text = output.mock.calls.map((call) => String(call[0])).join("\n");

    expect(text).toContain("Roles");
    expect(text).toContain("Skills (/use-codedeck)");
    expect(text).not.toContain("Profile");
  });

  it("includes ordered tiers only when a role has valid fallbacks", () => {
    const rows = resolveRoleReadiness({
      defaultAgent: "claude",
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
          ],
        },
        reviewer: {
          harness: "claude",
          model: "claude-sonnet",
          fallbacks: [{ harness: "claude", model: "claude-sonnet" }],
        },
      },
    });

    expect(rows.find((row) => row.role === "general")?.tiers).toEqual([
      { harness: "claude", model: "claude-opus" },
      { harness: "codex", model: "gpt-5" },
      { harness: "opencode", model: "deepseek/r1" },
    ]);
    const reviewer = rows.find((row) => row.role === "reviewer")!;
    expect(Object.hasOwn(reviewer, "tiers")).toBe(false);
  });

  it("renders the tier chain in order and warns when a fallback harness is not detected", () => {
    const rows = resolveRoleReadiness({
      defaultAgent: "claude",
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
          ],
        },
      },
    });

    const output = strip(renderRolesSection(rows, new Set(["claude", "opencode"])));
    const lines = output.split("\n");
    expect(lines.find((line) => line.startsWith("  general "))).toContain(
      "claude / claude-opus → codex / gpt-5 → opencode / deepseek/r1",
    );
    const warning = lines.find((line) => line.includes("general") && line.includes("codex") && line.includes("✗"));
    expect(warning).toBeDefined();
    expect(warning).toContain("codex not detected");
    expect(lines.some((line) => line.includes("opencode not detected"))).toBe(false);
  });

  it("exposes tiers in --json and warns about undetected fallback harnesses in text output", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "codedeck-doctor-tiers-"));
    process.env.CODEDECK_CONFIG_DIR = configDir;
    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [{ harness: "opencode", model: "deepseek/r1" }],
        },
      },
    }));
    const doctorResult = mockDoctor({
      claude: { installed: true },
      opencode: { installed: false },
    });

    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctor("--json");
    const payload = JSON.parse(String(output.mock.calls[0]?.[0]));
    expect(payload.roles.find((row: { role: string }) => row.role === "general")?.tiers).toEqual([
      { harness: "claude", model: "claude-opus" },
      { harness: "opencode", model: "deepseek/r1" },
    ]);

    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor();
    const text = strip(output.mock.calls.map((call) => String(call[0])).join("\n"));
    expect(text).toContain("claude / claude-opus → opencode / deepseek/r1");
    expect(text).toContain("general fallback");
    expect(text).toContain("opencode not detected");
  });

  it("warns in text and --json when valid fallbacks exceed the three-tier cap and stays silent otherwise", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "codedeck-doctor-cap-"));
    process.env.CODEDECK_CONFIG_DIR = configDir;
    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      agents: {
        general: {
          harness: "claude",
          model: "claude-opus",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
            { harness: "antigravity", model: "gemini-3" },
            { harness: "grok", model: "grok-4" },
          ],
        },
        reviewer: {
          harness: "claude",
          model: "claude-sonnet",
          fallbacks: [
            { harness: "codex", model: "gpt-5" },
            { harness: "opencode", model: "deepseek/r1" },
          ],
        },
      },
    }));
    const doctorResult = mockDoctor({
      claude: { installed: true },
      codex: { installed: true },
      opencode: { installed: true },
      antigravity: { installed: true },
      grok: { installed: true },
    });

    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctor("--json");
    const payload = JSON.parse(String(output.mock.calls[0]?.[0]));
    const generalJson = payload.roles.find((row: { role: string }) => row.role === "general");
    const reviewerJson = payload.roles.find((row: { role: string }) => row.role === "reviewer");
    expect(generalJson.tiers).toEqual([
      { harness: "claude", model: "claude-opus" },
      { harness: "codex", model: "gpt-5" },
      { harness: "opencode", model: "deepseek/r1" },
    ]);
    expect(generalJson.droppedTiers).toEqual([
      { harness: "antigravity", model: "gemini-3" },
      { harness: "grok", model: "grok-4" },
    ]);
    expect(Object.hasOwn(reviewerJson, "droppedTiers")).toBe(false);

    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor();
    const text = strip(output.mock.calls.map((call) => String(call[0])).join("\n"));
    const capLine = text.split("\n").find((line) => line.includes("general") && line.includes("ignored"));
    expect(capLine).toBeDefined();
    expect(capLine).toContain("✗");
    expect(capLine).toContain("antigravity / gemini-3");
    expect(capLine).toContain("grok / grok-4");
    expect(text.split("\n").some((line) => line.includes("reviewer") && line.includes("ignored"))).toBe(false);
  });

  it("renders active cooldowns with harness and until, and omits the section when empty", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "codedeck-doctor-cooldowns-"));
    process.env.CODEDECK_CONFIG_DIR = configDir;
    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({}));

    const cooldowns = [
      { harness: "codex", until: "2026-12-20T01:00:00.000Z", reason: "USAGE_LIMIT", updatedAt: "2026-12-20T00:00:00.000Z" },
      { harness: "antigravity", until: "2026-12-20T02:30:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z" },
      { harness: "opencode", provider: "opencode-go", until: "2026-12-20T03:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z" },
    ];
    const rendered = strip(renderCooldownsSection(cooldowns));
    expect(rendered).toContain("Cooldowns");
    expect(rendered).toContain("codex");
    expect(rendered).toContain("2026-12-20T01:00:00.000Z");
    expect(rendered).toContain("antigravity");
    expect(rendered).toContain("2026-12-20T02:30:00.000Z");
    expect(rendered).toMatch(/opencode \(opencode-go\).*2026-12-20T03:00:00\.000Z/);

    const baseDoctor = {
      node: { version: "v24" },
      git: { installed: true, version: "git" },
      agents: {},
      daemon: { running: true, pid: 1, uptime: 1000 },
      database: { path: "/tmp/db", exists: true },
      power: { serviceInstalled: false },
    };
    mocks.isDaemonRunning.mockResolvedValue(true);
    mocks.request.mockResolvedValue({ ...baseDoctor, cooldowns });

    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctor("--json");
    const payload = JSON.parse(String(output.mock.calls[0]?.[0]));
    expect(payload.cooldowns).toEqual(cooldowns);

    output.mockClear();
    mocks.request.mockResolvedValue({ ...baseDoctor, cooldowns });
    await runDoctor();
    const text = strip(output.mock.calls.map((call) => String(call[0])).join("\n"));
    expect(text).toContain("Cooldowns");
    expect(text).toContain("codex");
    expect(text).toContain("2026-12-20T01:00:00.000Z");

    output.mockClear();
    mocks.request.mockResolvedValue({ ...baseDoctor, cooldowns: [] });
    await runDoctor();
    const emptyText = strip(output.mock.calls.map((call) => String(call[0])).join("\n"));
    expect(emptyText).not.toContain("Cooldowns");
  });
});

describe("doctor config problems", () => {
  it("reports skipped projectAliases entries in text and --json, and stays silent when they are valid", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "codedeck-doctor-aliases-"));
    process.env.CODEDECK_CONFIG_DIR = configDir;
    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      projectAliases: [
        { name: "web-app", match: ["web-app"] },
        { name: "api", match: [""] },
        { match: ["storefront"] },
      ],
    }));
    const doctorResult = mockDoctor({});
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctor("--json");
    const payload = JSON.parse(String(output.mock.calls[0]?.[0]));
    expect(payload.config.problems).toEqual([
      'ignoring projectAliases[1]: expected { "name": string, "match": [non-empty strings] }',
      'ignoring projectAliases[2]: expected { "name": string, "match": [non-empty strings] }',
    ]);
    expect(payload.config.status).toBe("ok");

    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor();
    const lines = strip(output.mock.calls.map((call) => String(call[0])).join("\n")).split("\n");
    const configLine = lines.findIndex((line) => line.trimStart().startsWith("config "));
    expect(lines[configLine + 1]).toContain("✗ ignoring projectAliases[1]");
    expect(lines[configLine + 2]).toContain("✗ ignoring projectAliases[2]");
    // doctor collects the problems itself instead of printing the daemon-side warning.
    expect(stderr).not.toHaveBeenCalled();

    writeFileSync(path.join(configDir, "config.json"), JSON.stringify({
      projectAliases: [{ name: "web-app", match: ["web-app"] }],
    }));
    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor("--json");
    expect(JSON.parse(String(output.mock.calls[0]?.[0])).config).not.toHaveProperty("problems");

    output.mockClear();
    mocks.request.mockResolvedValue(doctorResult);
    await runDoctor();
    expect(strip(output.mock.calls.map((call) => String(call[0])).join("\n"))).not.toContain("projectAliases");
  });
});
