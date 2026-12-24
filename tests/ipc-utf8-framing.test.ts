import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getPaths } from "../src/config/paths.js";
import { createIpcServer, IpcClient } from "../src/daemon/ipc.js";
import type { IpcRequest } from "../src/daemon/protocol.js";

// "ação" in UTF-8 is 61 c3 a7 c3 a3 6f: ç and ã are two bytes each. These
// tests deliver a frame in two writes split inside such a character, which the
// old per-chunk Buffer#toString() turned into U+FFFD.
const TEXT = "ação ".repeat(20).trim();

const originalCodedeckDir = process.env.CODEDECK_DIR;
let testDir: string;
let socketPath: string;

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-ipc-utf8-"));
  process.env.CODEDECK_DIR = testDir;
  socketPath = getPaths().daemonSock;
});

afterEach(() => {
  if (originalCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
  else process.env.CODEDECK_DIR = originalCodedeckDir;
  fs.rmSync(testDir, { recursive: true, force: true });
});

/** Splits an encoded line in the middle of its first two-byte character. */
function splitInsideMultibyte(line: string): [Buffer, Buffer] {
  const bytes = Buffer.from(line, "utf8");
  const lead = bytes.indexOf(0xc3);
  expect(lead).toBeGreaterThan(0);
  return [bytes.subarray(0, lead + 1), bytes.subarray(lead + 1)];
}

async function writeSplit(socket: net.Socket, line: string): Promise<void> {
  if (!/[^\x00-\x7f]/.test(line)) {
    socket.write(line);
    return;
  }
  const [first, second] = splitInsideMultibyte(line);
  await new Promise<void>((resolve) => socket.write(first, () => resolve()));
  // Give the peer a turn so the halves arrive as separate data events.
  await new Promise((resolve) => setTimeout(resolve, 20));
  socket.write(second);
}

async function listen(server: net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

async function close(server: net.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** A fake daemon that answers each request line with `reply(id)` split mid-character. */
async function startSplittingServer(reply: (id: string) => object[]): Promise<net.Server> {
  const server = net.createServer((socket) => {
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx < 0) return;
      const req = JSON.parse(buf.slice(0, idx)) as IpcRequest;
      buf = buf.slice(idx + 1);
      void (async () => {
        for (const msg of reply(req.id)) await writeSplit(socket, JSON.stringify(msg) + "\n");
      })();
    });
    socket.on("error", () => {});
  });
  await listen(server);
  return server;
}

describe("IPC UTF-8 framing", () => {
  it("IpcClient.request decodes a response split inside a multi-byte character", async () => {
    const server = await startSplittingServer((id) => [{ id, result: { text: TEXT } }]);
    try {
      const result = await new IpcClient(socketPath).request<{ text: string }>("session.get", { id: "s1" });
      expect(result.text).toBe(TEXT);
      expect(result.text).not.toContain("\uFFFD");
    } finally {
      await close(server);
    }
  });

  it("IpcClient.subscribe decodes an event split inside a multi-byte character", async () => {
    const server = await startSplittingServer((id) => [
      { type: "event", id, event: { type: "message", sessionId: "s1", text: TEXT } },
      { type: "done", id },
    ]);
    try {
      const events: Array<{ text: string }> = [];
      await new Promise<void>((resolve, reject) => {
        new IpcClient(socketPath).subscribe("s1", (e) => events.push(e), resolve, reject);
      });
      expect(events).toHaveLength(1);
      expect(events[0].text).toBe(TEXT);
    } finally {
      await close(server);
    }
  });

  it("createIpcServer decodes a request split inside a multi-byte character", async () => {
    const received: unknown[] = [];
    const server = createIpcServer(async (req, socket) => {
      received.push(req.params);
      socket.write(JSON.stringify({ id: req.id, result: { ok: true } }) + "\n");
    });
    await listen(server);
    try {
      const client = net.createConnection(socketPath);
      await new Promise<void>((resolve) => client.once("connect", () => resolve()));
      const answered = new Promise<void>((resolve) => client.once("data", () => resolve()));
      await writeSplit(client, JSON.stringify({ id: "r1", method: "session.start", params: { prompt: TEXT } }) + "\n");
      await answered;
      client.destroy();
      expect(received).toEqual([{ prompt: TEXT }]);
    } finally {
      await close(server);
    }
  });
});
