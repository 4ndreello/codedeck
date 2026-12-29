import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/store/database.js";
import { SessionStore, normalizeProjectName } from "../src/store/sessions.js";
import { NativeLinkStore } from "../src/store/native-links.js";
import type { Session } from "../src/core/session.js";
import type { ProjectAlias } from "../src/core/usage-query.js";

// A `projectAliases` config as the daemon passes it once resolved.
const ALIASES: ProjectAlias[] = [
  { name: "codedeck", match: ["codedeck", "0a1b2c3d", "deck-presets"] },
  { name: "web-app", match: ["web-app", "9f8e7d6c"] },
  { name: "storefront-mvp", match: ["storefront"] },
  { name: "api", match: ["api-server"] },
];

let tmpDir: string;
let dbPath: string;
let db: Database;
let store: SessionStore;

function makeSession(id: string, overrides: Partial<Session> = {}): Session {
  const ts = overrides.createdAt ?? new Date("2026-09-07T12:00:00.000Z");
  return {
    id,
    runId: "run-1",
    agent: "codex",
    status: "completed",
    cwd: "/home/user/project-a",
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-query-"));
  dbPath = path.join(tmpDir, "test.db");
  db = new Database(dbPath);
  store = new SessionStore(db.getHandle());
});

afterEach(() => {
  try { db.close(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("SessionStore.queryUsage", () => {
  it("returns zeroed metrics for an empty database", () => {
    const result = store.queryUsage({ period: "all" });
    expect(result.totals.sessionCount).toBe(0);
    expect(result.totals.totalTokens).toBe(0);
    expect(result.totals.costUsd).toBe(0);
    expect(result.totals.costComplete).toBe(true);
    expect(result.byDay).toEqual([]);
    expect(result.byRepository).toEqual([]);
    expect(result.byOrigin).toEqual([]);
  });

  it("aggregates tokens, calculated costs, and reported costs accurately", () => {
    // Session with static pricing model (gpt-5.6-luna: input 0.2, output 1.2)
    store.create(
      makeSession("s1", {
        agent: "codex",
        model: "gpt-5.6-luna",
        repository: "/dev/codedeck",
        usage: { inputTokens: 1_000_000, outputTokens: 200_000, cachedTokens: 0 },
      }),
    );

    // Session with reported cost (Claude)
    store.create(
      makeSession("s2", {
        agent: "claude",
        model: "claude-sonnet-4-6",
        repository: "/dev/codedeck",
        usage: { inputTokens: 50_000, outputTokens: 10_000, cachedTokens: 0, cost: 0.45 },
      }),
    );

    const result = store.queryUsage({ period: "all" });
    expect(result.totals.sessionCount).toBe(2);
    expect(result.totals.inputTokens).toBe(1_050_000);
    expect(result.totals.outputTokens).toBe(210_000);
    // Cost: (1M * 0.2 + 200k * 1.2)/1M = $0.44, plus $0.45 reported = $0.89
    expect(result.totals.costUsd).toBeCloseTo(0.89, 2);
    expect(result.totals.costComplete).toBe(true);

    // Breakdown by Agent
    expect(result.byAgent.length).toBe(2);
    const codex = result.byAgent.find((a) => a.key === "codex");
    const claude = result.byAgent.find((a) => a.key === "claude");
    expect(codex?.costUsd).toBeCloseTo(0.44, 2);
    expect(claude?.costUsd).toBeCloseTo(0.45, 2);

    // Breakdown by Repo
    expect(result.byRepository.length).toBe(1);
    expect(result.byRepository[0].key).toBe("codedeck");
    expect(result.byRepository[0].sessionCount).toBe(2);
  });

  it("includes orchestrator costs and groups open, NULL, and other origins", () => {
    store.create(
      makeSession("open", {
        origin: "open",
        agent: "claude",
        usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 10, cost: 0.7 },
      }),
    );
    store.create(
      makeSession("codex", {
        origin: null,
        model: "gpt-5.6-luna",
        usage: { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 900_000 },
      }),
    );
    store.create(
      makeSession("other-worker", {
        origin: "run",
        agent: "omp",
        usage: { cost: 0.25 },
      }),
    );

    const result = store.queryUsage({ period: "all" });
    const orchestrator = result.byOrigin.find((bucket) => bucket.key === "orchestrator");
    const worker = result.byOrigin.find((bucket) => bucket.key === "worker");

    expect(result.totals.costUsd).toBeCloseTo(0.988, 5);
    expect(result.totals.sessionCount).toBe(3);
    expect(orchestrator).toMatchObject({ sessionCount: 1, costUsd: 0.7 });
    expect(worker).toMatchObject({ sessionCount: 2, costUsd: 0.288 });
  });

  it("uses harness-aware totals in every usage bucket", () => {
    store.create(
      makeSession("codex", {
        agent: "codex",
        model: "gpt-5.6-luna",
        repository: "/dev/codedeck",
        origin: null,
        usage: { inputTokens: 1_000, outputTokens: 100, cachedTokens: 800 },
      }),
    );
    store.create(
      makeSession("claude", {
        agent: "claude",
        model: "claude-sonnet-4-6",
        repository: "/dev/codedeck",
        origin: "open",
        usage: { inputTokens: 1_000, outputTokens: 100, cachedTokens: 800 },
      }),
    );

    const result = store.queryUsage({ period: "all" });

    expect(result.totals.totalTokens).toBe(3_000);
    expect(result.byDay[0]?.totalTokens).toBe(3_000);
    expect(result.byRepository.find((bucket) => bucket.key === "codedeck")?.totalTokens).toBe(3_000);
    expect(result.byModel.find((bucket) => bucket.key === "gpt-5.6-luna")?.totalTokens).toBe(1_100);
    expect(result.byModel.find((bucket) => bucket.key === "claude-sonnet-4-6")?.totalTokens).toBe(1_900);
    expect(result.byAgent.find((bucket) => bucket.key === "codex")?.totalTokens).toBe(1_100);
    expect(result.byAgent.find((bucket) => bucket.key === "claude")?.totalTokens).toBe(1_900);
    expect(result.byRun.find((bucket) => bucket.key === "run-1")?.totalTokens).toBe(3_000);
    expect(result.byOrigin.find((bucket) => bucket.key === "worker")?.totalTokens).toBe(1_100);
    expect(result.byOrigin.find((bucket) => bucket.key === "orchestrator")?.totalTokens).toBe(1_900);
  });

  it("merges in-range legacy usage into analytics without listing it as a session", () => {
    const endedAt = new Date(2026, 8, 7, 12).toISOString();
    const outsideRange = new Date(2026, 7, 31, 12).toISOString();
    const insertLegacy = db.getHandle().prepare(`
      INSERT INTO usage_legacy (
        native_id, ended_at, cwd, repository, model, cost,
        input_tokens, output_tokens, cached_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLegacy.run(
      "native-in-range",
      endedAt,
      "/srv/legacy-repo/project",
      "/srv/legacy-repo",
      "claude-sonnet-4-6",
      1.25,
      120,
      30,
      15,
    );
    insertLegacy.run(
      "native-out-of-range",
      outsideRange,
      "/srv/old-repo/project",
      "/srv/old-repo",
      "claude-sonnet-4-6",
      99,
      900,
      90,
      9,
    );

    const result = store.queryUsage({
      since: new Date(2026, 8, 1).toISOString(),
      until: new Date(2026, 8, 30, 23, 59, 59, 999).toISOString(),
    });
    const localDay = `${new Date(endedAt).getFullYear()}-${String(new Date(endedAt).getMonth() + 1).padStart(2, "0")}-${String(new Date(endedAt).getDate()).padStart(2, "0")}`;

    expect(result.totals).toMatchObject({
      sessionCount: 1,
      inputTokens: 120,
      outputTokens: 30,
      cachedTokens: 15,
      totalTokens: 165,
      costUsd: 1.25,
      costComplete: true,
      sessionsWithoutCost: 0,
    });
    expect(result.byDay[0]).toMatchObject({ key: localDay, sessionCount: 1, costUsd: 1.25 });
    expect(result.byHour).toMatchObject([{ key: `${localDay} ${String(new Date(endedAt).getHours()).padStart(2, "0")}`, costUsd: 1.25 }]);
    expect(result.byRepository[0]).toMatchObject({ key: "legacy-repo", costUsd: 1.25 });
    expect(result.byModel[0]).toMatchObject({ key: "claude-sonnet-4-6", costUsd: 1.25 });
    expect(result.byAgent[0]).toMatchObject({ key: "claude", costUsd: 1.25 });
    expect(result.byOrigin).toMatchObject([
      { key: "orchestrator", sessionCount: 1, costUsd: 1.25 },
    ]);
    expect(result.byRun).toEqual([]);
    expect(store.list(50, true)).toEqual([]);
  });

  it("merges current and legacy usage while keeping filters and breakdowns accurate", () => {
    store.create(
      makeSession("current-claude", {
        agent: "claude",
        runId: "run-claude",
        usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 10, cost: 0.5 },
      }),
    );
    store.create(
      makeSession("current-codex", {
        agent: "codex",
        runId: "run-codex",
        usage: { inputTokens: 200, outputTokens: 40, cachedTokens: 20, cost: 0.25 },
      }),
    );

    const insertLegacy = db.getHandle().prepare(`
      INSERT INTO usage_legacy (
        native_id, ended_at, cwd, repository, model, cost,
        input_tokens, output_tokens, cached_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const endedAt = new Date(2026, 8, 7, 12).toISOString();
    insertLegacy.run(
      "native-priced",
      endedAt,
      "/srv/legacy-repo/project",
      "/srv/legacy-repo",
      "claude-sonnet-4-6",
      1.25,
      30,
      5,
      2,
    );
    insertLegacy.run(
      "native-unpriced",
      endedAt,
      "/srv/legacy-repo/project",
      "/srv/legacy-repo",
      "claude-sonnet-4-6",
      null,
      40,
      10,
      3,
    );

    const result = store.queryUsage({ period: "all" });
    // 130 Claude + 240 Codex + 37 and 53 legacy tokens = 460.
    expect(result.totals).toMatchObject({
      sessionCount: 4,
      activeSessionCount: 0,
      completedSessionCount: 2,
      failedSessionCount: 0,
      inputTokens: 370,
      outputTokens: 75,
      cachedTokens: 35,
      totalTokens: 460,
      costUsd: 2,
      costComplete: false,
      sessionsWithoutCost: 1,
    });
    expect(result.byOrigin).toMatchObject([
      { key: "orchestrator", sessionCount: 2, inputTokens: 70, outputTokens: 15, cachedTokens: 5, totalTokens: 90, costUsd: 1.25, costComplete: false },
      { key: "worker", sessionCount: 2, inputTokens: 300, outputTokens: 60, cachedTokens: 30, totalTokens: 370, costUsd: 0.75, costComplete: true },
    ]);
    expect(result.byRun).toHaveLength(2);
    expect(result.byRun.find((bucket) => bucket.key === "run-claude")).toMatchObject({
      sessionCount: 1,
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 10,
      totalTokens: 130,
      costUsd: 0.5,
    });
    expect(result.byRun.find((bucket) => bucket.key === "run-codex")).toMatchObject({
      sessionCount: 1,
      inputTokens: 200,
      outputTokens: 40,
      cachedTokens: 20,
      totalTokens: 240,
      costUsd: 0.25,
    });
    expect(result.byAgent).toMatchObject([
      { key: "claude", sessionCount: 3, inputTokens: 170, outputTokens: 35, cachedTokens: 15, totalTokens: 220, costUsd: 1.75, costComplete: false },
      { key: "codex", sessionCount: 1, inputTokens: 200, outputTokens: 40, cachedTokens: 20, totalTokens: 240, costUsd: 0.25, costComplete: true },
    ]);

    const runFiltered = store.queryUsage({ period: "all", runId: "run-claude" });
    expect(runFiltered.totals).toMatchObject({ sessionCount: 1, inputTokens: 100, outputTokens: 20, costUsd: 0.5 });
    expect(runFiltered.byRun.map((bucket) => bucket.key)).toEqual(["run-claude"]);

    const codexFiltered = store.queryUsage({ period: "all", agent: "codex" });
    expect(codexFiltered.totals).toMatchObject({ sessionCount: 1, inputTokens: 200, outputTokens: 40, costUsd: 0.25 });

    const repositoryFiltered = store.queryUsage({ period: "all", repository: "legacy-repo" });
    expect(repositoryFiltered.totals).toMatchObject({ sessionCount: 2, inputTokens: 70, outputTokens: 15, costUsd: 1.25 });

    const claudeFiltered = store.queryUsage({ period: "all", agent: "claude" });
    expect(claudeFiltered.totals).toMatchObject({
      sessionCount: 3,
      inputTokens: 170,
      outputTokens: 35,
      costUsd: 1.75,
      costComplete: false,
      sessionsWithoutCost: 1,
    });
  });

  it("marks costComplete as false when encountering unpriced models without reported cost", () => {
    store.create(
      makeSession("s-unknown", {
        model: "unknown-experimental-model",
        usage: { inputTokens: 100_000, outputTokens: 50_000 },
      }),
    );

    const result = store.queryUsage({ period: "all" });
    expect(result.totals.costComplete).toBe(false);
    expect(result.totals.sessionsWithoutCost).toBe(1);
  });

  it.each(["missing", "no-price"] as const)(
    "marks an open row with a %s native link as missing cost",
    (state) => {
      const sessionId = `open-${state}`;
      store.create(
        makeSession(sessionId, {
          origin: "open",
          agent: "claude",
          model: "claude-sonnet-4-6",
        }),
      );
      const nativeLinks = new NativeLinkStore(db.getHandle());
      nativeLinks.link(sessionId, `native-${state}`);
      nativeLinks.markReconciled(sessionId, `native-${state}`, state);

      const result = store.queryUsage({ period: "all" });

      expect(result.totals).toMatchObject({ costComplete: false, sessionsWithoutCost: 1 });
      expect(result.byOrigin).toMatchObject([
        { key: "orchestrator", costComplete: false },
      ]);
    },
  );

  it("filters correctly by repository substring", () => {
    store.create(makeSession("s1", { repository: "/dev/frontend" }));
    store.create(makeSession("s2", { repository: "/dev/backend" }));

    const result = store.queryUsage({ period: "all", repository: "frontend" });
    expect(result.totals.sessionCount).toBe(1);
    expect(result.byRepository[0].key).toBe("frontend");
  });

  it("groups the by-repository breakdown with the aliases it is given", () => {
    store.create(makeSession("s1", { repository: "/dev/storefront" }));
    store.create(makeSession("s2", { repository: "/dev/storefront-v2" }));

    const grouped = store.queryUsage({ period: "all" }, { projectAliases: ALIASES });
    expect(grouped.byRepository.map((bucket) => [bucket.key, bucket.sessionCount])).toEqual([["storefront-mvp", 2]]);

    const plain = store.queryUsage({ period: "all" });
    expect(plain.byRepository.map((bucket) => bucket.key).sort()).toEqual(["storefront", "storefront-v2"]);
  });

  it("supports readOnly database instantiation without running migrations", () => {
    db.close();
    const readOnlyDb = new Database(dbPath, { readOnly: true });
    const roStore = new SessionStore(readOnlyDb.getHandle());
    const result = roStore.queryUsage({ period: "all" });
    expect(result.totals.sessionCount).toBe(0);
    readOnlyDb.close();
  });
});

describe("normalizeProjectName", () => {
  const worktreeRoot = "/home/u/.codedeck/worktrees";

  it("names a worktree session after its repository, not the worktree root", () => {
    const worktree = `${worktreeRoot}/a1b2c3d4/s-42`;
    expect(normalizeProjectName({ repository: "/home/u/src/payments-api", cwd: worktree, worktree }, ALIASES)).toBe("payments-api");
  });

  it("handles Windows worktree paths the same way", () => {
    const worktree = "C:\\Users\\u\\.codedeck\\worktrees\\a1b2c3d4\\s-42";
    expect(normalizeProjectName({ repository: "C:\\src\\payments-api", cwd: worktree, worktree }, ALIASES)).toBe("payments-api");
  });

  it("still maps the codedeck repository to codedeck, with or without a worktree", () => {
    expect(normalizeProjectName({ repository: "/home/u/src/codedeck", cwd: "/home/u/src/codedeck" }, ALIASES)).toBe("codedeck");
    const worktree = `${worktreeRoot}/a1b2c3d4/s-7`;
    expect(normalizeProjectName({ repository: "/home/u/src/codedeck", cwd: worktree, worktree }, ALIASES)).toBe("codedeck");
  });

  it("keeps repo-hash aliases that only appear in the worktree path", () => {
    const worktree = `${worktreeRoot}/9f8e7d6c/s-9`;
    expect(normalizeProjectName({ repository: null, cwd: worktree, worktree }, ALIASES)).toBe("web-app");
  });

  it("groups a run started inside another worktree by its repo hash", () => {
    const cwd = `${worktreeRoot}/a1b2c3d4/s-42`;
    expect(normalizeProjectName({ repository: cwd, cwd }, ALIASES)).toBe("a1b2c3d4");
  });

  it("leaves non-worktree names unchanged", () => {
    expect(normalizeProjectName({ repository: "/dev/storefront", cwd: "/dev/storefront" }, ALIASES)).toBe("storefront-mvp");
    expect(normalizeProjectName({ repository: "/dev/frontend/", cwd: "/dev/frontend" }, ALIASES)).toBe("frontend");
    expect(normalizeProjectName({ repository: null, cwd: "/dev/app.worktrees/feature" }, ALIASES)).toBe("app");
    expect(normalizeProjectName({ repository: null, cwd: "/dev/api-server-wt/x" }, ALIASES)).toBe("api");
  });

  it("falls back to the repository or cwd name with no aliases configured", () => {
    expect(normalizeProjectName({ repository: "/dev/storefront", cwd: "/dev/storefront" })).toBe("storefront");
    expect(normalizeProjectName({ repository: "/x/deck-presets", cwd: "/x/deck-presets" })).toBe("deck-presets");
    expect(normalizeProjectName({ repository: null, cwd: `${worktreeRoot}/9f8e7d6c/s-9`, worktree: `${worktreeRoot}/9f8e7d6c/s-9` })).toBe("9f8e7d6c");
    expect(normalizeProjectName({ repository: "/home/u/src/payments-api", cwd: `${worktreeRoot}/0a1b2c3d/s-1` }, [])).toBe("payments-api");
  });

  it("matches a \"/\" pattern against Windows paths", () => {
    const aliases: ProjectAlias[] = [{ name: "acme", match: ["acme/"] }];
    expect(normalizeProjectName({ repository: "C:\\src\\acme\\web", cwd: "C:\\src\\acme\\web" }, aliases)).toBe("acme");
    const worktree = "C:\\Users\\u\\.codedeck\\worktrees\\9f8e7d6c\\s-9";
    expect(normalizeProjectName({ repository: null, cwd: worktree, worktree }, [{ name: "web-app", match: ["9f8e7d6c/"] }])).toBe("web-app");
  });

  it("does not let a pattern span two fields", () => {
    const row = { repository: "/src/foo", cwd: "bar/baz" };
    expect(normalizeProjectName(row, [{ name: "joined", match: ["foo bar"] }])).toBe("foo");
    expect(normalizeProjectName(row, [{ name: "cwd-only", match: ["bar/baz"] }])).toBe("cwd-only");
  });

  it("takes the first matching alias in list order", () => {
    const row = { repository: "/dev/codedeck-storefront", cwd: "/dev/codedeck-storefront" };
    expect(normalizeProjectName(row, ALIASES)).toBe("codedeck");
    expect(normalizeProjectName(row, [ALIASES[2], ALIASES[0]])).toBe("storefront-mvp");
  });

  describe("with CODEDECK_DIR set", () => {
    const previousCodedeckDir = process.env.CODEDECK_DIR;
    afterEach(() => {
      if (previousCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
      else process.env.CODEDECK_DIR = previousCodedeckDir;
    });

    it("drops the configured worktree root, whose path may itself say codedeck", () => {
      process.env.CODEDECK_DIR = path.resolve("/srv/codedeck");
      const worktree = path.resolve("/srv/codedeck/worktrees/a1b2c3d4/s-42");
      expect(normalizeProjectName({ repository: "/src/payments-api", cwd: worktree, worktree }, ALIASES)).toBe("payments-api");
    });

    it("groups a worktree-only run under the configured root by its repo hash", () => {
      process.env.CODEDECK_DIR = path.resolve("/data/cd");
      const cwd = path.resolve("/data/cd/worktrees/a1b2c3d4/s-42");
      expect(normalizeProjectName({ repository: cwd, cwd }, ALIASES)).toBe("a1b2c3d4");
    });

    it("still recognises rows written under the default root", () => {
      process.env.CODEDECK_DIR = "/data/cd";
      const worktree = `${worktreeRoot}/a1b2c3d4/s-42`;
      expect(normalizeProjectName({ repository: "/home/u/src/payments-api", cwd: worktree, worktree }, ALIASES)).toBe("payments-api");
      expect(normalizeProjectName({ repository: worktree, cwd: worktree }, ALIASES)).toBe("a1b2c3d4");
    });
  });
});
