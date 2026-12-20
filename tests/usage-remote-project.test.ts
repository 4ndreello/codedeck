import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/store/database.js";
import { SessionStore, normalizeProjectName } from "../src/store/sessions.js";
import { queryUsageByProject, resolveUsageRemoteProjects } from "../src/store/usage-projects.js";
import {
  RemoteProjectResolver,
  parseRemoteProject,
  readRemoteProject,
} from "../src/git/remote-project.js";
import { repoHash } from "../src/git/worktree.js";
import type { Session } from "../src/core/session.js";

// git reads no machine config in these tests: the daemon-side lookups inherit
// process.env, and the fixtures' own git calls get the same values.
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [key, value] of Object.entries(GIT_ENV)) {
    savedEnv[key] = process.env[key];
    process.env[key] = value;
  }
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function run(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, ...GIT_ENV } });
}

describe("parseRemoteProject", () => {
  it.each([
    ["https://github.com/Owner/Repo.git", "Owner/Repo"],
    ["https://github.com/Owner/Repo", "Owner/Repo"],
    ["https://github.com/Owner/Repo/", "Owner/Repo"],
    ["https://github.com/Owner/Repo.git/", "Owner/Repo"],
    ["http://github.com/owner/repo", "owner/repo"],
    ["git@github.com:owner/repo.git", "owner/repo"],
    ["git@github.com:owner/repo", "owner/repo"],
    ["github.com:owner/repo.git", "owner/repo"],
    ["git@github.com-work:owner/repo.git", "owner/repo"],
    ["ssh://git@github.com/owner/repo.git", "owner/repo"],
    ["ssh://git@github.com:22/owner/repo.git/", "owner/repo"],
    ["git://github.com/owner/repo.git", "owner/repo"],
    ["https://user:ghp_secret@github.com/owner/repo.git", "owner/repo"],
    ["https://x-access-token:abc@github.com/owner/repo", "owner/repo"],
    ["https://gitlab.com/group/sub/repo.git", "group/sub/repo"],
    ["git@bitbucket.org:team/repo.git", "team/repo"],
    ["  https://github.com/owner/repo.git\n", "owner/repo"],
  ])("%s -> %s", (url, expected) => {
    expect(parseRemoteProject(url)).toBe(expected);
  });

  it.each([
    "",
    "/srv/git/repo.git",
    "../repo",
    "file:///srv/git/owner/repo.git",
    "C:\\src\\repo",
    "https://github.com/repo-only",
    "not a url",
    "https://user:123/tok@github.com/acme/web.git",
    "git@github.com:tok@github.com/acme/web.git",
  ])("%j names no project", (url) => {
    expect(parseRemoteProject(url)).toBeNull();
  });

  it("never returns the credentials of a remote", () => {
    const project = parseRemoteProject("https://alice:token123@example.com/alice/tool.git");
    expect(project).toBe("alice/tool");
    expect(project).not.toMatch(/token123|alice:/);
  });
});

