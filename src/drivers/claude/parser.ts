import type { AgentEvent } from "../../core/events.js";
import { classifyFailure, type FailureInfo } from "../../core/errors.js";

// The reset instant (Unix seconds) of the last rejected rate_limit_event, per
// session. Claude reports it on its own line, before the result that fails.
type RejectedResets = Map<string, number>;

export function parseClaudeLine(line: string, sessionId: string): AgentEvent[] {
  return parseLine(line, sessionId);
}

/**
 * Parser for one driver instance. It carries the reset time from the
 * rate_limit_event line to the result line, which does not repeat it.
 */
export function createClaudeParser(): (line: string, sessionId: string) => AgentEvent[] {
  const rejectedResets: RejectedResets = new Map();
  return (line, sessionId) => parseLine(line, sessionId, rejectedResets);
}

// A 429 that is not the account limit ("temporarily limiting requests") also
// sends a rejected event, but with no resetsAt and no usage_limit_reached.
function rejectedReset(info: any): number | undefined {
  if (info?.status !== "rejected" || info.isUsingOverage === true) return undefined;
  return typeof info.resetsAt === "number" && Number.isFinite(info.resetsAt) ? info.resetsAt : undefined;
}

function claudeFailure(obj: any, error: string, now: Date, resetsAt: number | undefined): FailureInfo {
  const failure = classifyFailure(error, obj.exit_code, undefined, { now });
  // Versions without `api_error` report the limit as a failed "success"
  // result right after the rejected event.
  const limited =
    obj.api_error === "usage_limit_reached" ||
    (obj.api_error == null && obj.subtype === "success" && resetsAt !== undefined);
  if (!limited) return failure;
  return {
    code: "USAGE_LIMIT",
    blame: "infra",
    retryable: true,
    ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
    ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt * 1000).toISOString() } : {}),
  };
}

function parseLine(line: string, sessionId: string, rejectedResets?: RejectedResets): AgentEvent[] {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  const events: AgentEvent[] = [];
  const ts = obj.timestamp ? new Date(obj.timestamp).toISOString() : new Date().toISOString();
  const raw = obj;

  if (obj.type === "rate_limit_event") {
    const resetsAt = rejectedReset(obj.rate_limit_info);
    if (resetsAt === undefined) rejectedResets?.delete(sessionId);
    else rejectedResets?.set(sessionId, resetsAt);
    return events;
  }

  // system.init
  if (obj.type === "system" && obj.subtype === "init") {
    rejectedResets?.delete(sessionId);
    events.push({
      type: "session.started",
      sessionId,
      timestamp: ts,
      nativeSessionId: obj.session_id,
      raw,
    } as any);
    if (obj.model) {
      events.push({
        type: "usage.updated",
        sessionId,
        timestamp: ts,
        usage: { model: obj.model },
        raw,
      } as any);
    }
    return events;
  }

  // assistant message
  if (obj.type === "assistant" && obj.message) {
    const msg = obj.message;
    const content = msg.content;
    let text = "";
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === "text" && block.text) text += block.text;
        if (block.type === "tool_use") {
          events.push({
            type: "tool.started",
            sessionId,
            timestamp: ts,
            tool: { name: block.name, id: block.id, input: block.input },
            raw,
          } as AgentEvent);
        }
      }
    }
    if (text) {
      events.push({
        type: "message",
        sessionId,
        timestamp: ts,
        role: "assistant",
        content: text,
        raw,
      } as AgentEvent);
      // also emit text.delta for compatibility
      events.push({
        type: "text.delta",
        sessionId,
        timestamp: ts,
        delta: text,
        raw,
      } as AgentEvent);
    }
    // tool results may be in separate message? but handle
    return events;
  }

  // tool result (user message with tool_result)
  if (obj.type === "user" && obj.message?.content) {
    const content = obj.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === "tool_result") {
          events.push({
            type: "tool.completed",
            sessionId,
            timestamp: ts,
            tool: { name: block.tool_use_id || "tool", id: block.tool_use_id, output: block.content, success: !block.is_error, error: block.is_error ? String(block.content) : undefined },
            raw,
          } as AgentEvent);
        }
      }
    }
    return events;
  }

  // result - final
  if (obj.type === "result") {
    const resetsAt = rejectedResets?.get(sessionId);
    rejectedResets?.delete(sessionId);
    const isError = obj.is_error || obj.subtype === "error" || obj.subtype === "failure";
    if (isError) {
      const rawError = obj.result || obj.error || "Claude execution failed";
      const error = typeof rawError === "string" ? rawError : JSON.stringify(rawError);
      events.push({
        type: "session.failed",
        sessionId,
        timestamp: ts,
        error,
        exitCode: obj.exit_code,
        failure: claudeFailure(obj, error, new Date(ts), resetsAt),
        raw,
      } as AgentEvent);
    } else {
      // usage
      if (obj.usage) {
        events.push({
          type: "usage.updated",
          sessionId,
          timestamp: ts,
          usage: {
            inputTokens: obj.usage.input_tokens,
            outputTokens: obj.usage.output_tokens,
            cachedTokens:
              obj.usage.cache_read_input_tokens != null || obj.usage.cache_creation_input_tokens != null
                ? (obj.usage.cache_read_input_tokens ?? 0) + (obj.usage.cache_creation_input_tokens ?? 0)
                : undefined,
            cost: obj.total_cost_usd,
            model: obj.modelUsage ? Object.keys(obj.modelUsage)[0] : undefined,
          },
          raw,
        } as AgentEvent);
      } else if (obj.total_cost_usd != null) {
        events.push({
          type: "usage.updated",
          sessionId,
          timestamp: ts,
          usage: { cost: obj.total_cost_usd },
          raw,
        } as AgentEvent);
      }
      // final message if result text exists
      if (obj.result && typeof obj.result === "string" && obj.result.trim()) {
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
        reason: obj.subtype || "completed",
        exitCode: 0,
        raw,
      } as AgentEvent);
    }
    return events;
  }

  // stream events for errors?
  if (obj.type === "error") {
    events.push({
      type: "error",
      sessionId,
      timestamp: ts,
      error: obj.error || obj.message || JSON.stringify(obj),
      raw,
    } as AgentEvent);
    return events;
  }

  // system hook etc - ignore but keep raw? we can emit generic
  // Don't emit for hook_started etc to reduce noise
  if (obj.type === "system" && obj.subtype?.startsWith("hook_")) {
    return [];
  }

  // For unhandled, try to extract text if exists
  if (obj.type === "stream_event" && obj.event) {
    // e.g., stream_event with delta
    const ev = obj.event;
    if (ev.type === "content_block_delta" && ev.delta?.text) {
      events.push({
        type: "text.delta",
        sessionId,
        timestamp: ts,
        delta: ev.delta.text,
        raw,
      } as AgentEvent);
    }
  }

  return events;
}
