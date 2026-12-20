# Project Board Specification

## Problem Statement

CodeDeck records sessions, but nothing above a session. The unit a human cares about (a task or feature), its spec, and the history of who changed what live in chat transcripts and scattered files, so an orchestration cannot be audited after the fact and a worker in a fresh worktree cannot read a spec that is not committed. The board makes one card per unit of work the single source of truth: its spec, its stage, its linked sessions and an append-only record of every change, stored by the daemon and reachable from every harness through the CLI.

## Verified ground

- The daemon already owns one SQLite database, `~/.codedeck/codedeck.db`, in WAL mode with `busy_timeout = 5000` (`src/store/database.ts`). Columns added to existing tables use the migration pattern at `src/store/database.ts:153`.
- A session row has `repository`, `parent_id`, `role`, `run_id` and `status`, but `repository` is `git rev-parse --show-toplevel` of the session's cwd (`src/git/repository.ts:16`, `src/daemon/daemon.ts:856`). A session started inside a git worktree therefore records the worktree path, not the main checkout. The board cannot key a project on that field as it is.
- Every worker process receives `CODEDECK_SESSION_ID` (`src/drivers/session-runtime.ts:143`), and `run` reads it to set the parent (`src/cli/commands/run.ts:26`). `codedeck open` exports the same variable, set to the open session's id, to all three interactive launchers (`src/cli/commands/open.ts:762`, `:861`, `:939`). A board command run from inside either kind of session can name that session as its author with no extra flag.
- `session.create` creates the git worktree (`src/daemon/daemon.ts:863`) before it inserts the session row and before it spawns the harness.
- `send` resumes a terminal session in place: the row keeps its id and `created_at` and returns to `working`. Reads serve an active session whose process is gone as `dead` without changing the stored status (`withLiveStatus`, `src/daemon/daemon.ts:65`; `src/core/session.ts:116`).
- The socket protocol has no line-size cap (`src/daemon/ipc.ts`). The web server matches a route by exact pathname (`src/web/server.ts:253`), so a path such as `/api/board/12` does not resolve.
- `claims` is the precedent for a daemon-backed, advisory, unauthenticated board: store module, protocol methods, one CLI command that calls `ensureDaemonStarted()` first, and a `{ "error": { "code", "message" } }` envelope on stderr under `--json` (`src/cli/commands/claims.ts`).
- The console already has a Sessions page with a Board tab whose cards are sessions grouped by run (`src/web/sessions-page.ts`). It is read-only and polls every 2 s.
- `skills/use-codedeck/SKILL.md` forces `--no-worktree` for any briefing that names untracked files such as a draft spec, because a fresh worktree at HEAD does not contain them. `general`, `auditor` and the three orchestrator variants dispatch workers; `reviewer` does not.

## Goals

