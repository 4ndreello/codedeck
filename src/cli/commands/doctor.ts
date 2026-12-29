import type { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IpcClient, isDaemonRunning } from "../../daemon/ipc.js";
import { getPaths } from "../../config/paths.js";
import {
  MAX_ROLE_TIERS,
  loadConfig,
  readConfigForLoad,
  resolveDroppedRoleTiers,
  resolveProjectAliases,
  resolveRoleBinding,
  resolveRoleTiers,
  type CodedeckConfig,
  type RoleTier,
  type SetupConfigRead,
} from "../../config/config.js";
import { ROLES, type Role } from "../../core/roles.js";
import type { AgentId } from "../../core/session.js";
import { cooldownLabel, type HarnessCooldown } from "../../store/cooldowns.js";
import { orchestratorModeLabel, resolveOrchestratorMode } from "../../config/orchestrator-mode.js";
import type { ReasoningEffort } from "../../core/driver.js";
import { detectSkillStatuses, renderDoctorSkillsSection, SKILL_NAME } from "./skill.js";

export interface PowerReadiness {
  serviceInstalled: boolean;
}

export function powerServicePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".config", "systemd", "user", "codedeck.service");
}

export function detectPowerReadiness(homeDir?: string): PowerReadiness {
  let serviceInstalled = false;
  try {
    serviceInstalled = fs.existsSync(powerServicePath(homeDir));
  } catch {
    serviceInstalled = false;
  }
  return { serviceInstalled };
}

export function resolvePowerInfo(result: { power?: PowerReadiness }): PowerReadiness {
  const power = result.power;
  if (power && typeof power.serviceInstalled === "boolean") {
    return { serviceInstalled: power.serviceInstalled };
  }
  return detectPowerReadiness();
}

export function renderPowerSection(power: PowerReadiness): string {
  return [
    "Power",
    `  ${check("service", power.serviceInstalled, power.serviceInstalled ? "unit installed" : "unit not installed")}`,
  ].join("\n");
}

export interface RoleReadiness {
  role: Role;
  harness?: AgentId;
  model?: string;
  effort?: ReasoningEffort;
  /** Where `codedeck run --role <role>` actually lands when nobody bound it. */
  fallback: AgentId;
  tiers?: RoleTier[];
  droppedTiers?: RoleTier[];
}

export function resolveRoleReadiness(config: CodedeckConfig): RoleReadiness[] {
  const fallback = config.defaultAgent ?? "claude";
  return ROLES.map((role) => {
    const binding = resolveRoleBinding(role, config);
    const tiers = resolveRoleTiers(role, config);
    const droppedTiers = resolveDroppedRoleTiers(role, config);
    return {
      role,
      fallback,
      ...binding,
      ...(tiers.length > 1 ? { tiers } : {}),
      ...(droppedTiers.length > 0 ? { droppedTiers } : {}),
    };
  });
}

/**
 * An unbound worker role is a failure, not a blank. `run` degrades it to the
 * default harness in silence, which is how an auditor bound to opencode ran on
 * claude and nobody could see why. `orchestrator` is optional because host
 * apps (Claude Desktop, Antigravity) orchestrate via `/use-codedeck` instead
 * of a configured model binding.
 */
export function renderRolesSection(
  rows: RoleReadiness[],
  installedAgents?: ReadonlySet<string>,
): string {
  const lines = ["Roles"];
  for (const { role, harness, model, effort, fallback, tiers, droppedTiers } of rows) {
    const detail = harness
      ? tiers && tiers.length > 1
        ? tiers.map((tier) => `${tier.harness} / ${tier.model}${tier.effort ? ` (${tier.effort})` : ""}`).join(" → ")
        : `${harness} / ${model}${effort ? ` (${effort})` : ""}`
      : `unbound, runs on ${fallback}`;
    lines.push(!harness && role === "orchestrator"
      ? `  ${role.padEnd(20)} - optional headless role, runs on ${fallback}`
      : `  ${check(role, harness !== undefined, detail)}`);
    if (installedAgents && tiers && tiers.length > 1) {
      for (const tier of tiers.slice(1)) {
        if (!installedAgents.has(tier.harness)) {
          lines.push(`  ${check(`${role} fallback`, false, `${tier.harness} not detected`)}`);
        }
      }
    }
    if (droppedTiers && droppedTiers.length > 0) {
      const ignored = droppedTiers.map((tier) => `${tier.harness} / ${tier.model}`).join(", ");
      lines.push(`  ${check(`${role} limit`, false, `max ${MAX_ROLE_TIERS} tiers; ignored ${ignored}`)}`);
    }
  }
  return lines.join("\n");
}

export function renderCooldownsSection(cooldowns: readonly HarnessCooldown[]): string {
  const lines = ["Cooldowns"];
  for (const cooldown of cooldowns) {
    const detail = cooldown.reason ? `until ${cooldown.until} (${cooldown.reason})` : `until ${cooldown.until}`;
    lines.push(`  ${check(cooldownLabel(cooldown), false, detail)}`);
  }
  return lines.join("\n");
}

/**
 * What is wrong with config entries that are skipped rather than rejected.
 * Today that is `projectAliases`: the usage query resolves it inside the
 * daemon, whose stderr nobody sees when it was auto-spawned, so its warnings
 * only reach a person here.
 */
export function resolveConfigProblems(config: CodedeckConfig): string[] {
  const problems: string[] = [];
  resolveProjectAliases(config, (message) => problems.push(message));
  return problems;
}

