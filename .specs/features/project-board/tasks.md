# Project Board Tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

Do not run the skill's `lessons.py` from `~/.claude/skills/codedeck`: listing with that copy emptied `.specs/LESSONS.md` and `.specs/lessons.json` on 2026-12-19. Use the repo's copy under `plugin/skills/tlc-spec-driven/scripts/` after confirming it leaves the two files unchanged.

---

**Design**: `.specs/features/project-board/design.md`
**Status**: Approved

---

## Test Coverage Matrix

> Generated from codebase, project guidelines, and spec - confirm before Execute. Guidelines found: `CLAUDE.md` (scope every vitest run to a file or filename substring; `node:sqlite` alias in `vitest.config.ts`; daemon tests go through `tests/helpers/daemon-seam.ts`; prose is pinned by tests), `.github/workflows/ci.yml` (build, tests and pty gate on Node 24 and 26). No coverage threshold is configured.

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| ---------- | ------------------ | -------------------- | ---------------- | ----------- |
| Core rules (`src/core`) | unit | All branches; 1:1 to spec ACs; every listed edge case | `tests/board-rules.test.ts` | `npx vitest run tests/board-rules.test.ts` |
| Git helper (`src/git`) | unit | Each repo shape the spec names, against real temporary repos | `tests/board-project.test.ts` | `npx vitest run tests/board-project.test.ts` |
| Schema (`src/store/database.ts`) | unit | New database, pre-board database, each trigger | `tests/board-schema.test.ts` | `npx vitest run tests/board-schema.test.ts` |
| Store (`src/store`) | unit | 1:1 to spec ACs, every error code, every no-op, concurrency through two connections | `tests/board-store*.test.ts`, `tests/board-session-store.test.ts` | `npx vitest run tests/board-store` |
| Daemon handler (`src/daemon/board-handlers.ts`) | unit | Every method: success, each error code it can return | `tests/board-handlers.test.ts` | `npx vitest run tests/board-handlers.test.ts` |
| Daemon wiring (`src/daemon/daemon.ts`) | integration | Through the daemon seam: happy path, each refusal, no side effect on refusal | `tests/board-daemon.test.ts`, `tests/board-linkage.test.ts`, `tests/board-attention.test.ts` | `npx vitest run tests/board-` |
| CLI command (`src/cli/commands`) | integration | Each subcommand with and without `--json`, each client-side error code | `tests/board-cli*.test.ts`, `tests/run-card.test.ts` | `npx vitest run tests/board-cli` |
| Web route (`src/web/*-routes.ts`, `ui.ts`) | unit | Each route: success, 404, 500 | `tests/board-routes.test.ts`, `tests/web-cli.test.ts` | `npx vitest run tests/board-routes.test.ts` |
| Web page (`src/web/*-page.ts`) | unit | Pure render functions and the page controller with a fake environment, as `tests/sessions-page.test.ts` does | `tests/board-page.test.ts` | `npx vitest run tests/board-page.test.ts` |
| Skill and prompt prose | unit | The sentences the spec requires are pinned | `tests/board-prose.test.ts` | `npx vitest run tests/board-prose.test.ts` |
| Docs and protocol types | none | - (build gate only) | - | build gate only |

## Gate Check Commands

> Generated from codebase - confirm before Execute.

| Gate Level | When to Use | Command |
| ---------- | ----------- | ------- |
| Quick | After a task with unit tests only | `npx vitest run <the task's test file>` |
| Full | After a task with integration tests | `npx vitest run tests/board-` |
| Build | After each phase, and after a types-only or docs-only task | `npm run build && scripts/run-isolated.sh npx vitest run` |

There is no separate lint command in `package.json`; `tsc` inside `npm run build` is the type gate. After Phase 5, also run `claude plugin validate --strict plugin/`, as CI does.

---

## Execution Plan

Phases are ordered and run sequentially - each phase completes before the next begins, and tasks within a phase execute in order.

