import { describe, expect, it } from "vitest";
import { EFFORT_SUFFIX, clampEffort } from "../src/core/models.js";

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
