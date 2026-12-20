import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { Session } from "../src/core/session.js";
import { defaultCapabilities } from "../src/core/capabilities.js";
import type { AgentEvent } from "../src/core/events.js";
import { fakeSocket, makeTempDir, removeTempDir, restoreEnv, seam, seed } from "./helpers/daemon-seam.js";

type DaemonResponse = {
  result?: Record<string, any>;
  error?: { code: string; message: string };
};

let dir: string;
let configDir: string;
let daemon: Daemon;
const originalCodedeckDir = process.env.CODEDECK_DIR;
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

beforeEach(() => {
  dir = makeTempDir("board-attention-");
  configDir = makeTempDir("board-attention-config-");
  process.env.CODEDECK_DIR = dir;
  process.env.CODEDECK_CONFIG_DIR = configDir;
  daemon = new Daemon();
  (daemon as unknown as { startDriverForSession: () => Promise<void> }).startDriverForSession = async () => {};
});

afterEach(() => {
  try { seam(daemon).db.close(); } catch {}
  restoreEnv("CODEDECK_DIR", originalCodedeckDir);
  restoreEnv("CODEDECK_CONFIG_DIR", originalConfigDir);
  removeTempDir(dir);
  removeTempDir(configDir);
});

async function request(
  method: string,
  params: Record<string, unknown> = {},
): Promise<DaemonResponse> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "board-attention", method, params }, socket);
  return JSON.parse(writes[0]!) as DaemonResponse;
}

async function addCard(): Promise<number> {
  const response = await request("board.add", { project: "/repo", title: "Login flow", author: "human" });
  return response.result!.card.id as number;
}

async function listCards(): Promise<Array<Record<string, any>>> {
  const response = await request("board.list", { project: "/repo" });
  return response.result!.cards as Array<Record<string, any>>;
}

function linkedSession(id: string, cardId: number, extra: Partial<Session> = {}): Session {
  seed(daemon, id, "failed", { cardId, ...extra });
  return seam(daemon).sessions.get(id)!;
}

describe("card attention from live sessions", () => {
  it("reports attention for a card whose linked session failed", async () => {
    const cardId = await addCard();
    linkedSession("session-a", cardId);

    const [card] = await listCards();

    expect(card).toMatchObject({ id: cardId, column: "attention", attention: true, stage: "backlog" });
  });

  it("returns the column to the stage once the failed session is resumed and completes", async () => {
    const cardId = await addCard();
    linkedSession("session-a", cardId, { nativeSessionId: "n-1", origin: "run" });
    expect((await listCards())[0]).toMatchObject({ column: "attention", attention: true });
    seam(daemon).registry.register({
      id: "claude",
      capabilities: () => ({ ...defaultCapabilities(), resume: true }),
      send: async () => {},
      getHandle: () => undefined,
      events: async function* () {
        yield {
          type: "session.completed",
          sessionId: "session-a",
          timestamp: new Date().toISOString(),
          reason: "done",
        } as AgentEvent;
      },
    });

    const response = await request("session.send", { id: "session-a", message: "continue" });
    await vi.waitFor(() => {
      expect(seam(daemon).sessions.get("session-a")?.status).toBe("completed");
    });

    expect(response.error).toBeUndefined();
    const [card] = await listCards();
    expect(card).toMatchObject({ column: "backlog", attention: false });
  });

  it("counts a session whose process is gone as dead and lights the card", async () => {
    const cardId = await addCard();
    seed(daemon, "s-corpse", "working", { cardId, pid: 999999999 });

    const [card] = await listCards();

    expect(card.column).toBe("attention");
    expect(card.attention).toBe(true);
    expect(card.sessions[0].status).toBe("dead");
  });

  it("does not count a stopped session", async () => {
    const cardId = await addCard();
    linkedSession("session-a", cardId, { status: "stopped" });

    const [card] = await listCards();

    expect(card).toMatchObject({ column: "backlog", attention: false });
  });

  it("never reports attention for a done card", async () => {
    const cardId = await addCard();
    linkedSession("session-a", cardId);
    await request("board.move", { cardId, stage: "done", author: "human" });

    const [card] = await listCards();

    expect(card).toMatchObject({ column: "done", attention: false });
  });

  it("lists each linked session with id, role, agent, live status and creation time", async () => {
    const cardId = await addCard();
    seed(daemon, "session-a", "failed", { cardId, role: "reviewer", agent: "codex" });
    const stored = seam(daemon).sessions.get("session-a")!;

    const [card] = await listCards();

    expect(card.sessions).toEqual([
      {
        id: "session-a",
        role: "reviewer",
        agent: "codex",
        status: "failed",
        createdAt: stored.createdAt.toISOString(),
      },
    ]);
  });
});

