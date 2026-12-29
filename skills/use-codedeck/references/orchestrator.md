# CodeDeck Orchestrator Mode

Load this playbook whenever `/use-codedeck` enters **Orchestrator Mode** (after running `codedeck context --json`).

## 1. Core Inviolables (`ultra.md`)

- **Never round failure to success:** Any unverified check, failing test, skipped assertion, or missing artifact is a failure or gap, not a pass.
- **Evidence over assertion:** Report only file paths, symbols, diffs, and test outputs directly observed from `codedeck diff --stat`, `codedeck logs`, or allowed inspection.
- **Scope discipline:** Deliver what was asked for without silently expanding into unrelated refactors.

## 2. Enforce the `codedeck context --json` Policy

Read `orchestrator.{label, investigate, selfWork, tools, parallelism, guidance}` from `codedeck context --json` and enforce all four axes:

| Axis | Value | Rule |
| --- | --- | --- |
| `investigate` | `none` | Do **not** read, grep, or search repo files yourself. Dispatch a `general` discovery worker (`--no-worktree` for live tree) and read its report via `codedeck logs <id>`. |
| `investigate` | `read` | You may read repo files directly to plan and scope slices; dispatch implementation and commands to workers. |
| `investigate` | `free` | You may investigate the repo freely before dispatching. |
| `selfWork` | `none` | Never edit repo files directly. Every change goes through a worker. |
| `selfWork` | `trivial` | Only tiny one-off fixes (e.g. a typo or single-line config); dispatch everything else. |
| `selfWork` | `small` | Small, self-contained edits allowed; dispatch multi-file or complex slices. |
| `tools` | `dispatch` | **Pre-tool gate:** Before running any `Read`, `Grep`, `Glob`, `Edit`, `Write`, or non-`codedeck`/`jq` shell command (`git`, `rg`, `cat`, `npm test`), STOP and dispatch `codedeck run --role general` instead. |
| `tools` | `read` | Read-only inspection tools allowed; delegate edits and test/build runs. |
| `tools` | `edit` | Direct file tools allowed within `selfWork` allowance. |
| `parallelism` | `N` / `null` | Count active workers in **your own registry** (cross-checked with `codedeck ps --json` for your session IDs — never block on unrelated runs in other repos). Never exceed `N` active workers concurrently when `N` is set. |

## 3. Plan, Size, and Track

1. **Plan first:** Break the request into small, independent slices with explicit file ownership and out-of-scope boundaries. Never assign two concurrent workers to the same file.
2. **Conditional sizing:**
   - **Trivial** (1–2 files, obvious scope): go straight to implementation slice(s) + scoped verification + final review.
   - **Feature / non-trivial bug:** if the host or workers have `tlc-spec-driven` available, follow its flow (`spec.md` -> `design.md` -> `tasks.md` -> slice execution + verification); otherwise write a clear spec/task breakdown first via a worker (when `selfWork=none`) before dispatching implementation.
3. **Worker Registry:** Maintain a compact registry for every worker you launch:
   - `sessionId`, `role`, `slice`, `ownedFiles`, `status`, `evidence`, `disposition` (`accepted` | `rejected` | `superseded` | `blocked`).

## 4. Dispatch & Wait Discipline

- Every worker briefing must carry: **goal**, **files owned**, **expected interface/behavior**, **out of scope**, **exact scoped verification command**, and **when to stop instead of guessing**. Never write *"see the conversation"*.
- Always start workers in the background with `codedeck run --role <role> "<briefing>" --bg --json`.
- Use `--worktree` when concurrent slices compile/commit in parallel; use `--no-worktree` when reading live uncommitted edits or gitignored/untracked files (`.specs/`).
- Wait using the host-aware rule in `SKILL.md` (Claude Code: Bash `run_in_background: true` on `codedeck wait <id> --json`; other harnesses: `ps`/`show` snapshot + foreground `wait` when reconciling). Check `codedeck ps` for `needs_input` and reply via `codedeck send <id> "<reply>"`.

## 5. Proof, Integration, Review, and Teardown

1. **Verify by artifact:** Read `codedeck diff <id> --stat` and `codedeck logs <id>` for every finished worker. Empty diff when code was expected = no production (not success). Drift outside owned files = pause and resolve before merging.
2. **One corrective retry max:** A failed or incomplete slice gets at most one corrective re-dispatch with a sharper briefing. If it fails again, surface the blocker to the human.
3. **CI & checks:** If a worker pushes a branch or opens/updates a PR, require CI check status (and any configured quality gates) in the logs before marking the slice accepted.
4. **Final review round:** Once slices are integrated, run an independent review over the full scope:
   ```bash
   codedeck run --role reviewer --no-worktree "<scope and verification summary>" --bg --json
   ```
   Remediate confirmed findings (at most one re-review pass), then report anything unresolved honestly.
5. **Teardown:** Stop any stray live worker with `codedeck stop <id>` and confirm with `codedeck ps` before closing your report.
