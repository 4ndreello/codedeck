import { describe, it, expect, vi } from "vitest";
import { getRegistry } from "../src/drivers/registry.js";

describe("capabilities", () => {
  it("each driver declares streaming and interrupt", async () => {
    const reg = getRegistry();
    for (const d of reg.list()) {
      const caps = d.capabilities();
      expect(typeof caps.streaming).toBe("boolean");
      expect(typeof caps.resume).toBe("boolean");
      expect(typeof caps.interrupt).toBe("boolean");
      expect(typeof caps.modelSelection).toBe("boolean");
    }
  });

  it("detectAll returns every registered harness", async () => {
    const reg = getRegistry();
    // Only the aggregation is under test. The real detect runs each installed
    // harness's --version, which can take longer than the test timeout.
    for (const d of reg.list()) vi.spyOn(d, "detect").mockResolvedValue({ installed: false });
    const all = await reg.detectAll();
    expect(Object.keys(all)).toContain("claude");
    expect(Object.keys(all)).toContain("codex");
    expect(Object.keys(all)).toContain("opencode");
    expect(Object.keys(all)).toContain("omp");
    expect(Object.keys(all)).toContain("antigravity");
    expect(Object.keys(all)).toContain("grok");
    for (const v of Object.values(all)) {
      expect(typeof v.installed).toBe("boolean");
    }
  });

  it("claude supports resume and cost", () => {
    const reg = getRegistry();
    const c = reg.get("claude").capabilities();
    expect(c.resume).toBe(true);
    expect(c.cost).toBe(true);
    expect(c.streaming).toBe(true);
  });

  it("antigravity supports streaming, resume and model selection", () => {
    const reg = getRegistry();
    const a = reg.get("antigravity").capabilities();
    expect(a.resume).toBe(true);
    expect(a.streaming).toBe(true);
    expect(a.modelSelection).toBe(true);
    expect(a.approvals).toBe(true);
  });

  it("grok supports streaming, resume, usage and model selection", () => {
    const reg = getRegistry();
    const g = reg.get("grok").capabilities();
    expect(g.streaming).toBe(true);
    expect(g.resume).toBe(true);
    expect(g.usage).toBe(true);
    expect(g.cost).toBe(true);
    expect(g.modelSelection).toBe(true);
    expect(g.fork).toBe(true);
  });
});