- [ ] An agent can create a card, write its spec, move it and annotate it with `codedeck board`, from any harness and any worktree of the project.
- [ ] Every change to a card is recoverable: each spec revision is kept in full and each write appears in an append-only log with its author and time.
- [ ] A session started with `--card` is tied to that card, and the card shows its sessions and whether any of them needs attention, with no extra write from the agent.
- [ ] A human can open one page in `codedeck ui` and see every card of a project by column, and read a card's spec and history.

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Importing the existing `.specs/features/*` files as cards | A one-off migration, decided after the board is in use |
| Making `tlc-spec-driven` read and write its artifacts on the board | A change to that skill and its validators, specified separately once the card model is stable |
| Creating, editing or moving cards from the web page | The page is read-only, like the Sessions page; writes go through the CLI |
| Priority, assignee, due date, sprint, labels | The card is a unit of orchestration, not a tracker; an external tracker is linked with `--ref` |
| Syncing with Linear or any other tracker | `ref` is an opaque string the board stores and shows, nothing more |
| Hard delete of a card, a revision or a log entry | The board is the audit record; cards are archived, never removed |
| Rejecting a spec write because the card changed since the caller read it | Both revisions are kept, so nothing is lost; optimistic locking can be added later |
| Moving a session from one card to another, or unlinking it | A link is part of the record; a wrong link is corrected with a note |
| An MCP server for the board | The CLI already reaches every harness |
| Tying claims to cards | Claims stay a per-session file board |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --------------------- | -------------- | --------- | ---------- |
| Where the spec text lives | In SQLite, on the card, as numbered revisions | The user stated the board is the absolute truth for audit and spec | y |
| Board storage | Tables in the existing `codedeck.db`, one database for all projects | No second database to open, back up or heal; a project is a column, not a file | y |
| Stages and who moves the card | Four stored stages: `backlog`, `doing`, `review`, `done`. The agent moves them; the daemon moves `backlog` to `doing` when a session is linked. "Needs attention" is computed from linked sessions and never stored | An agent forgets board upkeep, so what can be derived is derived. The stored stage stays the truth and the automatic move is logged like any other | n |
| When a card needs attention | Any linked session is, at read time, `needs_input`, `dead`, `failed`, `orphaned` or `interrupted`, and the card is not `done`. `stopped` does not count | Looking only at the newest session gave wrong answers for children and resumed sessions. A stop is deliberate. A failed session keeps the card lit until it is resumed or the card is moved to `done` | y |
| What a project is | The real path of the main checkout: the directory holding the git common dir when that dir is named `.git`, else the common dir itself (bare repo). Outside git, the real path of the cwd | Sessions in worktrees must land on the same board as the main checkout, bare repos in one folder must not share a board, and a symlink must not split one | n |
| Card id | One autoincrement integer across all projects, written `12` on the command line | Short enough to type and to put in a briefing; no per-project counter to keep | n |
| Author of a write | `--session <id>`, else `CODEDECK_SESSION_ID`, else the literal `human`, taking the first that is non-empty after trimming. Not authenticated. A command typed by a human inside an `open` session is attributed to that session unless `--session human` is passed | Same trust model as claims; the open session id identifies the human's own session, which is accurate enough for an audit | n |
| Allowed stage moves | Any stage to any stage | The log records every move, so a guard would only block corrections | n |
| A card from another project passed to `run --card` | Accepted | A worker sent to another repo with `--cwd` can still belong to the card | n |
| Size limits | Title 1 to 200 characters, spec up to 262144 UTF-8 bytes, note 1 to 16384 UTF-8 bytes, ref up to 500 characters | The socket has no cap of its own, so the board sets one to bound memory and row size | n |
| A board request over the socket with no `author`, or an `add` or `list` with no `project` | Answered with `INVALID_REQUEST`, nothing written | The CLI always sends both; another client must not be able to store an empty author | n |
| A `dead` session and archiving | Does not block: only a live `starting`, `working`, `needs_input` or `idle` session does | A process that is gone is not running work; found as a gap by the Verifier | n |
| A write that would change nothing, on an archived card or under the archive guard | Succeeds silently and logs nothing | Two spec rules asked for opposite outcomes; the no-op rule wins because it cannot alter the record | n |
| Archiving a card with running work | Refused while any linked session is active | A child that inherits its parent's card can then never meet an archived card | n |
| The web page | A new page `/board`, listed as "Board" in the console navigation. The Board tab inside Sessions keeps its meaning | Sessions answers "what is running", Board answers "what work exists" | n |
| Spec rendering on the page | Escaped plain text in a preformatted block | No Markdown renderer ships in the console today | n |

**Open questions:** none - all resolved or logged above.

### Implicit-requirement dimensions

| Dimension | Resolution |
| --------- | ---------- |
| Input validation & bounds | Titles, stages, spec input and size, notes, refs and project paths each have a rejection criterion with its own code |
| Failure / partial-failure states | Daemon unreachable, unreadable spec file, and a bad `--card` that must fail before any worktree or row exists |
| Idempotency / retry / duplicate handling | Repeating a move, an identical spec write, an unchanged edit or an archive changes nothing and logs nothing |
| Auth boundaries & rate limits | N/A because the socket is local and the page sits behind the existing console token; authorship is advisory |
| Concurrency / ordering | Concurrent spec writes both survive as consecutive revisions; log entries carry a strictly increasing sequence |
| Data lifecycle / expiry | Nothing expires; nothing is deleted; log entries outlive the sessions that wrote them |
| Observability | The audit log is the observability surface |
| External-dependency failure | N/A because the board calls nothing outside the daemon and git |
| State-transition integrity | Stage names are validated, the automatic move and the archive guard are defined against session state |

