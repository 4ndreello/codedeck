import type { ProjectAlias } from "../core/usage-query.js";
import type { UsageQueryParams, UsageQueryResult } from "../daemon/protocol.js";
import { RemoteProjectResolver } from "../git/remote-project.js";
import { repoHash } from "../git/worktree.js";
import { worktreeRoots, worktreeTail, type SessionStore, type UsageRowPaths } from "./sessions.js";

function candidatesOf(row: UsageRowPaths): string[] {
  const values = [row.repository, row.cwd, row.worktree].filter((value): value is string => Boolean(value));
  return [...new Set(values)];
}

/**
 * Maps the paths of `rows` to their git remote project. Each row is tried in
 * the order repository, cwd, worktree, and a later path is looked up only for
 * rows whose earlier one has no remote, so a usual row costs one lookup (its
 * repository) and each distinct path is looked up once.
 *
 * A row left without a remote whose path sits under a CodeDeck worktree root
 * (a worktree since removed) takes the remote of the repository whose hash
 * names that worktree's `<repo-hash>` directory, when that repository is
 * among the paths resolved here.
 */
export async function resolveUsageRemoteProjects(
  rows: readonly UsageRowPaths[],
  resolver: RemoteProjectResolver,
): Promise<Map<string, string | null>> {
  const resolved = new Map<string, string | null>();
  let open = rows.map(candidatesOf).filter((candidates) => candidates.length > 0);
  for (let round = 0; open.length > 0; round += 1) {
    const dirs = open.map((candidates) => candidates[round]).filter((dir) => !resolved.has(dir));
    for (const [dir, project] of await resolver.resolveAll(dirs)) resolved.set(dir, project);
    open = open.filter((candidates) => !resolved.get(candidates[round]) && round + 1 < candidates.length);
  }

  const byHash = new Map<string, string>();
  for (const [dir, project] of resolved) {
    if (project && !byHash.has(repoHash(dir))) byHash.set(repoHash(dir), project);
  }
  if (byHash.size === 0) return resolved;
  const roots = worktreeRoots();
  for (const row of rows) {
    const candidates = candidatesOf(row);
    if (candidates.some((dir) => resolved.get(dir))) continue;
    for (const dir of candidates) {
      const hash = worktreeTail(dir, roots)?.split("/")[0];
      const project = hash ? byHash.get(hash) : undefined;
      if (project) {
        resolved.set(dir, project);
        break;
      }
    }
  }
  return resolved;
}

/**
 * `SessionStore.queryUsage` with the by-repository breakdown keyed by each
 * row's git remote (`owner/repo`), so a main checkout and every worktree of
 * it, CodeDeck's or the user's own, count as one project. Configured
 * `projectAliases` still win; rows without a remote keep the path-based name.
 */
export async function queryUsageByProject(
  store: SessionStore,
  params: UsageQueryParams,
  options: { projectAliases?: readonly ProjectAlias[]; resolver: RemoteProjectResolver },
): Promise<UsageQueryResult> {
  const remoteProjects = await resolveUsageRemoteProjects(store.usageRowPaths(params), options.resolver);
  return store.queryUsage(params, { projectAliases: options.projectAliases, remoteProjects });
}
