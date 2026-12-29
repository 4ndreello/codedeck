# CodeDeck

The local runtime another agent calls to run coding agents. An orchestrator hands CodeDeck a prompt and a role; CodeDeck starts the harness bound to that role, streams one normalized event format whatever the harness, and ends every run with a machine-readable result. When a role's account runs out of quota, the run can move to the next harness in that role's tiers instead of failing.

> **Process manager for coding agents**: PM2 + tmux + git worktrees + normalized events

CodeDeck is not an agent. It supervises the harnesses you already use (Claude Code, Codex, OpenCode, OMP, Antigravity and Grok) and gives the agent on top of them four guarantees:

- **Quota fallback.** Each role has up to three tiers. A `run --role` worker that hits `USAGE_LIMIT` continues on the next tier under the same session ID, and the exhausted harness goes on cooldown until the reset time it reported, or for `tiers.cooldownMinutes`. With no tier left, the session waits and continues by itself when the quota is back. Detection covers claude, codex, antigravity and opencode today. See [Role tiers and cooldowns](#role-tiers-and-cooldowns) and [Waiting out a usage limit](#waiting-out-a-usage-limit).
- **A failure contract.** A failed run ends with `session.failed` carrying `failure { code, blame, retryable }`, and `run`/`wait` exit with `0` to `3`, so the caller branches on facts instead of parsing error text. A harness that dies without a terminal frame is reported as a failure, never as a silent `completed`. See [Agent contract](#agent-contract).
- **One event stream.** Every harness's output is normalized to the same `AgentEvent` types, with the original payload kept as `raw`. See [Normalized events](#normalized-events).
- **Recovery.** Harnesses run detached from the daemon, so a daemon restart reattaches to running sessions, and a reboot or logout leaves them `interrupted` with `code: SHUTDOWN`, ready to resume with `send`. See [Daemon restart resilience](#daemon-restart-resilience) and [Power loss and resume](#power-loss-and-resume).

The [web console](#web-console) is the window a person uses to watch those runs and answer them. It is not where the work is driven.

## Calling CodeDeck from another agent

```bash
set -o pipefail

# start a worker on the harness bound to the role (bind it, with an effort, in
# `codedeck setup` first), in its own worktree
id=$(codedeck run "fix the failing tests" --role general --worktree --bg --json | jq -er .id) || exit $?

# block until it ends; prints the final session as one JSON line
codedeck wait "$id" --json
case $? in
  0) codedeck diff "$id" ;;                   # completed or stopped
  1) echo "the work failed: change the task" ;;
  2) codedeck send "$id" "continue" ;;        # harness crashed, retryable: resume, then wait again
  3) echo "infra: no tier left, daemon, worktree or shutdown" ;;
esac
```

A blocking `codedeck run --json` prints every event as NDJSON on stdout, one event per line, and exits with the same codes. `codedeck logs <id> --json` prints a session's events later as one JSON array. The wire protocol under the CLI is in [docs/protocol.md](docs/protocol.md).

## Harnesses

`codedeck run` drives these harnesses:

- **Claude Code** (`claude -p --output-format stream-json`)
- **Codex** (`codex exec --json` / app-server)
- **OpenCode** (`opencode run --format json`)
- **OMP** (`omp --mode rpc`)
- **Antigravity** (`agy -p --output-format stream-json`)
- **Grok** (`grok -p --output-format streaming-messages-json`)

The `codedeck` CLI gives all of them one interface — plus `codedeck context` and the `/use-codedeck` skill so host apps (Claude Desktop, Antigravity, Claude Code, Codex, OpenCode) can orchestrate workers without wrapping TUIs:

```bash
npx codedeck context --json
npx codedeck run "implement authentication" --agent claude --effort medium
npx codedeck run "fix the tests" --agent codex --effort medium
npx codedeck run "investigate this bug" --agent opencode --effort high
npx codedeck run "refactor this module" --agent omp --effort medium
npx codedeck run "summarize this module" --agent grok --effort high

npx codedeck ps
npx codedeck logs a83f --follow
npx codedeck show a83f
npx codedeck send a83f "add tests"
npx codedeck stop a83f
npx codedeck diff a83f
npx codedeck doctor
```

### Using `/use-codedeck` across host apps

Run `codedeck skill install` (interactive multi-select TUI, or `--target claude,antigravity,codex,opencode` / `--all`) to symlink `skills/use-codedeck` into your host skills directories (`~/.claude/skills/`, `~/.agents/skills/`, `~/.codex/skills/`, `~/.config/opencode/skills/`). When asked to orchestrate, `/use-codedeck` runs `codedeck context --json` to read your configured `setup` policy (`dispatcher`, `balanced`, `explorer`, `custom`, and `parallelism`) and coordinates headless workers via `codedeck run --role ... --bg --json`.

## Installation

```bash
npm install -g codedeck
# or
npx codedeck
```

Binary: `codedeck`

For local development:

```bash
npm install
npm run build
node dist/cli/index.js doctor
# or create a local alias
npm link
npx codedeck doctor
```

## Agent contract

Codedeck is consumed by agents as a subprocess, so failures are machine-readable:

- `session.failed` events carry a structured `failure` object:

```json
{
  "type": "session.failed",
  "error": "EPIPE: broken pipe, write",
  "failure": { "code": "HARNESS_CRASH", "blame": "harness", "retryable": true, "reason": "unhandled_rejection" }
}
```

- `blame` separates a harness crash (`harness` → retry the session) from failed
  work (`task` → fix the code) from a setup problem (`infra`).
- Account usage limits emit `failure.code = "USAGE_LIMIT"` with `blame: "infra"`,
  `retryable: true`, and an optional ISO 8601 `resetsAt` when the harness reports a
  reset time. Usage-limit detection currently covers `claude`, `codex`,
  `antigravity`, and `opencode`; `grok` and `omp` have no captured samples yet.
- The same object is hydrated on the session row: `codedeck show <id> --json`
  → `session.failure`.
- A harness death without a terminal frame is reported as `session.failed`
  (blame `harness`, retryable) — never as a silent `completed`.

### Normalized events

```ts
AgentEvent =
  | session.started | turn.started | text.delta | message | message.queued
  | tool.started | tool.completed | file.changed
  | permission.requested | permission.resolved
  | usage.updated | turn.completed
  | session.completed | session.failed | session.fallback | session.waiting | error
```

This is event schema v1, frozen: every event carries `schemaVersion: 1`, and [docs/events.md](docs/events.md) lists each type's fields, the failure codes, the exit codes and which changes would need a v2.

Every event is persisted with its original `raw` payload intact for debugging and future compatibility.

Tables:

- `sessions` — per-session state
- `events` — monotonic log `(session_id, sequence)`

### Role tiers and cooldowns

Each role binding accepts an ordered `fallbacks` list (`{ harness, model, effort? }`),
capped at 3 tiers per role (the primary binding plus up to 2 fallbacks; extra entries
are ignored in file order and reported by `codedeck doctor`). When a `run --role`
worker fails with `USAGE_LIMIT`, the daemon keeps the same session ID, working
directory, role, and name, records a `session.fallback` event (`from`, `to`,
`reason: "USAGE_LIMIT" | "COOLDOWN"`, `tier`), rotates the previous tier's logs, and
continues on the next tier.

A harness that hits `USAGE_LIMIT` enters a persistent cooldown until `resetsAt`, or
for `tiers.cooldownMinutes` (default `60`) when no reset time is reported. New role
runs skip harnesses on cooldown and emit `session.fallback` with `reason: "COOLDOWN"`.
On opencode the cooldown covers only the provider that ran out (the part of the model
before the first `/`), so a limit on `opencode-go/*` leaves `openrouter/*` available.

```json
{
  "agents": {
    "general": {
      "harness": "claude",
      "model": "claude-sonnet-4-6",
      "fallbacks": [
        { "harness": "codex", "model": "gpt-5", "effort": "high" },
        { "harness": "opencode", "model": "deepseek/deepseek-r1" }
      ]
    }
  },
  "tiers": {
    "cooldownMinutes": 60
  }
}
```

### Waiting out a usage limit

When a `run` session hits `USAGE_LIMIT` and has no tier left (or no role), it does not
fail. It goes `idle` with a `retryAt`, writes a `session.waiting` event, and continues
the same conversation one second after the reset, or after `tiers.cooldownMinutes` when
the harness named no reset. `run` and `wait` keep blocking meanwhile.

- `codedeck ps` shows `⏸ limit 05:12`, `codedeck show <id>` prints `Retry at`, and the
  Runs page shows the time.
- If another tier of the role opens first, the session moves to it.
- A limit that comes back before the agent ran any tool waits 1, 2, 4… up to 60 minutes
  more each time.
- The wait survives a daemon restart and a suspend. The machine has to be awake to
  continue: after a suspend it does so within 30 seconds.
- `codedeck stop <id>` cancels the wait. `codedeck send <id>` queues the message for
  after the retried turn; to go now, `stop` and then `send`.
- When the reset is further than `limitRetry.maxWaitHours` (default `12`) from the first
  wait, the session fails with `USAGE_LIMIT` and exit code 3.

To fail at once instead of waiting, turn it off:

```json
{
  "limitRetry": { "enabled": false, "maxWaitHours": 12 }
}
```

`open` sessions are not covered, since the harness runs in your terminal. On a temporary
`429` opencode itself sleeps without printing anything, so the session stays `working`.

### Working through the night

`codedeck night` keeps an orchestrator finding work and delegating it until a given time.
The daemon opens a new turn for it whenever it stops, so nobody has to answer anything:

```bash
codedeck night "finish the export feature" --until 07:00
codedeck night status    # state, workers, cards and the report
codedeck night stop      # close now, with the report
```

It works on the goal first, then on the project's board, and then looks through the
repository for bugs, missing tests and the like, with a card for each finding.

- What is finished, tested and reviewed arrives as a **draft** pull request, with small
  fixes grouped in one. The rest stays on the board.
- It may push branches named `feat/`, `fix/`, `refactor/`, `perf/`, `test/`, `docs/` or
  `chore/`, open draft pull requests, and install what the lockfile pins. For the sessions
  of the night, `git push` refuses any other branch, tags, deletions and rewritten history,
  `gh` only reads, opens drafts and edits pull requests, and `npm`, `pnpm`, `yarn` and
  `bun` do not publish.
- That guard sits in front of the `PATH` and stops a mistake, not an agent set on getting
  around it: the workers run without permission prompts. A git alias or hook of yours that
  pushes skips it, and so may codex under zsh, the default on macOS. There is no guard on
  Windows. So protect the default branch on GitHub too. Adding a dependency, deploying and
  the like are forbidden by the prompt only.
- At the start it checks that a push and `gh` work from the daemon, and warns you if not.
- Workers that write do it in worktrees of their own, never in your checkout.
- The only brake is the time. When it comes, the orchestrator gets one last turn for the
  report, and 30 minutes later everything still running is stopped. `codedeck stop <id>`
  on the orchestrator cuts it all at once.
- The report is the notes of the night card, which ends up in `review`.
- It uses the `orchestrator` role chosen in `codedeck setup`, with its fallbacks, and
  waits out usage limits as described above.
- The night survives a daemon restart, but a daemon that dies stays down until a command
  starts it. `codedeck service install` brings it back on Linux. Keep the machine awake.

### Exit codes (`codedeck run`, `codedeck wait` and `codedeck logs --follow`)

| Code | Meaning |
|------|---------|
| 0 | session completed or stopped |
| 1 | task failed — the agent's work failed; retrying unchanged won't help |
| 2 | harness crashed (EPIPE, signal, unhandled rejection) — retryable |
| 3 | infra — `USAGE_LIMIT` (when no fallback remains and the wait is off or too long), daemon, worktree, spawn, or usage errors; `interrupted` sessions after power loss |

Every command exits 3 on a usage error (bad option, missing argument, unknown
command) or an unexpected error.

`run` blocks and follows events by default. `run --bg` starts the session,
prints its session object or ID, and exits without waiting. `--detach` remains
accepted as an alias for `--bg`.

`wait <id>` blocks without printing the event stream, then prints one terminal
result. `wait --json` prints the final session object as one JSON line. Closing
the terminal or pressing `Ctrl+C` detaches the waiter; it does not stop the
session.

### Daemon restart resilience

Harness processes run detached from the daemon and write stdout/stderr to
per-session files under `~/.codedeck/logs/`. A daemon restart therefore does
not close the harness output pipe, send `EPIPE`, or apply pipe backpressure.

On startup the daemon checks each active session's persisted PID. If the
process is still alive, it reattaches to the session log from the stored byte
offset and keeps the session `working`; it does not mark the session
`orphaned` or spawn a duplicate harness. If the process finished while the
daemon was down, the new daemon drains the log, records any terminal event,
and synthesizes a structured failure when the harness left no terminal frame.

`codedeck stop <id>` also falls back to the persisted PID, so stopping a
reattached session works even when no in-memory process handle exists.

### Power loss and resume

A `poweroff`, `reboot`, or logout sends the daemon `SIGTERM`/`SIGHUP`. The
daemon drains running sessions best-effort (a few seconds, no root) and marks
each active session `interrupted` with a `session.failed` event carrying
`failure: { "code": "SHUTDOWN", "blame": "infra", "retryable": true }` —
never a silent `completed`.

- `codedeck ps` shows interrupted sessions with `⏻`; `codedeck show <id> --json`
  exposes `session.failure.code = "SHUTDOWN"`.
- `codedeck wait <id>` on an interrupted session returns immediately with exit 3.
- Resume is explicit: `codedeck send <id> "continue"` reopens the turn with
  `--resume <nativeId>` in the same `cwd`/`worktree`. Sessions without a
  resumable harness id are rejected with `CAPABILITY_NOT_SUPPORTED`.
- The drain runs on `SIGTERM` and fits the stop timeout systemd gives the
  session before `SIGKILL`. The daemon holds no `systemd-inhibit` lock, so it
  never delays poweroff or suspend. `codedeck doctor` reports the user unit
  under `Power`. No setup step or privileged install is required or promised.

### Session object

```ts
Session {
  id: string          // e.g. a83f0123456789ab (CodeDeck)
  nativeSessionId?    // internal harness id
  agent: "claude" | "codex" | "opencode" | "omp" | "antigravity" | "grok"
  status: "starting" | "working" | "needs_input" | "idle" | "completed" | "failed" | "stopped" | "orphaned" | "interrupted"
  cwd, worktree, branch, repository, baseCommit
  pid, usage, createdAt, updatedAt
}
```

`nativeSessionId` is an internal detail. Users only see the CodeDeck ID.
The CLI displays the first eight characters of a CodeDeck ID.

## Commands

| Command | Description |
|---------|-------------|
| `npx codedeck open [role] [--no-bypass] [--no-theme] [--no-pty] [-- <claude args>]` | Open an opinionated Claude Code session with the CodeDeck plugin loaded |
| `npx codedeck setup` | Choose the harness and model each agent should run on |
| `npx codedeck doctor` | Check Node, Git, harnesses, daemon, and database |
| `npx codedeck run "<prompt>" [--agent <id>] [--model <m>] [--effort <level>] [--role <r>] [--name <n>] [--worktree] [--bg|--detach]` | Start a session; blocks and follows logs by default |
| `npx codedeck wait <id> [--json]` | Wait for a session to reach a terminal state without polling |
| `npx codedeck ps [--all] [--json]` | List recent sessions |
| `npx codedeck show <id> [--json]` | Show session details |
| `npx codedeck logs <id> [--follow] [--json] [--raw]` | Show normalized events (the newest 1000; `--follow --json` streams NDJSON) |
| `npx codedeck send <id> "<msg>"` | Continue a session (new turn) |
| `npx codedeck stop <id>` | Graceful interrupt → SIGTERM → SIGKILL |
| `npx codedeck diff <id> [--stat] [--json]` | Git diff against base commit |
| `npx codedeck ui [--host <addr>] [--port <n>] [--no-open]` | Open the local web console |
| `npx codedeck review [--port <n>] [--no-open]` | Open a local review of the current git changes |

## Worktrees

```bash
npx codedeck run "implement oauth" --worktree --effort medium
# creates ~/.codedeck/worktrees/<repo-hash>/<session-id>
# branch: ra/<slug>-<session-id>
```

The driver receives the worktree as `cwd`. Isolation is the responsibility of CodeDeck, not the harness.

Global config: `~/.config/codedeck/config.json` or `~/.codedeck/` (fallback)

```json
{
  "defaultAgent": "claude",
  "worktree": true
}
```

`codedeck usage` and the Usage page break usage down by project: the `owner/repo` of the repository's git remote (`origin`, else its first remote), so the main checkout and every worktree of it, CodeDeck's or your own, count as one project with no configuration. A repository without a remote, or a directory outside git, is named after its repository or working directory. `projectAliases` overrides that: a session whose repository, cwd or worktree path, or its `owner/repo`, contains any `match` string is counted under `name`, which merges several repositories, or names one that has no remote. Each of those is checked on its own, with `/` as the separator on Windows paths too, so `acme/` matches `C:\src\acme\web` and every `acme/...` remote. Entries are tried in order and the first match wins; an entry that is not a `name` string with a list of non-empty `match` strings is ignored, and `codedeck doctor` lists each one it ignored. `codedeck usage --current` filters by the project of the directory it runs in, so from any worktree it shows the whole repository; a directory without a remote is filtered by its path.

```json
{
  "projectAliases": [
    { "name": "storefront", "match": ["storefront", "shop-web"] },
    { "name": "billing", "match": ["billing-api"] }
  ]
}
```

A worktree session's path is matched without the `~/.codedeck/worktrees/` root, so its `<repo-hash>` segment can be a `match` string too.

## Windows

CodeDeck runs natively on Windows, next to the harnesses installed there. `codedeck open claude` also needs Git for Windows, because Claude Code runs its hooks and status line in Git Bash.

Three things differ from Linux and macOS:

- Windows ends every process at logoff or shutdown without a warning, so CodeDeck finds out at the next start. A run that was cut off then shows as `interrupted`, and `codedeck send <id> "<msg>"` or auto-resume continues it.
- `codedeck stop` ends the harness and everything it started at once. There is no graceful step.
- If the daemon alone dies while an agent is still working, the new daemon cannot follow that agent again, and the session shows as `orphaned`.

## Web console

The console supervises what the runtime is doing: it shows runs started by any caller, agent or person, and lets you answer or stop them. It adds nothing a caller needs; everything on it goes through the same daemon protocol the CLI uses.

`codedeck ui` opens on **Now**, the list of what needs you: a worker that ended on a question, a run that finished with changes to review, a session that failed or was interrupted. Each item is handled on the page:

- **Reply** answers a worker's question; the answer goes to the session as its next turn (`session.send`).
- **Retry** sends a failed or interrupted session a message to continue from where it stopped.
- **Stop** stops a running worker. Sessions started with `codedeck open` are shown but not controlled from the page.
- **Dismiss** takes an item off the list without touching the session.

**Runs** lists every run with its tree of workers, what each one is doing and its last events; a run or a worker has its own link (`/runs?run=<id>&session=<id>`). **Review**, **Usage** and **Setup** sit in the same sidebar. The pages poll the daemon every two seconds and load nothing from another origin; the Inter and JetBrains Mono fonts ship in the package.

The console listens on `127.0.0.1` by default, and its pages open at `http://codedeck.localhost:<port>` (7777 unless `web.port` says otherwise). A browser sends a cookie set for `127.0.0.1` or `localhost` to every server on that host, whatever the port, so any other local server you visit (a dev server, a tool's web page) would get the console's session token. A cookie set for `codedeck.localhost` goes to no other server. Chrome, Edge and Firefox resolve every `*.localhost` name to loopback by themselves, and so does `curl`. A browser that asks the system resolver instead (Safari may) needs one line in `/etc/hosts`: `127.0.0.1 codedeck.localhost`.

An old `http://127.0.0.1:<port>`, `http://[::1]:<port>` or `http://localhost:<port>` bookmark still works: the page answers with a redirect to the same path on `codedeck.localhost`, token link included, and expires the cookie an older console set on the old address. The token moved to a new file, `~/.codedeck/console-token`, so the one the old cookie carries no longer opens anything, and the first visit asks for `codedeck ui` once. To retire the token again, delete that file; the next console that starts writes a new one.

What this closes is a local server that merely receives the cookie. A local server that sets out to get it can still send the browser to `codedeck.localhost` on its own port, since cookies ignore the port; the console only guards against that for servers that do not know its name.

Set `web.host` in `config.json` to an IPv4 or IPv6 address to bind another interface, such as a Tailscale address:

```json
{
  "web": {
    "host": "100.101.102.103"
  }
}
```

`web.host` accepts IP addresses only. `codedeck ui --host <addr>` explicitly binds that address for the launch. The CLI sends it as `host` to `web.ensure`; without the flag, it sends the resolved config value as `preferredHost`. The daemon passes the selected address to the child as `--host <addr>`. An explicit host change restarts the child. A preferred host moves a child started for a preferred host or with no host request, and never moves a child started for an explicit host. If both host fields are absent, the supervisor reuses a running child at any address and starts a new child on `127.0.0.1`.

Warnings and alternate links use the bind address reported by the running child, so a retained explicit bind remains visible even when it differs from `web.host`.

For a specific bind address, the console accepts that address in the request `Host` with the exact console port, even when it is missing from the system's interface list. Other accepted hosts on non-loopback binds are current interface IPs, the exact `os.hostname()`, and Tailscale MagicDNS names in the form `<hostname>.<label>.ts.net`, with one or more labels allowed. Names such as `<hostname>.evil.com` are rejected. The default `127.0.0.1` bind accepts only `codedeck.localhost`, `127.0.0.1` and `localhost`, and serves pages on `codedeck.localhost` alone.

## Architecture

```
codedeck CLI
  │ IPC (Unix Socket, NDJSON)
  ▼
CodeDeck Daemon
  ├── Session Store (SQLite)
  ├── Event Store (SQLite)
  ├── Process Manager
  └── Driver Registry
        ├── ClaudeDriver (stream-json)
        ├── CodexDriver (exec --json)
        ├── OpencodeDriver (run --format json)
        ├── OmpDriver (rpc)
        ├── AntigravityDriver (-p --output-format stream-json)
        └── GrokDriver (-p --output-format streaming-messages-json)
```

The daemon owns the sessions. The CLI only follows events — closing the terminal does not kill the agent.

## Stack

- TypeScript / Node.js
- SQLite (`node:sqlite` — `DatabaseSync`)
- Unix Domain Socket for IPC
- Git worktrees for isolation

## Login service

On Linux with systemd user services, `codedeck service install` writes and enables a user unit for the daemon. It starts at your next login. Run `codedeck service uninstall` to disable and remove it.

The service daemon does not inherit your shell environment; only `PATH` is captured when you install it. To pass variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `CODEX_HOME` to harnesses, define them in `~/.config/environment.d/*.conf` so they enter the systemd user environment when its manager starts.

Auto-resume is off by default. Set this at `~/.config/codedeck/config.json` and the daemon, when it starts, sends one continue turn to each `run` session that a shutdown interrupted within the last `maxAgeHours`. The turn asks the agent to inspect `git status` and `git diff` first, since the interrupted turn may have left work half done:

```json
{
  "autoResume": { "enabled": true, "maxAgeHours": 24 }
}
```

## Open (Deprecated)

> **Deprecated:** Prefer orchestrating directly from your host app (Claude Desktop, Antigravity, Claude Code) via `/use-codedeck` + `codedeck context` and dispatching workers with `codedeck run --role <role>`. `codedeck open` remains available temporarily during migration.

`open` is for a person working in a terminal, not for a calling agent: it starts an interactive harness session with a role contract loaded. Runs that another agent drives go through `codedeck run`.

`codedeck open` launches a session on the harness bound to the role in `codedeck setup`: Claude Code with the CodeDeck plugin, an appended system prompt, Opus 4.8 at `xhigh` effort, and permissions bypassed; or the opencode TUI with the role contract injected, `--auto` on, and a stock look. Nothing is written to `~/.claude/` or `~/.config/opencode`; everything loads for that session only.

```bash
npx codedeck open              # asks which role, defaults to general
npx codedeck open reviewer     # straight into a role
npx codedeck open -- --add-dir ../other-repo   # anything after -- goes to the harness verbatim
```

On opencode the model must be `provider/model`, `--resume` resumes a native session id, and `--worktree` warns and continues without isolating. There is no opencode theme yet: `--no-theme` is accepted and changes nothing.

Four roles. Each is an agent file in the plugin, and the restriction is a tool denylist rather than an instruction:

| Role | Can write? | Can dispatch? | For |
|------|-----------|---------------|-----|
| `general` | yes | yes | ordinary work, done here |
| `orchestrator` | no `Edit`/`Write` | yes | building by spreading the work, proving it with `codedeck diff` |
| `auditor` | no `Edit`/`Write` | yes | reviewing a scope too large for one pass, sliced by dimension |
| `reviewer` | no `Edit`/`Write` | no | one pass, no fan-out, says what it did not cover |

The denylist holds even with permissions bypassed: measured from the session's `init` event, a denied tool is missing from the session's toolset with `--dangerously-skip-permissions` as without it. It is a denylist and not an allowlist because an allowlist also hides every MCP server, skill and deferred tool you have installed. Those stay available on every role, including MCP tools that write outside the repo. It is not a sandbox either: every role keeps `Bash`, `general` included, so the three that lose `Edit` and `Write` can still write by redirection, and the rest of the boundary rests on the prompt.

Two things worth knowing before you edit an agent file. `--agent` layers on top of Claude Code's own system prompt rather than replacing it, and an agent file with no `tools:` or `disallowedTools:` key is unrestricted, which is how `general` keeps `Edit` and `Write`. And a `tools:` allowlist drops every MCP tool and skill, which is why the roles deny instead. Both are measured in [docs/harness-behaviour.md](docs/harness-behaviour.md).

`codedeck run --role <role>` gives a worker the same contract. `--agent` is Claude's flag and no other harness has it, so there the role body is prefixed to the prompt instead, frontmatter stripped. The text travels; the denylist does not, so a codex or opencode worker is held to the role by prose alone.

Bind `reviewer` to codex with an effort in `codedeck setup`, then run it:

```bash
npx codedeck run "review the diff on this branch" --role reviewer
```

`--no-bypass` drops the bypass flag, `--no-theme` keeps the status line but drops everything else the look changes, `--no-pty` opts out of the session naming itself, and `--model`/`--effort`/`--resume`/`--worktree` override the defaults. Interactive opens ask about a worktree when neither `--worktree` nor `--no-worktree` is set.

### What the session looks like

`open` hands Claude Code a settings payload built at launch, not a file on disk. It carries five things: the `codedeck-ultra` theme, the fullscreen renderer, a spinner vocabulary of its own, CodeDeck's tips in place of the built-in ones, and a startup line naming the role, the model, the effort and whether permissions are bypassed. The status line under the prompt reads `<role> · <project>/<branch> · ctx <remaining> · <tokens> tok · run $<cost>` (or `$<cost>` for local usage), showing only the branch when it matches the project name or `worktree-<project>`, and dropping any field the session cannot answer.

The payload is generated rather than shipped because of `${CLAUDE_PLUGIN_ROOT}`. Claude Code expands it only for hooks declared in a plugin's `hooks/hooks.json`, never for `statusLine.command`, and the failure is silent: no status line, no error, not even under `--debug`. `open` knows the real plugin directory, so it writes the resolved path.

`--no-theme` is the way out of all of it. It keeps the status line and hands back the stock renderer, palette, spinner and tips.

### The session names itself from the first prompt

Every session on a repo used to open as `CodeDeck · <project> · <role>`, which is the only name available at launch: the prompt does not exist yet. So `open` renames the session once the prompt does exist, and the name reaches the `/resume` picker and the Claude app instead of only the status line.

Claude Code changes a live session's name through `/rename` and nothing else. The `rename_session` control request needs an SDK stdin or a device-signed Remote Control bridge, and the title record in the transcript is re-read on re-stamp rather than watched — neither is reachable from a hook. What is left is typing it, so `open` runs the session under a pty of its own: `script(1)` allocates it, a shim inside it keeps the window size right, and `plugin/hooks/session-name.sh` writes the first prompt's slug next to the session file for the wrapper to type. The keystrokes are per harness (`src/open/injection.ts`), so a harness with no command CodeDeck has probed gets no pty and nothing typed.

`--no-pty`, or `"pty": false` in the config, keeps the plain spawn. So does anything the pty needs and cannot have: Windows, no `script(1)`, a launch that is not attached to a terminal, or a `-p`/`--print` run with no TUI to type into. The session opens either way; only the rename is lost.

A launch carrying `-p`/`--print` answers once and exits, so it never asks anything. Checking for a terminal is not enough on its own, since a pty gives a TTY to scripts and CI runners alike.

### Choosing a harness and model per agent

Launching never asks. Which harness and model each of the four agents should run on is a question worth answering deliberately, not one to greet someone with, so it lives in its own command:

In an interactive terminal, setup opens the local web console in your browser:

```bash
npx codedeck setup # opens the setup web console
```

The frozen terminal wizard remains available with `--tui`:

```bash
npx codedeck setup --tui
```

```
  ╔═╗╔═╗╔╦╗╔═╗╔╦╗╔═╗╔═╗╦╔═
  ║  ║ ║║║║╠═ ║║║╠═ ║  ╠╩╗
  ╚═╝╚═╝═╩╝╚═╝═╩╝╚═╝╚═╝╩ ╩

  reviewer  ~  agente 3 de 4

  filtrar: sonnet
    claude-sonnet-4-6    claude
  › opencode/claude-sonnet-4-6    opencode
    zai-coding-plan/claude-sonnet-4-6    opencode
    4 de 731   move ^ v   Enter escolhe   ^G pula   ^C sai
```

One screen per agent, and the list on it is every model of every installed harness at once, grouped by harness. A single Enter answers both halves: `reviewer` becomes `codex:gpt-5.6-luna`, `general` stays on claude. The axis used to run the other way, one screen per harness, which answered a question nobody asks (what codex should run, in the abstract, when nothing says who is running it).

Typing filters as you go, which is the answer to opencode alone proxying some 600 ids: nothing is capped and nothing is hidden. With the filter empty the list is grouped by harness with a count per group, and the agent's current binding is pinned to the top and marked `atual`. Turn a filter on and both markings give way to the harness, which moves to the end of every row. With nothing saved yet the pin is the default declared by `defaultAgent`'s harness, and only the claude and codex drivers declare one, so a config pointing at opencode or omp pins nothing rather than dress an alphabetical accident up as a recommendation.

`^G` skips an agent and leaves its saved binding alone. `^C` walks out and writes nothing. Esc does neither, on purpose: it takes half a second to resolve and a fragmented arrow key arrives looking exactly like it.

An id the catalog does not list can still be typed, with its harness as a prefix:

```
  filtrar: codex:gpt-5.7
  › usar "gpt-5.7" em codex
```

The prefix is required, because a bare id names half a binding and there is no honest way to guess the other half. Enter asks once to confirm, and a second Enter writes it.

The catalog is cached for four hours. `codedeck setup --refresh` rediscovers it when the web console opens. Add `--tui` to use the frozen terminal picker instead.

`codedeck run --role reviewer "<prompt>"` uses `reviewer`'s binding for both the harness and model. Every harness except opencode also needs effort from the binding or `--effort`; the flag overrides a bound effort. Opencode has no effort channel. If you pass a conflicting `--agent` or `--model` with a bound role, CodeDeck ignores it and prints a warning. Use `codedeck setup` to change the pairing. Without a role binding, `--agent` and `--model` still choose the harness and model, whether you omit `--role` or use an unbound role.

Without a role binding, explicit flags take precedence over the defaults. If `--agent` is omitted, the harness comes from `defaultAgent`, then claude. If `--model` is omitted, the model comes from `models[harness]`, then `defaultModel`, then whatever the driver picks for itself. An unbound role, including one skipped in setup, prints a warning and uses this selection path.

## Spikes

Validates each harness in isolation before abstractions:

```
spikes/claude.ts
spikes/codex.ts
spikes/opencode.ts
spikes/omp.ts
```

Run with:

```bash
npx tsx spikes/claude.ts
```

Each spike proves: detect, start, prompt, events, nativeSessionId, completion, interrupt, resume, stderr, and cleanup.

## Development

```
src/
  cli/       → commander, commands (run/ps/show/logs/send/stop/diff/doctor)
  core/      → driver interface, session, events, capabilities, errors
  drivers/   → claude / codex / opencode / omp
  daemon/    → daemon, ipc (Unix socket), process-manager, protocol
  store/     → SQLite (sessions, events)
  git/       → repository, worktree, diff
  config/    → paths, config
  utils/
```

Build:

```bash
npm run build
npm test
```

## Definition of Done (first release)

```bash
cd example-project
npx codedeck doctor
npx codedeck run "find one improvement and implement it" --agent claude --worktree --bg --effort medium
npx codedeck run "find one improvement and implement it" --agent codex --worktree --bg --effort medium
npx codedeck ps
npx codedeck wait <claude-session>
npx codedeck logs <claude-session> --follow
npx codedeck show <codex-session>
npx codedeck diff <claude-session>
npx codedeck diff <codex-session>
npx codedeck send <claude-session> "run the tests before finishing"
npx codedeck stop <codex-session>
```

Those commands work the same way for every harness `run` starts. `open` launches Claude, Codex and OpenCode.

## Security

- Does not store API keys/tokens — uses harness authentication.
- Raw events may contain sensitive data (documented).
- Does not silently modify user configuration.

## License

MIT
