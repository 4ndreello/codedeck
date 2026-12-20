import { describe, expect, it } from "vitest";
import {
  CARD_STAGES,
  cardColumn,
  checkRef,
  checkSpecSize,
  normalizeNote,
  normalizeTitle,
  parseStage,
} from "../src/core/board.js";

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error(`expected code ${code}, but nothing was thrown`);
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
  }
}

describe("parseStage", () => {
  it("accepts the four stored stages", () => {
    expect(CARD_STAGES).toEqual(["backlog", "doing", "review", "done"]);
    for (const stage of CARD_STAGES) {
      expect(parseStage(stage)).toBe(stage);
    }
  });

  it("rejects any other stage with INVALID_STAGE", () => {
    for (const value of ["Backlog", "blocked", "in progress", "", " done "]) {
      expectCode(() => parseStage(value), "INVALID_STAGE");
    }
  });
});

describe("normalizeTitle", () => {
  it("stores the trimmed title", () => {
    expect(normalizeTitle("  Login flow \n")).toBe("Login flow");
  });

  it("accepts a title of exactly 200 characters", () => {
    const title = "x".repeat(200);
    expect(normalizeTitle(title)).toBe(title);
  });

  it("counts the bound in Unicode code points, not UTF-16 units", () => {
    const title = "🚀".repeat(200);
    expect(normalizeTitle(title)).toBe(title);
    expectCode(() => normalizeTitle("🚀".repeat(201)), "INVALID_TITLE");
  });

  it("rejects an empty or over-200-character title with INVALID_TITLE", () => {
    expectCode(() => normalizeTitle(""), "INVALID_TITLE");
    expectCode(() => normalizeTitle("   \n\t"), "INVALID_TITLE");
    expectCode(() => normalizeTitle("x".repeat(201)), "INVALID_TITLE");
    expectCode(() => normalizeTitle(`  ${"x".repeat(201)}  `), "INVALID_TITLE");
  });
});

describe("normalizeNote", () => {
  it("stores the trimmed note", () => {
    expect(normalizeNote("  remember this  ")).toBe("remember this");
  });

  it("measures the bound in UTF-8 bytes", () => {
    // 5461 * 3 + 1 = 16384 bytes; as characters this is only 5462 long.
    const atLimit = "€".repeat(5461) + "a";
    expect(normalizeNote(atLimit)).toBe(atLimit);
  });

  it("rejects an empty note or one over 16384 bytes with INVALID_NOTE", () => {
    expectCode(() => normalizeNote(" \n "), "INVALID_NOTE");
    expectCode(() => normalizeNote("€".repeat(5461) + "aa"), "INVALID_NOTE");
  });
});

describe("checkSpecSize", () => {
  it("accepts an empty spec and one of exactly 262144 UTF-8 bytes", () => {
    expect(() => checkSpecSize("")).not.toThrow();
    // 87381 * 3 + 1 = 262144 bytes; as characters this is only 87382 long.
    expect(() => checkSpecSize("€".repeat(87381) + "a")).not.toThrow();
  });

  it("rejects a spec over 262144 bytes with SPEC_TOO_LARGE", () => {
    expectCode(() => checkSpecSize("€".repeat(87381) + "aa"), "SPEC_TOO_LARGE");
  });
});

describe("checkRef", () => {
  it("trims a ref and clears an empty one", () => {
    expect(checkRef("  LINEAR-ABC-123 ")).toBe("LINEAR-ABC-123");
    expect(checkRef("   ")).toBeNull();
  });

  it("counts the ref bound in Unicode code points", () => {
    expect(checkRef("🚀".repeat(500))).toBe("🚀".repeat(500));
    expectCode(() => checkRef("🚀".repeat(501)), "INVALID_REF");
  });

  it("accepts 500 characters and rejects more with INVALID_REF", () => {
    expect(checkRef("r".repeat(500))).toBe("r".repeat(500));
    expectCode(() => checkRef("r".repeat(501)), "INVALID_REF");
  });
});

describe("cardColumn", () => {
  const attentionStatuses = ["needs_input", "dead", "failed", "orphaned", "interrupted"] as const;

  it.each(attentionStatuses)("reports attention for a linked %s session", (status) => {
    expect(cardColumn("doing", [status])).toEqual({ column: "attention", attention: true });
  });

  it("never reports attention for a stopped session", () => {
    expect(cardColumn("review", ["stopped"])).toEqual({ column: "review", attention: false });
  });

  it("never reports attention for completed, idle, starting or working sessions", () => {
    for (const status of ["completed", "idle", "starting", "working"] as const) {
      expect(cardColumn("review", [status])).toEqual({ column: "review", attention: false });
    }
  });

  it("never reports attention when the stage is done", () => {
    expect(cardColumn("done", ["failed", "interrupted"])).toEqual({
      column: "done",
      attention: false,
    });
  });

  it("equals the stage when the card has no linked sessions", () => {
    expect(cardColumn("backlog", [])).toEqual({ column: "backlog", attention: false });
  });

  it("reports attention from any one of several linked sessions", () => {
    expect(cardColumn("doing", ["completed", "needs_input", "stopped"])).toEqual({
      column: "attention",
      attention: true,
    });
  });
});
