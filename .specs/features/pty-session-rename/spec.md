# Sessions that name themselves from the first prompt

## Goal

An interactive session opened by CodeDeck should carry the name of the task it
is doing, everywhere the harness shows a session name — the `/resume` picker
and the Claude app included — instead of the launch-time `CodeDeck · <project>
· <role>` that every session on a repo shares.

## Why a pty

Measured against Claude Code 2.1.263:

- `-n/--name` writes the session's custom title, which is what the app lists.
  It is fixed at launch, before any prompt exists.
- Claude Code does derive a title from the first prompt with Haiku, and pushes
  it to the Remote Control bridge, but only when
  `!disabled && !sessionTitle && !aiSessionTitle && !agentTitle`. CodeDeck
  blocks it twice over: `-n` sets the session title and `--agent` sets the
  agent title.
- `rename_session` exists as a control request, and is reachable only from an
  SDK stdin (`--input-format stream-json`) or a device-signed Remote Control
  bridge. A hook has neither.
- The title is persisted in the transcript as `{"type":"custom-title", ...}`,
  but the reader runs on re-stamp (start, resume, compaction) rather than
  watching the file, so an external append does not rename a live session.

`/rename` typed into the TUI is the only path left, which means the wrapper has
to own the terminal.

## Acceptance criteria

### Block A: the pty

- `codedeck open` runs the harness under a pty it owns, with `script(1)` as the
  allocator and no native dependency added to the package.
- The harness sees a tty, the terminal's real size, and every keystroke,
  Ctrl+C included, with the fidelity of a direct launch. Its exit status
  reaches `open` unchanged.
- A resize of the terminal reaches the harness while the session runs.
- The pty is dropped, and the session opens exactly as before, when: the config
  or `--no-pty` says so, the platform is Windows, `script(1)` is absent, the
  process is not attached to a terminal, the launch is non-interactive, the
  shim is missing, or the harness declares no command worth typing.

### Block B: the injection

- What may be typed is declared per harness in one table, one entry per
  harness, so adding a harness does not touch the launcher.
- Claude Code declares `/rename`. The other three declare nothing until their
  command is probed the way `/rename` was, and therefore get no pty.
- The name comes from `plugin/hooks/session-name.sh`, which already writes the
  first prompt's slug next to the session file. The wrapper types it once.
- A name is sanitised before it is typed: control characters become spaces and
  the length is capped, so nothing in a prompt can submit a second line or
  move the cursor.
- WHEN a name arrives and no key has been typed since the last submit (or
  since the session started) and no key has arrived for QUIET_MS, THEN the
  wrapper SHALL type the rename at once.
- IF a key other than a submit was typed since the last submit, THEN the
  wrapper SHALL hold the name and SHALL NOT type it.
- WHEN a held name exists and the user submits (Enter) and then no key arrives
  for QUIET_MS, THEN the wrapper SHALL type the rename once.
- IF the user types again within QUIET_MS after a submit, THEN the held name
  SHALL stay held until the next submit plus QUIET_MS of quiet.
