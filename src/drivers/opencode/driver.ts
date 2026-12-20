import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectBinary, runCommandWithTimeout } from "../helpers.js";
import { findLocalBinary } from "../../utils/command.js";
import { REASONING_EFFORTS } from "../../core/driver.js";
import type { AgentInstallation, ReasoningEffort, StartOptions } from "../../core/driver.js";
import type { AgentCapabilities } from "../../core/capabilities.js";
import type { ListModelsOptions, ModelInfo, ProviderModels } from "../../core/models.js";
import { createRuntimeHooks, SessionDriver } from "../session-driver.js";
import { parseOpencodeLine } from "./parser.js";

function opencodeV2BinaryPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".opencode", "bin", "opencode");
}

function resolveOpencodeCommand(homeDir: string = os.homedir()): string {
  const localBin = opencodeV2BinaryPath(homeDir);
  return findLocalBinary(localBin) ?? "opencode";
}

/**
 * Opencode selects reasoning effort through the model variant,
 * `provider/model#variant` (docs/harness-behaviour.md). A model that already
 * names a variant keeps it, and the effort is reported as dropped so the caller
 * can say so. An unknown variant fails at the first stream event, through the
 * parser's existing `type: "error"` mapping.
 */
export function withOpencodeVariant(model: string, effort: string | undefined): { model: string; dropped: boolean } {
  if (effort === undefined) return { model, dropped: false };
  if (model.includes("#")) return { model, dropped: true };
  return { model: `${model}#${effort}`, dropped: false };
}

/**
 * Effort levels per model from `opencode api model.list`, whose `variants` are
 * what `provider/model#variant` accepts (docs/harness-behaviour.md). Only
 * CodeDeck levels are kept, so a model listed with no such variant reads as
 * taking no effort (`[]`). An unreadable listing gives an empty map, and the
 * catalog then says nothing about levels.
 */
export function parseOpencodeVariants(stdout: string): Map<string, ReasoningEffort[]> {
  const levels = new Map<string, ReasoningEffort[]>();
  let data: unknown;
  try {
    data = (JSON.parse(stdout) as { data?: unknown }).data;
  } catch {
    return levels;
  }
  if (!Array.isArray(data)) return levels;
  for (const entry of data as Array<{ providerID?: unknown; id?: unknown; variants?: unknown }>) {
    if (typeof entry?.providerID !== "string" || typeof entry.id !== "string" || !Array.isArray(entry.variants)) continue;
    const ids = (entry.variants as Array<{ id?: unknown }>).map((variant) => variant?.id);
    levels.set(
      `${entry.providerID}/${entry.id}`,
      REASONING_EFFORTS.filter((level) => ids.includes(level)),
    );
  }
  return levels;
}

export class OpencodeDriver extends SessionDriver {
  readonly id = "opencode" as const;
  private detectedPath?: string;

  protected readonly hooks = createRuntimeHooks({
    parse: parseOpencodeLine,
    nativeKeys: ["sessionID", "sessionId", "session_id"],
    harness: "Opencode",
  });

  protected readonly resumeError = "No native session id for Opencode resume";

  protected override getCommand(): string {
    return this.detectedPath ?? resolveOpencodeCommand();
  }

  protected buildArgs(options: StartOptions): string[] {
    const args: string[] = ["run", "--format", "json"];
    if (options.model) args.push("--model", withOpencodeVariant(options.model, options.effort).model);
    if (options.resumeSessionId) args.push("--session", options.resumeSessionId);
    // opencode run --dir <cwd> is not standard; rely on spawn cwd.
    args.push(options.prompt);
    return args;
  }

  capabilities(): AgentCapabilities {
    return {
      streaming: true,
      resume: true,
      fork: true,
      approvals: true,
      usage: true,
      cost: true,
      modelSelection: true,
      nativeDiff: false,
      interrupt: true,
    };
  }

  async detect(): Promise<AgentInstallation> {
    let res = await detectBinary("opencode");
    if (!res.installed) {
      const localBin = findLocalBinary(opencodeV2BinaryPath());
      if (localBin) res = await detectBinary(localBin);
    }
    if (!res.installed || !res.path) {
      this.detectedPath = undefined;
      return { installed: false, error: "opencode binary not found" };
    }
    this.detectedPath = res.path;
    return { installed: true, path: res.path, version: res.version, details: "opencode run --format json" };
  }

  async listModels(options?: ListModelsOptions): Promise<ProviderModels[]> {
    const install = options?.install ?? (await this.detect());
    if (!install.installed || !install.path) return [];

    try {
      const list = (args: string[]) => runCommandWithTimeout(install.path!, args, { timeoutMs: 10000 });
      // OpenCode v2 dropped `models --refresh` and exits with its usage text,
      // so a refresh falls back to the plain listing instead of an empty catalog.
      const listing = options?.refresh
        ? list(["models", "--refresh"]).catch(() => list(["models"]))
        : list(["models"]);
      // `opencode models` prints bare ids; the variants live in the api listing.
      const variants = list(["api", "model.list"]).then(parseOpencodeVariants, () => new Map<string, ReasoningEffort[]>());
      const [stdout, levelsById] = await Promise.all([listing, variants]);
      const lines = stdout.split("\n");

      const providerMap = new Map<string, ModelInfo[]>();

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || line.startsWith("[") || line.startsWith("─")) continue;

        const match = line.match(/^([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.:/-]+)$/);
        if (!match) continue;

        const provider = match[1];
        const modelName = match[2];

        if (!providerMap.has(provider)) {
          providerMap.set(provider, []);
        }

        providerMap.get(provider)!.push({
          id: line, // e.g. "opencode/gemini-3.8-flash"
          name: modelName,
          provider,
          ...(levelsById.has(line) ? { reasoningEfforts: levelsById.get(line) } : {}),
        });
      }

      const result: ProviderModels[] = [];
      for (const [provider, models] of providerMap.entries()) {
        result.push({
          provider,
          displayName: provider.charAt(0).toUpperCase() + provider.slice(1),
          models,
        });
      }

      return result;
    } catch {
      return [];
    }
  }
}
