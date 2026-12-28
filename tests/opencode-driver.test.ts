import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/drivers/helpers.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/drivers/helpers.js")>();
  return { ...mod, detectBinary: vi.fn() };
});

import { OpencodeDriver, withOpencodeVariant } from "../src/drivers/opencode/driver.js";
import { detectBinary } from "../src/drivers/helpers.js";
import { onWindows } from "./helpers/platform.js";

const mockedDetect = vi.mocked(detectBinary);

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("OpencodeDriver", () => {
  it("lists models on refresh when the binary rejects models --refresh", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-opencode-models-"));
    const binary = path.join(dir, onWindows ? "opencode.cmd" : "opencode");
    fs.writeFileSync(
      binary,
      onWindows ? '@echo off\r\nif "%~2"=="--refresh" (echo USAGE 1>&2 & exit /b 1)\r\necho alibaba-token-plan/qwen3.8-max\r\necho opencode/gemini-3.8-flash\r\n' :
      '#!/bin/sh\nif [ "$2" = "--refresh" ]; then echo "USAGE" >&2; exit 1; fi\nprintf "alibaba-token-plan/qwen3.8-max\\nopencode/gemini-3.8-flash\\n"\n',
      { mode: 0o755 },
    );
    mockedDetect.mockResolvedValue({ installed: true, path: binary, version: "opencode v2.0.15" });

    try {
      const providers = await new OpencodeDriver().listModels({ refresh: true });

      expect(providers.map((provider) => [provider.provider, provider.models.map((model) => model.id)])).toEqual([
        ["alibaba-token-plan", ["alibaba-token-plan/qwen3.8-max"]],
        ["opencode", ["opencode/gemini-3.8-flash"]],
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads each model's effort levels from its variants in `opencode api model.list`", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-opencode-variants-"));
    const binary = path.join(dir, onWindows ? "opencode.cmd" : "opencode");
    const api = JSON.stringify({
      data: [
        { providerID: "opencode-go", id: "deepseek-v4.1-flash-fast", variants: [{ id: "low" }, { id: "high" }, { id: "max" }] },
        { providerID: "opencode-go", id: "gpt-5.6-luna", variants: [{ id: "none" }, { id: "low" }, { id: "xhigh" }] },
        { providerID: "opencode-go", id: "plain", variants: [] },
      ],
    });
    fs.writeFileSync(path.join(dir, "api.json"), api);
    fs.writeFileSync(
      binary,
      onWindows ? `@echo off\r\nif "%~1"=="api" (type "${path.join(dir, "api.json")}" & exit /b 0)\r\necho opencode-go/deepseek-v4.1-flash-fast\r\necho opencode-go/gpt-5.6-luna\r\necho opencode-go/plain\r\necho opencode-go/unlisted\r\n` :
      `#!/bin/sh\nif [ "$1" = "api" ]; then cat "${path.join(dir, "api.json")}"; exit 0; fi\nprintf "opencode-go/deepseek-v4.1-flash-fast\\nopencode-go/gpt-5.6-luna\\nopencode-go/plain\\nopencode-go/unlisted\\n"\n`,
      { mode: 0o755 },
    );
    mockedDetect.mockResolvedValue({ installed: true, path: binary, version: "opencode v2.5.1" });

    try {
      const models = (await new OpencodeDriver().listModels()).flatMap((provider) => provider.models);
      const levels = (id: string) => models.find((model) => model.id === id)?.reasoningEfforts;

      expect(levels("opencode-go/deepseek-v4.1-flash-fast")).toEqual(["low", "high", "max"]);
      // `none` is no CodeDeck level (O4), so it is not offered.
      expect(levels("opencode-go/gpt-5.6-luna")).toEqual(["low", "xhigh"]);
      // Listed with no variants: takes no effort.
      expect(levels("opencode-go/plain")).toEqual([]);
      // Not in the api listing: the catalog does not say.
      expect(levels("opencode-go/unlisted")).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enriches models with reasoningEfforts from opencode api model.list", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-opencode-variants-"));
    const binary = path.join(dir, onWindows ? "opencode.cmd" : "opencode");
    const api = JSON.stringify({
      data: [
        {
          id: "deepseek-v4.1-flash-fast",
          providerID: "opencode-go",
          name: "DeepSeek V4.1 Flash Fast",
          limit: { context: 1000000, output: 384000 },
          cost: [{ input: 0.3, output: 1.2 }],
          variants: [{ id: "low" }, { id: "high" }, { id: "max" }],
        },
        { id: "big-pickle", providerID: "opencode", name: "Big Pickle", variants: [] },
      ],
    });
    fs.writeFileSync(path.join(dir, "api.json"), api);
    fs.writeFileSync(
      binary,
      onWindows
        ? `@echo off\r\nif "%~1"=="api" if "%~2"=="model.list" (type "${path.join(dir, "api.json")}" & exit /b 0)\r\necho opencode-go/deepseek-v4.1-flash-fast\r\necho opencode/big-pickle\r\n`
        : `#!/bin/sh
if [ "$1" = "api" ] && [ "$2" = "model.list" ]; then
  cat "${path.join(dir, "api.json")}"
  exit 0
fi
printf "opencode-go/deepseek-v4.1-flash-fast\\nopencode/big-pickle\\n"
`,
      { mode: 0o755 },
    );
    mockedDetect.mockResolvedValue({ installed: true, path: binary, version: "opencode v2.5.1" });

    try {
      const providers = await new OpencodeDriver().listModels();

      expect(providers).toEqual([
        {
          provider: "opencode-go",
          displayName: "Opencode-go",
          models: [
            {
              id: "opencode-go/deepseek-v4.1-flash-fast",
              name: "DeepSeek V4.1 Flash Fast",
              provider: "opencode-go",
              contextWindow: 1000000,
              maxOutputTokens: 384000,
              reasoningEfforts: ["low", "high", "max"],
              supportsThinking: true,
              cost: { input: 0.3, output: 1.2 },
            },
          ],
        },
        {
          provider: "opencode",
          displayName: "Opencode",
          models: [
            {
              id: "opencode/big-pickle",
              name: "Big Pickle",
              provider: "opencode",
              reasoningEfforts: [],
              supportsThinking: false,
            },
          ],
        },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("appends #effort to --model in buildArgs without duplicating an explicit variant", () => {
    const driver = new OpencodeDriver();
    expect((driver as any).buildArgs({
      sessionId: "s1",
      prompt: "hi",
      cwd: "/tmp",
      model: "opencode-go/deepseek-v4.1-flash-fast",
      effort: "high",
    })).toEqual([
      "run",
      "--format",
      "json",
      "--model",
      "opencode-go/deepseek-v4.1-flash-fast#high",
      "hi",
    ]);

    expect((driver as any).buildArgs({
      sessionId: "s2",
      prompt: "hi",
      cwd: "/tmp",
      model: "opencode-go/deepseek-v4.1-flash-fast#max",
      effort: "high",
    })).toEqual([
      "run",
      "--format",
      "json",
      "--model",
      "opencode-go/deepseek-v4.1-flash-fast#max",
      "hi",
    ]);
  });

  it("detects and launches the managed OpenCode v2 binary when PATH is stale", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-opencode-"));
    const binary = path.join(home, ".opencode", "bin", onWindows ? "opencode.exe" : "opencode");
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, "");
    vi.stubEnv("HOME", home);

    mockedDetect
      .mockResolvedValueOnce({ installed: false })
      .mockResolvedValueOnce({ installed: true, path: binary, version: "opencode v2.0.12" });

    try {
      const driver = new OpencodeDriver();

      expect((driver as any).getCommand()).toBe(binary);
      await expect(driver.detect()).resolves.toMatchObject({
        installed: true,
        path: binary,
        version: "opencode v2.0.12",
      });
      expect(mockedDetect).toHaveBeenNthCalledWith(1, "opencode");
      expect(mockedDetect).toHaveBeenNthCalledWith(2, binary);
      expect((driver as any).getCommand()).toBe(binary);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("opencode effort as model variant", () => {
  const start = { sessionId: "s", prompt: "hi", cwd: "/w" };
  const args = (options: Record<string, unknown>): string[] =>
    (new OpencodeDriver() as unknown as { buildArgs(o: unknown): string[] }).buildArgs({ ...start, ...options });
  const model = (a: string[]) => a[a.indexOf("--model") + 1];

  it("EFF-11: appends the effort as #variant to a model with no #", () => {
    expect(model(args({ model: "opencode-go/gpt-5.6-luna", effort: "high" }))).toBe("opencode-go/gpt-5.6-luna#high");
  });

  it("EFF-13: leaves a model that already names a variant unchanged and reports the effort dropped", () => {
    expect(model(args({ model: "opencode-go/gpt-5.6-luna#low", effort: "high" }))).toBe("opencode-go/gpt-5.6-luna#low");
    expect(withOpencodeVariant("opencode-go/gpt-5.6-luna#low", "high")).toEqual({
      model: "opencode-go/gpt-5.6-luna#low",
      dropped: true,
    });
  });

  it("EFF-14: leaves the model unchanged with no effort", () => {
    expect(model(args({ model: "opencode-go/gpt-5.6-luna" }))).toBe("opencode-go/gpt-5.6-luna");
    expect(withOpencodeVariant("opencode-go/gpt-5.6-luna", undefined)).toEqual({
      model: "opencode-go/gpt-5.6-luna",
      dropped: false,
    });
  });
});
