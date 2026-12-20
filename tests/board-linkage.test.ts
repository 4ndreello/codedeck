import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { Session } from "../src/core/session.js";
import { defaultCapabilities } from "../src/core/capabilities.js";
import { getGitInfo } from "../src/git/repository.js";
import { createWorktree } from "../src/git/worktree.js";
import { fakeSocket, makeTempDir, removeTempDir, restoreEnv, seam, seed } from "./helpers/daemon-seam.js";

vi.mock("../src/git/repository.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/git/repository.js")>();
  return { ...actual, getGitInfo: vi.fn() };
});
vi.mock("../src/git/worktree.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/git/worktree.js")>();
  return { ...actual, createWorktree: vi.fn() };
});

type DaemonResponse = {
  result?: { session: Session };
  error?: { code: string; message: string };
};

let dir: string;
let configDir: string;
let daemon: Daemon;
let startDriver: ReturnType<typeof vi.fn>;
const originalCodedeckDir = process.env.CODEDECK_DIR;
const originalConfigDir = process.env.CODEDECK_CONFIG_DIR;

beforeEach(() => {
  dir = makeTempDir("board-linkage-");
  configDir = makeTempDir("board-linkage-config-");
  process.env.CODEDECK_DIR = dir;
  process.env.CODEDECK_CONFIG_DIR = configDir;
  vi.mocked(getGitInfo).mockReset().mockResolvedValue(null);
  vi.mocked(createWorktree).mockReset();
  daemon = new Daemon();
  startDriver = vi.fn(async () => {});
  (daemon as unknown as { startDriverForSession: () => Promise<void> }).startDriverForSession = startDriver;
});

afterEach(() => {
  vi.restoreAllMocks();
  try { seam(daemon).db.close(); } catch {}
  restoreEnv("CODEDECK_DIR", originalCodedeckDir);
  restoreEnv("CODEDECK_CONFIG_DIR", originalConfigDir);
  removeTempDir(dir);
  removeTempDir(configDir);
});

async function request(
  method: string,
  params: Record<string, unknown>,
): Promise<DaemonResponse> {
  const { writes, socket } = fakeSocket();
  await seam(daemon).handleRequest({ id: "board-linkage", method, params }, socket);
  return JSON.parse(writes[0]!) as DaemonResponse;
}

async function create(params: Record<string, unknown> = {}): Promise<Session> {
  const response = await request("session.create", {
    prompt: "task",
    agent: "claude",
    cwd: dir,
    noWorktree: true,
    ...params,
  });
  if (!response.result) throw new Error(response.error?.message ?? "session.create failed");
  return response.result.session;
}

function addCardViaDaemon(title = "Login flow"): Promise<DaemonResponse> {
  return request("board.add", { project: "/repo", title, author: "human" });
}

describe("session.create card validation", () => {
  it("answers CARD_NOT_FOUND and leaves no worktree, row or process", async () => {
    vi.mocked(getGitInfo).mockResolvedValue({ root: dir, head: null, branch: null, isDirty: false });

    const response = await request("session.create", {
      prompt: "task",
      agent: "claude",
      cwd: dir,
      worktree: true,
      cardId: 99,
    });

    expect(response.error).toEqual({
      code: "CARD_NOT_FOUND",
      message: 'Card "99" not found',
      details: { cardId: 99 },
    });
    expect(createWorktree).not.toHaveBeenCalled();
    expect(seam(daemon).sessions.list(50, true)).toEqual([]);
    expect(startDriver).not.toHaveBeenCalled();
  });

  it("answers CARD_ARCHIVED and leaves no worktree, row or process", async () => {
    vi.mocked(getGitInfo).mockResolvedValue({ root: dir, head: null, branch: null, isDirty: false });
    await addCardViaDaemon();
    await request("board.archive", { cardId: 1, archived: true, author: "human" });

    const response = await request("session.create", {
      prompt: "task",
      agent: "claude",
      cwd: dir,
      worktree: true,
      cardId: 1,
    });

    expect(response.error).toEqual({
      code: "CARD_ARCHIVED",
      message: 'Card "1" is archived',
      details: { cardId: 1 },
    });
    expect(createWorktree).not.toHaveBeenCalled();
    expect(seam(daemon).sessions.list(50, true)).toEqual([]);
    expect(startDriver).not.toHaveBeenCalled();
  });
});