describe("remote project grouping on real repositories", () => {
  let tmp: string;
  let codedeckDir: string;
  let main: string;
  let userWorktree: string;
  let codedeckWorktree: string;
  const originalCodedeckDir = process.env.CODEDECK_DIR;
  let db: Database;
  let store: SessionStore;

  function session(id: string, overrides: Partial<Session>): Session {
    const ts = new Date("2026-12-01T12:00:00.000Z");
    return {
      id,
      agent: "codex",
      status: "completed",
      cwd: "/nowhere",
      createdAt: ts,
      updatedAt: ts,
      usage: { inputTokens: 100, outputTokens: 10, cachedTokens: 0 },
      ...overrides,
    };
  }

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "usage-remote-")));
    codedeckDir = path.join(tmp, "codedeck-home");
    process.env.CODEDECK_DIR = codedeckDir;

    main = path.join(tmp, "checkout");
    fs.mkdirSync(main);
    run(main, "init", "-q");
    run(main, "commit", "-q", "--allow-empty", "-m", "init");
    run(main, "remote", "add", "origin", "https://user:secret@github.com/acme/widgets.git");

    userWorktree = path.join(tmp, "checkout-wt", "feature");
    run(main, "worktree", "add", "-q", "-b", "feature", userWorktree);
    // Shaped like a CodeDeck worktree: <CODEDECK_DIR>/worktrees/<repo-hash>/<session>.
    codedeckWorktree = path.join(codedeckDir, "worktrees", repoHash(main), "sess-1");
    run(main, "worktree", "add", "-q", "-b", "codedeck/sess-1", codedeckWorktree);

    db = new Database(path.join(tmp, "test.db"));
    store = new SessionStore(db.getHandle());
  });

  afterEach(() => {
    try { db.close(); } catch {}
    if (originalCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
    else process.env.CODEDECK_DIR = originalCodedeckDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("reads the origin remote from a checkout and from its worktrees", async () => {
    await expect(readRemoteProject(main)).resolves.toBe("acme/widgets");
    await expect(readRemoteProject(userWorktree)).resolves.toBe("acme/widgets");
    await expect(readRemoteProject(codedeckWorktree)).resolves.toBe("acme/widgets");
  });

  it("falls back to the first remote when there is no origin", async () => {
    run(main, "remote", "rename", "origin", "upstream");
    run(main, "remote", "add", "zzz", "git@github.com:someone/fork.git");
    await expect(readRemoteProject(main)).resolves.toBe("acme/widgets");
  });

  it("is null for a repository without remotes and for a plain directory", async () => {
    const bare = path.join(tmp, "no-remote");
    fs.mkdirSync(bare);
    run(bare, "init", "-q");
    const plain = path.join(tmp, "plain");
    fs.mkdirSync(plain);
    await expect(readRemoteProject(bare)).resolves.toBeNull();
    await expect(readRemoteProject(plain)).resolves.toBeNull();
  });

  it("groups the main checkout and every kind of worktree under owner/repo", async () => {
    store.create(session("main", { repository: main, cwd: main }));
    store.create(session("user-wt", { repository: userWorktree, cwd: userWorktree }));
    store.create(session("codedeck-wt", { repository: main, cwd: codedeckWorktree, worktree: codedeckWorktree }));
    store.create(session("inside-wt", { cwd: codedeckWorktree }));
    store.create(session("elsewhere", { cwd: path.join(tmp, "scratch") }));

    const result = await queryUsageByProject(store, { period: "all" }, { resolver: new RemoteProjectResolver() });

    expect(result.byRepository.map((bucket) => [bucket.key, bucket.sessionCount])).toEqual([
      ["acme/widgets", 4],
      ["scratch", 1],
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("keeps a removed CodeDeck worktree with its repository through the repo hash", async () => {
    const gone = path.join(codedeckDir, "worktrees", repoHash(main), "sess-gone");
    store.create(session("main", { repository: main, cwd: main }));
    store.create(session("gone", { repository: gone, cwd: gone }));

    const result = await queryUsageByProject(store, { period: "all" }, { resolver: new RemoteProjectResolver() });
    expect(result.byRepository.map((bucket) => [bucket.key, bucket.sessionCount])).toEqual([["acme/widgets", 2]]);
  });

  it("lets configured aliases win over the remote, and match it", async () => {
    store.create(session("main", { repository: main, cwd: main }));
    store.create(session("other", { cwd: path.join(tmp, "elsewhere") }));

    const byPath = await queryUsageByProject(store, { period: "all" }, {
      projectAliases: [{ name: "widgets-local", match: ["checkout"] }],
      resolver: new RemoteProjectResolver(),
    });
    expect(byPath.byRepository.map((bucket) => bucket.key).sort()).toEqual(["elsewhere", "widgets-local"]);

    const byRemote = await queryUsageByProject(store, { period: "all" }, {
      projectAliases: [{ name: "acme", match: ["acme/"] }],
      resolver: new RemoteProjectResolver(),
    });
    expect(byRemote.byRepository.map((bucket) => bucket.key).sort()).toEqual(["acme", "elsewhere"]);
  });

  it("filters by the owner/repo name a bucket shows", async () => {
    store.create(session("main", { repository: main, cwd: main }));
    store.create(session("other", { cwd: path.join(tmp, "elsewhere") }));

    const result = await queryUsageByProject(store, { period: "all", repository: "acme/widgets" }, {
      resolver: new RemoteProjectResolver(),
    });
    expect(result.totals.sessionCount).toBe(1);
    expect(result.byRepository.map((bucket) => bucket.key)).toEqual(["acme/widgets"]);
  });

  it("matches a filter that names a project exactly, and others as a substring", () => {
    store.create(session("web", { repository: "/src/web", cwd: "/src/web" }));
    store.create(session("admin", { repository: "/src/web-admin", cwd: "/src/web-admin" }));
    store.create(session("site", { cwd: "/src/website" }));
    const remoteProjects = new Map([["/src/web", "acme/web"], ["/src/web-admin", "acme/web-admin"]]);
    const keys = (repository: string) =>
      store.queryUsage({ period: "all", repository }, { remoteProjects }).byRepository.map((bucket) => bucket.key).sort();

    expect(keys("acme/web")).toEqual(["acme/web"]);
    expect(keys("ACME/Web-Admin")).toEqual(["acme/web-admin"]);
    expect(keys("website")).toEqual(["website"]);
    // Not a project name: an old basename bookmark still finds every path holding it.
    expect(keys("web")).toEqual(["acme/web", "acme/web-admin", "website"]);
    expect(keys("acme/")).toEqual(["acme/web", "acme/web-admin"]);
  });
});

describe("RemoteProjectResolver", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remote-resolver-"));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("looks each distinct path up once and caches null answers too", async () => {
    const a = path.join(tmp, "a");
    const b = path.join(tmp, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const lookup = vi.fn(async (dir: string) => (dir === a ? "acme/a" : null));
    const resolver = new RemoteProjectResolver({ lookup });

    const first = await resolver.resolveAll([a, b, a, b]);
    const second = await resolver.resolveAll([b, a]);

    expect(Object.fromEntries(first)).toEqual({ [a]: "acme/a", [b]: null });
    expect(Object.fromEntries(second)).toEqual({ [a]: "acme/a", [b]: null });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("shares one lookup between concurrent callers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const lookup = vi.fn(async () => { await gate; return "acme/a"; });
    const resolver = new RemoteProjectResolver({ lookup });

    const calls = [resolver.resolveAll([tmp]), resolver.resolveAll([tmp])];
    release();
    const [one, two] = await Promise.all(calls);

    expect(one.get(tmp)).toBe("acme/a");
    expect(two.get(tmp)).toBe("acme/a");
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("looks each path up once and caps lookups across overlapping calls", async () => {
    const dirs = Array.from({ length: 12 }, (_, index) => {
      const dir = path.join(tmp, `d${index}`);
      fs.mkdirSync(dir);
      return dir;
    });
    let active = 0;
    let maxActive = 0;
    const lookup = vi.fn(async (dir: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return `acme/${path.basename(dir)}`;
    });
    const resolver = new RemoteProjectResolver({ lookup, concurrency: 3 });

    const [forward, backward, again] = await Promise.all([
      resolver.resolveAll(dirs),
      resolver.resolveAll([...dirs].reverse()),
      resolver.resolveAll(dirs.slice(4, 9)),
    ]);

    expect(lookup).toHaveBeenCalledTimes(dirs.length);
    expect(new Set(lookup.mock.calls.map(([dir]) => dir)).size).toBe(dirs.length);
    expect(maxActive).toBe(3);
    for (const dir of dirs) {
      expect(forward.get(dir)).toBe(`acme/${path.basename(dir)}`);
      expect(backward.get(dir)).toBe(`acme/${path.basename(dir)}`);
    }
    expect(again.size).toBe(5);
  });

  it("answers from the cache without queueing behind running lookups", async () => {
    const a = path.join(tmp, "a");
    const b = path.join(tmp, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const lookup = vi.fn(async (dir: string) => {
      if (dir === b) await gate;
      return dir === a ? "acme/a" : "acme/b";
    });
    const resolver = new RemoteProjectResolver({ lookup, concurrency: 1 });

    await resolver.resolveAll([a]);
    const slow = resolver.resolveAll([b]);
    await expect(resolver.resolveAll([a])).resolves.toEqual(new Map([[a, "acme/a"]]));
    release();
    await slow;
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("looks a path up again once its answer is older than the TTL", async () => {
    let now = 1_000;
    const lookup = vi.fn(async () => "acme/a");
    const resolver = new RemoteProjectResolver({ lookup, ttlMs: 100, now: () => now });

    await resolver.resolveAll([tmp]);
    now += 50;
    await resolver.resolveAll([tmp]);
    now += 100;
    await resolver.resolveAll([tmp]);

    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("resolves a missing path to null without a lookup", async () => {
    const lookup = vi.fn(async () => "acme/a");
    const resolver = new RemoteProjectResolver({ lookup });

    const result = await resolver.resolveAll([path.join(tmp, "deleted")]);

    expect(result.get(path.join(tmp, "deleted"))).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("treats a failing lookup as no remote", async () => {
    const resolver = new RemoteProjectResolver({ lookup: async () => { throw new Error("git timed out"); } });
    await expect(resolver.resolveAll([tmp])).resolves.toEqual(new Map([[tmp, null]]));
  });
});

describe("resolveUsageRemoteProjects", () => {
  it("looks a row's cwd up only when its repository has no remote, each path once", async () => {
    const lookup = vi.fn(async (dir: string) => (dir === "/r/with-remote" ? "acme/a" : dir === "/c/cwd" ? "acme/b" : null));
    const existsSync = vi.spyOn(fs, "existsSync").mockReturnValue(true);
    try {
      const resolver = new RemoteProjectResolver({ lookup });
      const remotes = await resolveUsageRemoteProjects([
        { repository: "/r/with-remote", cwd: "/r/with-remote/sub", worktree: null },
        { repository: "/r/with-remote", cwd: "/r/with-remote", worktree: null },
        { repository: "/r/no-remote", cwd: "/c/cwd", worktree: null },
        { repository: null, cwd: "/c/cwd", worktree: null },
      ], resolver);

      expect(lookup.mock.calls.map(([dir]) => dir).sort()).toEqual(["/c/cwd", "/r/no-remote", "/r/with-remote"]);
      expect(normalizeProjectName({ repository: "/r/no-remote", cwd: "/c/cwd" }, [], remotes)).toBe("acme/b");
      expect(normalizeProjectName({ repository: "/r/with-remote", cwd: "/r/with-remote/sub" }, [], remotes)).toBe("acme/a");
    } finally {
      existsSync.mockRestore();
    }
  });

  it("keeps the path-based name for a row without any remote", () => {
    expect(normalizeProjectName({ repository: "/src/tool", cwd: "/src/tool" }, [], new Map([["/src/tool", null]]))).toBe("tool");
  });
});