---

## User Stories

### P1: Cards per project ⭐ MVP

**User Story**: As an orchestrating agent, I want to create and move cards on my project's board so that the work I coordinate exists somewhere other than my context.

**Why P1**: Nothing else can be attached to a card that does not exist.

**Acceptance Criteria**:

1. WHEN `codedeck board add <title>` runs THEN the system SHALL create a card in the caller's project with stage `backlog`, store the title trimmed, and print the card id. (BOARD-01)
2. WHEN a board command resolves its project THEN the system SHALL take the real path of the git common dir of the cwd and use its parent directory when its last segment is `.git`, the common dir itself otherwise, and the real path of the cwd outside git, so that a main checkout, its worktrees and a symlink to either share one board. (BOARD-02)
3. IF a title is empty after trimming or its trimmed form is longer than 200 Unicode code points THEN the system SHALL reject the command with code `INVALID_TITLE` and change nothing. (BOARD-03)
4. IF a command names a card id that does not exist, or one that is zero, negative or not a number, THEN the system SHALL fail with code `CARD_NOT_FOUND` and change nothing. (BOARD-04)
5. WHEN a board command starts THEN it SHALL start the daemon if none is running, as the other commands do; IF the daemon still cannot be reached THEN the command SHALL exit non-zero with code `DAEMON_UNAVAILABLE` and write nothing. (BOARD-05)
6. WHEN `codedeck board list` runs THEN the system SHALL return the non-archived cards of the caller's project only, ordered by id ascending, each with id, title, stage, column, attention, ref and linked-session count. (BOARD-06)
7. WHERE `--project <path>` is given to `board list` the system SHALL list that path's project, resolved as in BOARD-02 when the path exists and taken as its absolute form when it does not, so that the board of a removed checkout stays readable. (BOARD-07)
8. IF `--project <path>` given to `board add` does not exist on disk THEN the system SHALL fail with code `INVALID_PROJECT` and create nothing. (BOARD-52)
9. WHEN `codedeck board move <id> <stage>` runs with a stage of `backlog`, `doing`, `review` or `done` THEN the system SHALL store that stage. (BOARD-08)
10. IF `board move` is given any other stage value THEN the system SHALL fail with code `INVALID_STAGE` and change nothing. (BOARD-44)
11. WHEN a card is moved to the stage it already has THEN the system SHALL succeed, change nothing and add no log entry. (BOARD-09)
12. WHEN `codedeck board edit <id>` runs with `--title <title>`, `--ref <text>` or both THEN the system SHALL store the given values, an empty `--ref` clearing it, and SHALL treat a value equal to the stored one as no change. (BOARD-43)
13. IF `board edit` is given neither flag THEN the system SHALL fail with code `INVALID_EDIT`. (BOARD-57)
14. WHERE `--json` is given to a board subcommand the system SHALL write one JSON object on success and `{ "error": { "code", "message" } }` on stderr with a non-zero exit on failure; without `--json` a failure SHALL print a readable line that contains the code and exit non-zero. (BOARD-10)

**Independent Test**: In a repo with one extra git worktree, run `board add "Login flow"` in the main checkout and `board list --json` in the worktree; the card appears with stage `backlog`. Move it to `review` and list again.

---

### P1: Spec on the card, with history ⭐ MVP

**User Story**: As an orchestrating agent, I want to write the spec onto the card so that any worker reads the current text from any worktree and every earlier version stays readable.

**Why P1**: The board is the source of truth for specs; without history it cannot serve an audit.

**Acceptance Criteria**:

1. WHEN `codedeck board spec <id> --file <path>` or `codedeck board spec <id> -` (stdin) runs THEN the system SHALL store the text as the card's next spec revision, numbered from 1 with no gaps. (BOARD-11)
2. IF `board spec` is given both `--file` and `-`, or neither, THEN the system SHALL fail with code `INVALID_SPEC_INPUT` and store nothing. (BOARD-47)
3. WHEN the submitted text is byte-identical to the current revision THEN the system SHALL keep the current revision number and add no log entry. (BOARD-12)
4. WHEN two spec writes for one card arrive concurrently THEN the system SHALL keep both as consecutive revisions, the later commit being the current one. (BOARD-13)
5. WHEN `codedeck board show <id>` runs THEN the system SHALL print the card's title, stage, column, attention, ref, linked sessions, current revision number and the full text of that revision. (BOARD-19)
6. WHILE a card has no spec revision, `board show` SHALL report revision `0` and, under `--json`, a `spec` of `null`. (BOARD-48)
7. WHERE `--revision <n>` is given the system SHALL print revision `n` instead of the current one. (BOARD-21)
8. IF `--revision` is not the number of an existing revision of that card, including zero, a negative value or a non-number, THEN the system SHALL fail with code `REVISION_NOT_FOUND`. (BOARD-45)
9. IF the spec text is larger than 262144 UTF-8 bytes THEN the system SHALL fail with code `SPEC_TOO_LARGE` and store nothing. (BOARD-18)
10. IF the file given to `--file`, or to `--spec-file` on `board add`, cannot be read THEN the system SHALL fail with code `SPEC_UNREADABLE` before contacting the daemon. (BOARD-20)
11. WHERE `board add` is given `--spec-file <path>` or `--spec -` the system SHALL create the card and revision 1 in one transaction and log both a `created` and a `spec_revised` entry. (BOARD-23)

**Independent Test**: Write a spec from a file, overwrite it from stdin, then read `board show 1 --revision 1` and `board show 1`; both texts come back exactly as written, from a second worktree.

---

### P1: Audit log ⭐ MVP

**User Story**: As the human who owns the project, I want every change to a card recorded with its author and time so that I can reconstruct what an orchestration did.

**Why P1**: Audit is the stated reason the board exists.

**Acceptance Criteria**:

1. WHEN a card is created, retitled, given a new ref, moved, given a new spec revision, annotated, linked to a session, archived or unarchived THEN the system SHALL append one log entry per change with a type, the author, an ISO 8601 UTC time and the data of the change: old and new value for a title, ref or stage, and the revision number for a spec write. (BOARD-14)
2. The system SHALL give log entries of a card a strictly increasing sequence, so that `codedeck board log <id>` lists them in the order they were committed, each line carrying its sequence, type, author, time and the data of the change. (BOARD-15)
3. WHEN a board write runs THEN the system SHALL record as author the first of `--session`, `CODEDECK_SESSION_ID` and the literal `human` that is non-empty after trimming. (BOARD-16)
4. The system SHALL expose no command, protocol method or store function that deletes a card, or that edits or deletes a log entry or a spec revision. (BOARD-17)
5. WHEN `codedeck board note <id> <text>` runs THEN the system SHALL append a `note` entry carrying the trimmed text. (BOARD-24)
6. IF a note is empty after trimming or larger than 16384 UTF-8 bytes THEN the system SHALL fail with code `INVALID_NOTE` and append nothing. (BOARD-46)
7. WHEN a session that authored log entries is later removed from the `sessions` table THEN the system SHALL keep those entries with the same author id. (BOARD-30)

**Independent Test**: Create a card, write two spec revisions, move it and add a note from a worker session; `board log 1 --json` returns five entries in order, the note attributed to the worker's session id and the rest to `human`.

---

### P1: Sessions linked to cards ⭐ MVP

**User Story**: As an orchestrating agent, I want a worker I dispatch to be tied to its card so that the board shows who worked on what without me updating it.

**Why P1**: This is what keeps the board current when the agent forgets it.

