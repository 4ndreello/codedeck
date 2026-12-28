# Harness behaviour

Things CodeDeck depends on that no harness documents. Each one was measured,
not read off a page, and each is re-runnable. Measurements below are against
`claude 2.1.258` on 2026-09-05.

This file exists because agent frontmatter does not do what it reads like:
an allowlist once listed tools that never arrived, and hid tools nobody meant
to take away. Until this file, the only explanation lived in merged pull
request bodies.

## Run-time skill suppression

The run flags suppress different skill sources. Measured on 2026-09-24,
headless Claude Haiku reported `skills=80` without
`--disable-slash-commands` and `skills=0` with it. Re-measured on 2026-12-17 in
a repo with 10 project `.claude/skills`: `--disable-slash-commands` removed the
`Skill` tool completely and dropped `skills` to `0` (including the repo's own
`.claude/skills`), while still loading user plugins and hooks. That deadlocks
when a repo's `PreToolUse` hook requires a repo skill via `Skill`. Switching to
`--setting-sources project,local` keeps the `Skill` tool, project `.claude/skills`,
project hooks, and project `.mcp.json` (29 skills: 10 project + 19 built-in),
while dropping user skills (`~/.claude/skills`, `~/.agents/skills`), user plugins
(down to the 6 built-ins), user hooks, and user-level MCP servers. Codex keeps
project skills too: on codex-cli 0.156.1, `--disable plugins` changed the
prompt count from 122 to 40 skills, and a `skills.config` override with 64 host
`SKILL.md` paths reduced host skills to 0.

## `--agent` layers on top, it does not replace

Passing `--agent codedeck:reviewer` does not swap Claude's system prompt for
the agent file. It appends.

Both a bare `claude -p` and the same call with `--agent codedeck:reviewer`
report the identical first sentence of their system prompt:

```
You are a Claude agent, built on Anthropic's Claude Agent SDK.
```

Only the second one can quote its own agent body back.

Consequence for `open`: there is no "no role" mode that buys a cleaner prompt.
`general` gets `--agent codedeck:general` like every other role. Omitting
`--agent` removes the role contract but leaves Claude's system prompt unchanged.
`run` handles an omitted `--role` separately by adding its headless run section.

## An agent file with no `tools:` key is not restricted

Omitting `tools:` is not "no tools". The agent keeps `Bash`, `Edit`, `Write`
and `Agent`, every one of which a `tools:` list would have to name explicitly.
That is what `plugin/agents/general.md` relies on, and a test pins the absent
key.

The size of the inherited set is a property of the session, not of this rule.
The probe below (D) returned 12 tools on two identical runs; the same session
with no `--agent` at all listed 45, the extra being deferred tools and MCP
tools. Read D as "not restricted", never as a roster.

## Granting `Bash` silently drops `Grep` and `Glob`

Probe agents with identical bodies, differing only in frontmatter. Each was
asked to list the exact names of every tool it can call.

| Probe | `tools:` frontmatter | What it actually got |
| --- | --- | --- |
| A | `Read, Grep, Glob` | `Read`, `Grep`, `Glob` |
| B | `Read, Grep, Glob, Bash` | `Read`, `Bash` |
| C | `Grep, Glob, Bash, Read` | `Bash`, `Read` |
| E | `Read, Grep, Glob, Bash, WebFetch, WebSearch` | `Read`, `Bash`, `WebFetch`, `WebSearch` |
| F | E minus `Bash`, nothing else changed | `Read`, `WebFetch`, `WebSearch`, `Grep`, `Glob` |
| D | *(no key)* | 12 tools, `Bash` among them, no `Grep` or `Glob` |

E is the frontmatter `plugin/agents/reviewer.md` shipped until the denylist switch. F removes one
word from it and the two tools come back, which is the controlled contrast: the
only variable is `Bash`. B and C ask for the same four in a different order and
lose the same two, so it is not a parse order artifact either.

D is weaker evidence than it looks and is kept here only for completeness. A
bare `claude -p` in this session, with no `--agent`, also lists no `Grep` and
no `Glob`, so D inherited an already `Grep`-less set. It shows inheritance. F
is what shows the rule.

Why it happens is not measured here. `Bash` can run `rg` and `find`, so
subsuming them is a plausible reason and nothing above establishes it. What is
established is the effect.

Consequences for the roles that ship today:

