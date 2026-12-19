import { afterEach, describe, expect, it } from "vitest";
import { MAX_MESSAGE_CHARS, createSessionActionRoutes } from "../src/web/session-actions-routes.js";
import { listenWebServer } from "../src/web/server.js";
import { callRoute } from "./helpers/route-call.js";
import { sessionCookie } from "./helpers/web-session.js";

type Call = [string, unknown];

function daemon(answer: (method: string, params: any) => unknown = () => ({ ok: true })) {
  const calls: Call[] = [];
  const routes = createSessionActionRoutes(async (method, params) => {
    calls.push([method, params]);
    const value = answer(method, params);
    if (value instanceof Error) throw value;
    return value;
  });
  return { calls, routes };
}

function daemonError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

const post = (routes: ReturnType<typeof daemon>["routes"], path: string, body: unknown) => callRoute(routes, path, { method: "POST", body });

describe("POST /api/sessions/send", () => {
  it.each([true, false])("forwards id and message and answers the daemon's queued=%s", async (queued) => {
    const { calls, routes } = daemon(() => ({ ok: true, queued }));
    const result = await post(routes, "/api/sessions/send", { id: "s1", message: "Keep it." });
    expect(result.status).toBe(200);
    expect(result.json).toEqual({ ok: true, queued });
    expect(calls).toEqual([["session.send", { id: "s1", message: "Keep it." }]]);
  });

  it.each([
    ["an empty message", ""],
    ["a whitespace-only message", "  \n "],
    ["a missing message", undefined],
    ["a non-string message", 42],
    ["a message one character over the limit", "x".repeat(MAX_MESSAGE_CHARS + 1)],
  ])("answers 400 to %s without calling the daemon", async (_name, message) => {
    const { calls, routes } = daemon();
    const result = await post(routes, "/api/sessions/send", { id: "s1", message });
    expect(result.status).toBe(400);
    expect(result.json.error.code).toBe("INVALID");
    expect(calls).toEqual([]);
  });

  it("accepts a message of exactly 100000 characters", async () => {
    expect(MAX_MESSAGE_CHARS).toBe(100000);
    const { calls, routes } = daemon(() => ({ ok: true, queued: false }));
    const result = await post(routes, "/api/sessions/send", { id: "s1", message: "x".repeat(100000) });
    expect(result.status).toBe(200);
    expect((calls[0][1] as { message: string }).message).toHaveLength(100000);
  });

  it("forwards two concurrent sends and returns each daemon answer", async () => {
    let count = 0;
    const { calls, routes } = daemon(() => ({ ok: true, queued: count++ > 0 }));
    const [first, second] = await Promise.all([
      post(routes, "/api/sessions/send", { id: "s1", message: "one" }),
      post(routes, "/api/sessions/send", { id: "s1", message: "two" }),
    ]);
    expect(calls).toHaveLength(2);
    expect([first.json.queued, second.json.queued].sort()).toEqual([false, true]);
  });
});

describe("POST /api/sessions/stop and /dismiss", () => {
  it.each([
    ["/api/sessions/stop", "session.stop"],
    ["/api/sessions/dismiss", "session.dismiss"],
  ])("%s forwards to %s and answers ok", async (path, method) => {
    const { calls, routes } = daemon();
    const result = await post(routes, path, { id: "s1" });
    expect(result.status).toBe(200);
    expect(result.json).toEqual({ ok: true });
    expect(calls).toEqual([[method, { id: "s1" }]]);
  });
});

describe("validation and errors on every action", () => {
  const paths = ["/api/sessions/send", "/api/sessions/stop", "/api/sessions/dismiss"];

  it.each(paths)("%s answers 400 to a missing or non-string id without calling the daemon", async (path) => {
    const { calls, routes } = daemon();
    for (const id of [undefined, 7, "", null]) {
      const result = await post(routes, path, { id, message: "hi" });
      expect(result.status).toBe(400);
      expect(result.json.error.code).toBe("INVALID");
    }
    expect(calls).toEqual([]);
  });

  it.each(paths)("%s answers 400 to malformed JSON", async (path) => {
    const { calls, routes } = daemon();
    const result = await callRoute(routes, path, { method: "POST", rawBody: "{not json" });
    expect(result.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it.each(paths)("%s answers 405 to GET", async (path) => {
    const { calls, routes } = daemon();
    expect((await callRoute(routes, path)).status).toBe(405);
    expect(calls).toEqual([]);
  });

  it.each([
    ["SESSION_BUSY", 409],
    ["CAPABILITY_NOT_SUPPORTED", 409],
    ["SESSION_NOT_FOUND", 404],
    ["SEND_FAILED", 502],
    ["INTERNAL", 502],
  ])("maps the daemon error %s to %i with its code and message", async (code, status) => {
    const { routes } = daemon(() => daemonError(code, `daemon said ${code}`));
    for (const path of paths) {
      const result = await post(routes, path, { id: "s1", message: "hi" });
      expect(result.status).toBe(status);
      expect(result.json).toEqual({ error: { code, message: `daemon said ${code}` } });
    }
  });

  it("answers 502 when the daemon cannot be reached", async () => {
    const { routes } = daemon(() => new Error("connect ENOENT"));
    const result = await post(routes, "/api/sessions/stop", { id: "s1" });
    expect(result.status).toBe(502);
    expect(result.json.error.message).toBe("connect ENOENT");
  });
});

describe("request guard on the action routes", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

  async function listen() {
    const { calls, routes } = daemon();
    const listening = await listenWebServer({ routes, port: 0 });
    cleanups.push(() => listening.close());
    const send = (headers: Record<string, string>) => fetch(`${listening.baseUrl}/api/sessions/dismiss`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ id: "s1" }),
    });
    return { calls, listening, send };
  }

  it("answers 403 without the token cookie", async () => {
    const { calls, listening, send } = await listen();
    expect((await send({ origin: listening.baseUrl })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("answers 403 to a foreign Origin", async () => {
    const { calls, listening, send } = await listen();
    expect((await send({ cookie: sessionCookie(listening), origin: "http://evil.example" })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("accepts the cookie with the console's own Origin", async () => {
    const { calls, listening, send } = await listen();
    const response = await send({ cookie: sessionCookie(listening), origin: listening.baseUrl });
    expect(response.status).toBe(200);
    expect(calls).toEqual([["session.dismiss", { id: "s1" }]]);
  });
});

describe("daemon codes that are the caller's situation", () => {
  it.each([
    ["SESSION_NOT_RUNNING", 409],
    ["INVALID", 400],
  ])("maps %s to %i", async (code, status) => {
    const { routes } = daemon(() => daemonError(code, "no"));
    const result = await post(routes, "/api/sessions/stop", { id: "s1" });
    expect(result.status).toBe(status);
    expect(result.json).toEqual({ error: { code, message: "no" } });
  });

  it("says to restart the daemon when it is too old to know the method", async () => {
    const { routes } = daemon(() => daemonError("UNKNOWN_METHOD", "Unknown method session.dismiss"));
    const result = await post(routes, "/api/sessions/dismiss", { id: "s1" });
    expect(result.status).toBe(502);
    expect((result.json as { error: { code: string; message: string } }).error).toEqual({
      code: "UNKNOWN_METHOD",
      message: "The running daemon is older than this console and cannot do this yet. Restart the daemon once no session is running.",
    });
  });
});