**Acceptance Criteria**:

1. WHEN `codedeck run --card <id>` starts a session THEN the system SHALL store the card on the session and append a `session_linked` entry authored by `system`. (BOARD-25)
2. WHEN a session is started without `--card` by a parent session that has a card THEN the system SHALL link the child to the parent's card and append the same `session_linked` entry. (BOARD-26)
3. IF `--card` names a card that does not exist or is archived THEN `run` SHALL fail with `CARD_NOT_FOUND` or `CARD_ARCHIVED`, with the code in its error output, before any worktree is created, any session row is stored or any harness process is spawned. (BOARD-27)
4. WHEN a session is linked, by `--card` or by inheritance, to a card whose stage is `backlog` at that moment THEN the system SHALL move the card to `doing` and log the move with author `system`. (BOARD-22)
5. WHEN `send` resumes a session that is already linked THEN the system SHALL add no `session_linked` entry and move no stage. (BOARD-50)
6. WHILE a card's stage is not `done` and any of its linked sessions has a live status of `needs_input`, `dead`, `failed`, `orphaned` or `interrupted`, the system SHALL report the card with `attention: true` and column `attention`. (BOARD-28)
7. WHILE a card's stage is `done`, or none of its linked sessions has one of those statuses, the system SHALL report `attention: false` and a column equal to the stage. (BOARD-55)
8. The system SHALL compute attention and the session list from the live status served by `session.get`, so that a session whose process is gone counts as `dead`, and SHALL NOT count `stopped`. (BOARD-56)
9. WHEN `codedeck board show <id> --json` runs THEN each linked session SHALL appear with its id, role, agent, live status and creation time. (BOARD-29)

**Independent Test**: With the fake harness, `run --card 1 --bg`; the card moves to `doing` and lists the session. Make the session fail; `board list --json` reports column `attention`. Resume it with `send` until it completes; the column returns to `doing` and the log has one `session_linked` entry.

---

### P2: Board page in the console

**User Story**: As the human, I want to see the project's cards by column in `codedeck ui` and open one to read its spec and history.

**Why P2**: The CLI already serves agents; the page is how the human audits.

**Acceptance Criteria**:

1. WHEN `GET /api/board` is requested THEN the system SHALL return `projects` (every project that has a card), the selected `project` (the `project` query parameter, else the one with the most recent log entry on any of its cards) and that project's non-archived `cards` with id, title, stage, column, attention, ref, current revision number, update time and linked sessions. (BOARD-32)
2. WHEN `GET /api/board/card?id=<id>` is requested THEN the system SHALL return the card, its spec text, the list of its revisions with number, author and time, and its log; WHERE `revision=<n>` is given the spec text SHALL be that revision's. (BOARD-51)
3. WHEN `GET /board` is requested THEN the system SHALL render a self-contained page, listed as "Board" in the console navigation, with the columns Backlog, Doing, Needs attention, Review and Done, refreshed every 2 s. The page follows the console shell: a list grouped by column, Needs attention first, with the empty columns named in one line, and the selected card in the detail column. (BOARD-33)
4. WHEN more than one project has cards THEN the page SHALL offer a project selector and remember the choice across visits. (BOARD-34)
5. WHEN a card is selected THEN the page SHALL show its current spec as escaped plain text, its revision list and its log, SHALL load the text of a revision chosen from that list, and the selection SHALL survive the 2 s refresh. (BOARD-35)
6. IF the board cannot be read THEN the API SHALL answer 500 and the page SHALL keep the last rendered state with an error line; IF the card id or revision is unknown THEN `/api/board/card` SHALL answer 404. (BOARD-36)

**Independent Test**: Seed two projects with cards, open `/board`, switch project, select a card with two revisions and read revision 1.

---

### P2: Agents are taught the board

**User Story**: As the human, I want orchestrating agents to use the board by default so that I do not have to ask for it in each session.

**Why P2**: Without it the board exists and stays empty.

**Acceptance Criteria**:

