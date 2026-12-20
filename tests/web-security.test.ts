import http from "node:http";
import os from "node:os";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { webBaseUrl } from "../src/config/web-host.js";
import { createWebServer, startWebServer, type WebRoute, type WebServerHandle } from "../src/web/server.js";
import { createWebSecurity, tokenEquals, type WebSecurity } from "../src/web/security.js";

interface ResponseValue {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const handles: WebServerHandle[] = [];
const PAGE_FORBIDDEN = 'Run "codedeck ui" once in a terminal to open CodeDeck in this browser.';

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

function request(
  handle: WebServerHandle,
  options: { method?: string; path: string; host?: string; origin?: string; cookie?: string; connectHost?: string },
): Promise<ResponseValue> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.host !== undefined) headers.host = options.host;
    if (options.origin !== undefined) headers.origin = options.origin;
    if (options.cookie !== undefined) headers.cookie = options.cookie;
    const req = http.request(
      {
        hostname: options.connectHost ?? "127.0.0.1",
        port: handle.port,
        path: options.path,
        method: options.method ?? "GET",
        setHost: false,
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function makeServer(listenHost = "127.0.0.1"): Promise<{ handle: WebServerHandle; calls: string[] }> {
  const calls: string[] = [];
  const routes: WebRoute[] = [
    {
      path: "/page",
      kind: "page",
      handler: (_req, res) => {
        calls.push("page");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("page");
      },
    },
    {
      path: "/action",
      kind: "api",
      handler: (_req, res) => {
        calls.push("action");
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ saved: true }));
      },
    },
  ];
  const handle = await startWebServer({
    routes,
    host: listenHost,
    port: 0,
    initialPath: "/page",
    open: false,
    log: vi.fn(),
    signalTarget: new EventEmitter(),
    exit: vi.fn(),
  });
  handles.push(handle);
  return { handle, calls };
}

function makeInterfaces(
  addresses: Array<{ address: string; family: "IPv4" | "IPv6"; internal?: boolean }>,
): ReturnType<typeof os.networkInterfaces> {
  return {
    tailscale0: addresses.map(({ address, family, internal = false }) => ({
      address,
      family,
      internal,
      netmask: family === "IPv4" ? "255.255.255.255" : "ffff:ffff:ffff:ffff::",
      mac: "00:00:00:00:00:00",
      cidr: null,
      ...(family === "IPv6" ? { scopeid: 0 } : {}),
    })),
  };
}

async function makeExtendedServer(
  networkInterfaces: typeof os.networkInterfaces,
  hostname: typeof os.hostname = () => "deck-host",
  options: { host?: string; listenHost?: string } = {},
): Promise<{ handle: WebServerHandle; calls: string[] }> {
  const calls: string[] = [];
  const routes: WebRoute[] = [
    {
      path: "/page",
      kind: "page",
      handler: (_request, response) => {
        calls.push("page");
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("page");
      },
    },
    {
      path: "/action",
      kind: "api",
      handler: (_request, response) => {
        calls.push("action");
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ saved: true }));
      },
    },
  ];
  let security: WebSecurity | undefined;
  const server = createWebServer({ routes, getSecurity: () => security });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.listenHost ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no TCP address");
  security = createWebSecurity(address.port, "test-token", {
    host: options.host ?? "100.101.102.103",
    networkInterfaces,
    hostname,
  });
  const handle: WebServerHandle = {
    server,
    address,
    port: address.port,
    baseUrl: webBaseUrl(options.host ?? "100.101.102.103", address.port),
    initialUrl: `${webBaseUrl(options.host ?? "100.101.102.103", address.port)}/page?t=test-token`,
    security,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  handles.push(handle);
  return { handle, calls };
}