### Phase 1: Cards and audit log

```
T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8
```

### Phase 2: Spec revisions, notes and archive

```
T9 → T10 → T11 → T12 → T13 → T14
```

### Phase 3: Sessions linked to cards

```
T15 → T16 → T17 → T18 → T19
```

### Phase 4: Board page

```
T20 → T21 → T22
```

### Phase 5: Prose and docs

```
T23 → T24 → T25 → T26
```

---

## Task Breakdown

### T1: Board rules

**What**: Pure rules: `CARD_STAGES`, `parseStage`, `normalizeTitle`, `normalizeNote`, `checkRef`, `checkSpecSize`, `cardColumn`, and the board error classes with their codes.
**Where**: `src/core/board.ts`
**Depends on**: None
**Reuses**: `CodedeckError` in `src/core/errors.ts`; `LiveSessionStatus` in `src/core/session.ts:116`
**Requirement**: BOARD-03, BOARD-08, BOARD-44, BOARD-18, BOARD-46, BOARD-53, BOARD-28, BOARD-55, BOARD-56

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Title is trimmed, then rejected when empty or over 200 characters with `INVALID_TITLE`
- [x] A stage outside the four names throws `INVALID_STAGE`
- [x] Spec and note bounds are measured in UTF-8 bytes (a 3-byte character at the limit is tested)
- [x] `cardColumn` returns `attention` for `needs_input`, `dead`, `failed`, `orphaned`, `interrupted`; never for `stopped`; never when the stage is `done`; equals the stage with no sessions
- [x] Tests live in `tests/board-rules.test.ts` and assert the outcomes the spec states for the requirements above
- [x] Gate check passes: `npx vitest run tests/board-rules.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(board): Add card stage and attention rules`

---

### T2: Project resolver

**What**: `resolveProject(cwd)` and `resolveProjectArg(path, mode)`.
**Where**: `src/git/project.ts`
**Depends on**: T1
**Reuses**: `execFileAsync` pattern in `src/git/repository.ts`
**Requirement**: BOARD-02, BOARD-07, BOARD-52

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A main checkout, one of its worktrees and a symlink to either resolve to the same real path
- [x] A bare repo and a worktree of it resolve to the bare directory, and two bare repos in one folder resolve to different keys
- [x] A non-git directory resolves to its real path
- [x] A missing path returns its absolute form for `read` and throws `INVALID_PROJECT` for `write`
- [x] Tests live in `tests/board-project.test.ts` and assert the outcomes the spec states for the requirements above
- [x] Gate check passes: `npx vitest run tests/board-project.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(board): Resolve a project from any checkout`

---

### T3: Board schema

**What**: Create `cards`, `card_revisions`, `card_events`, their indexes, the append-only triggers, and add `sessions.card_id` with its index.
**Where**: `src/store/database.ts`
**Depends on**: T2
**Reuses**: `migrate` and `addMissingColumns` at `src/store/database.ts:153`
**Requirement**: BOARD-17

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A new database has the three tables and the `card_id` column
- [x] A database file created without the board gains them on open, with its session rows unchanged
- [x] `UPDATE` and `DELETE` on `card_events` and `card_revisions`, and `DELETE` on `cards`, abort with the append-only message
- [x] Tests live in `tests/board-schema.test.ts` and assert the outcomes the spec states for the requirements above
- [x] Gate check passes: `npx vitest run tests/board-schema.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Add board tables with append-only history`

---

### T4: BoardStore: cards and log

