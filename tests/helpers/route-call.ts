import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebRoute } from "../../src/web/server.js";

export interface RouteResult {
  status: number;
  headers: Record<string, unknown>;
  text: string;
  json: any;
}

/** Calls one route handler directly, without a listener or the request guard. */
export async function callRoute(
  routes: readonly WebRoute[],
  url: string,
  init: { method?: string; body?: unknown; rawBody?: string } = {},
): Promise<RouteResult> {
  const path = url.split("?")[0];
  const route = routes.find((candidate) => candidate.path === path);
  if (!route) throw new Error(`no route for ${path}`);
  const raw = init.rawBody ?? (init.body === undefined ? "" : JSON.stringify(init.body));
  const request = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
    method: init.method ?? "GET",
    url,
    headers: { "content-type": "application/json" },
  }) as unknown as IncomingMessage;
  const result: RouteResult = { status: 0, headers: {}, text: "", json: undefined };
  await new Promise<void>((resolve, reject) => {
    const response = {
      headersSent: false,
      writeHead(status: number, headers: Record<string, unknown> = {}) {
        result.status = status;
        result.headers = headers;
        this.headersSent = true;
        return this;
      },
      setHeader(name: string, value: unknown) { result.headers[name.toLowerCase()] = value; },
      end(chunk?: string | Buffer) {
        result.text = chunk === undefined ? "" : chunk.toString();
        try { result.json = JSON.parse(result.text); } catch { /* not JSON */ }
        resolve();
      },
    } as unknown as ServerResponse;
    Promise.resolve(route.handler(request, response)).catch(reject);
  });
  return result;
}