1. The `use-codedeck` skill SHALL describe the board flow in this order: create or find the card, write the spec to it, dispatch with `run --card`, tell the worker to read `codedeck board show <id>`, move the card to `review` or `done` after verifying the diff. (BOARD-37)
2. The prompts of the roles that dispatch (`orchestrator`, `orchestrator-edit`, `orchestrator-read`, `general`, `auditor`) SHALL require a card for every slice they dispatch, and the `reviewer` prompt SHALL limit it in prose to `board show`, `board log` and `board note` on its own card. (BOARD-38)
3. WHEN a briefing refers to a spec stored on a card THEN the skill SHALL no longer require `--no-worktree` for that reason. (BOARD-39)

**Independent Test**: The prompt tests that pin skill and role prose pass with the new text, and `npm run build:plugin` regenerates the agents.

---

### P3: Archive and external reference

**User Story**: As an agent, I want to retire a finished card and link a card to its tracker issue.

**Why P3**: The board works without either; both keep it tidy.

**Acceptance Criteria**:

1. WHEN `codedeck board archive <id>` runs THEN the system SHALL hide the card from `board list` and from the page, while `board show` and `board log` keep working; `--undo` SHALL restore it. (BOARD-31)
2. WHEN `archive` runs on an archived card, or `archive --undo` on one that is not, THEN the system SHALL succeed, change nothing and add no log entry. (BOARD-54)
3. IF `archive` runs on a card that is not archived while any linked session has a live status of `starting`, `working`, `needs_input` or `idle` (a `dead` session does not count) THEN the system SHALL fail with code `CARD_HAS_ACTIVE_SESSIONS` and change nothing. (BOARD-49)
4. WHILE a card is archived the system SHALL reject with code `CARD_ARCHIVED` every `edit`, `move`, `spec` and `note` that would change it; a `move`, `edit` or `spec` that would change nothing SHALL succeed silently, as on any card. (BOARD-40)
5. WHERE `--ref <text>` is given to `board add` or `board edit` the system SHALL store it and show it on the card. (BOARD-41)
6. IF a ref is longer than 500 Unicode code points THEN the system SHALL fail with code `INVALID_REF` and change nothing. (BOARD-53)
7. WHERE `board list --archived` is given the system SHALL include archived cards, each marked as such. (BOARD-42)

---

## Edge Cases