**What**: `BoardStore` with `add`, `get`, `list`, `projects`, `edit`, `move` and `log`, each write appending its event in the same transaction.
**Where**: `src/store/board.ts`
**Depends on**: T3
**Reuses**: `withOperation` in `src/store/claims.ts:182`
**Requirement**: BOARD-01, BOARD-04, BOARD-09, BOARD-14, BOARD-15, BOARD-43, BOARD-57, BOARD-30

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `add` stores stage `backlog`, the trimmed title and a `created` event
- [x] `move` and `edit` log old and new values; a move to the same stage and an edit to the same value log nothing
- [x] `edit` with no field throws `INVALID_EDIT`; an unknown id throws `CARD_NOT_FOUND`
- [x] `log` returns events in strictly increasing `seq`
- [x] Deleting a session row that authored events leaves the events readable with the same author
- [x] `list` returns only the given project's cards, ordered by id
- [x] Tests live in `tests/board-store.test.ts` and assert the outcomes the spec states for the requirements above
- [x] Gate check passes: `npx vitest run tests/board-store.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Add the board store with an audit log`

---

### T5: Board protocol types

**What**: Add the `board.*` method names, their request and result types, `CardView`, and `cardId` on `RunOptions`.
**Where**: `src/daemon/protocol.ts`
**Depends on**: T4
**Reuses**: Claim request types at `src/daemon/protocol.ts:140`
**Requirement**: BOARD-10

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] The ten methods of the design's protocol table are in `RequestMethod` with typed params and results
- [ ] `npm run build` compiles
- [ ] Gate check passes: `npm run build`

**Tests**: none
**Gate**: build

**Commit**: `feat(protocol): Declare the board methods`

---

### T6: Board handlers: cards

**What**: `handleBoardRequest` for `board.add`, `board.list`, `board.projects`, `board.get`, `board.edit`, `board.move`, `board.log`, with `decorate` taking the sessions lookup as a dependency.
**Where**: `src/daemon/board-handlers.ts`
**Depends on**: T5
**Reuses**: Error mapping of `handleClaimRequest` at `src/daemon/daemon.ts:781`
**Requirement**: BOARD-06, BOARD-19

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Each method returns `CardView` objects with `column`, `attention` and `sessions`
- [ ] A `CodedeckError` becomes `{ error: { code, message } }`; any other error is rethrown
- [ ] `board.get` on a card with no spec returns revision `0` and `spec: null`
- [ ] Tests live in `tests/board-handlers.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-handlers.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(daemon): Handle board card requests`

---

### T7: Wire the board into the daemon

**What**: Construct `BoardStore` in the daemon and route every `board.*` method to `handleBoardRequest`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T6
**Reuses**: Store construction at `src/daemon/daemon.ts:342`; `tests/helpers/daemon-seam.ts`
**Requirement**: BOARD-01, BOARD-06

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] A `board.add` then `board.list` through the daemon seam returns the card
- [ ] An unknown `board.x` method answers the daemon's existing unknown-method error
- [ ] Tests live in `tests/board-daemon.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Serve the board over the socket`

---

### T8: `board` CLI: cards

**What**: `codedeck board add | list | show | edit | move | log` with `--json`, `--project`, `--session`, `resolveAuthor`, and registration in `src/cli/index.ts`.
**Where**: `src/cli/commands/board.ts`
**Depends on**: T7
**Reuses**: `src/cli/commands/claims.ts`
**Requirement**: BOARD-05, BOARD-10, BOARD-16, BOARD-48

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] With `--json` a success prints one object and a failure prints `{ "error": { "code", "message" } }` on stderr with a non-zero exit; without it the failure line contains the code
- [ ] The author is the first non-empty of `--session`, `CODEDECK_SESSION_ID`, `human`
- [ ] A daemon that cannot be started yields `DAEMON_UNAVAILABLE`
- [ ] `show` prints revision `0` for a card with no spec
- [ ] Tests live in `tests/board-cli.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(cli): Add the board command`

---

### T9: BoardStore: spec revisions

