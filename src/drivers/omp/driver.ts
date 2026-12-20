import { detectBinary, extractCleanJson, runCommandWithTimeout } from "../helpers.js";
import type { AgentInstallation, StartOptions } from "../../core/driver.js";
import type { AgentCapabilities } from "../../core/capabilities.js";
import type { AgentEvent } from "../../core/events.js";
import type { ListModelsOptions, ModelInfo, ProviderModels } from "../../core/models.js";
import { classifyFailure } from "../../core/errors.js";
import { resolveCommand } from "../../utils/command.js";
import { createRuntimeHooks, SessionDriver } from "../session-driver.js";

export function parseOmpLine(line: string, sessionId: string): AgentEvent[] {
  let obj: any;
  try { obj = JSON.parse(line); } catch { return []; }
  const ts = new Date().toISOString();
  const raw = obj;
  const events: AgentEvent[] = [];

  // OMP RPC mode emits JSON objects with type field
  // Observed rpc mode may emit {"type":"text","text":"..."} etc.
  // Handle generic
  if (obj.error) {
    const errText = typeof obj.error === "string" ? obj.error : obj.error.message || JSON.stringify(obj.error);
    events.push({
      type: "session.failed",
      sessionId,
      timestamp: ts,
      error: errText,
      failure: classifyFailure(errText, undefined, undefined, { now: new Date(ts) }),
      raw,
    } as AgentEvent);
    return events;
  }

  // `--mode json` opens with {"type":"session","version":3,"id":"<uuid>",...};
  // `id` is the native session id `--resume` needs, so send/resume depends on
  // this frame being recognised.
  if (obj.type === "session.started" || obj.type === "session_created" || obj.type === "session") {
    events.push({
      type: "session.started",
      sessionId,
      timestamp: ts,
      nativeSessionId: obj.session_id || obj.sessionID || obj.id,
      raw,
    } as any);
    return events;
  }

  // ---- omp `--mode json` frames -------------------------------------------
  // Streamed assistant text arrives nested, not as a top-level frame:
  //   {"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"OK"}}
  if (obj.type === "message_update" && obj.assistantMessageEvent) {
    const inner = obj.assistantMessageEvent;
    if (inner.type === "text_delta" && inner.delta) {
      events.push({
        type: "text.delta",
        sessionId,
        timestamp: ts,
        delta: String(inner.delta),
        raw,
      } as AgentEvent);
    }
    return events;
  }

  // Completed assistant message. `content` is an array of parts and only the
  // `text` ones are the answer — `thinking` parts carry an encrypted blob that
  // must never be surfaced as message content.
  if (obj.type === "message_end" && obj.message?.role === "assistant") {
    const text = (Array.isArray(obj.message.content) ? obj.message.content : [])
      .filter((part: any) => part?.type === "text" && typeof part.text === "string")
      .map((part: any) => part.text)
      .join("");
    if (text) {
      events.push({
        type: "message",
        sessionId,
        timestamp: ts,
        role: "assistant",
        content: text,
        raw,
      } as AgentEvent);
    }
    return events;
  }

  if (obj.type === "tool_execution_start") {
    events.push({
      type: "tool.started",
      sessionId,
      timestamp: ts,
      tool: { name: obj.toolName || "tool", id: obj.toolCallId, input: obj.args },
      raw,
    } as AgentEvent);
    return events;
  }

  if (obj.type === "tool_execution_end") {
    events.push({
      type: "tool.completed",
      sessionId,
      timestamp: ts,
      tool: {
        name: obj.toolName || "tool",
        id: obj.toolCallId,
        output: obj.result,
        success: !obj.isError,
      },
      raw,
    } as AgentEvent);
    return events;
  }

  // Terminal frame of a print-mode run. Without this the driver only ever got a
  // synthesised completion from the process `close` handler.
  if (obj.type === "agent_end") {
    events.push({
      type: "session.completed",
      sessionId,
      timestamp: ts,
      reason: "agent_end",
      raw,
    } as AgentEvent);
    return events;
  }
  // -------------------------------------------------------------------------

  if (obj.type === "assistant" || obj.type === "message") {
    const content = obj.content || obj.text || obj.delta || "";
    if (content) {
      events.push({
        type: "message",
        sessionId,
        timestamp: ts,
        role: "assistant",
        content: String(content),
        raw,
      } as AgentEvent);
    }
    return events;
  }

  if (obj.type === "text_delta" || obj.type === "text.delta") {
    events.push({
      type: "text.delta",
      sessionId,
      timestamp: ts,
      delta: String(obj.delta || obj.text || ""),
      raw,
    } as AgentEvent);
    return events;
  }

  if (obj.type === "tool.started" || obj.type === "tool_use") {
    events.push({
      type: "tool.started",
      sessionId,
      timestamp: ts,
      tool: { name: obj.name || obj.tool || "tool", id: obj.id, input: obj.input },
      raw,
    } as AgentEvent);
    return events;
  }

  if (obj.type === "tool.completed" || obj.type === "tool_result") {
    events.push({
      type: "tool.completed",
      sessionId,
      timestamp: ts,
      tool: { name: obj.name || "tool", id: obj.id, output: obj.output, success: !obj.is_error },
      raw,
    } as AgentEvent);
    return events;
  }

  if (obj.type === "usage" || obj.type === "usage.updated") {
    events.push({
      type: "usage.updated",
      sessionId,
      timestamp: ts,
      usage: {
        inputTokens: obj.input_tokens || obj.inputTokens,
        outputTokens: obj.output_tokens || obj.outputTokens,
        cost: obj.cost,
      },
      raw,
    } as AgentEvent);
    return events;
  }

  if (obj.type === "session.completed" || obj.type === "done" || obj.type === "result") {
    const isError = obj.is_error || obj.error;
    if (isError) {
      const rawErr = obj.error || obj.result || "OMP failed";
      const errText = typeof rawErr === "string" ? rawErr : JSON.stringify(rawErr);
      events.push({
        type: "session.failed",
        sessionId,
        timestamp: ts,
        error: errText,
        failure: classifyFailure(errText, undefined, undefined, { now: new Date(ts) }),
        raw,
      } as AgentEvent);
    } else {
      if (obj.result && typeof obj.result === "string") {
        events.push({
          type: "message",
          sessionId,
          timestamp: ts,
          role: "assistant",
          content: obj.result,
          raw,
        } as AgentEvent);
      }
      events.push({
        type: "session.completed",
        sessionId,
        timestamp: ts,
        reason: "completed",
        raw,
      } as AgentEvent);
    }
    return events;
  }

  // If raw contains text field and session
  if (obj.text && typeof obj.text === "string") {
    events.push({
      type: "message",
      sessionId,
      timestamp: ts,
      role: "assistant",
      content: obj.text,
      raw,
    } as AgentEvent);
    return events;
  }

  // Unknown: try to treat method field for JSON-RPC
  if (obj.method) {
    // JSON-RPC notification? Example: {"jsonrpc":"2.0","method":"display","params":{...}}
    if (obj.params?.text) {
      events.push({
        type: "text.delta",
        sessionId,
        timestamp: ts,
        delta: String(obj.params.text),
        raw,
      } as AgentEvent);
    }
    return events;
  }

  return [];
}

