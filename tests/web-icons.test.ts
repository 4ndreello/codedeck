import { describe, expect, it } from "vitest";
import { ICON_PATHS, icon } from "../src/web/icons.js";

describe("console icons", () => {
  it("draws on a 24 grid with a 1.75 round stroke in the current color", () => {
    const svg = icon("inbox");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('stroke-width="1.75"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-linecap="round"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain(`<path d="${ICON_PATHS.inbox}"/>`);
  });

  it("takes the requested size and defaults to 16", () => {
    expect(icon("check")).toContain('width="16" height="16"');
    expect(icon("check", 20)).toContain('width="20" height="20"');
  });

  it("has an icon for navigation, status, roles and metadata", () => {
    for (const name of [
      "inbox", "layers", "review", "chart", "sliders", "question", "alert", "spin", "check", "stop", "branch",
      "clock", "coin", "file", "cpu", "box", "msg", "plus", "flow", "terminal", "eye", "shield",
    ] as const) {
      expect(ICON_PATHS[name], name).toMatch(/^M/);
    }
  });

  it("rejects an unknown name at compile time", () => {
    // @ts-expect-error not an icon
    expect(() => icon("nope")).not.toThrow();
  });
});
