import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectBinary, runCommandWithTimeout } from "../helpers.js";
import { findLocalBinary } from "../../utils/command.js";
import type { AgentInstallation, StartOptions } from "../../core/driver.js";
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
    const install = await this.detect();
    if (!install.installed || !install.path) return [];

    try {
      const list = (args: string[]) => runCommandWithTimeout(install.path!, args, { timeoutMs: 10000 });
      // OpenCode v2 dropped `models --refresh` and exits with its usage text,
      // so a refresh falls back to the plain listing instead of an empty catalog.
      const stdout = options?.refresh
        ? await list(["models", "--refresh"]).catch(() => list(["models"]))
        : await list(["models"]);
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