describe("archive with linked sessions", () => {
  it("refuses to archive a card with an active linked session", async () => {
    const cardId = await addCard();
    seed(daemon, "session-a", "working", { cardId });

    const response = await request("board.archive", { cardId, archived: true, author: "human" });

    expect(response.error).toEqual({
      code: "CARD_HAS_ACTIVE_SESSIONS",
      message: `Card "${cardId}" has active sessions`,
      details: { cardId },
    });
    expect((await listCards())[0].archived).toBe(false);
  });

  it("refuses to archive a card whose linked session needs input", async () => {
    const cardId = await addCard();
    seed(daemon, "session-a", "needs_input", { cardId, pid: process.pid });

    const response = await request("board.archive", { cardId, archived: true, author: "human" });

    expect(response.error?.code).toBe("CARD_HAS_ACTIVE_SESSIONS");
    expect(seam(daemon).board.get(cardId).archived).toBe(false);
  });

  it.each(["starting", "idle"] as const)("refuses to archive with a live %s session", async (status) => {
    const cardId = await addCard();
    seed(daemon, "session-a", status, { cardId, pid: process.pid });
    expect((await listCards())[0].sessions[0].status).toBe(status);

    const response = await request("board.archive", { cardId, archived: true, author: "human" });

    expect(response.error?.code).toBe("CARD_HAS_ACTIVE_SESSIONS");
    expect(seam(daemon).board.get(cardId).archived).toBe(false);
    expect(seam(daemon).board.log(cardId).map((event) => event.type)).toEqual(["created"]);
  });

  it("restores an archived card with a live linked session", async () => {
    const cardId = await addCard();
    const archived = await request("board.archive", { cardId, archived: true, author: "human" });
    expect(archived.result!.card.archived).toBe(true);
    seed(daemon, "session-a", "working", { cardId, pid: process.pid });

    const response = await request("board.archive", { cardId, archived: false, author: "human" });

    expect(response.error).toBeUndefined();
    expect(response.result!.card.archived).toBe(false);
    expect(response.result!.card.sessions[0].status).toBe("working");
    expect(seam(daemon).board.log(cardId).map((event) => event.type)).toEqual([
      "created", "archived", "unarchived",
    ]);
  });

  it("archives a card whose linked session process is gone", async () => {
    const cardId = await addCard();
    seed(daemon, "s-corpse", "working", { cardId, pid: 999999999 });
    expect((await listCards())[0].sessions[0].status).toBe("dead");

    const response = await request("board.archive", { cardId, archived: true, author: "human" });

    expect(response.error).toBeUndefined();
    expect(response.result!.card.archived).toBe(true);
    expect(seam(daemon).board.log(cardId).map((event) => event.type)).toEqual([
      "created",
      "archived",
    ]);
  });

  it.each(["completed", "failed", "stopped"] as const)("archives a card whose linked session is %s", async (status) => {
    const cardId = await addCard();
    seed(daemon, "session-a", status, { cardId });

    const response = await request("board.archive", { cardId, archived: true, author: "human" });

    expect(response.result!.card.archived).toBe(true);
  });
});