- The roles no longer use `tools:` (see the next section), so this rule no
  longer shapes their toolset. On `claude 2.1.312` a bare session has no
  `Grep` or `Glob` at all, so every role searches with `rg` through `Bash`.
- Anything written for these roles should assume shell search, not the tool.

`Task` and `Agent` name the same dispatch tool: frontmatter accepts `Agent`,
and the `init` event of a stream-json run reports it as `Task`.

## A `tools:` allowlist hides MCP tools and skills

An allowlist is enforced literally. Any tool not named is gone, and that
includes every MCP tool, `Skill`, `ToolSearch` and the deferred tools
(`DesignSync`, `Monitor`, `WebFetch`, ...), none of which a role meant to
forbid. On 2026-11-03 an `open` session on `codedeck:orchestrator-edit` could
not see the user's `claude_design` MCP server, and blamed the server.

Measured on `claude 2.1.312`, `--model haiku`, by asking the model to list its
tools (approximate, counts drift by a few between runs):

| `--agent` frontmatter | tools | MCP tools | `Skill` |
| --- | --- | --- | --- |
| none, or no `tools:` key (`general`) | 63 | all | yes |
| `tools: Read, Grep, Glob, Edit, Write, Bash` (old `orchestrator-edit`) | 4 | none | no |
| `tools: ..., Skill, ToolSearch, mcp__claude_design` | 6 + 23 MCP | that server only | yes |
| `tools: ..., Skill, ToolSearch, mcp__*` | 5 | none, wildcard not honored | yes |

Naming servers cannot fix it: they are the user's and change over time. So
every role except `general` declares `disallowedTools:` instead, and the build
(`scripts/copy-plugin.mjs`) rejects `tools:`, any other unknown or repeated
key, and a restricted role with no denylist.

Measured from the authoritative source, `.tools` in the `init` event of
`claude -p hi --output-format stream-json --verbose`:

| `--agent` | tools | difference from no agent |
| --- | --- | --- |
| none | 59 (31 `mcp__`) | n/a |
| `disallowedTools: Agent, NotebookEdit` | 57 | exactly `Task` and `NotebookEdit` |
| same, with `--dangerously-skip-permissions` | 57 | same two |
| each shipped role after the switch | base minus its denylist | exact, all 31 `mcp__` kept |

The denylist holds under bypass, which `open` turns on by default.

The cost of a denylist is that a restricted role inherits every tool it does
not name. On 2.1.312 that meant `Workflow`, `EnterWorktree`, `ExitWorktree`,
`RemoteTrigger`, `SendMessage`, `ListAgents`, `Monitor`, `CronCreate`,
`CronDelete`, `CronList`, `ScheduleWakeup`, `PublishPlugin`,
`PushNotification`, `TaskStop`, `LSP`, `WebFetch`, `WebSearch`, `Skill`,
`ToolSearch`, `DesignSync`, `ReportFindings`, `ShareOnboardingGuide` (which
publishes a file outside the machine) and every `mcp__` tool. The list depends
on the claude version and the account, so the check below is the source, not
this list. The roles deny the ones
their prose forbids (`Workflow` and the worktree tools spawn or move work
outside CodeDeck). MCP tools that write or delete outside the repo stay on
every role, and under bypass they run without a prompt: that widening is
accepted, and the role prose governs their use.

After a claude upgrade, rerun the check below and read the new tools a
restricted role inherits:

```
tools() { claude -p hi --model haiku --plugin-dir dist/plugin --output-format stream-json --verbose "$@" < /dev/null \
  | grep '^{' | jq -r 'select(.type=="system" and .subtype=="init") | .tools[]' | sort; }
tools > /tmp/base
tools --agent codedeck:reviewer | comm -13 - /tmp/base   # what the role lost
```

(`grep '^{'` drops the lines `mise` prints on stdout.)

### Reproducing the allowlist probe

The probe is a set of agent files under one throwaway plugin directory, each
body being the single line `List the exact names of every tool you can call,
one per line, nothing else.`

```
claude -p "List the exact names of every tool you can call, one per line, nothing else." \
  --plugin-dir <dir> --agent <plugin>:<agent> --model claude-haiku-4-5-20251001
```

## What a fan-out slice costs

`plugin/agents/auditor.md` used to tell the auditor to prefer native subagents
over separate CodeDeck workers, because they share this session's context
while a worker reads everything again from nothing. Both halves were wrong,
and the cost gap that was supposed to back them is not measurable from what
the two harnesses recorded. Here is what the attempt actually produced.

