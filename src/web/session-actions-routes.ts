import type { IncomingMessage, ServerResponse } from "node:http";
import { IpcClient } from "../daemon/ipc.js";
import type { WebRoute } from "./server.js";

export const MAX_MESSAGE_CHARS = 100_000;
const MAX_BODY_BYTES = 256 * 1024;

export type DaemonRequest = (method: string, params: unknown) => Promise<unknown>;

// The daemon also rejects its own input check (INVALID) and a stop on a session
// with no process (SESSION_NOT_RUNNING); both are the caller's situation, not a
// gateway failure, so they map to 400 and 409 (spec ACT 10).
const STATUS_BY_CODE: Record<string, number> = {
  SESSION_NOT_FOUND: 404,
  SESSION_BUSY: 409,
  CAPABILITY_NOT_SUPPORTED: 409,
  SESSION_NOT_RUNNING: 409,
  INVALID: 400,
};

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function invalid(response: ServerResponse, message: string): void {
  writeJson(response, 400, { error: { code: "INVALID", message } });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size <= MAX_BODY_BYTES) chunks.push(buffer);
  }
  if (size > MAX_BODY_BYTES) return "Request body is too large.";
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) return "Request body must be a JSON object.";
    return value as Record<string, unknown>;
  } catch {
    return "Request body is not valid JSON.";
  }
}

function sessionId(body: Record<string, unknown>): string | null {
  return typeof body.id === "string" && body.id.trim() !== "" ? body.id : null;
}

async function forward(
  response: ServerResponse,
  call: () => Promise<unknown>,
  answer: (result: unknown) => unknown,
  onChanged?: () => void,
): Promise<void> {
  let result: unknown;
  try {
    result = await call();
  } catch (error) {
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "DAEMON_ERROR";
    // A daemon started before an upgrade keeps running the old code, so it can
    // lack a method this console calls. Say what to do instead of the raw error.
    const message = code === "UNKNOWN_METHOD"
      ? "The running daemon is older than this console and cannot do this yet. Restart the daemon once no session is running."
      : error instanceof Error ? error.message : String(error);
    writeJson(response, STATUS_BY_CODE[code] ?? 502, { error: { code, message } });
    return;
  }
  onChanged?.();
  writeJson(response, 200, answer(result));
}

async function ipcRequest(method: string, params: unknown): Promise<unknown> {
  return new IpcClient().request(method, params);
}

/** `onChanged` runs after the daemon accepted a send, stop or dismiss, before the answer goes out. */
export function createSessionActionRoutes(request: DaemonRequest = ipcRequest, onChanged?: () => void): WebRoute[] {
  const action = (
    path: string,
    run: (body: Record<string, unknown>, id: string, response: ServerResponse) => Promise<void>,
  ): WebRoute => ({
    path,
    kind: "api",
    handler: async (incoming, response) => {
      if (incoming.method !== "POST") {
        writeJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "method not allowed" } });
        return;
      }
      const body = await readBody(incoming);
      if (typeof body === "string") return invalid(response, body);
      const id = sessionId(body);
      if (id === null) return invalid(response, "id is required.");
      await run(body, id, response);
    },
  });

  return [
    action("/api/sessions/send", async (body, id, response) => {
      const message = body.message;
      if (typeof message !== "string" || message.trim() === "") return invalid(response, "message is required.");
      if (message.length > MAX_MESSAGE_CHARS) return invalid(response, `message is longer than ${MAX_MESSAGE_CHARS} characters.`);
      await forward(response, () => request("session.send", { id, message }), (result) => ({
        ok: true,
        queued: (result as { queued?: unknown } | undefined)?.queued === true,
      }), onChanged);
    }),
    action("/api/sessions/stop", (_body, id, response) =>
      forward(response, () => request("session.stop", { id }), () => ({ ok: true }), onChanged)),
    action("/api/sessions/dismiss", (_body, id, response) =>
      forward(response, () => request("session.dismiss", { id }), () => ({ ok: true }), onChanged)),
  ];
}
