import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractCleanJson } from "../src/drivers/helpers.js";
import { findClosestModel, levenshtein } from "../src/core/models.js";

describe("extractCleanJson", () => {
  it("parses clean JSON objects", () => {
    const raw = '{"models": [{"slug": "gpt-5"}]}';
    const parsed = extractCleanJson<{ models: any[] }>(raw);
    expect(parsed.models[0].slug).toBe("gpt-5");
  });

  it("parses clean JSON arrays", () => {
    const raw = '[{"slug": "gpt-5"}]';
    const parsed = extractCleanJson<any[]>(raw);
    expect(parsed[0].slug).toBe("gpt-5");
  });

  it("ignores mise/asdf leading banner lines", () => {
    const raw = `mise ~/.config/mise/config.toml tools: codex@0.152.1
mise [WARN] upgrading plugin
{"models": [{"slug": "gpt-5.6-luna"}]}`;
    const parsed = extractCleanJson<{ models: any[] }>(raw);
    expect(parsed.models[0].slug).toBe("gpt-5.6-luna");
  });

  it("ignores trailing non-json junk", () => {
    const raw = `{"models": []}\nDone in 0.4s.`;
    const parsed = extractCleanJson<{ models: any[] }>(raw);
    expect(parsed.models).toEqual([]);
  });

  it("ignores trailing banners containing brackets and braces", () => {
    const raw = `[mise] loading
{"models": [{"slug": "gpt-5", "details": {"ctx": 128000}}]}
[mise] finished {status: ok} [120ms]`;
    const parsed = extractCleanJson<{ models: any[] }>(raw);
    expect(parsed.models[0].slug).toBe("gpt-5");
    expect(parsed.models[0].details.ctx).toBe(128000);
  });

  it("throws on input without valid JSON envelope", () => {
    expect(() => extractCleanJson("command not found")).toThrow("Failed to locate valid JSON envelope");
  });
});

describe("fuzzy model matching", () => {
  it("computes levenshtein distance correctly", () => {
    expect(levenshtein("sonnet", "sonnet")).toBe(0);
    expect(levenshtein("sonet", "sonnet")).toBe(1);
    expect(levenshtein("opus", "opus-5")).toBe(2);
  });

  it("finds closest model from candidates", () => {
    const candidates = ["sonnet", "opus", "haiku", "fable", "claude-sonnet-5"];
    expect(findClosestModel("sonet", candidates)).toBe("sonnet");
    expect(findClosestModel("opux", candidates)).toBe("opus");
    expect(findClosestModel("haik", candidates)).toBe("haiku");
    expect(findClosestModel("claude-sonnet", candidates)).toBe("claude-sonnet-5");
  });

  // A query can contain an alias and still be a typo of a full id. Returning on
  // the substring hit suggested "opus" for "claude-opus-4-9" and never looked at
  // the id one character away.
  it("prefers a near miss over a loose substring hit", () => {
    const candidates = ["opus", "claude-opus-4-8", "claude-sonnet-5"];
    expect(findClosestModel("claude-opus-4-9", candidates)).toBe("claude-opus-4-8");
  });

  // The distance threshold rejects this one as too long a jump, so the
  // substring pass is the only thing that finds it.
  it("still reaches a match the distance threshold rejects", () => {
    expect(findClosestModel("sonnet", ["gpt-5.6-luna", "claude-sonnet-5"])).toBe("claude-sonnet-5");
  });

  it("matches case-insensitively", () => {
    const candidates = ["gpt-5.6-luna", "claude-sonnet-5"];
    expect(findClosestModel("GPT-5.6-LUNA", candidates)).toBe("gpt-5.6-luna");
    expect(findClosestModel("Sonnet", candidates)).toBe("claude-sonnet-5");
  });

  it("returns undefined when query is empty", () => {
    expect(findClosestModel("", ["sonnet"])).toBeUndefined();
  });
});

