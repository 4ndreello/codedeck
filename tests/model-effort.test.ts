import { describe, expect, it } from "vitest";
import { EFFORT_SUFFIX, clampEffort, findCatalogModel, resolveModelEffort } from "../src/core/models.js";
import type { HarnessModels, ModelInfo } from "../src/core/models.js";

describe("clampEffort (EFF-09)", () => {
  it("takes the highest listed level below a request above the model's range", () => {
    expect(clampEffort(["low", "medium", "high"], "max")).toBe("high");
    expect(clampEffort(["low", "medium", "high"], "xhigh")).toBe("high");
  });

  it("takes the lowest listed level when no listed level is at or below the request", () => {
    expect(clampEffort(["high", "xhigh"], "low")).toBe("high");
  });

  it("takes the nearest lower level when the request falls in a gap", () => {
    expect(clampEffort(["low", "high"], "medium")).toBe("low");
  });

  it("keeps a listed level", () => {
    expect(clampEffort(["low", "medium", "high", "xhigh"], "xhigh")).toBe("xhigh");
    expect(clampEffort(["low", "medium", "high"], "low")).toBe("low");
  });
});

describe("EFFORT_SUFFIX", () => {
  it("captures the level of a suffixed id", () => {
    expect("gemini-4-neon-xhigh".match(EFFORT_SUFFIX)?.[1]).toBe("xhigh");
    expect("claude-opus-5-5-low".match(EFFORT_SUFFIX)?.[1]).toBe("low");
  });

  it("does not match an id that ends in a non-effort word", () => {
    expect(EFFORT_SUFFIX.test("gemini-pro-orchestrator-neon")).toBe(false);
    expect(EFFORT_SUFFIX.test("gemini-pro-orchestrator")).toBe(false);
  });
});

const neon: ModelInfo = {
  id: "gemini-4-neon",
  name: "Gemini 4 Neon",
  provider: "google",
  reasoningEfforts: ["low", "medium", "high", "xhigh"],
  aliases: ["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-high", "gemini-4-neon-xhigh"],
};
const carbon: ModelInfo = {
  id: "gemini-4-carbon",
  name: "Gemini 4 Carbon",
  provider: "google",
  reasoningEfforts: ["low", "medium", "high"],
  aliases: ["gemini-4-carbon-low", "gemini-4-carbon-medium", "gemini-4-carbon-high"],
};
const orchestrator: ModelInfo = { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", provider: "google", reasoningEfforts: [] };
const grok: ModelInfo = { id: "grok-4.7", name: "grok-4.7", provider: "xai" };
const sonnet: ModelInfo = { id: "claude-sonnet-5-5", name: "Sonnet", provider: "anthropic", aliases: ["sonnet"], reasoningEfforts: ["low", "high"] };

const catalog: HarnessModels[] = [
  { agent: "antigravity", available: true, providers: [{ provider: "google", models: [neon, carbon, orchestrator] }] },
  { agent: "grok", available: true, providers: [{ provider: "xai", models: [grok] }] },
];

describe("findCatalogModel", () => {
  it("finds a model by id or alias on its own harness", () => {
    expect(findCatalogModel(catalog, "antigravity", "gemini-4-neon")).toBe(neon);
    expect(findCatalogModel(catalog, "antigravity", "gemini-4-neon-medium")).toBe(neon);
  });

  it("finds nothing on another harness, for an unknown id, or without a catalog", () => {
    expect(findCatalogModel(catalog, "grok", "gemini-4-neon")).toBeUndefined();
    expect(findCatalogModel(catalog, "antigravity", "gemini-9")).toBeUndefined();
    expect(findCatalogModel(null, "antigravity", "gemini-4-neon")).toBeUndefined();
  });
});

describe("resolveModelEffort", () => {
  it("EFF-10: passes the pair through unchanged when the catalog does not list the model", () => {
    expect(resolveModelEffort(undefined, "gemini-4-neon-medium", "max")).toEqual({ model: "gemini-4-neon-medium", effort: "max" });
    expect(resolveModelEffort(undefined, "x", undefined)).toEqual({ model: "x" });
  });

  it("EFF-08: an effort alias with no effort resolves to the base id and the alias level", () => {
    expect(resolveModelEffort(neon, "gemini-4-neon-medium", undefined)).toEqual({ model: "gemini-4-neon", effort: "medium" });
  });

  it("EFF-08: an effort alias with a given effort keeps the given effort on the base id", () => {
    expect(resolveModelEffort(neon, "gemini-4-neon-medium", "high")).toEqual({ model: "gemini-4-neon", effort: "high" });
  });

  it("keeps a non-effort alias as typed", () => {
    expect(resolveModelEffort(sonnet, "sonnet", "high")).toEqual({ model: "sonnet", effort: "high" });
  });

  it("EFF-06: a model that takes no effort resolves to no effort", () => {
    expect(resolveModelEffort(orchestrator, "gemini-pro-orchestrator", undefined)).toEqual({ model: "gemini-pro-orchestrator" });
  });

  it("EFF-07: a given effort on a model that takes none is dropped with a warning naming the model", () => {
    const result = resolveModelEffort(orchestrator, "gemini-pro-orchestrator", "high");
    expect(result.model).toBe("gemini-pro-orchestrator");
    expect(result.effort).toBeUndefined();
    expect(result.warning).toContain("gemini-pro-orchestrator");
    expect(result.warning).toContain("high");
  });

  it("keeps any effort when the catalog does not say which levels the model takes", () => {
    expect(resolveModelEffort(grok, "grok-4.7", "max")).toEqual({ model: "grok-4.7", effort: "max" });
  });

  it("EFF-09: an unlisted effort is clamped, with a warning naming both levels", () => {
    const result = resolveModelEffort(carbon, "gemini-4-carbon", "max");
    expect(result.model).toBe("gemini-4-carbon");
    expect(result.effort).toBe("high");
    expect(result.warning).toContain('"max"');
    expect(result.warning).toContain('"high"');
  });

  it("EFF-09: a listed effort passes with no warning", () => {
    expect(resolveModelEffort(carbon, "gemini-4-carbon", "medium")).toEqual({ model: "gemini-4-carbon", effort: "medium" });
  });
});
