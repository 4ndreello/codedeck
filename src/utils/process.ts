import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface SpawnOptions {
  cwd: string;
  env?: Record<string, string>;
}

// Fixed absolute candidates for systemd-run. PATH-based lookup
// lets a writable directory shadow the binary (typescript:S4036); callers
// MUST use this instead of a PATH lookup or spawn-with-bare-name for scoping.
const SYSTEMD_RUN_CANDIDATES = ["/usr/bin/systemd-run", "/bin/systemd-run"];

export function resolveSystemdRunBin(): string | null {
  for (const candidate of SYSTEMD_RUN_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

// Reachability of the per-user manager. systemd-run fails AFTER the spawn
// when it is down, so check the socket synchronously instead of probing
// with a throwaway unit per worker launch.
export function systemdUserManagerSocket(): string | null {
  try {
    if (typeof process.getuid !== "function") return null;
    const sock = `/run/user/${process.getuid()}/systemd/private`;
    return fs.existsSync(sock) ? sock : null;
  } catch {
    return null;
  }
}

const DEFAULT_SCOPE_MEMORY_MAX = "4G";
const DEFAULT_SCOPE_SWAP_MAX = "0";
// Uppercase only: systemd rejects lowercase suffixes ("Failed to parse
// MemoryMax= value '4g'"), and rejects MemoryMax=0 ("out of range") while
// MemorySwapMax=0 is valid (disables swap). Anything failing here falls
// back to the default, so one env typo warns nowhere but breaks nothing.
const MEM_SIZE_PATTERN = /^\d+(\.\d+)?[KMGTPE]?$/;

export function scopeLimits(
  overrides?: { memoryMax?: string; swapMax?: string },
  env: NodeJS.ProcessEnv = process.env,
): { memoryMax: string; swapMax: string } {
  const pick = (
    explicit: string | undefined,
    envKey: string,
    fallback: string,
    allowZero: boolean,
  ): string => {
    const v = (explicit ?? "").trim() || (env[envKey] ?? "").trim();
    if (!MEM_SIZE_PATTERN.test(v)) return fallback;
    // A Docker-trained hand reads 0 as "unlimited"; systemd reads it as an
    // error on the memory side. Fall back instead of failing every spawn.
    if (!allowZero && Number.parseFloat(v) === 0) return fallback;
    return v;
  };
  return {
    memoryMax: pick(overrides?.memoryMax, "CODEDECK_WORKER_MEMORY_MAX", DEFAULT_SCOPE_MEMORY_MAX, false),
    swapMax: pick(overrides?.swapMax, "CODEDECK_WORKER_SWAP_MAX", DEFAULT_SCOPE_SWAP_MAX, true),
  };
}

export interface ScopedSpawnRequest {
  cmd: string;
  args: string[];
  description?: string;
  memoryMax?: string;
  swapMax?: string;
}

export interface ScopedSpawnDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  systemdRunBin?: string | null;
  userManagerReachable?: boolean;
}

// Wraps a spawn in a sibling transient scope:
//   systemd-run --user --scope --quiet -p MemoryMax=… -p MemorySwapMax=… -- <cmd> <args>
// The child lands in app.slice/run-*.scope, a SIBLING of the terminal scope,
// so an oomd kill takes only the worker. Verified: pid/pgid/exit-code/signal
// all behave as a direct spawn (systemd-run execs into the unit), and
// --quiet keeps the "Running as unit" banner out of the worker's stderr log.
// Returns null when scoping is unavailable — callers MUST fall back to a
// plain spawn (containers, macOS, no user manager, CODEDECK_NO_SCOPE=1).
export function buildScopedSpawn(
  req: ScopedSpawnRequest,
  deps?: ScopedSpawnDeps,
): { cmd: string; args: string[] } | null {
  if ((deps?.platform ?? process.platform) !== "linux") return null;
  const env = deps?.env ?? process.env;
  if ((env.CODEDECK_NO_SCOPE ?? "") === "1") return null;
  const bin = deps?.systemdRunBin !== undefined ? deps.systemdRunBin : resolveSystemdRunBin();
  if (!bin) return null;
  const reachable =
    deps?.userManagerReachable !== undefined
      ? deps.userManagerReachable
      : systemdUserManagerSocket() !== null;
  if (!reachable) return null;
  const limits = scopeLimits({ memoryMax: req.memoryMax, swapMax: req.swapMax }, env);
  const args = [
    "--user",
    "--scope",
    "--quiet",
    "-p",
    `MemoryMax=${limits.memoryMax}`,
    "-p",
    `MemorySwapMax=${limits.swapMax}`,
  ];
  if (req.description) args.push(`--description=${req.description}`);
  args.push("--", req.cmd, ...req.args);
  return { cmd: bin, args };
}

export function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function processGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Linux exposes a monotonic process start tick in /proc/<pid>/stat. Persisting
// it beside the PID closes the reuse race: after a daemon restart, a recycled
// PID is not mistaken for the harness that CodeDeck launched.
export function processStartTime(pid: number): string | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const commEnd = stat.lastIndexOf(")");
    if (commEnd < 0) return undefined;
    const fields = stat.slice(commEnd + 2).trim().split(/\s+/);
    // The slice starts at field 3 (state); starttime is field 22.
    return fields[19] || undefined;
  } catch {
    return undefined;
  }
}

/** Whether processStartTime can answer here. It reads /proc, so Linux only. */
export function startTimeSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "linux";
}

