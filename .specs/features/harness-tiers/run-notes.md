# Run notes: harness-tiers (autonomous)

Append-only. Each entry: sequence, decision, bucket, reason.

1. Decision: build on a separate git worktree (`/home/mrt/dev/codedeck-harness-tiers`, branch `feat/harness-tiers`, cut from `feat/sessions-page` at 5f58aed) instead of the main checkout. Bucket 1. Reason: the main checkout has 25 modified and 6 untracked files from other work (`skill-first-orchestration`, sessions page); atomic commits there would sweep that work in. Cost: `src/cli/commands/run.ts`, `doctor.ts`, `setup.ts` and `src/web/setup-page.ts` have uncommitted edits in the main checkout, so merging this branch later may conflict in those files.
2. Decision: `node_modules` in the worktree is a symlink to the main checkout's. Bucket 1. Reason: no dependency install or network fetch (bucket 2) is needed to run vitest and tsc.
3. Decision: proceed with every spec assumption marked `n` as its chosen default (same session id across tiers, cooldown per harness, 60 min default cooldown, start on the primary tier when all are in cooldown, invalid fallback entries skipped, fallback effort inherits, tiers edited in config.json for P1). Bucket 1. Reason: autonomous mode forbids asking; each default is a code change a revert undoes.
4. Deferred (pending question): the exact usage-limit text emitted by claude, grok and omp. No real sample exists in the store or in `tests/fixtures/`. Bucket 3. Routed around: detection ships for codex, antigravity and opencode, which have real samples; the pattern table is per harness so the others are one fixture + one line later.
