import { describe, expect, it } from "vitest";
import type { NowSnapshot } from "../src/web/now-routes.js";
import { createShellRoutes } from "../src/web/shell-routes.js";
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
    expect(result.json).toEqual({ needsYou: 3, runningRuns: 2, harnesses: { detected: 4, total: 6 } });
  });

  it("answers the counts at once while the first detection is still running", async () => {
    let finish: (count: number) => void = () => {};
    const routes = createShellRoutes({ loadNow: async () => snapshot(3, 0, 2), detectHarnesses: () => new Promise((resolve) => { finish = resolve; }) });
    expect((await callRoute(routes, "/api/shell")).json).toEqual({ needsYou: 3, runningRuns: 2, harnesses: null });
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
    time += 60_000;
    await callRoute(routes, "/api/shell");
    expect((await callRoute(routes, "/api/shell")).json.harnesses).toEqual({ detected: 3, total: 6 });
  });

  it("counts the items beyond the cap in needsYou", async () => {
    const routes = createShellRoutes({ loadNow: async () => snapshot(50, 7, 0), detectHarnesses: async () => 1 });
    expect((await callRoute(routes, "/api/shell")).json.needsYou).toBe(57);
  });

  it("detects once within 60 s and again after it", async () => {
    let time = 1_000_000;
    let detections = 0;
    const routes = createShellRoutes({
      loadNow: async () => snapshot(0, 0, 0),
      detectHarnesses: async () => ++detections,
      now: () => time,
    });
    await callRoute(routes, "/api/shell");
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    time += 59_999;
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    expect(detections).toBe(1);
    time += 1;
    // The stale count answers this call; the fresh one is there for the next.
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(1);
    expect((await callRoute(routes, "/api/shell")).json.harnesses.detected).toBe(2);
    expect(detections).toBe(2);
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
});
