import type { Command } from "commander";
import {
  DEFAULT_CONFIG,
  defaultConfig,
  readConfigForSetup,
  resolveDefaultSandbox,
  resolveRoleBinding,
  type SetupConfigRead,
  type SetupConfigSource,
  type SetupConfigStatus,
} from "../../config/config.js";
import {
  composeOrchestratorGuidance,
  orchestratorModeLabel,
  resolveOrchestratorMode,
  type InvestigateMode,
  type OrchestratorModeLabel,
  type OrchestratorTools,
  type SelfWorkMode,
} from "../../config/orchestrator-mode.js";
import type { CodexSandbox, ReasoningEffort } from "../../core/driver.js";
import { ROLES, type Role } from "../../core/roles.js";
import type { AgentId } from "../../core/session.js";

export interface ContextRoleSnapshot {
  role: Role;
  harness?: AgentId;
  model?: string;
  effort?: ReasoningEffort;
  fallback: AgentId;
  optional: boolean;
}

export interface ContextSnapshot {
  config: {
    status: Exclude<SetupConfigStatus, "invalid">;
    source: SetupConfigSource;
    path: string;
  };
  defaultAgent: AgentId;
  roles: ContextRoleSnapshot[];
  orchestrator: {
    label: OrchestratorModeLabel;
    investigate: InvestigateMode;
    selfWork: SelfWorkMode;
    tools: OrchestratorTools;
    parallelism: number | null;
    guidance: string;
  };
  sandbox: CodexSandbox | null;
  autocompact: { enabled: boolean } | null;
}

/**
 * Builds a deterministic, daemon-free snapshot of the user's role bindings,
 * default agent, and orchestrator policy. Fails loud on corrupt config JSON.
 */
export function buildContextSnapshot(read: SetupConfigRead = readConfigForSetup()): ContextSnapshot {
  if (read.status === "invalid") {
    throw new Error(
      read.message ?? `Config file "${read.path}" is invalid; repair or move it and retry.`,
    );
  }

  const cfg = read.config ?? defaultConfig();
  const defaultAgent: AgentId = cfg.defaultAgent ?? DEFAULT_CONFIG.defaultAgent ?? "claude";
  const roles: ContextRoleSnapshot[] = ROLES.map((role) => ({
    role,
    fallback: defaultAgent,
    optional: role === "orchestrator",
    ...resolveRoleBinding(role, cfg),
  }));
  const mode = resolveOrchestratorMode(cfg);

  return {
    config: {
      status: read.status,
      source: read.source,
      path: read.path,
    },
    defaultAgent,
    roles,
    orchestrator: {
      label: orchestratorModeLabel(mode),
      investigate: mode.investigate,
      selfWork: mode.selfWork,
      tools: mode.tools,
      parallelism: mode.parallelism ?? null,
      guidance: composeOrchestratorGuidance(mode),
    },
    sandbox: resolveDefaultSandbox(cfg) ?? null,
    autocompact: cfg.autocompact !== undefined ? { enabled: cfg.autocompact.enabled !== false } : null,
  };
}

export function renderContextText(snapshot: ContextSnapshot): string {
  const roleLines = snapshot.roles.map((row) => {
    if (row.harness) {
      const effort = row.effort ? ` (${row.effort})` : "";
      return `  ${row.role.padEnd(14)} ${row.harness} / ${row.model}${effort}`;
    }
    const suffix = row.optional ? "optional headless role" : "unbound";
    return `  ${row.role.padEnd(14)} ${suffix}, fallback ${row.fallback}`;
  });
  const guidanceLines = snapshot.orchestrator.guidance.split("\n").map((line) => `  ${line}`);
  const runtimeParts = [
    `sandbox=${snapshot.sandbox ?? "default"}`,
    `autocompact=${snapshot.autocompact === null ? "unset" : snapshot.autocompact.enabled ? "on" : "off"}`,
  ];

  return [
    `CodeDeck context (${snapshot.config.status}, ${snapshot.config.source})`,
    `  config         ${snapshot.config.path}`,
    `  defaultAgent   ${snapshot.defaultAgent}`,
    `  runtime        ${runtimeParts.join(" · ")}`,
    "",
    "Orchestrator policy",
    ...guidanceLines,
    "",
    "Roles",
    ...roleLines,
  ].join("\n");
}

export function registerContextCommand(program: Command): void {
  program
    .command("context")
    .description("Print configured role bindings and orchestrator policy without starting the daemon")
    .option("--json", "output JSON")
    .action((opts: { json?: boolean }) => {
      try {
        const snapshot = buildContextSnapshot();
        if (opts.json) {
          console.log(JSON.stringify(snapshot, null, 2));
          return;
        }
        console.log(renderContextText(snapshot));
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });
}
