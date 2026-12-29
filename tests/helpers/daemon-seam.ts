// Shared scaffolding for daemon tests: one seam, one seeder, one
// socket stub. Extracted so the per-feature files don't repeat the same
// block (Sonar duplication gate); assertions live in the test files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import type net from "node:net";
import type { Daemon } from "../src/daemon/daemon.js";
import type { Session, SessionStatus } from "../src/core/session.js";
import type { SessionStore } from "../src/store/sessions.js";
import type { EventStore } from "../src/store/events.js";
import type { Database } from "../src/store/database.js";

const shutdownSignals: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP"];

export type DaemonSignalListenerSnapshot = Map<NodeJS.Signals, Function[]>;

export function snapshotDaemonSignalListeners(): DaemonSignalListenerSnapshot {
  return new Map(shutdownSignals.map((signal) => [signal, process.listeners(signal)]));
}

export function removeAddedDaemonSignalListeners(snapshot: DaemonSignalListenerSnapshot): void {
  for (const signal of shutdownSignals) {
    const previous = snapshot.get(signal) ?? [];
    for (const listener of process.listeners(signal)) {
      if (!previous.includes(listener)) {
        process.removeListener(signal, listener as (...args: any[]) => void);
      }
    }
  }
}

export interface DaemonTestSeam {
  sessions: SessionStore;
  events: EventStore;
  registry: { register(driver: unknown): void };
  db: Database;
  handleRequest(req: { id: string; method: string; params: unknown }, socket: net.Socket): Promise<void>;
  handleShutdown(reason: string): Promise<void>;
  recover(): Promise<void>;
}

// Windows cannot delete a directory while a database in it is open, so
// removeTempDir closes whatever daemon a test drove and left behind.
const driven = new Set<Daemon>();

export function seam(daemon: Daemon): DaemonTestSeam {
  driven.add(daemon);
  // Tests drive private lifecycle methods directly (no socket/server started).
  return daemon as unknown as DaemonTestSeam;
}

export function cleanupDaemon(daemon: Daemon | undefined): void {
  if (!daemon) return;
  const daemonSeam = seam(daemon);
  driven.delete(daemon);
  const daemonState = daemon as unknown as { shuttingDown: boolean; server?: net.Server };
  try { daemonState.shuttingDown = true; } catch {}
  try { daemonState.server?.close(); } catch {}
  try { daemonSeam.db.close(); } catch {}
}

export function seed(daemon: Daemon, id: string, status: SessionStatus = "working", extra: Partial<Session> = {}): void {
  const now = new Date();
  seam(daemon).sessions.create({
    id,
    agent: "claude",
    status,
    cwd: os.tmpdir(),
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
}

export function fakeSocket(): { writes: string[]; socket: net.Socket } {
  const writes: string[] = [];
  // Minimal writable surface handleRequest uses (write only, plus on() for
  // subscribe flows that some tests drive through the same stub).
  const socket = {
    write: (s: string) => {
      writes.push(s);
      return true;
    },
    on: () => {},
  };
  return { writes, socket: socket as unknown as net.Socket };
}

// Put an env var back the way a test file found it: unset stays unset.
export function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dir: string | undefined): void {
  if (process.platform === "win32") for (const daemon of [...driven]) cleanupDaemon(daemon);
  // The retries cover a file a dying child or a virus scanner still holds.
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

export interface DaemonTestContext {
  readonly codedeckDir: string;
  start(): void;
  cleanup(daemon: Daemon | undefined): void;
  nextRequestId(prefix: string): string;
}

export function makeDaemonTestContext(prefix: string): DaemonTestContext {
  const originalCodedeckDir = process.env.CODEDECK_DIR;
  let codedeckDir: string | undefined;
  let signalListenerSnapshot = snapshotDaemonSignalListeners();
  let requestNumber = 0;

  return {
    get codedeckDir(): string {
      if (codedeckDir === undefined) throw new Error("daemon test context is not active");
      return codedeckDir;
    },
    start(): void {
      signalListenerSnapshot = snapshotDaemonSignalListeners();
      codedeckDir = makeTempDir(prefix);
      process.env.CODEDECK_DIR = codedeckDir;
      requestNumber = 0;
    },
    cleanup(daemon: Daemon | undefined): void {
      cleanupDaemon(daemon);
      removeAddedDaemonSignalListeners(signalListenerSnapshot);
      if (originalCodedeckDir === undefined) delete process.env.CODEDECK_DIR;
      else process.env.CODEDECK_DIR = originalCodedeckDir;
      removeTempDir(codedeckDir);
      codedeckDir = undefined;
    },
    nextRequestId(requestPrefix: string): string {
      return `${requestPrefix}-${++requestNumber}`;
    },
  };
}

export function registerDaemonTestHooks(
  context: DaemonTestContext,
  getDaemon: () => Daemon | undefined,
  clearDaemon: () => void,
): void {
  beforeEach(() => context.start());
  afterEach(() => {
    context.cleanup(getDaemon());
    clearDaemon();
  });
}