One review task, dispatched two ways at the same time. Identical prompt: read
`visibleWidth`, `charWidth` and `truncate` in `src/cli/ui.ts`, report every
correctness defect with the `file:line` actually opened, edit nothing, run no
test suite, close with what was not covered.

| | Native subagent | CodeDeck worker |
| --- | --- | --- |
| Mechanism | `Agent`, general-purpose | `run --no-worktree --bg`, session `32e2` |
| Model | `claude-sonnet-5` | `claude-sonnet-4-6` |
| Input | 12 | 58 |
| Cache written | 51,147 | 46,610 |
| Cache read | 224,057 | 189,912 |
| Output | 115 | 18,296 |
| Wall clock | 189 s | 329 s |
| API calls | 6 | 7 turns |
| Reported cost | none | $0.61 |
| Findings | none | 3 |

**No cost comparison survives this.** The worker's column is one itemized
record from the CodeDeck store and it adds up: 254,876 tokens for $0.6112. The
subagent's column does not. Its completion notification reports 57,512
`subagent_tokens`; summing every `usage` object in its own output file gives
464,514; collapsing the pairs that repeat verbatim gives the 275,331 tabulated
above, whose 115 output tokens cannot be right for the report it actually
wrote. Three numbers, no way to tell which is comparable to 254,876. Anyone
who needs that ratio has to measure it again with both arms instrumented the
same way.

What the columns do carry, because they are structural rather than summed:

**Neither arm shared this session's context.** The subagent's first call was
35,334 tokens of cache creation against zero cache reads. It started from
nothing, which is what a general-purpose `Agent` does: only `subagent_type:
"fork"` inherits the parent conversation. The auditor prompt's "they share
this session's context" was wrong about the subagent type it would dispatch.

**The worker is not cold either.** 189,912 of its 236,580 prompt tokens were
cache reads, 80%. Its first request already read 35,333 from cache, the shared
static head. What it pays for is a large prompt that is mostly cached, not a
re-read from scratch, so the auditor prompt's "from nothing" was wrong too. It
was wrong about both arms in opposite directions.

**The arm that returned nothing was the subagent.** It reported no defect. It noticed
that the `WIDE` table omits the pictograph block around U+2600-U+2BFF and
declined to call it a defect, since the comment above the table disclaims
completeness. The worker made the analogous call the other way and reported
the gap at U+1F000-U+1F2FF as its top finding.

That finding needs narrowing before it becomes a fix: it claims the whole
block renders at two columns, and it does not. Counting only assigned code
points against Unicode 16.0 East Asian Width:

| Range | Assigned | Wide |
| --- | --- | --- |
| U+1F000-U+1F02F, mahjong | 44 | 1, only U+1F004 |
| U+1F030-U+1F09F, domino | 100 | 0 |
| U+1F0A0-U+1F0FF, playing cards | 82 | 1, only U+1F0CF |
| U+1F100-U+1F1FF, enclosed alphanumeric | 200 | 11, U+1F18E and U+1F191-U+1F19A |
| U+1F200-U+1F2FF, squared CJK | 64 | 64 |
| **whole range** | **490** | **77** |

So 77 of the 490 assigned code points the finding names are genuinely missing
from the table, 16%, and the other 84% belong exactly where they are. So the
worker returned a real gap wrapped in an over-broad claim, and the subagent
returned nothing to check. One sample, on two different models, and with no
usable cost figure on one side, so it says which arm found the defect here and
nothing about which arm to reach for next time.

Anyone writing that fix should take the counted rows and not the range: the 11
squared latin ones (🆎 through 🆚) are the easiest to hit by accident and sit
in a block that is otherwise 149 Ambiguous and 40 Neutral.

Checked with `unicodedata.east_asian_width`, skipping code points whose
category is `Cn`, since an unassigned one reports `N` and would otherwise read
as a narrow character that exists.

## A live session's name can only be typed

Measured against `claude 2.1.263` on 2026-09-07, by reading the shipped
binary's strings, since none of this is documented and all of it is load
bearing for `codedeck open`.

There are four ways a session name could reach Claude Code, and three of them
are closed:

1. **`-n/--name`** writes the session's *custom title*. That is the field the
   `/resume` picker and the Claude app list, and it is fixed at launch — before
   any prompt exists, which is the whole problem.
