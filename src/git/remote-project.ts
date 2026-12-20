import fs from "node:fs";
import { git } from "./exec.js";

/**
 * The `owner/repo` a git remote URL points at, or null for a URL that names
 * no hosted project (a local path, `file://`, an unparseable value).
 *
 * Accepts https/http, ssh:// and git:// URLs and scp-like `git@host:owner/repo`,
 * each with or without `.git` and trailing slashes. Only the path is returned,
 * so credentials in `https://user:token@host/...` never come out. The host is
 * dropped: the same path on two hosts is in practice one project mirrored, and
 * a `github.com/` prefix on every row would only add noise. A host with nested
 * groups (GitLab `group/sub/repo`) keeps the whole path. Case is kept.
 */
export function parseRemoteProject(url: string): string | null {
  const value = url.trim();
  if (!value) return null;

  let rawPath: string | undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (parsed.protocol === "file:" || !parsed.hostname) return null;
    rawPath = parsed.pathname;
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch {}
  } else {
    // scp-like [user@]host:path. A one-letter "host" is a Windows drive
    // (C:\src\repo), and a path with no colon before its first slash is local.
    const scp = /^(?:[^@/\\]+@)?([^:/\\]+):(.+)$/.exec(value);
    if (!scp || scp[1].length === 1) return null;
    rawPath = scp[2];
  }

  let cleaned = rawPath.replaceAll("\\", "/");
  cleaned = trimSlashes(cleaned);
  if (cleaned.endsWith(".git")) cleaned = trimSlashes(cleaned.slice(0, -".git".length));
  const segments = cleaned.split("/").filter((segment) => segment !== "" && segment !== "~");
  if (segments.length < 2) return null;
  // No hosting service allows "@" in an owner or repo name. One here means a
  // malformed URL whose credentials ended up in the path
  // (https://user:123/tok@host/...), so it names no project.
  if (segments.some((segment) => segment.includes("@"))) return null;
  return segments.join("/");
}

function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "/") start += 1;
  while (end > start && value[end - 1] === "/") end -= 1;
  return value.slice(start, end);
}

/** Short on purpose: this runs inside a usage query a page is polling. */
export const REMOTE_LOOKUP_TIMEOUT_MS = 2_000;

/**
 * The project of the repository that contains `dir`, read from its `origin`
 * remote, else its first remote. One `git config --local` call (`--local` so a
 * remote in the global config never answers for a directory outside any
 * repository): a linked worktree shares its main checkout's config, so a
 * worktree path answers too. Null
 * when `dir` is not in a repository, has no remote, or git fails or times out.
 */
export async function readRemoteProject(
  dir: string,
  timeoutMs: number = REMOTE_LOOKUP_TIMEOUT_MS,
): Promise<string | null> {
  let output: string;
  try {
    output = await git(["config", "--local", "--get-regexp", "^remote\\..*\\.url$"], dir, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
    });
  } catch {
    return null;
  }
  const remotes: Array<{ name: string; url: string }> = [];
  // Each line is "remote.<name>.url <url>". Split on the first whitespace
  // instead of a regex: a backtracking pattern over a long line is quadratic.
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    const space = line.search(/\s/);
    if (space === -1) continue;
    const key = line.slice(0, space);
    if (!key.startsWith("remote.") || !key.endsWith(".url")) continue;
    const name = key.slice("remote.".length, -".url".length);
    const url = line.slice(space).trim();
    if (name && url) remotes.push({ name, url });
  }
  const chosen = remotes.find((remote) => remote.name === "origin") ?? remotes[0];
  return chosen ? parseRemoteProject(chosen.url) : null;
}

export interface RemoteProjectResolverOptions {
  /** Reads one directory's project; `readRemoteProject` by default. */
  lookup?: (dir: string) => Promise<string | null>;
  /** How long an answer (a project or null) is reused. */
  ttlMs?: number;
  /** Lookups running at once. */
  concurrency?: number;
  now?: () => number;
}

/**
 * Resolves directories to their remote project, each distinct directory at
 * most once per TTL: answers, null ones included, are cached, and concurrent
 * callers share one lookup in flight. At most `concurrency` lookups run at
 * once across every caller. A directory that no longer exists resolves to
 * null without spawning git.
 */
export class RemoteProjectResolver {
  private readonly lookup: (dir: string) => Promise<string | null>;
  private readonly ttlMs: number;
  private readonly concurrency: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { value: string | null; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(options: RemoteProjectResolverOptions = {}) {
    this.lookup = options.lookup ?? ((dir) => readRemoteProject(dir));
    this.ttlMs = options.ttlMs ?? 10 * 60 * 1000;
    this.concurrency = Math.max(1, options.concurrency ?? 8);
    this.now = options.now ?? Date.now;
  }

  async resolveAll(dirs: Iterable<string>): Promise<Map<string, string | null>> {
    const unique = [...new Set(dirs)];
    const values = await Promise.all(unique.map((dir) => this.resolveOne(dir)));
    return new Map(unique.map((dir, index) => [dir, values[index]]));
  }

  private resolveOne(dir: string): Promise<string | null> {
    const cached = this.cache.get(dir);
    if (cached && cached.expiresAt > this.now()) return Promise.resolve(cached.value);
    const running = this.inFlight.get(dir);
    if (running) return running;
    const promise = (async () => {
      let value: string | null = null;
      if (fs.existsSync(dir)) {
        await this.acquire();
        try {
          value = await this.lookup(dir);
        } catch {
          value = null;
        } finally {
          this.release();
        }
      }
      this.cache.set(dir, { value, expiresAt: this.now() + this.ttlMs });
      return value;
    })().finally(() => this.inFlight.delete(dir));
    this.inFlight.set(dir, promise);
    return promise;
  }

  private async acquire(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active += 1;
      return;
    }
    // release() hands its slot straight to the next waiter, so active stays put.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active -= 1;
  }
}
