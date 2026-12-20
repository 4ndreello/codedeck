import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Daemon, sessionListLimit } from "../src/daemon/daemon.js";
import { fakeSocket, makeTempDir, removeTempDir, seam, seed } from "./helpers/daemon-seam.js";

let dir: string;

beforeEach(() => {
  dir = makeTempDir("list-limit-");
  process.env.CODEDECK_DIR = dir;
});

afterEach(() => {
  delete process.env.CODEDECK_DIR;
  removeTempDir(dir);
});

async function listIds(daemon: Daemon, params: Record<string, unknown>): Promise<string[]> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "r1", method: "session.list", params }, socket);
  const body = JSON.parse(writes[0]) as { result?: { sessions?: { id: string }[] } };
  return (body.result?.sessions ?? []).map((session) => session.id);
}

describe("session.list limit", () => {
  it("returns at most the rows asked for, newest first", async () => {
    const daemon = new Daemon();
    for (let index = 0; index < 5; index += 1) {
      seed(daemon, `s${index}`, "completed");
      seam(daemon).sessions.update(`s${index}`, { updatedAt: new Date(Date.UTC(2026, 11, 20, 12, index)) });
    }
    expect(await listIds(daemon, { all: true })).toEqual(["s4", "s3", "s2", "s1", "s0"]);
    expect(await listIds(daemon, { all: true, limit: 2 })).toEqual(["s4", "s3"]);
  });

  it("keeps 100 for a missing or odd limit and caps a large one at 1000", () => {
    for (const value of [undefined, null, 0, -1, 2.5, "50", Number.NaN]) expect(sessionListLimit(value)).toBe(100);
    expect(sessionListLimit(1)).toBe(1);
    expect(sessionListLimit(250)).toBe(250);
    expect(sessionListLimit(5000)).toBe(1000);
  });
});