- IF `board list` runs in a project with no cards THEN the system SHALL return an empty list and exit 0.
- IF a spec is written with empty text, by `board spec` or by `board add --spec-file`, THEN the system SHALL store it as a revision, so that clearing a spec is itself recorded; a read of that revision SHALL return the empty string, and only a card with no revision SHALL read as having no spec, on the socket, in the CLI and on the page.
- WHEN a database created before this feature is opened THEN the system SHALL add the board tables and the session's card column without touching existing rows.
- IF `--session` names a session that does not exist THEN the system SHALL still record that value as the author, since authorship is advisory.
- WHEN a card has no linked sessions THEN its column SHALL equal its stage and `attention` SHALL be false.
- WHEN a card is moved back to `backlog` and a new session is then linked THEN the system SHALL move it to `doing` again, since the rule looks at the stage and not at earlier sessions.
- IF a board write reaches the daemon with a missing or empty `author`, or `board.add` or `board.list` with a missing or empty `project`, THEN the system SHALL answer `INVALID_REQUEST` and write nothing.
- WHEN a session linked to an archived card is resumed with `send` THEN the system SHALL resume it and leave the card archived.

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| BOARD-01 | P1: Cards per project | Design | Implementing |
| BOARD-02 | P1: Cards per project | Design | Implementing |
| BOARD-03 | P1: Cards per project | Design | Implementing |
| BOARD-04 | P1: Cards per project | Design | Implementing |
| BOARD-05 | P1: Cards per project | Design | Implementing |
| BOARD-06 | P1: Cards per project | Design | Implementing |
| BOARD-07 | P1: Cards per project | Design | Implementing |
| BOARD-08 | P1: Cards per project | Design | Implementing |
| BOARD-09 | P1: Cards per project | Design | Implementing |
| BOARD-10 | P1: Cards per project | Design | Implementing |
| BOARD-43 | P1: Cards per project | Design | Implementing |
| BOARD-44 | P1: Cards per project | Design | Implementing |
| BOARD-52 | P1: Cards per project | Design | Implementing |
| BOARD-57 | P1: Cards per project | Design | Implementing |
| BOARD-11 | P1: Spec on the card | Design | Implementing |
| BOARD-12 | P1: Spec on the card | Design | Implementing |
| BOARD-13 | P1: Spec on the card | Design | Implementing |
| BOARD-18 | P1: Spec on the card | Design | Implementing |
| BOARD-19 | P1: Spec on the card | Design | Implementing |
| BOARD-20 | P1: Spec on the card | Design | Implementing |
| BOARD-21 | P1: Spec on the card | Design | Implementing |
| BOARD-23 | P1: Spec on the card | Design | Implementing |
| BOARD-45 | P1: Spec on the card | Design | Implementing |
| BOARD-47 | P1: Spec on the card | Design | Implementing |
| BOARD-48 | P1: Spec on the card | Design | Implementing |
| BOARD-14 | P1: Audit log | Design | Implementing |
| BOARD-15 | P1: Audit log | Design | Implementing |
| BOARD-16 | P1: Audit log | Design | Implementing |
| BOARD-17 | P1: Audit log | Design | Implementing |
| BOARD-24 | P1: Audit log | Design | Implementing |
| BOARD-30 | P1: Audit log | Design | Implementing |
| BOARD-46 | P1: Audit log | Design | Implementing |
| BOARD-22 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-25 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-26 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-27 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-28 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-29 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-50 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-55 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-56 | P1: Sessions linked to cards | Design | Implementing |
| BOARD-32 | P2: Board page | Design | Implementing |
| BOARD-33 | P2: Board page | Design | Implementing |
| BOARD-34 | P2: Board page | Design | Implementing |
| BOARD-35 | P2: Board page | Design | Implementing |
| BOARD-36 | P2: Board page | Design | Implementing |
| BOARD-51 | P2: Board page | Design | Implementing |
| BOARD-37 | P2: Agents are taught the board | Design | Implementing |
| BOARD-38 | P2: Agents are taught the board | Design | Implementing |
| BOARD-39 | P2: Agents are taught the board | Design | Implementing |
| BOARD-31 | P3: Archive and reference | Design | Implementing |
| BOARD-40 | P3: Archive and reference | Design | Implementing |
| BOARD-41 | P3: Archive and reference | Design | Implementing |
| BOARD-42 | P3: Archive and reference | Design | Implementing |
| BOARD-49 | P3: Archive and reference | Design | Implementing |
| BOARD-53 | P3: Archive and reference | Design | Implementing |
| BOARD-54 | P3: Archive and reference | Design | Implementing |

**Coverage:** 57 total, 57 mapped to tasks, 0 unmapped.

---

## Success Criteria

- [ ] A worker in a fresh `--worktree` reads a spec that was never committed, with `codedeck board show <id>`.
- [ ] For any card, `codedeck board log <id>` and `board show <id> --revision <n>` reproduce every stage, title and ref it had and every spec text it held, with author and time.
- [ ] An orchestration that only uses `board add`, `board spec` and `run --card` leaves a card that shows its sessions and the correct column, with no `board move` until review.
- [ ] No file under `src/drivers/` changes.

---

## Revision 2026-12-20: console page removed

The console page `/board` and its API routes `/api/board` and `/api/board/card` were removed on 2026-12-20, along with the "Board" entry in the console navigation. The board stays as the record agents write to: the store, the schema and its data, the `board.*` socket methods and the `codedeck board` command are unchanged. A human now reads the board through `codedeck board` (CLI) and the `board.*` methods (IPC) only, so the P2 "Board page in the console" story (BOARD-32 to BOARD-36) and the success criterion about opening one page in `codedeck ui` no longer apply. The other design, tasks and validation files are kept as the historical record.