describe("discoverHarnessModels error isolation", () => {
  it("isolates crash in driver.detect()", async () => {
    const { discoverHarnessModels } = await import("../src/core/models.js");
    const brokenDriver: any = {
      id: "claude",
      detect: () => Promise.reject(new Error("detect blew up")),
    };

    const res = await discoverHarnessModels(brokenDriver);
    expect(res.available).toBe(false);
    expect(res.error).toContain("detect blew up");
    expect(res.providers).toEqual([]);
  });

  it("hands its detection to listModels so the harness is probed once", async () => {
    const { discoverHarnessModels } = await import("../src/core/models.js");
    const install = { installed: true, path: "/usr/bin/codex" };
    let detections = 0;
    let received: unknown;
    const driver: any = {
      id: "codex",
      detect: () => {
        detections += 1;
        return Promise.resolve(install);
      },
      listModels: (options: any) => {
        received = options?.install;
        return Promise.resolve([]);
      },
    };

    await discoverHarnessModels(driver, { refresh: true });
    expect(detections).toBe(1);
    expect(received).toBe(install);
  });

  it("isolates crash in driver.listModels()", async () => {
    const { discoverHarnessModels } = await import("../src/core/models.js");
    const failingDriver: any = {
      id: "codex",
      detect: () => Promise.resolve({ installed: true, path: "/usr/bin/codex" }),
      listModels: () => Promise.reject(new Error("network failure in models list")),
    };

    const res = await discoverHarnessModels(failingDriver);
    expect(res.available).toBe(true);
    expect(res.error).toContain("network failure in models list");
    expect(res.providers).toEqual([]);
  });

  it("succeeds for other drivers when one driver throws during discoverAllModels", async () => {
    const { discoverAllModels } = await import("../src/core/models.js");
    const goodDriver: any = {
      id: "claude",
      detect: () => Promise.resolve({ installed: true, path: "/usr/bin/claude" }),
      listModels: () =>
        Promise.resolve([
          {
            provider: "anthropic",
            models: [{ id: "claude-sonnet-5", name: "Sonnet 5", provider: "anthropic" }],
          },
        ]),
    };
    const badDriver: any = {
      id: "omp",
      detect: () => Promise.reject(new Error("omp binary corrupted")),
    };

    const mockRegistry: any = {
      list: () => [goodDriver, badDriver],
      get: (id: string) => (id === "claude" ? goodDriver : badDriver),
    };

    const results = await discoverAllModels(mockRegistry);
    expect(results.length).toBe(2);

    const claudeResult = results.find((r) => r.agent === "claude");
    expect(claudeResult?.available).toBe(true);
    expect(claudeResult?.providers[0].models[0].id).toBe("claude-sonnet-5");

    const ompResult = results.find((r) => r.agent === "omp");
    expect(ompResult?.available).toBe(false);
    expect(ompResult?.error).toContain("omp binary corrupted");
  });
});


describe("getBatchModels partial discovery", () => {
  const originalDir = process.env.CODEDECK_DIR;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "codedeck-models-"));
    process.env.CODEDECK_DIR = dir;
  });

  afterEach(() => {
    if (originalDir === undefined) delete process.env.CODEDECK_DIR;
    else process.env.CODEDECK_DIR = originalDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const NOW = Date.parse("2026-01-02T00:00:00.000Z");
  const harness = (agent: string, model: string, cachedAt: string): any => ({
    agent,
    available: true,
    providers: [{ provider: "p", models: [{ id: model, name: model, provider: "p" }] }],
    cachedAt,
  });
  const ids = (models: any[]) => models.map((m) => `${m.agent}:${m.providers[0].models[0].id}`);

  it("keeps the harnesses that answered when another one fails", async () => {
    const { getBatchModels, loadDiskModelsCache, saveDiskModelsCache } = await import("../src/core/models.js");
    const old = "2026-01-01T00:00:00.000Z";
    saveDiskModelsCache([harness("codex", "old-codex", old), harness("omp", "old-omp", old)]);

    const result = await getBatchModels({} as any, {
      agents: ["codex", "omp"],
      refresh: true,
      allowNetwork: true,
      now: () => NOW,
      discover: async (_registry, request) => {
        const agent = request.agents[0]!;
        if (agent === "omp") return [{ agent, available: true, error: "omp exploded", providers: [] }];
        return [harness(agent, "new-codex", new Date(NOW).toISOString())];
      },
    });

    expect(result.status).toBe("fresh");
    expect(result.source).toBe("network");
    expect(result.stale).toEqual(["omp"]);
    expect(result.discoveryError).toBe("omp: omp exploded");
    expect(ids(result.models)).toEqual(["codex:new-codex", "omp:old-omp"]);
    expect(ids(loadDiskModelsCache()!).sort()).toEqual(["codex:new-codex", "omp:old-omp"]);
  });

  it("times out one harness without waiting on it for the others", async () => {
    const { getBatchModels, loadDiskModelsCache } = await import("../src/core/models.js");

    const result = await getBatchModels({} as any, {
      agents: ["codex", "omp"],
      refresh: true,
      allowNetwork: true,
      timeoutMs: 20,
      now: () => NOW,
      discover: (_registry, request) => {
        const agent = request.agents[0]!;
        if (agent === "omp") return new Promise(() => {});
        return Promise.resolve([harness(agent, "new-codex", new Date(NOW).toISOString())]);
      },
    });

    expect(result.status).toBe("fresh");
    expect(result.stale).toEqual(["omp"]);
    expect(result.discoveryError).toContain("omp: model catalog discovery timed out after 20 ms");
    expect(ids(result.models)).toEqual(["codex:new-codex"]);
    expect(ids(loadDiskModelsCache()!)).toEqual(["codex:new-codex"]);
  });

  it("falls back to the stale cache when no harness answers", async () => {
    const { getBatchModels, saveDiskModelsCache } = await import("../src/core/models.js");
    saveDiskModelsCache([harness("codex", "old-codex", "2026-01-01T00:00:00.000Z")]);

    const result = await getBatchModels({} as any, {
      agents: ["codex"],
      refresh: true,
      allowNetwork: true,
      now: () => NOW,
      discover: async () => {
        throw new Error("network down");
      },
    });

    expect(result.status).toBe("offline");
    expect(result.source).toBe("stale-cache");
    expect(result.stale).toBeUndefined();
    expect(result.discoveryError).toBe("network down");
    expect(ids(result.models)).toEqual(["codex:old-codex"]);
  });
});
