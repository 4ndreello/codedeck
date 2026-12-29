---
name: use-codedeck
description: Use when an agent needs to orchestrate work with CodeDeck or start, monitor, wait for, stop, or inspect CodeDeck worker sessions, especially background runs, dispatching workers by role, parallel work, or session status automation.
---

# Use CodeDeck

CodeDeck runs coding-agent worker sessions and persists their state. The session ID is the durable handle. `run --bg` confirms a session started, `wait` confirms it finished. Dispatch workers with `--role`, never a bare prompt.

## Modes: Worker Dispatch vs. Orchestrator Mode

- **Worker Dispatch Mode (default):** When the user asks to run, wait for, inspect, or review a specific worker task, use the commands below directly without restricting your own file/shell tools.
- **Orchestrator Mode:** When the user invokes `/use-codedeck` asking you to **orchestrate, coordinate, or deliver a task end-to-end** with CodeDeck (e.g., `/use-codedeck quero que você orquestre...`):
  1. Run `codedeck context --json` immediately to load the configured `orchestrator` policy (`investigate`, `selfWork`, `tools`, `parallelism`, `guidance`) and worker `roles`.
  2. Read `references/orchestrator.md` (alongside this skill) and bind your behavior to every axis of that policy throughout the run.

## Custom CLI name

Examples here use `codedeck`. If the checkout runs under another name (for example `codedeck-dev` via `CODEDECK_CLI_NAME`), use that name in place of `codedeck` in every command on this page.

## Dispatch: always `--role`

`codedeck run --role <role> "<briefing>"` is the shape. The role picks the harness, model, and effort the human bound in `codedeck setup`, and it prepends that role's contract to the worker prompt for every harness, codex and opencode included. Without `--role`, run falls back to the default harness and sends a loose prompt, so you pay for a pricier worker and give it less direction. That is the cost lever. Choose the role, and its binding chooses the model.

| Role | Writes files? | Dispatches? | For |
|------|------|------|------|
| `general` | yes | yes | ordinary work, done in place |
| `reviewer` | no | no | one review pass, no fan-out |
| `auditor` | no | yes | reviewing a scope too large for one pass, sliced by dimension |
| `orchestrator` | no | yes | optional headless sub-orchestrator (`run --role orchestrator`) |

Three-letter prefixes work (`--role gen`). The role owns the harness and the model: `--agent` and `--model` are ignored for a role that carries a binding (run warns and keeps the binding), so a worker cannot move itself onto another harness. Change the pairing in `codedeck setup`, not on the dispatch line.
An unbound worker role warns and falls back to the default harness, same as no `--role`. Run `codedeck context --json` (fast, daemon-free) to check bindings and orchestrator policy, or `codedeck doctor` for full environment/daemon health. Never probe `dist/`, `~/.config`, `daemon.sock`, or `setup --help` to discover them.
Workers always go through `run --role ... --bg --json`. (`codedeck open` is deprecated; orchestrate from your host app via `/use-codedeck`.)

## Worktree is a choice, not a default

`--worktree` is a fresh checkout of the current repo at HEAD. It cannot see uncommitted edits in your working tree, and it cannot see another repository. Reach for it when concurrent coding tasks must compile and commit without colliding. One worktree per task, one session ID per task, never shared. `codedeck show <id> --json` reports the path under `.worktree`.

Run `--no-worktree` when the task needs the live tree: reproducing or fixing a bug that only shows with your current uncommitted edits, or touching a different repo with `--cwd <path>`. Send that work to a harness whose file access can reach the target.
A briefing that names gitignored or untracked files (e.g. `.specs/`) always runs `--no-worktree`: a fresh worktree at HEAD does not contain them. A spec stored on a card is not such a file: the worker reads it with `codedeck board show <id>` from any worktree, so a card spec never forces `--no-worktree`.

## The board carries the work

The board is where a unit of work lives: its spec, its stage, its linked sessions and an append-only log. One card per slice, and the card is the source of truth a fresh worker can read from any worktree. Run the flow in this order:

1. **Find or create the card.** `codedeck board add "<title>" --ref <tracker-id>` prints the id. Reuse an existing card when the work already has one: `codedeck board list --json`.
2. **Write the spec to it.** `codedeck board spec <id> --file <path>` or `... -` from stdin. Every earlier revision stays readable with `board show <id> --revision <n>`.
3. **Dispatch with `run --card`.** `codedeck run --role <role> --card <id> --worktree "<briefing>" --bg --json`. The daemon moves a `backlog` card to `doing` and logs `session_linked` itself. A child dispatched from a linked session inherits the card.
4. **Tell the worker to read `codedeck board show <id>`.** The briefing names the card instead of pasting the spec, so the worker reads the current text and its worktree stays clean.
5. **Move it to `review` or `done` after verifying the diff.** `codedeck diff <id> --stat` first, then `codedeck board move <card-id> review`. A card whose linked session failed shows in the Needs attention column until you resume the session or move the card.

Reads and writes go through the CLI; the console has no board page. `codedeck board note <id> "<text>"` records what happened without moving the card; `codedeck board log <id>` is the audit trail.

## Run in the background, wait without blocking

```bash
json="$(codedeck run --role general --worktree "<briefing>" --bg --json)"
id="$(jq -er '.id' <<<"$json")"
```

`--bg --json` prints the session object and exits, so capture `.id` at once. Always dispatch workers in the background with `--bg --json` so your turn stays free. Launch independent workers in one message so they actually run in parallel.

How you wait depends on whether your harness can wake you:

- **Claude Code (terminal or desktop app):** run `codedeck wait <id> --json` through the Bash tool with `run_in_background: true`, one per worker, and keep working. The harness wakes you with the wait's output when it exits. Use the tool's background flag, never a shell `&`: a job detached with `&` never reports back.
- **Any other harness:** a background shell job does not wake the chat. Run `codedeck wait <id> --json &` only to keep the turn moving, check progress with one `codedeck ps` or `codedeck show <id>`, then run a foreground wait when you are ready to reconcile that worker.

`wait` loops until a terminal state, so it blocks straight through `needs_input`, which is not terminal. A worker parked on input hangs the waiter indefinitely, and a background wait does not wake you for it either. When a wait returns, or a background wait runs longer than its task should take, take one `codedeck ps` snapshot (or `codedeck show <id>`) to catch any worker stuck on input, answer it with `codedeck send <id> "<reply>"`, then wait again. That snapshot is discovery, not a polling loop.

## Completion contract

Five statuses are terminal: `completed`, `failed`, `stopped`, `orphaned`, `interrupted`. `starting`, `working`, `needs_input`, and `idle` are still active. `idle` with a `retryAt` (`⏸ limit 05:12` in `ps`) means the account ran out of quota: the session continues by itself at that time and `wait` keeps blocking, so leave it alone and never dispatch the same task again. Only `completed` is success. The other four are failures, so carry their detail into your report.

The exit code alone is not enough. It is the process status of `codedeck wait`, not a field in the JSON, and it flattens distinct outcomes, since `stopped` reports exit 0. Read `.status` from the `--json` output and decide from that.

| Exit | Meaning |
|------|------|
| 0 | completed or stopped |
| 1 | task failed, rerunning the same prompt will not help |
| 2 | harness crashed, retryable |
| 3 | infra error (`USAGE_LIMIT` when no fallback remains and the reset is too far to wait for), or `interrupted` by power loss |

When `agents.<role>.fallbacks` is configured (capped at 3 tiers per role: the primary binding plus up to 2 fallbacks), the daemon handles `USAGE_LIMIT` automatically: it keeps the same session ID, emits a `session.fallback` event, and continues on the next tier in the same working directory. A harness that hits `USAGE_LIMIT` enters cooldown until `resetsAt` (when reported) or for `tiers.cooldownMinutes` (default `60`), so subsequent role runs skip it and report the skip on stderr. On `opencode` only the provider that ran out (the part of the model before the first `/`) is on cooldown. With no tier left, the session emits `session.waiting` (`until`, `attempt`), waits for the reset and then continues the same conversation, unless the config sets `limitRetry.enabled` to `false` or the reset is more than `limitRetry.maxWaitHours` (default `12`) away. Usage-limit detection covers `claude`, `codex`, `antigravity`, and `opencode`.

