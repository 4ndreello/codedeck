import { describe, expect, it, vi } from "vitest";

// Every CLI start (the Claude status line runs `usage` every two seconds)
// builds the whole command tree, so building it must not load what only a
// running command needs. Each mock below records that its module was loaded.
const loaded = vi.hoisted(() => [] as string[]);

vi.mock("../src/cli/web-launch.js", () => (loaded.push("cli/web-launch"), {}));
vi.mock("../src/web/server.js", () => (loaded.push("web/server"), {}));
vi.mock("../src/drivers/registry.js", () => (loaded.push("drivers/registry"), {}));
vi.mock("../src/drivers/opencode/driver.js", () => (loaded.push("drivers/opencode/driver"), {}));
vi.mock("../src/open/launchers/claude.js", () => (loaded.push("open/launchers/claude"), {}));
vi.mock("../src/open/runtime.js", () => (loaded.push("open/runtime"), {}));
vi.mock("../src/store/database.js", () => (loaded.push("store/database"), {}));
vi.mock("../src/cli/commands/open.js", () => (loaded.push("cli/commands/open"), {}));
vi.mock("../src/cli/commands/setup.js", () => (loaded.push("cli/commands/setup"), {}));
vi.mock("../src/cli/commands/ui.js", () => (loaded.push("cli/commands/ui"), {}));
vi.mock("../src/cli/commands/review.js", () => (loaded.push("cli/commands/review"), {}));
vi.mock("../src/cli/commands/usage-backfill.js", () => (loaded.push("cli/commands/usage-backfill"), {}));

describe("CLI startup imports", () => {
  it("builds every command without loading command bodies, drivers, the web console or SQLite", async () => {
    const { createCliProgram } = await import("../src/cli/index.js");
    const program = createCliProgram();

    expect(program.commands.map((command) => command.name())).toEqual(expect.arrayContaining([
      "run",
      "open",
      "setup",
      "usage",
      "review",
      "ui",
      "models",
    ]));
    expect(loaded).toEqual([]);

    // The mocks do fire on a real load.
    await import("../src/cli/web-launch.js");
    expect(loaded).toEqual(["cli/web-launch"]);
  });
});