describe("web request security", () => {
  it("creates one 32-byte token and permits only the bound loopback hosts", async () => {
    const { handle } = await makeServer();
    expect(handle.security.token).toMatch(/^[0-9a-f]{64}$/);

    const cookie = `codedeck_ui_token_${handle.port}=${handle.security.token}`;
    const accepted = await request(handle, { path: "/action", host: `LOCALHOST:${handle.port}`, cookie });
    expect(accepted.status).toBe(200);

    const acceptedName = await request(handle, { path: "/page", host: `codedeck.localhost:${handle.port}`, cookie });
    expect(acceptedName.status).toBe(200);

    const acceptedIp = await request(handle, { path: "/action", host: `127.0.0.1:${handle.port}`, cookie });
    expect(acceptedIp.status).toBe(200);

    const otherName = await request(handle, { path: "/action", host: `other.localhost:${handle.port}`, cookie });
    expect(otherName.status).toBe(403);
  });

  it("rejects a missing or unapproved Host before route dispatch", async () => {
    const { handle, calls } = await makeServer();

    const missing = await request(handle, { path: "/page" });
    const foreign = await request(handle, { path: "/page", host: `example.test:${handle.port}` });

    expect(missing.status).toBe(403);
    expect(missing.body).toBe("forbidden");
    expect(foreign.status).toBe(403);
    expect(foreign.body).toBe("forbidden");
    expect(calls).toEqual([]);
  });

  it("bootstraps a port-specific host-only cookie and redirects without the token", async () => {
    const { handle } = await makeServer();

    const response = await request(handle, {
      path: `/page?keep=yes&t=${handle.security.token}`,
      host: `codedeck.localhost:${handle.port}`,
    });

    expect(response.status).toBe(303);
    expect(response.headers.location).toBe("/page?keep=yes");
    expect(response.headers["set-cookie"]).toEqual([
      `codedeck_ui_token_${handle.port}=${handle.security.token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
    ]);
  });

  it("keeps the remaining query when the token redirect drops t", async () => {
    const { handle } = await makeServer();

    const response = await request(handle, {
      path: `/page?repo=%2Fx&t=${handle.security.token}`,
      host: `codedeck.localhost:${handle.port}`,
    });

    expect(response.status).toBe(303);
    expect(response.headers.location).toBe("/page?repo=%2Fx");
  });

  it("rejects HTML GETs without the current token or cookie, sets no cookie, and adds the framing policy", async () => {
    const { handle, calls } = await makeServer();

    for (const path of ["/page", "/page?t=stale-token"]) {
      const response = await request(handle, { path, host: `codedeck.localhost:${handle.port}` });
      expect(response.status).toBe(403);
      expect(response.body).toBe(PAGE_FORBIDDEN);
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
    }
    const stale = await request(handle, {
      path: "/page",
      host: `codedeck.localhost:${handle.port}`,
      cookie: `codedeck_ui_token_${handle.port}=stale`,
    });
    expect(stale.status).toBe(403);
    expect(stale.body).toBe(PAGE_FORBIDDEN);
    expect(calls).toEqual([]);
  });

  it("serves an HTML GET that carries the current cookie", async () => {
    const { handle, calls } = await makeServer();

    const response = await request(handle, {
      path: "/page",
      host: `codedeck.localhost:${handle.port}`,
      cookie: `codedeck_ui_token_${handle.port}=${handle.security.token}`,
    });

    expect(response.status).toBe(200);
    expect(response.body).toBe("page");
    expect(calls).toEqual(["page"]);
  });

  it("renews the year-long cookie on a page GET served with a valid cookie, with or without an invalid t", async () => {
    const { handle, calls } = await makeServer();
    const cookie = `codedeck_ui_token_${handle.port}=${handle.security.token}`;

    for (const path of ["/page", "/page?t=stale-token"]) {
      const response = await request(handle, { path, host: `codedeck.localhost:${handle.port}`, cookie });
      expect(response.status).toBe(200);
      expect(response.headers["set-cookie"]).toEqual([
        `codedeck_ui_token_${handle.port}=${handle.security.token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
      ]);
    }
    expect(calls).toEqual(["page", "page"]);
  });

  it("sends a 127.0.0.1 or localhost page GET to codedeck.localhost with its path and query before any credential check", async () => {
    const { handle, calls } = await makeServer();
    const base = `http://codedeck.localhost:${handle.port}`;
    const expired = [`codedeck_ui_token_${handle.port}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`];

    for (const name of ["LocalHost", "127.0.0.1"]) {
      const host = `${name}:${handle.port}`;
      const bare = await request(handle, { path: "/page?repo=%2Fx", host });
      const withToken = await request(handle, { path: `/page?t=${handle.security.token}`, host });
      const absolute = await request(handle, { path: "http://evil.test/page?keep=1", host });

      expect(bare.status).toBe(302);
      expect(bare.headers.location).toBe(`${base}/page?repo=%2Fx`);
      // The cookie an older console set on this host is expired, so the
      // browser stops sending the token to other servers on the machine.
      expect(bare.headers["set-cookie"]).toEqual(expired);
      expect(withToken.status).toBe(302);
      expect(withToken.headers.location).toBe(`${base}/page?t=${handle.security.token}`);
      expect(absolute.status).toBe(302);
      expect(absolute.headers.location).toBe(`${base}/page?keep=1`);
    }
    expect(calls).toEqual([]);
  });

  it("sets the session cookie on codedeck.localhost once the old address has redirected there", async () => {
    const { handle, calls } = await makeServer();
    const first = await request(handle, { path: `/page?t=${handle.security.token}`, host: `127.0.0.1:${handle.port}` });
    const target = new URL(String(first.headers.location));
    const second = await request(handle, { path: `${target.pathname}${target.search}`, host: target.host });
    expect(second.status).toBe(303);
    expect(second.headers.location).toBe("/page");
    expect(second.headers["set-cookie"]).toEqual([
      `codedeck_ui_token_${handle.port}=${handle.security.token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
    ]);
    const page = await request(handle, { path: "/page", host: target.host, cookie: `codedeck_ui_token_${handle.port}=${handle.security.token}` });
    expect(page.status).toBe(200);
    expect(calls).toEqual(["page"]);
  });

  it("sends an IPv6 loopback page GET to codedeck.localhost for a wildcard bind", async () => {
    const networkInterfaces = vi.fn(() => makeInterfaces([{ address: "::1", family: "IPv6", internal: true }]));
    const { handle } = await makeExtendedServer(networkInterfaces, () => "deck-host", { host: "0.0.0.0" });
    const response = await request(handle, { path: "/page", host: `[::1]:${handle.port}` });
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`http://codedeck.localhost:${handle.port}/page`);
  });

  it("redirects localhost to codedeck.localhost for a wildcard bind", async () => {
    const { handle } = await makeServer("0.0.0.0");

    const response = await request(handle, {
      path: "/page?repo=%2Fx",
      host: `localhost:${handle.port}`,
    });

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`http://codedeck.localhost:${handle.port}/page?repo=%2Fx`);
  });

  it("does not redirect localhost to codedeck.localhost for a specific non-loopback bind", async () => {
    const networkInterfaces = vi.fn(() => makeInterfaces([{ address: "100.101.102.103", family: "IPv4" }]));
    const { handle } = await makeExtendedServer(networkInterfaces);

    const response = await request(handle, {
      path: "/page",
      host: `localhost:${handle.port}`,
    });

    expect(response.status).toBe(403);
    expect(response.body).toBe(PAGE_FORBIDDEN);
    expect(response.headers.location).toBeUndefined();
  });

  it("rejects API GETs without the current cookie before dispatch", async () => {
    const { handle, calls } = await makeServer();
    const host = `127.0.0.1:${handle.port}`;

    for (const cookie of [undefined, `codedeck_ui_token_${handle.port}=stale`]) {
      const response = await request(handle, { path: "/action", host, cookie });
      expect(response.status).toBe(403);
      expect(response.body).toBe("forbidden");
    }
    expect(calls).toEqual([]);

    const accepted = await request(handle, {
      path: "/action",
      host,
      cookie: `codedeck_ui_token_${handle.port}=${handle.security.token}`,
    });
    expect(accepted.status).toBe(200);
    expect(calls).toEqual(["action"]);
  });

  it("rejects POSTs without the current cookie and same-origin HTTP Origin before dispatch", async () => {
    const { handle, calls } = await makeServer();
    const host = `127.0.0.1:${handle.port}`;
    const validCookie = `codedeck_ui_token_${handle.port}=${handle.security.token}`;
    const cases = [
      { cookie: undefined, origin: `http://${host}` },
      { cookie: `codedeck_ui_token_${handle.port}=stale`, origin: `http://${host}` },
      { cookie: validCookie, origin: undefined },
      { cookie: validCookie, origin: `http://example.test:${handle.port}` },
      { cookie: validCookie, origin: `http://127.0.0.1:${handle.port + 1}` },
      { cookie: validCookie, origin: `https://${host}` },
    ];

    for (const value of cases) {
      const response = await request(handle, {
        method: "POST",
        path: "/action",
        host,
        cookie: value.cookie,
        origin: value.origin,
      });
      expect(response.status).toBe(403);
      expect(response.body).toBe("forbidden");
    }

    expect(calls).toEqual([]);

    const accepted = await request(handle, {
      method: "POST",
      path: "/action",
      host,
      cookie: validCookie,
      origin: `http://${host}`,
    });
    expect(accepted.status).toBe(200);
    expect(JSON.parse(accepted.body)).toEqual({ saved: true });
    expect(calls).toEqual(["action"]);
  });

  it("refuses every page method but GET and HEAD, and gates HEAD on the cookie like GET", async () => {
    const { handle, calls } = await makeServer();
    const host = `codedeck.localhost:${handle.port}`;
    const validCookie = `codedeck_ui_token_${handle.port}=${handle.security.token}`;
    const origin = `http://${host}`;

    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS", "TRACE"]) {
      for (const cookie of [undefined, validCookie]) {
        const response = await request(handle, { method, path: "/page", host, cookie, origin });
        expect(response.status, `${method} ${cookie ? "with" : "without"} cookie`).toBe(405);
        expect(response.headers.allow).toBe("GET, HEAD");
        expect(response.body).toBe("method not allowed");
      }
    }
    // A same-origin POST with the cookie passes the action check but is still no page read.
    const post = await request(handle, { method: "POST", path: "/page", host, cookie: validCookie, origin });
    expect(post.status).toBe(405);
    expect(calls).toEqual([]);

    for (const cookie of [undefined, `codedeck_ui_token_${handle.port}=stale`]) {
      const head = await request(handle, { method: "HEAD", path: "/page", host, cookie });
      expect(head.status).toBe(403);
      expect(head.headers["set-cookie"]).toBeUndefined();
    }
    expect(calls).toEqual([]);

    const head = await request(handle, { method: "HEAD", path: "/page", host, cookie: validCookie });
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    expect(calls).toEqual(["page"]);
  });

  it("sets nosniff and no-referrer on every answer and no-store on API answers only", async () => {
    const { handle } = await makeServer();
    const host = `codedeck.localhost:${handle.port}`;
    const cookie = `codedeck_ui_token_${handle.port}=${handle.security.token}`;

    const api = await request(handle, { path: "/action", host, cookie });
    const apiForbidden = await request(handle, { path: "/action", host });
    const page = await request(handle, { path: "/page", host, cookie });
    const pageForbidden = await request(handle, { path: "/page", host });
    const missing = await request(handle, { path: "/nope", host });

    for (const response of [api, apiForbidden, page, pageForbidden, missing]) {
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    }
    expect(api.status).toBe(200);
    expect(api.headers["cache-control"]).toBe("no-store");
    expect(apiForbidden.headers["cache-control"]).toBe("no-store");
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBeUndefined();
    expect(page.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
  });

  it("allows current interface addresses, the machine hostname, and its MagicDNS suffix", async () => {
    const networkInterfaces = vi.fn(() => makeInterfaces([
      { address: "100.101.102.103", family: "IPv4" },
      { address: "fd7a:115c:a1e0::1", family: "IPv6" },
      { address: "fe80::1%tailscale0", family: "IPv6" },
    ]));
    const { handle } = await makeExtendedServer(networkInterfaces);
    const port = handle.port;
    const tokenPath = `/page?t=${handle.security.token}`;

    for (const host of [
      `100.101.102.103:${port}`,
      `[fd7a:115c:a1e0::1]:${port}`,
      `deck-host:${port}`,
      `DECK-HOST.tail1234.ts.net:${port}`,
    ]) {
      const response = await request(handle, { path: tokenPath, host });
      expect(response.status).toBe(303);
      expect(response.headers.location).toBe("/page");
    }

    for (const host of [
      `evil.example:${port}`,
      `deck-host.evil.com:${port}`,
      `deck-hostile:${port}`,
      `deck-hostile.tail1234.ts.net:${port}`,
      `deck-host.ts.net:${port}`,
      `deck-host..ts.net:${port}`,
      `deck-host.a_b.ts.net:${port}`,
      `100.101.102.103:${port + 1}`,
      `[deck-host]:${port}`,
      `[fe80::1%tailscale0]:${port}`,
      `[100.101.102.103]:${port}`,
      `fd7a:115c:a1e0::1:${port}`,
    ]) {
      const response = await request(handle, { path: tokenPath, host });
      expect(response.status).toBe(403);
      expect(response.body).toBe("forbidden");
    }
  });

  it.each([
    { bindHost: "0.0.0.0", connectHost: "127.0.0.1", hostHeader: (port: number) => `0.0.0.0:${port}` },
    { bindHost: "::", connectHost: "::1", hostHeader: (port: number) => `[::]:${port}` },
  ])("rejects wildcard bind $bindHost as a Host header", async ({ bindHost, connectHost, hostHeader }) => {
    const networkInterfaces = vi.fn(() => makeInterfaces([]));
    const { handle, calls } = await makeExtendedServer(networkInterfaces, () => "deck-host", {
      host: bindHost,
      listenHost: bindHost,
    });
    const response = await request(handle, {
      path: `/page?t=${handle.security.token}`,
      host: hostHeader(handle.port),
      connectHost,
    });

    expect(response.status).toBe(403);
    expect(response.body).toBe("forbidden");
    expect(calls).toEqual([]);
  });

  it("accepts the specific bind address when it is missing from local interfaces", async () => {
    const networkInterfaces = vi.fn(() => makeInterfaces([]));
    const { handle } = await makeExtendedServer(networkInterfaces, () => "deck-host", {
      host: "127.0.0.2",
      listenHost: "127.0.0.2",
    });
    const link = new URL("/page", handle.baseUrl);
    link.searchParams.set("t", handle.security.token);

    const response = await request(handle, {
      path: `${link.pathname}${link.search}`,
      host: `127.0.0.2:${handle.port}`,
      connectHost: "127.0.0.2",
    });

    expect(response.status).toBe(303);
    expect(response.headers.location).toBe("/page");
  });

  it("rejects machine hostname and non-loopback interface Hosts on the default bind", async () => {
    const { handle, calls } = await makeServer();
    handle.security.hostname = () => "deck-host";
    handle.security.networkInterfaces = () => makeInterfaces([{ address: "192.168.1.25", family: "IPv4" }]);

    const hostname = await request(handle, { path: `/page?t=${handle.security.token}`, host: `deck-host:${handle.port}` });
    const interfaceAddress = await request(handle, {
      path: `/page?t=${handle.security.token}`,
      host: `192.168.1.25:${handle.port}`,
    });

    expect(hostname.status).toBe(403);
    expect(hostname.body).toBe("forbidden");
    expect(interfaceAddress.status).toBe(403);
    expect(interfaceAddress.body).toBe("forbidden");
    expect(calls).toEqual([]);
  });

  it("evaluates interface addresses on each request", async () => {
    let interfaces = makeInterfaces([{ address: "100.101.102.103", family: "IPv4" }]);
    const networkInterfaces = vi.fn(() => interfaces);
    const { handle } = await makeExtendedServer(networkInterfaces, () => "deck-host", { host: "100.101.102.99" });
    const tokenPath = `/page?t=${handle.security.token}`;

    const beforeChange = await request(handle, { path: tokenPath, host: `100.101.102.103:${handle.port}` });
    interfaces = makeInterfaces([{ address: "100.101.102.104", family: "IPv4" }]);
    const removedAddress = await request(handle, { path: tokenPath, host: `100.101.102.103:${handle.port}` });
    const addedAddress = await request(handle, { path: tokenPath, host: `100.101.102.104:${handle.port}` });

    expect(beforeChange.status).toBe(303);
    expect(removedAddress.status).toBe(403);
    expect(addedAddress.status).toBe(303);
    expect(networkInterfaces).toHaveBeenCalledTimes(3);
  });

  it("keeps page tokens, API cookies, and same-origin POST checks on an accepted interface Host", async () => {
    const networkInterfaces = vi.fn(() => makeInterfaces([{ address: "100.101.102.103", family: "IPv4" }]));
    const { handle, calls } = await makeExtendedServer(networkInterfaces);
    const host = `100.101.102.103:${handle.port}`;
    const token = handle.security.token;
    const cookie = `codedeck_ui_token_${handle.port}=${token}`;

    const barePage = await request(handle, { path: "/page", host });
    const tokenPage = await request(handle, { path: `/page?t=${token}`, host });
    const apiWithoutCookie = await request(handle, { path: "/action", host });
    const apiWithCookie = await request(handle, { path: "/action", host, cookie });
    const crossOriginPost = await request(handle, {
      method: "POST",
      path: "/action",
      host,
      cookie,
      origin: `http://evil.example:${handle.port}`,
    });
    const sameOriginPost = await request(handle, {
      method: "POST",
      path: "/action",
      host,
      cookie,
      origin: `http://${host}`,
    });

    expect(barePage.status).toBe(403);
    expect(barePage.body).toBe(PAGE_FORBIDDEN);
    expect(tokenPage.status).toBe(303);
    expect(tokenPage.headers["set-cookie"]).toEqual([
      `${cookie}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
    ]);
    expect(apiWithoutCookie.status).toBe(403);
    expect(apiWithoutCookie.body).toBe("forbidden");
    expect(apiWithCookie.status).toBe(200);
    expect(crossOriginPost.status).toBe(403);
    expect(crossOriginPost.body).toBe("forbidden");
    expect(sameOriginPost.status).toBe(200);
    expect(JSON.parse(sameOriginPost.body)).toEqual({ saved: true });
    expect(calls).toEqual(["action", "action"]);
  });
});

describe("tokenEquals", () => {
  it("matches only identical tokens, including on a length mismatch", () => {
    const token = "a".repeat(64);
    expect(tokenEquals(token, token)).toBe(true);
    expect(tokenEquals(token, `${"a".repeat(63)}b`)).toBe(false);
    expect(tokenEquals(token, token.slice(1))).toBe(false);
    expect(tokenEquals(token, `${token}a`)).toBe(false);
    expect(tokenEquals("", token)).toBe(false);
    expect(tokenEquals("", "")).toBe(true);
    // Same UTF-16 length, different byte lengths: must not throw.
    expect(tokenEquals("é", "e")).toBe(false);
  });
});
