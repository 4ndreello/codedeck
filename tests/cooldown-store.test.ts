import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/store/database.js";
import { CooldownStore, cooldownCovers, cooldownLabel, cooldownProvider } from "../src/store/cooldowns.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cooldown-store-"));
  tempDirs.push(dir);
  return path.join(dir, "test.db");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CooldownStore", () => {
  it("keeps the latest until when set is called multiple times for the same harness", () => {
    const db = new Database(createTempDbPath());
    try {
      const store = new CooldownStore(db.getHandle());
      const now = new Date("2026-12-19T22:00:00.000Z");
      const earlier = new Date("2026-12-19T23:00:00.000Z");
      const later = new Date("2026-12-20T01:00:00.000Z");

      store.set("codex", earlier, "first");
      store.set("codex", later, "latest");
      store.set("codex", earlier, "stale-update");

      const active = store.listActive(now);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        harness: "codex",
        until: later.toISOString(),
        reason: "latest",
      });
      expect(typeof active[0].updatedAt).toBe("string");
    } finally {
      db.close();
    }
  });

  it("hides expired cooldowns (until <= now) and orders active entries by harness", () => {
    const db = new Database(createTempDbPath());
    try {
      const store = new CooldownStore(db.getHandle());
      const now = new Date("2026-12-19T22:00:00.000Z");

      store.set("claude", new Date("2026-12-19T21:59:59.000Z"), "past");
      store.set("codex", new Date("2026-12-19T22:00:00.000Z"), "exact-boundary");
      store.set("opencode", new Date("2026-12-19T23:00:00.000Z"));
      store.set("antigravity", new Date("2026-12-19T22:30:00.000Z"), "USAGE_LIMIT");

      const active = store.listActive(now);
      expect(active.map((c) => ({ harness: c.harness, until: c.until, reason: c.reason }))).toEqual([
        {
          harness: "antigravity",
          until: "2026-12-19T22:30:00.000Z",
          reason: "USAGE_LIMIT",
        },
        {
          harness: "opencode",
          until: "2026-12-19T23:00:00.000Z",
          reason: undefined,
        },
      ]);
      expect(Object.hasOwn(active[1], "reason")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("persists active cooldowns across database close and reopen", () => {
    const dbPath = createTempDbPath();
    const until = new Date("2026-12-20T00:00:00.000Z");
    const checkAt = new Date("2026-12-19T22:00:00.000Z");

    const db1 = new Database(dbPath);
    new CooldownStore(db1.getHandle()).set("codex", until, "USAGE_LIMIT");
    db1.close();

    const db2 = new Database(dbPath);
    try {
      const active = new CooldownStore(db2.getHandle()).listActive(checkAt);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        harness: "codex",
        until: until.toISOString(),
        reason: "USAGE_LIMIT",
      });
    } finally {
      db2.close();
    }
  });

  it("removes a harness cooldown immediately on clear", () => {
    const db = new Database(createTempDbPath());
    try {
      const store = new CooldownStore(db.getHandle());
      const now = new Date("2026-12-19T22:00:00.000Z");
      const until = new Date("2026-12-19T23:00:00.000Z");

      store.set("codex", until, "USAGE_LIMIT");
      store.set("opencode", until, "USAGE_LIMIT");
      store.clear("codex");

      expect(store.listActive(now).map((c) => c.harness)).toEqual(["opencode"]);
    } finally {
      db.close();
    }
  });

  it("keeps one cooldown per provider and clears only the scope it is given", () => {
    const db = new Database(createTempDbPath());
    try {
      const store = new CooldownStore(db.getHandle());
      const now = new Date("2026-12-19T22:00:00.000Z");
      const until = new Date("2026-12-19T23:00:00.000Z");
      const scopes = () => store.listActive(now).map((c) => [c.harness, c.provider]);

      store.set("opencode", until, "USAGE_LIMIT", "opencode-go");
      store.set("opencode", until, "USAGE_LIMIT", "openrouter");
      store.set("opencode", until, "USAGE_LIMIT");
      expect(scopes()).toEqual([["opencode", undefined], ["opencode", "opencode-go"], ["opencode", "openrouter"]]);
      expect(Object.hasOwn(store.listActive(now)[0], "provider")).toBe(false);

      // A completed run disproves its provider and the whole-harness entry.
      store.clear("opencode", "openrouter");
      expect(scopes()).toEqual([["opencode", "opencode-go"]]);
    } finally {
      db.close();
    }
  });

  it("moves the cooldowns of an older database to the whole harness, once", () => {
    const dbPath = createTempDbPath();
    const now = new Date("2026-12-19T22:00:00.000Z");
    const until = "2026-12-19T23:00:00.000Z";
    const old = new Database(dbPath);
    // What a daemon from before the provider scope leaves behind.
    old.getHandle().prepare("INSERT INTO harness_cooldowns VALUES (?, ?, ?, ?)")
      .run("opencode", until, "USAGE_LIMIT", now.toISOString());
    old.close();

    const upgraded = new Database(dbPath);
    const store = new CooldownStore(upgraded.getHandle());
    expect(store.listActive(now)).toEqual([
      { harness: "opencode", until, reason: "USAGE_LIMIT", updatedAt: now.toISOString() },
    ]);
    store.clear("opencode", "opencode-go");
    upgraded.close();

    const reopened = new Database(dbPath);
    try {
      expect(new CooldownStore(reopened.getHandle()).listActive(now)).toEqual([]);
    } finally {
      reopened.close();
    }
  });

  it("keeps the later cooldown when an old daemon wrote after the upgrade", () => {
    const dbPath = createTempDbPath();
    const now = new Date("2026-12-19T22:00:00.000Z");
    const db = new Database(dbPath);
    new CooldownStore(db.getHandle()).set("codex", new Date("2026-12-19T23:00:00.000Z"));
    new CooldownStore(db.getHandle()).set("grok", new Date("2026-12-20T05:00:00.000Z"));
    const insert = db.getHandle().prepare("INSERT INTO harness_cooldowns VALUES (?, ?, NULL, ?)");
    insert.run("codex", "2026-12-20T03:00:00.000Z", now.toISOString());
    insert.run("grok", "2026-12-19T23:30:00.000Z", now.toISOString());
    db.close();

    const reopened = new Database(dbPath);
    try {
      expect(new CooldownStore(reopened.getHandle()).listActive(now).map((c) => [c.harness, c.until])).toEqual([
        ["codex", "2026-12-20T03:00:00.000Z"],
        ["grok", "2026-12-20T05:00:00.000Z"],
      ]);
    } finally {
      reopened.close();
    }
  });
});