**What**: `writeSpec`, `revision`, `revisions`, and `add` with an initial spec in one transaction.
**Where**: `src/store/board.ts`
**Depends on**: None (starts after Phase 1 is complete)
**Reuses**: T4
**Requirement**: BOARD-11, BOARD-12, BOARD-13, BOARD-21, BOARD-45, BOARD-23

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Revisions number from 1 with no gaps and each logs `spec_revised` with its number
- [ ] A byte-identical write returns `changed: false`, keeps the number and logs nothing
- [ ] Two writes from two connections to one file both survive as consecutive revisions
- [ ] An unknown revision number throws `REVISION_NOT_FOUND`
- [ ] `add` with a spec logs `created` and `spec_revised`
- [ ] An empty spec is stored as a revision
- [ ] Tests live in `tests/board-store-spec.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-store-spec.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Keep every spec revision of a card`

---

### T10: Board handlers: spec

**What**: `board.spec`, and `revision`, `revisions` and `log` options on `board.get`.
**Where**: `src/daemon/board-handlers.ts`
**Depends on**: T9
**Reuses**: T6
**Requirement**: BOARD-19, BOARD-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `board.spec` over 262144 UTF-8 bytes answers `SPEC_TOO_LARGE` and stores nothing
- [ ] `board.get` returns the current text by default and revision `n` when asked
- [ ] Tests live in `tests/board-handlers.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-handlers.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(daemon): Handle spec writes and revision reads`

---

### T11: `board` CLI: spec

**What**: `board spec <id> --file <path> | -`, `show --revision <n>`, `add --spec-file <path> | --spec -`.
**Where**: `src/cli/commands/board.ts`
**Depends on**: T10
**Reuses**: T8
**Requirement**: BOARD-47, BOARD-20, BOARD-11, BOARD-21

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Both or neither of `--file` and `-` fails with `INVALID_SPEC_INPUT` before any request
- [ ] An unreadable file fails with `SPEC_UNREADABLE` before any request
- [ ] A spec written from a file and one from stdin both read back byte-for-byte with `show` and `show --revision 1`
- [ ] Tests live in `tests/board-cli-spec.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(cli): Write and read card specs`

---

### T12: BoardStore: notes and archive

**What**: `note`, `setArchived`, the archived guard on `edit`, `move`, `writeSpec` and `note`, `list` with archived cards, and the ref bound.
**Where**: `src/store/board.ts`
**Depends on**: T11
**Reuses**: T4, T9
**Requirement**: BOARD-24, BOARD-46, BOARD-31, BOARD-54, BOARD-40, BOARD-42, BOARD-41, BOARD-53

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] A note is stored trimmed; an empty or over-16384-byte note throws `INVALID_NOTE`
- [ ] Archiving hides the card from `list`, keeps `get` and `log`, and `--undo` restores it; repeating either logs nothing
- [ ] `setArchived(…, hasActiveSessions: true)` throws `CARD_HAS_ACTIVE_SESSIONS`
- [ ] Each of the four writes on an archived card throws `CARD_ARCHIVED`
- [ ] A ref over 500 characters throws `INVALID_REF`; an empty ref clears it and logs `ref_changed`
- [ ] Tests live in `tests/board-store-archive.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-store-archive.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Add card notes and archiving`

---

### T13: Board handlers: notes and archive

**What**: `board.note`, `board.archive`, and `archived` on `board.list`.
**Where**: `src/daemon/board-handlers.ts`
**Depends on**: T12
**Reuses**: T10
**Requirement**: BOARD-24, BOARD-31, BOARD-42

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `board.archive` asks the sessions dependency for active linked sessions and passes the answer to the store
- [ ] `board.list` with `archived: true` includes archived cards, marked
- [ ] Tests live in `tests/board-handlers.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-handlers.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(daemon): Handle card notes and archiving`

---

### T14: `board` CLI: notes, archive, ref