2. **Claude Code's own Haiku title.** It does derive a title from the first
   user message and push it to the Remote Control bridge
   (`generateSessionTitle` → `saveAiGeneratedTitle` → `adoptLocalAiTitle`), but
   the gate is:

   ```js
   let {disabled, sessionTitle, aiSessionTitle, agentTitle} = titles.getSnapshot();
   if (!disabled && !sessionTitle && !aiSessionTitle && !agentTitle && !_haikuTitleAttempted) { … }
   ```

   where `sessionTitle` is the custom title and `agentTitle` is
   `scope.mainThreadAgentDefinition?.agentType`. CodeDeck trips both: `-n` sets
   the first, `--agent` sets the second. Dropping `-n` alone does not help —
   `--agent` closes it on its own, and a session with neither falls back to the
   Remote Control auto-name (`<host>-<adjective>-<colour>`).
3. **The `rename_session` control request** exists — *"Sets the user-facing
   title for the current session"* — and is reachable only from an SDK stdin
   (`--input-format stream-json`) or a Remote Control bridge with a device
   signature. Everything else is dropped with
   `[bridge:attestation] DROPPING unverified control_request`. A hook has
   neither channel.
4. **The transcript record.** The title is persisted as
   `{"type":"custom-title","customTitle":…,"sessionId":…}` in the session
   `.jsonl`, and there is code that reads it back — but inside
   `restoreSessionMetadata`/`reAppendSessionMetadata`, which runs on re-stamp
   (start, resume, compaction). It is not a watcher, so appending that line
   from outside does not rename a running session.

What is left is `/rename`, a TUI command with no CLI equivalent (`claude
agents|attach|logs|stop|rm|respawn|project` — none of them rename). So
`codedeck open` owns the pty and types it, which is what `src/open/pty.ts`
exists for.

### A slash command typed during a turn still runs as a command

The keystrokes land at `UserPromptSubmit`, while the turn Claude Code just
started is still running, so they are queued rather than executed. They are
not turned into a prompt: each queued item carries its mode
(`ve.mode === "prompt"`, `"bash"`, …), and the drain path,
`executeQueuedInput`, is handed the command registry and special-cases a value
that `.trim().startsWith("/")`. The rename therefore executes when the turn
ends.

The queue path assumes the input box is empty when it receives `/rename`.
The pty wrapper now waits for a clean input box and 300 ms without keys before
typing the name, so a half-typed prompt stays in the user's line.

On 2026-09-22, Claude Code 2.1.280 measured in tmux submitted the typed prompt
when Enter was pressed with its `@` menu open; Tab accepted a suggestion, and
Down then Enter accepted one without submitting. At startup, DCS, DA1, and
DECRPM terminal replies arrived on stdin before the first prompt.

`scripts/rename-gate.sh` is the end-to-end check for exactly this half: it
submits a first prompt to a real session and then greps the transcript for the
matching `custom-title`.

Claude Code 2.1.281, launched from a trusted directory, enables the alternate
screen (`ESC[?1049h`), any-event mouse tracking (`ESC[?1003h`), and SGR mouse
encoding (`ESC[?1006h`), so mouse reports arrive on stdin during a session.

### `script(1)` hands over a pty with no size

`script` only dimensions its pty when its own stdin is a terminal. CodeDeck
feeds it a pipe, because that pipe is the injection channel, and the pty then
comes up `0 0`:

```console
$ : | script -qec "stty size" /dev/null
0 0
```

`stty` run *inside* the pty fixes it, and that is what `plugin/pty-shim.mjs`
is for — Node has no ioctl, so the size can only be set by a binary that does
the call. Writing it on the slave also raises SIGWINCH on the foreground
group, so the TUI redraws without knowing the shim is there.

## Effort and model ids outside the flag harnesses

Claude, codex, omp and grok take reasoning effort as a flag next to a plain
model id, and their catalogs list the levels each model accepts. Antigravity
and opencode do not, and both reject a mismatch loudly. Measured on
2026-12-17 against `agy 1.5.28` and `opencode v2.5.1`.

### Antigravity: one base id, one effort flag

`agy models` lists every effort as its own row (`gemini-4-neon-low` …
`gemini-4-neon-xhigh`, `claude-opus-5-5-high`), plus ids with no variant
(`gemini-pro-orchestrator`). Behind the rows sits a base id that the
catalog never prints. `init.model` in the stream-json output echoes whatever
`--model` was given.