describe("cooldown scope", () => {
  it.each([
    ["opencode", "opencode-go/glm-5", "opencode-go"],
    ["opencode", "openrouter/deepseek/v4", "openrouter"],
    ["opencode", "no-provider", undefined],
    ["opencode", "/odd", undefined],
    ["opencode", undefined, undefined],
    ["codex", "openai/gpt", undefined],
    ["antigravity", "google/gemini", undefined],
  ] as const)("%s on %s spends the account of %s", (harness, model, provider) => {
    expect(cooldownProvider(harness, model)).toBe(provider);
  });

  it("covers the same provider, or everything when it is for the whole harness", () => {
    const go = { harness: "opencode", provider: "opencode-go" } as const;
    expect(cooldownCovers(go, "opencode", "opencode-go/glm-5")).toBe(true);
    expect(cooldownCovers(go, "opencode", "openrouter/x")).toBe(false);
    expect(cooldownCovers(go, "opencode", undefined)).toBe(false);
    expect(cooldownCovers({ harness: "opencode" }, "opencode", "openrouter/x")).toBe(true);
    expect(cooldownCovers({ harness: "codex" }, "opencode", "openrouter/x")).toBe(false);
  });

  it("labels the provider only when there is one", () => {
    expect(cooldownLabel({ harness: "opencode", provider: "opencode-go" })).toBe("opencode (opencode-go)");
    expect(cooldownLabel({ harness: "codex" })).toBe("codex");
  });
});