**What**: `board note`, `board archive [--undo]`, `list --archived`, and `--ref` on `add` and `edit`.
**Where**: `src/cli/commands/board.ts`
**Depends on**: T13
**Reuses**: T11
**Requirement**: BOARD-24, BOARD-31, BOARD-41, BOARD-42

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Each subcommand reaches its method and honours `--json`
- [ ] A note written with `CODEDECK_SESSION_ID` set appears in `board log --json` under that session id
- [ ] Tests live in `tests/board-cli-archive.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(cli): Add card notes, archive and ref`

---

### T15: Sessions carry a card

**What**: `cardId` on `Session`, written and read by `SessionStore`, plus `listByCards`.
**Where**: `src/store/sessions.ts`
**Depends on**: None (starts after Phase 2 is complete)
**Reuses**: `create` at `src/store/sessions.ts:141`
**Requirement**: BOARD-25, BOARD-29

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] A session created with `cardId` reads back with it; one without reads back `undefined`
- [ ] `listByCards` returns every session of the given cards regardless of age, and nothing for an empty list
- [ ] Tests live in `tests/board-session-store.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-session-store.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Record the card a session works on`

---

### T16: BoardStore: link a session

**What**: `linkSession(cardId, sessionId)`: set the column, log `session_linked`, move `backlog` to `doing`, all authored by `system`.
**Where**: `src/store/board.ts`
**Depends on**: T15
**Reuses**: T15
**Requirement**: BOARD-25, BOARD-22

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] One transaction writes the column and the event
- [ ] A card in `backlog` moves to `doing` with a `stage_changed` event by `system`; a card in any other stage does not move
- [ ] A card moved back to `backlog` moves again on the next link
- [ ] Tests live in `tests/board-store-link.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-store-link.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Link sessions to cards`

---

### T17: `session.create` resolves the card

**What**: Validate `cardId` right after the parent lookup, inherit the parent's card when none is given, and call `linkSession` after `sessions.create`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T16
**Reuses**: Parent lookup at `src/daemon/daemon.ts:834`
**Requirement**: BOARD-25, BOARD-26, BOARD-27, BOARD-22, BOARD-50

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] An unknown or archived card answers `CARD_NOT_FOUND` or `CARD_ARCHIVED` and leaves no worktree, no session row and no spawned process
- [ ] A child of a linked parent is linked to the same card with its own `session_linked` event
- [ ] `session.send` on a linked session adds no event and moves no stage
- [ ] A session with no card and no linked parent has no `cardId`
- [ ] Tests live in `tests/board-linkage.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Link a new session to its card`

---

### T18: Cards show live sessions

**What**: Give `handleBoardRequest` the real sessions lookup with live status, so `decorate` and the archive guard use it.
**Where**: `src/daemon/board-handlers.ts`
**Depends on**: T17
**Reuses**: `withLiveStatus` at `src/daemon/daemon.ts:65`
**Requirement**: BOARD-28, BOARD-55, BOARD-56, BOARD-29, BOARD-49

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] A card with a failed session reports column `attention`; after that session is resumed and completes, the column equals the stage
- [ ] A session whose process is gone counts as `dead`
- [ ] `board.archive` with an active linked session answers `CARD_HAS_ACTIVE_SESSIONS`
- [ ] Each session in a `CardView` has id, role, agent, live status and creation time
- [ ] Tests live in `tests/board-attention.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Derive card attention from live sessions`

---

### T19: `run --card`

**What**: Add `--card <id>` to `run` and print the daemon's error code when session creation is refused.
**Where**: `src/cli/commands/run.ts`
**Depends on**: T18
**Reuses**: Options at `src/cli/commands/run.ts:34`; `tests/run-linkage.test.ts`
**Requirement**: BOARD-25, BOARD-27

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `--card 12` sends `cardId: 12`; a non-integer value is rejected before any request
- [ ] A refused creation prints a line containing the code and exits non-zero
- [ ] Tests live in `tests/run-card.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/run-card.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(run): Dispatch a worker onto a card`

---

### T20: Board API routes

