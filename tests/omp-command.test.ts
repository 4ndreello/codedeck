import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/drivers/helpers.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/drivers/helpers.js")>();
  return { ...mod, detectBinary: vi.fn() };
});

import { OmpDriver } from "../src/drivers/omp/driver.js";
import { detectBinary } from "../src/drivers/helpers.js";
import { SessionRuntime } from "../src/drivers/session-runtime.js";
import { classifyStartFailure } from "../src/daemon/daemon.js";

const mockedDetect = vi.mocked(detectBinary);
// What makes a file runnable by its bare name; POSIX uses the mode instead.
const EXE = process.platform === "win32" ? ".exe" : "";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("OmpDriver command", () => {
  // detect() reports omp as installed when only a `pi` binary exists. The
  // spawn used the driver id ("omp") regardless, so doctor said installed and
  // every run failed with ENOENT.
  it("spawns the pi binary detect() found when omp is installed as pi", async () => {
    const piPath = "/opt/fake/bin/pi";
    mockedDetect
      .mockResolvedValueOnce({ installed: false, error: "omp not found on PATH" })
      .mockResolvedValueOnce({ installed: true, path: piPath, version: "pi 1.0.0" });

    const spawnSpy = vi.spyOn(SessionRuntime, "spawn").mockReturnValue({ pid: 4242 } as unknown as SessionRuntime);

    const driver = new OmpDriver();
    await expect(driver.detect()).resolves.toMatchObject({ installed: true, path: piPath });
    await driver.start({ sessionId: "s1", prompt: "hi", cwd: "/tmp" });

    expect(mockedDetect).toHaveBeenNthCalledWith(1, "omp");
    expect(mockedDetect).toHaveBeenNthCalledWith(2, "pi");
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy.mock.calls[0][0].cmd).toBe(piPath);
  });

  it("falls back to pi on PATH when the daemon starts a session before detect()", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-omp-pi-"));
    try {
      const pi = path.join(dir, `pi${EXE}`);
      fs.writeFileSync(pi, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      vi.stubEnv("PATH", dir);
      expect((new OmpDriver() as any).getCommand()).toBe(pi);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers omp over pi when both are on PATH", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codedeck-omp-both-"));
    try {
      for (const name of ["omp", "pi"]) {
        fs.writeFileSync(path.join(dir, `${name}${EXE}`), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      }
      vi.stubEnv("PATH", dir);
      expect((new OmpDriver() as any).getCommand()).toBe(path.join(dir, `omp${EXE}`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("classifyStartFailure", () => {
  // Linux caps one argv string at 128 KiB (MAX_ARG_STRLEN) and prompts travel
  // as argv, so spawn throws E2BIG synchronously. Retrying the same prompt
  // fails the same way, so it must not be offered as retryable.
  it("classifies E2BIG as a non-retryable infra spawn failure", () => {
    const error = new Error("spawn E2BIG") as NodeJS.ErrnoException;
    error.code = "E2BIG";
    expect(classifyStartFailure(error)).toMatchObject({
      code: "SPAWN_FAILED",
      blame: "infra",
      retryable: false,
    });
  });

  // Only Linux enforces MAX_ARG_STRLEN on a single argument.
  it.runIf(process.platform === "linux")("classifies the real E2BIG spawn error as non-retryable", async () => {
    const { spawn } = await import("node:child_process");
    let thrown: unknown;
    try {
      spawn(process.execPath, ["x".repeat(140 * 1024)], { stdio: "ignore" });
    } catch (e) {
      thrown = e;
    }
    expect((thrown as NodeJS.ErrnoException)?.code).toBe("E2BIG");
    expect(classifyStartFailure(thrown)).toMatchObject({ code: "SPAWN_FAILED", retryable: false });
  });

  it("keeps ENOENT non-retryable and EACCES retryable", () => {
    const enoent = Object.assign(new Error("spawn omp ENOENT"), { code: "ENOENT" });
    const eacces = Object.assign(new Error("spawn omp EACCES"), { code: "EACCES" });
    expect(classifyStartFailure(enoent)).toMatchObject({ code: "SPAWN_FAILED", retryable: false });
    expect(classifyStartFailure(eacces)).toMatchObject({ code: "SPAWN_FAILED", retryable: true });
  });
});