/**
 * Whether the OS asks the daemon to stop before ending it. Windows does not:
 * logoff, shutdown and Task Manager terminate a process without a console or
 * a window outright, so the drain that marks sessions `interrupted` never runs.
 */
export function shutdownIsSignaled(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

// Date.now() and the uptime are read apart and the clock gets small
// corrections, so the computed boot time wobbles.
const BOOT_TIME_SLACK_MS = 2000;

/**
 * Whether the machine booted after `seenAt`. Nothing recorded before a boot is
 * still running, so its PID names another process now. Windows "fast startup"
 * does not reset the uptime; that boot is missed, never invented.
 */
export function predatesBoot(seenAt: Date, now: number = Date.now(), uptimeSeconds: number = os.uptime()): boolean {
  return seenAt.getTime() < now - uptimeSeconds * 1000 - BOOT_TIME_SLACK_MS;
}

/**
 * What a recorded PID is now:
 * - "match": alive, and the start time recorded at spawn still matches.
 * - "unknown": alive, but this platform cannot tell a recycled PID from the
 *   original (Windows and macOS have no /proc). Guards must treat it as live,
 *   so nothing resumes a second harness beside it, and nothing may kill it.
 * - "reused": alive, but provably not the process that was recorded.
 * - "gone": no such process.
 */
export type PidIdentity = "match" | "unknown" | "reused" | "gone";

export interface PidIdentityDeps {
  platform?: NodeJS.Platform;
  alive?: (pid: number) => boolean;
  startTime?: (pid: number) => string | undefined;
}

export function pidIdentity(
  pid: number | null | undefined,
  recordedStart: string | null | undefined,
  deps: PidIdentityDeps = {},
): PidIdentity {
  const alive = deps.alive ?? processAlive;
  if (pid == null || !alive(pid)) return "gone";
  if (!startTimeSupported(deps.platform)) return "unknown";
  // Where start times exist, a live PID without a matching one is someone
  // else's: a row that never recorded one cannot prove it owns the PID.
  if (recordedStart == null) return "reused";
  const current = (deps.startTime ?? processStartTime)(pid);
  return current !== undefined && current === recordedStart ? "match" : "reused";
}

// Harnesses run detached in their own process group, so signal the GROUP:
// they spawn children of their own (omp sub-agents) that must die with them.
// If an expected start time is supplied, refuse to signal a recycled PID.
export async function killTree(pid: number, graceMs = 3000, expectedStartTime?: string): Promise<void> {
  if (process.platform === "win32") return killTreeWindows(pid, expectedStartTime);
  const matchesExpectedLeader = (): boolean => {
    if (expectedStartTime === undefined) return true;
    const current = processStartTime(pid);
    return current !== undefined && current === expectedStartTime;
  };
  let groupSignaled = false;
  const canSignalGroup = (): boolean =>
    matchesExpectedLeader() || (!processAlive(pid) && processGroupAlive(pid));
  const signal = (sig: NodeJS.Signals, allowGroupAfterLeaderExit = false): boolean => {
    if (!allowGroupAfterLeaderExit && !canSignalGroup()) return false;
    try {
      process.kill(-pid, sig);
      if (sig === "SIGTERM") groupSignaled = true;
      return true;
    } catch {
      if (allowGroupAfterLeaderExit) return false;
      // The group may disappear between the group signal and this fallback.
      // Recheck identity immediately before signaling a positive PID.
      if (!matchesExpectedLeader()) return false;
      try {
        process.kill(pid, sig);
        return true;
      } catch {
        return false;
      }
    }
  };
  if (!signal("SIGTERM")) return;

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const leaderAlive = processAlive(pid);
    const groupAlive = processGroupAlive(pid);
    if (!leaderAlive && !groupAlive) break;
    if (leaderAlive && !matchesExpectedLeader()) break;
    await sleep(150);
  }

  // If TERM let the leader exit but a sub-process remains in its original
  // group, escalate the already-signaled group. Do not guess at a new PID.
  if (processGroupAlive(pid) && (groupSignaled || expectedStartTime === undefined)) {
    signal("SIGKILL", true);
  } else if (processAlive(pid) && matchesExpectedLeader()) {
    signal("SIGKILL");
  }
  // Settle window so a follow-up start() doesn't race the dying process.
  await sleep(100);
}

/**
 * A Windows system program by absolute path. A bare name is looked up in the
 * cwd before PATH, so a planted taskkill.exe or rundll32.exe in a repo would
 * win.
 */
export function windowsSystemBinary(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return path.win32.join(root, "System32", name);
}

// Windows has no process groups and no SIGTERM: process.kill(-pid) fails and
// process.kill(pid) is TerminateProcess on the leader alone, which orphans
// whatever the harness started (MCP servers, tool shells, sub-agents).
// taskkill /T walks the parent-pid tree instead. There is no graceful step:
// console programs ignore the WM_CLOSE a taskkill without /F sends.
//
// Same identity rule as the POSIX path: with an expected start time, a PID
// that no longer carries it is never signaled. Windows cannot read one today,
// so such a caller is refused outright rather than trusted.
async function killTreeWindows(pid: number, expectedStartTime?: string): Promise<void> {
  if (!processAlive(pid)) return;
  if (expectedStartTime !== undefined && processStartTime(pid) !== expectedStartTime) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  execFile(windowsSystemBinary("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, (error) => {
    if (error && processAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    resolve();
  });
  await promise;
  await sleep(100);
}