**What**: `GET /api/board` and `GET /api/board/card`, calling `board.projects`, `board.list` and `board.get` through `IpcClient`.
**Where**: `src/web/board-routes.ts`
**Depends on**: None (starts after Phase 3 is complete)
**Reuses**: `createSessionsRoutes` in `src/web/sessions-routes.ts:280`
**Requirement**: BOARD-32, BOARD-51, BOARD-36

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `/api/board` returns `projects`, the selected `project` (the parameter, else the most recently changed) and its non-archived cards
- [ ] `/api/board/card` returns the card, spec, revisions and log, the given revision's text with `revision=`, and 404 for an unknown id or revision
- [ ] A failing daemon call answers 500
- [ ] Tests live in `tests/board-routes.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-routes.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Serve the board as JSON`

---

### T21: Board page

**What**: Self-contained page: five columns, project selector remembered across visits, card detail with escaped spec, revision list and log, 2 s refresh that keeps the selection.
**Where**: `src/web/board-page.ts`
**Depends on**: T20
**Reuses**: Render-plus-`startPage` structure of `src/web/sessions-page.ts`; `src/web/brand.ts`
**Requirement**: BOARD-33, BOARD-34, BOARD-35, BOARD-36

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] The pure render functions place each card in the column the API reported
- [ ] Spec text containing `<script>` is rendered escaped
- [ ] The selected card and project survive a repaint; a failed fetch keeps the last render and shows an error line
- [ ] Tests live in `tests/board-page.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-page.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Add the board page`

---

### T22: Register the board in the console

**What**: Add the board routes and the "Board" navigation entry.
**Where**: `src/cli/commands/ui.ts`
**Depends on**: T21
**Reuses**: Route assembly at `src/cli/commands/ui.ts:33`
**Requirement**: BOARD-33

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `/board` and both API paths are served by the console
- [ ] Every console page lists "Board" in its navigation
- [ ] Tests live in `tests/web-cli.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/web-cli.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): List the board in the console`

---

### T23: Skill teaches the board

**What**: Add the board flow to the skill and drop the `--no-worktree` rule for specs that live on a card.
**Where**: `skills/use-codedeck/SKILL.md`
**Depends on**: None (starts after Phase 4 is complete)
**Reuses**: Existing skill sections
**Requirement**: BOARD-37, BOARD-39

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] The flow appears in the order the spec gives: card, spec, `run --card`, `board show`, move after verifying the diff
- [ ] The quick reference lists the board commands
- [ ] A test pins the five steps and the removed rule
- [ ] Tests live in `tests/board-prose.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-prose.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `docs(skills): Teach the board flow in use-codedeck`

---

### T24: Dispatching roles require a card

**What**: A `board` partial included by `orchestrator`, `orchestrator-edit`, `orchestrator-read`, `general` and `auditor`, then `npm run build:plugin`.
**Where**: `plugin/prompts/_partials/board.md`
**Depends on**: T23
**Reuses**: `includes:` handling in `scripts/copy-plugin.mjs`
**Requirement**: BOARD-38

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Each of the five generated agents contains the rule that every dispatched slice has a card
- [ ] The prose tests that pin role text pass with the new partial
- [ ] Tests live in `tests/board-prose.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-prose.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(plugin): Require a card for every dispatched slice`

---

### T25: Reviewer reads its card

**What**: Limit the reviewer, in prose, to `board show`, `board log` and `board note` on its own card.
**Where**: `plugin/prompts/roles/reviewer.md`
**Depends on**: T24
**Reuses**: Existing reviewer body
**Requirement**: BOARD-38

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] The generated reviewer agent names the three allowed commands and no board write besides `note`
- [ ] Tests live in `tests/board-prose.test.ts` and assert the outcomes the spec states for the requirements above
- [ ] Gate check passes: `npx vitest run tests/board-prose.test.ts`

**Tests**: unit
**Gate**: quick

**Commit**: `feat(plugin): Let the reviewer read and annotate its card`

---

### T26: Document the board protocol

**What**: Add the `board.*` methods and `cardId` on `session.create` to the protocol document.
**Where**: `docs/protocol.md`
**Depends on**: T25
**Reuses**: Existing method sections
**Requirement**: BOARD-10

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Every method of the design's protocol table is documented with params, result and error codes
- [ ] Gate check passes: `npm run build`

**Tests**: none
**Gate**: build

**Commit**: `docs(protocol): Describe the board methods`

---

## Phase Execution Map

```
Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5

