import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/store/database.js";
import { CooldownStore } from "../src/store/cooldowns.js";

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
});