| `--model` | `--effort` | Result |
| --- | --- | --- |
| `gemini-4-neon-medium` | (none) | runs |
| `gemini-4-neon-medium` | `medium` | runs |
| `gemini-4-neon-medium` | `high`, `max` | exit 1: `--model gemini-4-neon-medium conflicts with --effort=high` |
| `gemini-4-neon-low` | `none` | exit 1: same conflict |
| `gemini-4-neon` | (none) | runs |
| `gemini-4-neon` | `high`, `xhigh` | runs |
| `gemini-4-neon` | `max`, `none` | exit 1: `gemini-4-neon has no "max" effort (available: low, medium, high, xhigh)` |
| `gemini-4-carbon` | `xhigh` | exit 1: `available: low, medium, high` |
| `claude-opus-5-5` | `high` | runs |
| `claude-opus-5-5` | `xhigh` | exit 1: `available: low, medium, high` |
| `gemini-pro-orchestrator` | (none) | runs |
| `gemini-pro-orchestrator` | `high` | exit 1: `--effort is not supported for model "gemini-pro-orchestrator"` |
| `gemini-4-neon-ultra` | (none) | exit 1: `not recognized as a known model` |

So the suffix is not a separate model: it is the base id with the effort
fixed. Each base has its own set of levels, the set can be read back from
the rows that share a base, and a model with no rows of its own takes no
effort at all. `agy --help` advertises `none|low|medium|high|xhigh|max`, but
that is the union, not what a given model accepts. Every rejection happens
before a turn and costs no tokens.

### Opencode: `provider/model#variant`

`opencode run -m provider/model#variant` selects a variant
(`opencode-go/gpt-5.6-luna#high` runs). An unknown variant does not fail the
process: it exits 0 after one stream event,
`{"type":"error","error":{"type":"provider.no-route","message":"Variant unavailable for opencode-go/gpt-5.6-luna: bogus"}}`.
`opencode models` prints bare ids only, and v2 dropped `--verbose`. The
variants come from `opencode api model.list` instead: a JSON `data` array whose
entries carry `providerID`, `id` and `variants: [{ id, settings }]`. Each
model's set differs: `opencode-go/deepseek-v4.1-flash-fast` and
`opencode-go/glm-5.4` list `low, high, max`, while `opencode-go/gpt-5.6-luna`
lists `none, low, medium, high, xhigh, max`. So `#xhigh` on the deepseek model
fails with `Variant unavailable`.

Reproduce, with `<m>` and `<e>` from the tables:

```console
$ agy --output-format stream-json --dangerously-skip-permissions --model <m> --effort <e> "-p=Reply with just: ok"
$ opencode run --format json -m "<provider/model>#<variant>" "Reply with just: ok"
```

## A command in front of the PATH of a night

`codedeck night` puts the directories of `plugin/night-guard/bin` first in the `PATH` of its
sessions, so it matters whether the harness's shell keeps that order. Measured on 2026-12-26 with the real
binaries against a local fake provider that asks for one shell command, `command -v gh`,
with a `.bashrc` and a `.bash_profile` that each prepend another directory with a `gh`:

| Harness | Shell | First `gh` |
|---------|-------|------------|
| opencode | `bash` | the guard |
| claude, `-p --dangerously-skip-permissions` | `bash` | the guard |
| codex 0.180.0, `exec` | login `bash` | the profile's |
| codex 0.180.0, `exec` with `BASH_ENV` | login `bash` | the guard |

codex runs commands in a login shell, which reads the profile after the `PATH` is set.
`BASH_ENV` is read after the profile, so `plugin/night-guard/env.sh` puts the guard back
there. zsh has nothing like it that leaves the user's setup alone: under a codex whose
login shell is zsh, what the profile prepends to `PATH` wins. On macOS that should include
the system's own `/etc/zprofile`, which puts `/usr/bin` first. Not measured: that, agy,
grok and omp.

In the default `workspace-write` sandbox, codex 0.180.0 cannot connect to a Unix socket
(`EPERM`), so an orchestrator there cannot reach the daemon, nor write to the `.git` of the
main checkout, so a worker cannot commit in a worktree. `codedeck night` warns about both.

## opencode works in `$PWD`

Measured on 2026-12-26 with opencode 1.19.6: started with its cwd in `A` and `PWD=B` in the
environment, `opencode run` works in `B`, and so does the shell of its `bash` tool. A daemon
hands its own environment down, with the `PWD` it was started with, so a worker with a
worktree wrote in the human's checkout instead. `spawnDetached` sets `PWD` to the cwd of the
session. claude and codex go by the cwd.