- A `\r` inside a bracketed paste (between `ESC[200~` and `ESC[201~`) SHALL
  NOT count as a submit. A `\r` immediately preceded by `\` (Claude Code's
  line continuation) or `ESC` (Alt/Option+Enter) SHALL NOT count as a submit.
- A chunk consisting only of terminal replies (DCS, OSC, CSI replies with a
  `?` or `>` prefix) SHALL NOT mark the box dirty and SHALL NOT guard the next
  Enter.
- IF an unrecognised escape sequence (for example an arrow key) arrives, THEN
  the next Enter SHALL NOT count as a submit, because arrow navigation plus
  Enter accepts an autocomplete suggestion without submitting.
- IF an unknown control byte (below `0x20`, other than backspace, tab, LF, and
  CR) arrives, THEN the next Enter SHALL NOT count as a submit. This is
  conservative: a control may drive a suggestion menu, and the cost of a wrong
  guess is a rename that lands one prompt later.
- Terminal focus reports (`ESC[I`, `ESC[O`) SHALL NOT mark the input box dirty
  and SHALL NOT guard the next Enter, whether they arrive as a whole chunk or
  inside a longer chunk.
- A focus report split across chunks SHALL be handled like any other
  unrecognised escape (dirty and guard), because a legacy Alt+[ followed by a
  typed I or O is indistinguishable from it.
- WHEN a chunk carries a focus report followed by SGR mouse reports (as a
  terminal with focus-follows-mouse sends when the pointer enters the window),
  THEN the gate state SHALL be the same as before the chunk.
- WHEN a name is held, a focus-in plus mouse motion chunk arrives, the user
  types a line and submits it, THEN the wrapper SHALL type the rename after
  QUIET_MS of quiet.
- WHEN one kitty keyboard Esc (`ESC[27u`) arrives, THEN it SHALL mark the input
  box dirty and SHALL NOT guard the next Enter, so that Enter counts as a
  submit.
- WHEN two kitty keyboard Esc keys (`ESC[27u`) arrive with no non-neutral input
  between them, THEN the next Enter SHALL be guarded because a double Esc
  clears the input or opens Claude Code's rewind selector, where Enter selects
  a message instead of submitting. Focus reports, SGR mouse reports, and
  terminal replies SHALL NOT break the pair.
- An SGR mouse report (`ESC[<` followed by three digit fields separated by
  semicolons and terminated by `M` or `m`) SHALL NOT mark the input box dirty.
- An SGR mouse report SHALL NOT guard the next Enter.
- WHEN an SGR mouse report shares a chunk with typed text, THEN the typed text
  SHALL still mark the box dirty (the report alone is neutral, and the rest of
  the chunk is processed as before).
- WHEN an SGR mouse report is split across two chunks, THEN it SHALL still be
  neutral.
- IF a sequence starts with `ESC[<` but breaks the SGR mouse grammar, THEN it
  SHALL be handled like any other unrecognised escape (dirty and guard).
- The rename SHALL be typed at most once per session, and a held name SHALL be
  dropped when the session is disposed (no timer fires after dispose).

`QUIET_MS` is 300.

### Block C: the evidence

- `scripts/pty-gate.sh`, which the test job runs on every supported Node
  version, drives the real `open` path against a stand-in harness and asserts
  the tty, the size, that the pty path was taken rather than the fallback, that
  the rename was typed, and that keys typed after it still arrive. No
  credential, no network.
- `scripts/rename-gate.sh` drives a real Claude Code session, submits a first
  prompt and asserts the transcript carries the matching `custom-title` — the
  half only Claude Code can answer, which is that a queued `/rename` executes
  as a command rather than reaching the model as a prompt.

### Block D: the trace

- WHERE `CODEDECK_PTY_DEBUG` is set to a non-empty absolute path in the environment `codedeck open` runs under, the wrapper SHALL append one JSON object per line (NDJSON) to that file.
- WHERE `CODEDECK_PTY_DEBUG` is unset or empty, the wrapper SHALL append the trace to `<sessionsDir()>/pty-trace-<pid>-<base36 timestamp>.ndjson`.
- WHERE `CODEDECK_PTY_DEBUG` is `raw` or `full`, the wrapper SHALL append the trace to that same default file, with input recorded raw.
- WHERE `CODEDECK_PTY_DEBUG` is `off` or `0`, no trace file SHALL be created.
- WHERE `CODEDECK_PTY_DEBUG` is a relative path, no trace file SHALL be created.
- Before creating a trace file, the wrapper SHALL delete all but the nine newest `pty-trace-*.ndjson` files in `sessionsDir()`, ordered by modification time, so at most ten remain after its own trace is created. Pruning failures SHALL be swallowed.
- WHEN it prunes, THEN the wrapper SHALL also delete every non-empty `pty-trace-*.ndjson` file in `sessionsDir()` whose first line is not a `start` line, whatever its age, because traces written before input was redacted are keylogs.
- WHEN a trace file is opened, THEN its first line SHALL be `kind: "start"` with `input: "redacted" | "raw"`, saying how input events are recorded.
- WHEN the gate observes a stdin chunk, THEN the trace SHALL record `kind: "input"`, whether it was ignored as a focus report or terminal reply (`ignored: "focus" | "reply" | null`), and the gate state after it (`dirty`, `guard`, `pending`, `used`).
- WHERE `CODEDECK_PTY_DEBUG` is unset or empty, the input event SHALL NOT carry the typed text, as text, hex or in any escape sequence's parameters or payload. It SHALL record the chunk's length as `bytes` and its content as `segments`:
  - control bytes below 0x20 (Alt+Enter and Alt+Backspace included) and DEL SHALL stay verbatim as lowercase hex strings;
  - the escape sequences that carry no typed text SHALL stay verbatim as lowercase hex strings: focus in/out (`ESC[I`, `ESC[O`), bracketed-paste markers (`ESC[200~`, `ESC[201~`), CSI keys with at most two numeric parameters and final `A`-`F`, `H`, `P`-`S` or `Z`, CSI `~` keys with at most two numeric parameters whose first is not 27, SS3 keys with final `A`-`D`, `F`, `H` or `P`-`S`, SGR mouse reports (`ESC[<b;x;yM` or `m`), and the CSI terminal replies the gate ignores (`ESC[?` or `ESC[>` with numeric parameters and final `c`, `$y`, `u`, `R` or `n`);
  - any other complete CSI SHALL become `{ "csi": true, "params": <parameter count>, "bytes": <byte count> }`, with no parameter values and no final byte: the kitty keyboard protocol (`ESC[112u`) and modifyOtherKeys (`ESC[27;5;97~`) carry the typed character in the parameters, and Alt+[ followed by a typed letter reads as a CSI whose final byte is that letter. Typed text that happens to form an allowlisted shape (Alt+[ then `1;5A`) stays indistinguishable from a real key without timing;
  - a CSI with no final byte in the chunk SHALL become `{ "unterminated": "csi", "bytes": <byte count> }`;
  - a complete OSC SHALL become `{ "osc": <OSC number or null>, "bytes": <payload byte count> }`, and a complete DCS, APC or PM `{ "dcs" | "apc" | "pm": true, "bytes": <payload byte count> }`, because a reply such as OSC 52 carries the clipboard;
  - any other SS3 SHALL become `{ "ss3": true }`, and ESC followed by one printable ASCII byte that starts no complete sequence (Alt+key) `{ "alt": true }`;
  - each run of other bytes (printable text, UTF-8, bracketed-paste content) SHALL become `{ "printable": <byte count> }`.
  The default trace runs for every `open`, so it must not be a keylog.
- WHERE `CODEDECK_PTY_DEBUG` is an absolute path, `raw` or `full`, the input event SHALL record the whole chunk as lowercase hex in `chunk`.
- WHEN a name is offered to the gate, THEN the trace SHALL record `kind: "offer"` with the gate state.
- WHEN the gate types the rename, THEN the trace SHALL record `kind: "inject"`.
- WHEN a quiet timer fires and the gate declines to inject, THEN the trace SHALL record `kind: "hold"` with the reason (`dirty`, `used`, or `no-pending`).
- WHEN the sidecar watcher delivers a name, THEN the trace SHALL record `kind: "sidecar"` with the name.
- Every trace line SHALL carry `t`, milliseconds since the pty session started.
- The trace file SHALL be created with mode 0600, because it holds the user's keystroke timing and, when raw, every keystroke the user types.
- IF writing the trace fails, THEN the session SHALL continue unaffected (a trace never costs the session).

## Out of scope

- `codedeck run` and any other non-interactive launch: there is no TUI to type
  into, and those sessions already carry the prompt's slug.
- Renaming the CodeDeck session record, which `codedeck rename` already does.
- Typing anything other than the rename. The contract has room for it; nothing
  else has been probed.