Phase 1:  T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8
Phase 2:  T9 → T10 → T11 → T12 → T13 → T14
Phase 3:  T15 → T16 → T17 → T18 → T19
Phase 4:  T20 → T21 → T22
Phase 5:  T23 → T24 → T25 → T26
```

Batches for Execute, whole phases, about seven tasks each: Phase 1 (8 tasks), Phase 2 (6), Phase 3 (5), Phases 4 and 5 together (7). Four workers, one after another. The build gate runs at the end of each phase.

---

## Task Granularity Check

| Task | Scope | Status |
| ---- | ----- | ------ |
| T1: Board rules | 1 file, cohesive functions | ✅ Granular |
| T2: Project resolver | 1 file, 1 concern | ✅ Granular |
| T3: Board schema | 1 file, 1 concern | ✅ Granular |
| T4: BoardStore: cards and log | 1 file, cohesive functions | ✅ Granular |
| T5: Board protocol types | 1 file, 1 concern | ✅ Granular |
| T6: Board handlers: cards | 1 file, 1 concern | ✅ Granular |
| T7: Wire the board into the daemon | 1 file, 1 concern | ✅ Granular |
| T8: `board` CLI: cards | 1 file, cohesive functions | ✅ Granular |
| T9: BoardStore: spec revisions | 1 file, 1 concern | ✅ Granular |
| T10: Board handlers: spec | 1 file, 1 concern | ✅ Granular |
| T11: `board` CLI: spec | 1 file, 1 concern | ✅ Granular |
| T12: BoardStore: notes and archive | 1 file, cohesive functions | ✅ Granular |
| T13: Board handlers: notes and archive | 1 file, 1 concern | ✅ Granular |
| T14: `board` CLI: notes, archive, ref | 1 file, 1 concern | ✅ Granular |
| T15: Sessions carry a card | 1 file, 1 concern | ✅ Granular |
| T16: BoardStore: link a session | 1 file, 1 concern | ✅ Granular |
| T17: `session.create` resolves the card | 1 file, 1 concern | ✅ Granular |
| T18: Cards show live sessions | 1 file, 1 concern | ✅ Granular |
| T19: `run --card` | 1 file, 1 concern | ✅ Granular |
| T20: Board API routes | 1 file, 1 concern | ✅ Granular |
| T21: Board page | 1 file, 1 concern | ✅ Granular |
| T22: Register the board in the console | 1 file, 1 concern | ✅ Granular |
| T23: Skill teaches the board | 1 file, 1 concern | ✅ Granular |
| T24: Dispatching roles require a card | 1 file, 1 concern | ✅ Granular |
| T25: Reviewer reads its card | 1 file, 1 concern | ✅ Granular |
| T26: Document the board protocol | 1 file, 1 concern | ✅ Granular |

T8 also adds one registration line in `src/cli/index.ts`, and T15 adds the `cardId` field to the `Session` type in `src/core/session.ts`; T24 adds one `includes:` line to five role files. Each is the wiring its own deliverable needs to be testable.

---

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| ---- | ---------------------- | ------------- | ------ |
| T1 | None | None | ✅ Match |
| T2 | T1 | T1 | ✅ Match |
| T3 | T2 | T2 | ✅ Match |
| T4 | T3 | T3 | ✅ Match |
| T5 | T4 | T4 | ✅ Match |
| T6 | T5 | T5 | ✅ Match |
| T7 | T6 | T6 | ✅ Match |
| T8 | T7 | T7 | ✅ Match |
| T9 | None (after Phase 1) | First of its phase, no arrow in | ✅ Match |
| T10 | T9 | T9 | ✅ Match |
| T11 | T10 | T10 | ✅ Match |
| T12 | T11 | T11 | ✅ Match |
| T13 | T12 | T12 | ✅ Match |
| T14 | T13 | T13 | ✅ Match |
| T15 | None (after Phase 2) | First of its phase, no arrow in | ✅ Match |
| T16 | T15 | T15 | ✅ Match |
| T17 | T16 | T16 | ✅ Match |
| T18 | T17 | T17 | ✅ Match |
| T19 | T18 | T18 | ✅ Match |
| T20 | None (after Phase 3) | First of its phase, no arrow in | ✅ Match |
| T21 | T20 | T20 | ✅ Match |
| T22 | T21 | T21 | ✅ Match |
| T23 | None (after Phase 4) | First of its phase, no arrow in | ✅ Match |
| T24 | T23 | T23 | ✅ Match |
| T25 | T24 | T24 | ✅ Match |
| T26 | T25 | T25 | ✅ Match |

---

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| ---- | --------------------------- | --------------- | --------- | ------ |
| T1: Board rules | Core rules | unit | unit | ✅ OK |
| T2: Project resolver | Git helper | unit | unit | ✅ OK |
| T3: Board schema | Schema | unit | unit | ✅ OK |
| T4: BoardStore: cards and log | Store | unit | unit | ✅ OK |
| T5: Board protocol types | Protocol types | none | none | ✅ OK |
| T6: Board handlers: cards | Daemon handler | unit | unit | ✅ OK |
| T7: Wire the board into the daemon | Daemon wiring | integration | integration | ✅ OK |
| T8: `board` CLI: cards | CLI command | integration | integration | ✅ OK |
| T9: BoardStore: spec revisions | Store | unit | unit | ✅ OK |
| T10: Board handlers: spec | Daemon handler | unit | unit | ✅ OK |
| T11: `board` CLI: spec | CLI command | integration | integration | ✅ OK |
| T12: BoardStore: notes and archive | Store | unit | unit | ✅ OK |
| T13: Board handlers: notes and archive | Daemon handler | unit | unit | ✅ OK |
| T14: `board` CLI: notes, archive, ref | CLI command | integration | integration | ✅ OK |
| T15: Sessions carry a card | Store | unit | unit | ✅ OK |
| T16: BoardStore: link a session | Store | unit | unit | ✅ OK |
| T17: `session.create` resolves the card | Daemon wiring | integration | integration | ✅ OK |
| T18: Cards show live sessions | Daemon wiring | integration | integration | ✅ OK |
| T19: `run --card` | CLI command | integration (the option is exercised as a unit: the request is captured, as `tests/run-linkage.test.ts` does) | unit | ✅ OK |
| T20: Board API routes | Web route | unit | unit | ✅ OK |
| T21: Board page | Web page | unit | unit | ✅ OK |
| T22: Register the board in the console | Web route | unit | unit | ✅ OK |
| T23: Skill teaches the board | Skill and prompt prose | unit | unit | ✅ OK |
| T24: Dispatching roles require a card | Skill and prompt prose | unit | unit | ✅ OK |
| T25: Reviewer reads its card | Skill and prompt prose | unit | unit | ✅ OK |
| T26: Document the board protocol | Docs and protocol types | none | none | ✅ OK |

---

## Requirement coverage

All 57 requirements are named by at least one task. The six edge cases of the spec are covered by T2 (non-git cwd), T3 (older database), T4 (empty project, unknown `--session` as author), T9 (empty spec), T16 (back to `backlog`), T17 and T18 (no linked sessions, resume on an archived card).
