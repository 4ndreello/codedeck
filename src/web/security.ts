import { randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import os from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_WEB_HOST, WEB_LOOPBACK_NAME, webBaseUrl } from "../config/web-host.js";

export interface WebSecurity {
  port: number;
  token: string;
  cookieName: string;
  host: string;
  networkInterfaces: typeof os.networkInterfaces;
  hostname: typeof os.hostname;
}

export interface WebSecurityOptions {
  host?: string;
  networkInterfaces?: typeof os.networkInterfaces;
  hostname?: typeof os.hostname;
}

export interface WebRoutePolicy {
  htmlPage?: boolean;
  api?: boolean;
}

export const WEB_FORBIDDEN_MESSAGE = "forbidden";
export const WEB_PAGE_FORBIDDEN_MESSAGE = 'Run "codedeck ui" once in a terminal to open CodeDeck in this browser.';
/** One year: a bookmark keeps working as long as the page is opened at least once a year. */
export const WEB_COOKIE_MAX_AGE_SECONDS = 31_536_000;

export function createWebSecurity(
  port: number,
  token = randomBytes(32).toString("hex"),
  options: WebSecurityOptions = {},
): WebSecurity {
  return {
    port,
    token,
    cookieName: `codedeck_ui_token_${port}`,
    host: options.host ?? DEFAULT_WEB_HOST,
    networkInterfaces: options.networkInterfaces ?? os.networkInterfaces,
    hostname: options.hostname ?? os.hostname,
  };
}

export function isAllowedWebHost(host: string | undefined, port: number, security?: WebSecurity): boolean {
  if (!host) return false;
  const normalized = host.toLowerCase();
  if (normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}` || normalized === `${WEB_LOOPBACK_NAME}:${port}`) return true;
  if (!security || security.host === DEFAULT_WEB_HOST) return false;

  const name = hostHeaderName(host, port);
  if (!name || name.includes("%")) return false;
  const normalizedName = name.toLowerCase();
  const hostname = security.hostname().toLowerCase();
  if (security.host !== "0.0.0.0" && security.host !== "::" && normalizedName === security.host.toLowerCase()) return true;
  if (isTrustedMachineHostname(normalizedName, hostname)) return true;

  for (const entries of Object.values(security.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.address.includes("%")) continue;
      if (entry.address.toLowerCase() === normalizedName) return true;
    }
  }
  return false;
}

function isTrustedMachineHostname(name: string, hostname: string): boolean {
  if (name === hostname) return true;
  if (!hostname || !name.startsWith(`${hostname}.`)) return false;
  const labels = name.slice(hostname.length + 1).split(".");
  return (
    labels.length >= 3 &&
    labels[labels.length - 2] === "ts" &&
    labels[labels.length - 1] === "net" &&
    labels.slice(0, -2).every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
  );
}

function hostHeaderName(host: string, port: number): string | undefined {
  const suffix = `:${port}`;
  if (!host.toLowerCase().endsWith(suffix)) return undefined;
  const name = host.slice(0, -suffix.length);
  if (name.startsWith("[") && name.endsWith("]")) {
    const ipv6 = name.slice(1, -1);
    return isIP(ipv6) === 6 ? ipv6 : undefined;
  }
  if (name.includes(":")) return undefined;
  return name;
}

export function getTokenUrl(url: string, token: string): string {
  const tokenUrl = new URL(url);
  tokenUrl.searchParams.set("t", token);
  return tokenUrl.toString();
}

export function checkWebRequest(
  request: IncomingMessage,
  response: ServerResponse,
  security: WebSecurity,
  policy: WebRoutePolicy = {},
): boolean {
  if (!isAllowedWebHost(request.headers.host, security.port, security)) {
    reject(response);
    return false;
  }

  if (request.method === "POST" && !hasValidActionCredentials(request, security)) {
    reject(response);
    return false;
  }

  if (policy.api && !hasSessionCookie(request, security)) {
    reject(response);
    return false;
  }

  if (policy.htmlPage) {
    response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    // A page is only ever read. Any other method would skip the cookie check
    // below and still get the full page, so it is refused outright.
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD" });
      response.end("method not allowed");
      return false;
    }
    if (redirectToCanonicalHost(request, response, security)) return false;
    if (redirectWithSessionCookie(request, response, security)) return false;
    if (!hasSessionCookie(request, security)) {
      reject(response, WEB_PAGE_FORBIDDEN_MESSAGE);
      return false;
    }
    response.setHeader("Set-Cookie", sessionCookie(security));
  }

  return true;
}

function hasSessionCookie(request: IncomingMessage, security: WebSecurity): boolean {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${security.cookieName}=`));
  const value = cookie?.slice(security.cookieName.length + 1);
  return value !== undefined && tokenEquals(value, security.token);
}

/** Compares two tokens in time independent of where they first differ. */
export function tokenEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function hasValidActionCredentials(request: IncomingMessage, security: WebSecurity): boolean {
  if (!hasSessionCookie(request, security)) return false;

  const origin = request.headers.origin;
  const host = request.headers.host;
  if (!origin || !host) return false;

  try {
    const parsedOrigin = new URL(origin);
    return (
      parsedOrigin.protocol === "http:" &&
      parsedOrigin.host.toLowerCase() === host.toLowerCase() &&
      parsedOrigin.port === String(security.port)
    );
  } catch {
    return false;
  }
}

function redirectWithSessionCookie(
  request: IncomingMessage,
  response: ServerResponse,
  security: WebSecurity,
): boolean {
  let url: URL;
  try {
    url = new URL(request.url || "/", `http://127.0.0.1:${security.port}`);
  } catch {
    return false;
  }

  const tokens = url.searchParams.getAll("t");
  if (tokens.length !== 1 || !tokenEquals(tokens[0], security.token)) return false;

  url.searchParams.delete("t");
  response.setHeader("Set-Cookie", sessionCookie(security));
  response.writeHead(303, { Location: `${url.pathname}${url.search}` });
  response.end();
  return true;
}

function sessionCookie(security: WebSecurity): string {
  return `${security.cookieName}=${security.token}; Path=/; Max-Age=${WEB_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Strict`;
}

// Pages live on codedeck.localhost only, so the session cookie is set for a
// name no other local server answers to. A 127.0.0.1, [::1] or localhost bookmark,
// token link included, is sent there, and the cookie an older console set
// for that host is expired on the way, so the browser stops sending it to
// the other servers on the machine.
function redirectToCanonicalHost(
  request: IncomingMessage,
  response: ServerResponse,
  security: WebSecurity,
): boolean {
  const canonical = `${WEB_LOOPBACK_NAME}:${security.port}`;
  if (webBaseUrl(security.host, security.port) !== `http://${canonical}`) return false;
  const host = request.headers.host?.toLowerCase();
  const old = [`localhost:${security.port}`, `${DEFAULT_WEB_HOST}:${security.port}`, `[::1]:${security.port}`];
  if (!host || !old.includes(host)) return false;
  let url: URL;
  try {
    url = new URL(request.url || "/", `http://${canonical}`);
  } catch {
    return false;
  }
  response.setHeader("Set-Cookie", `${security.cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`);
  response.writeHead(302, { Location: `http://${canonical}${url.pathname}${url.search}` });
  response.end();
  return true;
}

function reject(response: ServerResponse, message = WEB_FORBIDDEN_MESSAGE): void {
  response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
  response.end(message);
}