describe("session.create card linkage", () => {
  it("returns the card on the created session", async () => {
    await addCardViaDaemon();

    const session = await create({ cardId: 1 });

    expect(session.cardId).toBe(1);
  });

  it("links a child to its parent's card even when that card was archived", async () => {
    await addCardViaDaemon();
    const parent = await create({ cardId: 1 });
    seam(daemon).sessions.setStatus(parent.id, "completed");
    const archived = await request("board.archive", { cardId: 1, archived: true, author: "human" });
    expect(archived.error).toBeUndefined();

    const child = await create({ parentId: parent.id });

    expect(seam(daemon).sessions.get(child.id)?.cardId).toBe(1);
    const linked = seam(daemon).board.log(1).filter((event) => event.type === "session_linked");
    expect(linked.map((event) => event.data.sessionId)).toEqual([parent.id, child.id]);
  });

  it("stores the card on the session and logs session_linked by system", async () => {
    await addCardViaDaemon();

    const session = await create({ cardId: 1 });

    expect(seam(daemon).sessions.get(session.id)?.cardId).toBe(1);
    const log = seam(daemon).board.log(1);
    expect(log.map((event) => event.type)).toEqual(["created", "session_linked", "stage_changed"]);
    expect(log[1]).toMatchObject({
      type: "session_linked",
      author: "system",
      data: { sessionId: session.id },
    });
    expect(seam(daemon).board.get(1).stage).toBe("doing");
  });

  it("links a child of a linked parent to the parent's card with its own event", async () => {
    await addCardViaDaemon();
    const parent = await create({ cardId: 1 });

    const child = await create({ parentId: parent.id });

    expect(seam(daemon).sessions.get(child.id)?.cardId).toBe(1);
    const linked = seam(daemon).board.log(1).filter((event) => event.type === "session_linked");
    expect(linked.map((event) => event.data)).toEqual([
      { sessionId: parent.id },
      { sessionId: child.id },
    ]);
    expect(seam(daemon).board.log(1).filter((event) => event.type === "stage_changed")).toHaveLength(1);
  });

  it("links a child to its explicit card instead of the parent's card", async () => {
    await addCardViaDaemon();
    await addCardViaDaemon("Other work");
    const parent = await create({ cardId: 1 });

    const child = await create({ parentId: parent.id, cardId: 2 });

    expect(child.cardId).toBe(2);
    expect(seam(daemon).sessions.get(child.id)?.cardId).toBe(2);
    expect(seam(daemon).board.log(1).filter((event) => event.type === "session_linked")
      .map((event) => event.data)).toEqual([{ sessionId: parent.id }]);
    expect(seam(daemon).board.log(2).filter((event) => event.type === "session_linked")
      .map((event) => ({ author: event.author, data: event.data }))).toEqual([
      { author: "system", data: { sessionId: child.id } },
    ]);
  });

  it("gives a session with no card and no linked parent no cardId", async () => {
    const session = await create();

    expect(seam(daemon).sessions.get(session.id)?.cardId).toBeUndefined();
  });
});

describe("session.send on a linked session", () => {
  it("adds no session_linked event and moves no stage", async () => {
    await addCardViaDaemon();
    await create({ cardId: 1 });
    seed(daemon, "s-resume", "interrupted", { nativeSessionId: "n-1", cardId: 1, origin: "run" });
    const logBefore = seam(daemon).board.log(1);
    const stageBefore = seam(daemon).board.get(1).stage;
    seam(daemon).registry.register({
      id: "claude",
      capabilities: () => ({ ...defaultCapabilities(), resume: true }),
      send: async () => {},
      getHandle: () => undefined,
      events: async function* () {
        await new Promise<void>(() => {});
      },
    });

    const response = await request("session.send", { id: "s-resume", message: "continue" });

    expect(response.error).toBeUndefined();
    expect(seam(daemon).sessions.get("s-resume")?.cardId).toBe(1);
    expect(seam(daemon).board.log(1)).toEqual(logBefore);
    expect(seam(daemon).board.get(1).stage).toBe(stageBefore);
  });

  it("resumes a session linked to an archived card and leaves the card archived", async () => {
    await addCardViaDaemon();
    const linked = await create({ cardId: 1 });
    seam(daemon).sessions.setStatus(linked.id, "completed");
    const archived = await request("board.archive", { cardId: 1, archived: true, author: "human" });
    expect(archived.error).toBeUndefined();
    expect(seam(daemon).board.get(1).archived).toBe(true);
    seed(daemon, "s-resume", "interrupted", { nativeSessionId: "n-1", cardId: 1, origin: "run" });
    const logBefore = seam(daemon).board.log(1);
    const stageBefore = seam(daemon).board.get(1).stage;
    const send = vi.fn(async () => {});
    seam(daemon).registry.register({
      id: "claude",
      capabilities: () => ({ ...defaultCapabilities(), resume: true }),
      send,
      getHandle: () => undefined,
      events: async function* () {
        await new Promise<void>(() => {});
      },
    });

    const response = await request("session.send", { id: "s-resume", message: "continue" });

    expect(response.error).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    expect(seam(daemon).sessions.get("s-resume")?.status).toBe("working");
    expect(seam(daemon).sessions.get("s-resume")?.cardId).toBe(1);
    expect(seam(daemon).board.get(1).archived).toBe(true);
    expect(seam(daemon).board.get(1).stage).toBe(stageBefore);
    expect(seam(daemon).board.log(1)).toEqual(logBefore);
    expect(seam(daemon).board.log(1).filter((event) => event.type === "session_linked")
      .map((event) => event.data)).toEqual([{ sessionId: linked.id }]);
  });
});