// Pure so the flag spellings are testable without spawning omp.
export function buildOmpArgs(options: StartOptions): string[] {
  const args: string[] = [];
  if (options.resumeSessionId) args.push("--resume", options.resumeSessionId);
  args.push("-p", "--mode", "json");
  if (options.model) args.push("--model", options.model);
  // omp calls reasoning "thinking" and accepts a wider set of levels than the
  // shared type (off/minimal/auto), but the shared levels map straight through.
  if (options.effort) args.push("--thinking", options.effort);
  if (options.fast) args.push("--service-tier", "priority");
  args.push(options.prompt);
  return args;
}


export class OmpDriver extends SessionDriver {
  readonly id = "omp" as const;
  // detect() accepts a `pi` binary when no `omp` is on PATH, so the spawn must
  // use the binary detect() found, not the driver id.
  private detectedPath?: string;

  protected readonly hooks = createRuntimeHooks({
    parse: parseOmpLine,
    nativeKeys: ["session_id", "sessionID"],
    harness: "OMP",
    plainTextFallback: true,
  });

  protected readonly resumeError = "No native session id for OMP resume";

  protected override getCommand(): string {
    // The daemon starts sessions without calling detect() first, so resolve
    // the same omp-then-pi order here when detect() has not run.
    return this.detectedPath ?? resolveCommand("omp") ?? resolveCommand("pi") ?? "omp";
  }

  protected buildArgs(options: StartOptions): string[] {
    return buildOmpArgs(options);
  }

  capabilities(): AgentCapabilities {
    return {
      streaming: true,
      resume: true,
      fork: false,
      approvals: true,
      usage: true,
      cost: true,
      modelSelection: true,
      nativeDiff: false,
      interrupt: true,
    };
  }

  async detect(): Promise<AgentInstallation> {
    const res = await detectBinary("omp");
    if (!res.installed) {
      // Also try pi binary? OMP may be installed as pi?
      const res2 = await detectBinary("pi");
      if (!res2.installed) {
        this.detectedPath = undefined;
        return { installed: false, error: "omp/pi binary not found" };
      }
      this.detectedPath = res2.path;
      return { installed: true, path: res2.path, version: res2.version, details: "omp via pi binary" };
    }
    this.detectedPath = res.path;
    return { installed: true, path: res.path, version: res.version, details: "omp -p --mode json" };
  }

  async listModels(options?: ListModelsOptions): Promise<ProviderModels[]> {
    const install = options?.install ?? (await this.detect());
    if (!install.installed || !install.path) return [];

    try {
      if (options?.refresh) {
        try {
          await runCommandWithTimeout(install.path, ["models", "refresh"], { timeoutMs: 10000 });
        } catch {}
      }

      const stdout = await runCommandWithTimeout(install.path, ["models", "--json"], {
        timeoutMs: 12000,
        maxBuffer: 15 * 1024 * 1024,
      });

      const data = extractCleanJson<{ models?: any[] }>(stdout);
      if (!data || !Array.isArray(data.models)) return [];

      const providerMap = new Map<string, ModelInfo[]>();

      for (const m of data.models) {
        if (!m) continue;
        const provider = m.provider || "omp";
        const id = m.selector || m.id;
        if (!id) continue;

        if (!providerMap.has(provider)) {
          providerMap.set(provider, []);
        }

        const thinkingLevels: string[] = Array.isArray(m.thinking) ? m.thinking : [];

        providerMap.get(provider)!.push({
          id,
          name: m.name || id,
          provider,
          contextWindow: typeof m.contextWindow === "number" ? m.contextWindow : undefined,
          maxOutputTokens: typeof m.maxTokens === "number" ? m.maxTokens : undefined,
          reasoningEfforts: thinkingLevels.length > 0 ? thinkingLevels : undefined,
          supportsThinking: Boolean(m.reasoning || thinkingLevels.length > 0),
          cost:
            m.cost && typeof m.cost.input === "number" && typeof m.cost.output === "number"
              ? { input: m.cost.input, output: m.cost.output }
              : undefined,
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