/** One line per problem, indented under the Paths `config` line. */
export function renderConfigProblems(problems: readonly string[]): string[] {
  return problems.map((problem) => `  ${"".padEnd(19)}\x1b[31m✗ ${problem}\x1b[0m`);
}

function check(label: string, ok: boolean, detail?: string): string {
  const icon = ok ? "✓" : "✗";
  const msg = detail ? `${label.padEnd(20)} ${icon} ${detail}` : `${label.padEnd(20)} ${icon}`;
  return ok ? msg : `\x1b[31m${msg}\x1b[0m`;
}

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .description("Check Node, Git, harnesses, daemon, database and paths")
    .option("--json", "output JSON with full health report")
    .action(async (opts: any) => {
      const client = new IpcClient();
      let daemonRunning = await isDaemonRunning();
      if (!daemonRunning) {
        try { await client.ensureDaemonStarted(); daemonRunning = true; } catch {}
      }

      let result: any;
      try {
        result = await client.request("doctor", {});
      } catch (e) {
        console.error(`Doctor failed: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      }

      const configRead = readConfigForLoad();
      const loaded = loadConfig();
      const roles = resolveRoleReadiness(loaded);
      const configProblems = resolveConfigProblems(loaded);
      const cooldowns: HarnessCooldown[] = Array.isArray(result.cooldowns) ? result.cooldowns : [];
      const skills = detectSkillStatuses();
      const orchestratorMode = resolveOrchestratorMode(loaded);
      const orchestrator = {
        label: orchestratorModeLabel(orchestratorMode),
        investigate: orchestratorMode.investigate,
        selfWork: orchestratorMode.selfWork,
        tools: orchestratorMode.tools,
        parallelism: orchestratorMode.parallelism ?? null,
      };

      if (opts.json) {
        console.log(JSON.stringify({
          ...result,
          defaultAgent: loaded.defaultAgent ?? "claude",
          orchestrator,
          power: resolvePowerInfo(result),
          roles,
          config: {
            path: configRead.path,
            source: configRead.source,
            status: configRead.status,
            ...(configProblems.length > 0 ? { problems: configProblems } : {}),
          },
          ...(cooldowns.length > 0 ? { cooldowns } : {}),
          skills: { [SKILL_NAME]: skills },
        }, null, 2));
        return;
      }

      console.log("CodeDeck\n");

      console.log("System");
      console.log(`  Node               ${result.node.version}`);
      console.log(`  ${check("Git", result.git.installed, result.git.version || "not found")}`);
      console.log("");

      for (const [agent, info] of Object.entries(result.agents as Record<string, any>)) {
        const label = agent.charAt(0).toUpperCase() + agent.slice(1);
        // normalize name
        const display = label === "Claude" ? "Claude Code" : label.charAt(0).toUpperCase() + label.slice(1);
        console.log(display);
        console.log(`  ${check("installed", !!info.installed, info.version || info.path || (info.installed ? "yes" : "no"))}`);
        if (info.installed) {
          const auth = info.authenticated;
          if (auth === true) console.log(`  ${check("authenticated", true, "yes")}`);
          else if (auth === false) console.log(`  ${check("authenticated", false, "no")}`);
          else console.log(`  ${check("authenticated", true, "unknown")}`);

          const caps = info.capabilities || {};
          for (const [k, v] of Object.entries(caps)) {
            const ok = !!v;
            const mark = ok ? "✓" : "✗";
            // Use check helper but without color for capabilities maybe
            console.log(`  ${k.padEnd(20)} ${ok ? "✓" : "✗"} ${ok ? "yes" : "no"}`);
          }
          if (info.details) console.log(`  details            ${info.details}`);
        } else if (info.error) {
          console.log(`  error              ${info.error}`);
        }
        console.log("");
      }

      console.log("Daemon");
      console.log(`  ${check("running", !!result.daemon.running, result.daemon.running ? `pid ${result.daemon.pid}` : "not running")}`);
      if (result.daemon.running) {
        const up = result.daemon.uptime;
        const upStr = up ? `${Math.floor(up / 1000)}s` : "unknown";
        console.log(`  uptime             ${upStr}`);
      }
      console.log("");

      console.log("Database");
      console.log(`  path               ${result.database.path}`);
      console.log(`  ${check("exists", !!result.database.exists, result.database.exists ? "yes" : "no")}`);
      console.log("");

      console.log(renderPowerSection(resolvePowerInfo(result)));
      console.log("");

      const installedAgents = new Set(
        Object.entries(result.agents as Record<string, any>)
          .filter(([, info]) => Boolean(info?.installed))
          .map(([agent]) => agent),
      );
      console.log(renderRolesSection(roles, installedAgents));
      console.log("");

      if (cooldowns.length > 0) {
        console.log(renderCooldownsSection(cooldowns));
        console.log("");
      }
      console.log(renderDoctorSkillsSection(skills));
      console.log("");

      const paths = getPaths();
      console.log("Paths");
      console.log(`  base               ${paths.base}`);
      console.log(`  config             ${describeConfigRead(configRead)}`);
      for (const line of renderConfigProblems(configProblems)) console.log(line);
      console.log(`  socket             ${paths.daemonSock} ${fs.existsSync(paths.daemonSock) ? "✓" : "✗"}`);
      console.log(`  worktrees          ${paths.worktreesDir}`);
      console.log("");
    });
}

export function describeConfigRead(read: Pick<SetupConfigRead, "path" | "source" | "status">): string {
  if (read.status === "missing") return `${read.path} (not found, using defaults)`;
  if (read.status === "invalid") return `${read.path} ✗ invalid, using defaults`;
  return `${read.path} ✓${read.source === "legacy" ? " (legacy location)" : ""}`;
}