An `interrupted` session was cut off by a shutdown, not finished. Resume it with `codedeck send <id> "continue"`.

A shell gate that trusts status over exit code:

```bash
set +e
codedeck wait "$id" --json >final.json
rc=$?
set -e
status="$(jq -er '.status' final.json)" || exit 3
case "$status" in
  completed) (( rc == 0 )) || exit "$rc" ;;
  failed|stopped|orphaned|interrupted) exit 1 ;;
  *) exit 3 ;;
esac
```

## Verify what the worker produced

A success message is a claim, the diff is the fact. `codedeck diff <id> --stat` lists changed files and line counts without the diff body, so it shows whether the worker produced anything and whether it stayed inside its assigned files. An empty stat means it produced nothing, so report no production, never success. `codedeck logs <id>` shows what the worker said, including whether its own review ran. Run the exact verification command the briefing named, scoped to what changed. Never run a whole suite to check one slice.

## Quick reference

| Command | Use |
|------|------|
| `codedeck context --json` | fast read of bindings, effort, and orchestrator policy |
| `codedeck run --role <r> "<brief>" --bg --json` | start a worker, capture `.id` |
| `codedeck wait <id> --json` | block until terminal, then read `.status` |
| `codedeck ps` | one snapshot of every session |
| `codedeck show <id> --json` | full detail, worktree path, failure code |
| `codedeck diff <id> --stat` | changed files and counts, no diff body |
| `codedeck logs <id> [--follow]` | what the worker reported |
| `codedeck send <id> "<msg>"` | answer `needs_input`, or resume `interrupted` |
| `codedeck stop <id>` | cancel a running session on purpose |
| `codedeck doctor` | bindings, harnesses, daemon, database health |
| `codedeck board add "<title>"` | create a card in backlog, print its id |
| `codedeck board list --json` | the project's cards with column and attention |
| `codedeck board spec <id> --file <path>` | store the next spec revision (`-` reads stdin) |
| `codedeck board show <id>` | card, stage, column, linked sessions and the current spec |
| `codedeck board log <id>` | the card's append-only audit log |
| `codedeck board move <id> <stage>` | move to `backlog`, `doing`, `review` or `done` |
| `codedeck board note <id> "<text>"` | append a note to the log |
| `codedeck board archive <id>` | hide a finished card (`--undo` restores it) |
| `codedeck run --role <r> --card <id>` | dispatch a worker onto a card |
| `codedeck night "<goal>" --until 07:00` | keep an orchestrator working until a time, only when the human asks for it |
| `codedeck night status` | the last night of the project and its report |

## Red flags

- Entering Orchestrator Mode without running `codedeck context --json` and loading `references/orchestrator.md`.
- Dispatching a worker with no `--role`, paying more for less direction.
- `--worktree` on a task that needs uncommitted edits or a different repo.
- Waiting in the foreground when other workers or orchestration work can make progress, or polling `ps` or `show` in a `while` loop.
- In Claude Code, backgrounding `wait` with a shell `&` instead of the Bash tool's `run_in_background`, so the finish never reaches you.
- Treating `run --bg` returning, or exit code 0, as task success.
- Reading terminal state from the exit code instead of `.status`.
- Forgetting `interrupted`, or letting a worker parked on `needs_input` hang the waiter.
- Believing a worker's success message without reading `codedeck diff --stat`.
- Probing `dist/`, `~/.config`, `daemon.sock`, or `setup --help` to discover bindings instead of reading `codedeck context --json`.
- Dispatching via `open <role>` instead of `run --role ... --bg --json`.
- `--worktree` on a briefing that names gitignored/untracked files.
- `--no-worktree` for a spec that lives on a card, or pasting a spec into a briefing instead of naming the card.
- Dispatching a slice with no card, so the work exists only in the chat.
- Moving a card to `review` or `done` before reading `codedeck diff <id> --stat`.
Slice parallel work by ownership: one worker owns its files end to end, and two workers in one file is a merge you will pay for. A worker starts with none of your context, so its briefing carries the goal, the files it owns, the interface it must produce, what is out of scope, and how it verifies itself. Never write "see the conversation".
