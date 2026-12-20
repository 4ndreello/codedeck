import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HarnessQuota } from "../src/core/quota.js";
import { Database } from "../src/store/database.js";
import { CooldownStore } from "../src/store/cooldowns.js";
import type { NowSnapshot } from "../src/web/now-routes.js";
import { DETECTION_TTL_MS, SHELL_NOW_MAX_AGE_MS, createShellRoutes } from "../src/web/shell-routes.js";
import { callRoute } from "./helpers/route-call.js";

function snapshot(needs: number, more: number, running: number): NowSnapshot {
  return {
    generatedAt: "2026-12-19T12:00:00.000Z",
    needsYou: Array.from({ length: needs }, () => ({}) as NowSnapshot["needsYou"][number]),
    more,
    running: Array.from({ length: running }, () => ({}) as NowSnapshot["running"][number]),
  };
}

describe("GET /api/shell", () => {
  it("answers the sidebar counts and the detected harnesses out of six", async () => {
    const routes = createShellRoutes({ loadNow: async () => snapshot(3, 0, 2), detectHarnesses: async () => 4 });
    await callRoute(routes, "/api/shell");
    const result = await callRoute(routes, "/api/shell");
    expect(result.status).toBe(200);
    expect(result.json).toEqual({ needsYou: 3, runningRuns: 2, harnesses: { detected: 4, total: 6 }, quota: [] });
  });

  it("answers the counts at once while the first detection is still running", async () => {
    let finish: (count: number) => void = () => {};
    const routes = createShellRoutes({ loadNow: async () => snapshot(3, 0, 2), detectHarnesses: () => new Promise((resolve) => { finish = resolve; }) });
    expect((await callRoute(routes, "/api/shell")).json).toEqual({ needsYou: 3, runningRuns: 2, harnesses: null, quota: [] });
    finish(5);
    await new Promise((resolve) => setImmediate(resolve));
    expect((await callRoute(routes, "/api/shell")).json.harnesses).toEqual({ detected: 5, total: 6 });
  });

  it("keeps answering the last count when a later detection fails", async () => {
    let time = 0;
    let fail = false;
    const routes = createShellRoutes({ loadNow: async () => snapshot(0, 0, 0), now: () => time, detectHarnesses: async () => { if (fail) throw new Error("no daemon"); return 3; } });
    await callRoute(routes, "/api/shell");
    fail = true;
    time += DETECTION_TTL_MS;
    await callRoute(routes, "/api/shell");
    expect((await callRoute(routes, "/api/shell")).json.harnesses).toEqual({ detected: 3, total: 6 });
  });

  it("counts the items beyond the cap in needsYou", async () => {
    const routes = createShellRoutes({ loadNow: async () => snapshot(50, 7, 0), detectHarnesses: async () => 1 });
    expect((await callRoute(routes, "/api/shell")).json.needsYou).toBe(57);
  });

  it("detects once within ten minutes and again after them", async () => {
    expect(DETECTION_TTL_MS).toBe(600_000);
    let time = 1_000_000;
    let detections = 0;
    const routes = createShellRoutes({
      loadNow: async () => snapshot(0, 0, 0),
      detectHarnesses: async () => ++detections,
      now: () => time,
    });
    await callRoute(routes, "/api/shell");
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    time += DETECTION_TTL_MS - 1;
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    expect(detections).toBe(1);
    time += 1;
    // The stale count answers this call; the fresh one is there for the next.
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(2);
    expect(detections).toBe(2);
  });

  it("lets the Now loader answer with a snapshot up to five seconds old", async () => {
    const ages: (number | undefined)[] = [];
    const routes = createShellRoutes({ loadNow: async (maxAgeMs) => { ages.push(maxAgeMs); return snapshot(1, 0, 1); }, detectHarnesses: async () => 1 });
    await callRoute(routes, "/api/shell");
    expect(ages).toEqual([SHELL_NOW_MAX_AGE_MS]);
    expect(SHELL_NOW_MAX_AGE_MS).toBe(5_000);
  });

  it("answers 500 with the error when the snapshot fails", async () => {
    const routes = createShellRoutes({ loadNow: async () => { throw new Error("daemon down"); }, detectHarnesses: async () => 4 });
    const result = await callRoute(routes, "/api/shell");
    expect(result.status).toBe(500);
    expect(result.json).toEqual({ error: "daemon down" });
  });

  it("answers 405 to other methods", async () => {
    const routes = createShellRoutes({ loadNow: async () => snapshot(0, 0, 0), detectHarnesses: async () => 0 });
    expect((await callRoute(routes, "/api/shell", { method: "POST" })).status).toBe(405);
  });

  it("exposes quota snapshots and cooldowns only for detected harnesses", async () => {
    const quota: HarnessQuota[] = [
      {
        harness: "codex",
        windows: {
          fiveHour: { usedPercent: 67, resetsAt: 1797753984 },
          weekly: { usedPercent: 26, resetsAt: 1798321909 },
        },
        capturedAt: "2026-12-20T04:40:18.091Z",
      },
      {
        harness: "claude",
        windows: {},
        cooldown: { until: "2026-12-20T06:00:00.000Z", reason: "USAGE_LIMIT" },
      },
      { harness: "opencode", windows: {} },
      { harness: "grok", windows: { fiveHour: { usedPercent: 10, resetsAt: 1797753984 } } },
    ];
    const routes = createShellRoutes({
      loadNow: async () => snapshot(0, 0, 0),
      detectHarnesses: async () => ({ detected: 3, harnesses: ["codex", "claude", "opencode"] }),
      loadQuota: () => quota,
    });
    await callRoute(routes, "/api/shell");
    const result = await callRoute(routes, "/api/shell");
    expect(result.status).toBe(200);
    expect(result.json.quota).toEqual([quota[0], quota[1]]);
  });

  it("reads active cooldowns from CooldownStore for the default quota loader", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-shell-quota-"));
    const originalDir = process.env.CODEDECK_DIR;
    const originalCodexHome = process.env.CODEX_HOME;
    process.env.CODEDECK_DIR = root;
    process.env.CODEX_HOME = path.join(root, "missing-codex");
    try {
      const db = new Database();
      try {
        new CooldownStore(db.getHandle()).set("codex", new Date(Date.now() + 3_600_000), "USAGE_LIMIT");
      } finally {
        db.close();
      }
      const routes = createShellRoutes({
        loadNow: async () => snapshot(0, 0, 0),
        detectHarnesses: async () => ({ detected: 1, harnesses: ["codex"] }),
      });
      await callRoute(routes, "/api/shell");
      const result = await callRoute(routes, "/api/shell");
      expect(result.status).toBe(200);
      expect(result.json.quota).toHaveLength(1);
      expect(result.json.quota[0]).toMatchObject({
        harness: "codex",
        windows: {},
        cooldown: { reason: "USAGE_LIMIT" },
      });
    } finally {
      if (originalDir === undefined) delete process.env.CODEDECK_DIR;
      else process.env.CODEDECK_DIR = originalDir;
      if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = originalCodexHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps answering when the quota loader fails", async () => {
    const routes = createShellRoutes({
      loadNow: async () => snapshot(0, 0, 0),
      detectHarnesses: async () => ({ detected: 1, harnesses: ["codex"] }),
      loadQuota: async () => { throw new Error("quota exploded"); },
    });
    await callRoute(routes, "/api/shell");
    const result = await callRoute(routes, "/api/shell");
    expect(result.status).toBe(200);
    expect(result.json.quota).toEqual([]);
  });
});
