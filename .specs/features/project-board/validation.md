# Project Board Validation

**Date**: 2026-12-20
**Round**: 4 (re-verification after the round-3 fixes, commits `dcd4408..HEAD`)
**Spec**: `.specs/features/project-board/spec.md`
**Diff range**: `git diff a0a579e...HEAD` (HEAD = `e4ef8a2`, main merged in); feature commits `git log --no-merges a0a579e..HEAD` (`2931377..ca01509`)
**Verifier**: independent sub-agent (author ≠ verifier)

**Verdict**: FAIL

Reason: the shipped code matches every criterion (read against the spec and probed end to end), all 12 round-3 survivors are now killed and all 12 round-3 gaps are closed. The verdict fails on the sensor alone: 15 new non-equivalent mutants, in places rounds 1 to 3 did not probe, survive on behaviour a criterion states. They fall into 8 test gaps (BOARD-06/28, 12, 19, 29, 32, 35, 39, 43). No code defect was found. Two more survivors touch behaviour no criterion states and are listed as residual.

---

## Task Completion

| Task | Status | Notes |
| ---- | ------ | ----- |
| All tasks in `tasks.md` | Done | 128 checked boxes, 0 unchecked |

---

## Round 3 gaps

### The 12 round-3 survivors, re-injected

| # | File:line | Mutation | Round 4 | Killed by |
| - | --------- | -------- | ------- | --------- |
| P8 | `src/daemon/board-handlers.ts:125` | `board.edit` reads a missing `ref` as `null` | Killed | `tests/board-handlers.test.ts:499-505` `expect(request("board.edit", { cardId: 1, author: "human" }).error).toMatchObject({ code: "INVALID_EDIT", ... })`, `.result.card.ref).toBe("R-1")` |
| P9 | `src/git/project.ts:47` | missing `--project` returned as typed | Killed | `tests/board-project.test.ts:99-100` `expect(await resolveProjectArg(relative, "read")).toBe(path.resolve(relative))` |
| P10 | `src/store/board.ts:270` | revision `0` answers a null spec | Killed | `tests/board-store-spec.test.ts:156`, `:159` `expectCode(() => store.revision(card.id, 0), "REVISION_NOT_FOUND")`; `tests/board-routes.test.ts:188` `expect(response.status).toBe(404)` |
| P11 | `src/cli/commands/board.ts:349` | `move` always records `human` | Killed | `tests/board-cli-spec.test.ts:258-260` `toHaveBeenCalledWith("board.move", expect.objectContaining({ author }))` over five flag/env cases |
| P11b | `src/cli/commands/board.ts:284` | `spec` always records `human` | Killed | same table test, `spec` row |
| P12 | `src/web/board-page.ts:166` | refresh ignores `response.ok` | Killed | `tests/board-page.test.ts:510-512` (board case) `toEqual(rendered)`, `hidden).toBe(false)`, `textContent).toBe("Could not read the board: no daemon")` |
| P13 | `src/store/board.ts:311-312` | active-session guard before the no-op | Killed | `tests/board-handlers.test.ts:516-517` `expect(request("board.archive", ..., linked).result.card).toEqual(before)` |
| P14 | `src/store/board.ts:231-232` | `move` archived guard before the no-op | Killed | `tests/board-store-archive.test.ts:177` `expect(store.move(card.id, "backlog", "other")).toEqual(archived)` |
| P15 | `src/web/board-page.ts:66` | revision item drops author and time | Killed | `tests/board-page.test.ts:145-146` |
| P22 | `src/web/board-page.ts:81` | page log entry drops author and time | Killed | `tests/board-page.test.ts:147-148` |
| P23 | `src/cli/commands/board.ts:198-200` | `add` reads `--spec-file` after reaching the daemon | Killed | `tests/board-cli-spec.test.ts:268-270` `expect(ensureDaemonStarted).not.toHaveBeenCalled()` |
| P24 | `src/web/board-page.ts:153` | card detail load ignores `response.ok` | Killed | `tests/board-page.test.ts:510-512` (card case) |

**12 of 12 killed.**

### The six spec-bound gaps of round 3

| # | Round-3 gap | Now | Evidence |
| - | ----------- | --- | -------- |
| 1 | BOARD-04/27: `run --card 0\|-2\|abc` printed no code (code deviation) | Closed | `src/cli/commands/run.ts:79` prints `[CARD_NOT_FOUND] ...`; `tests/run-card.test.ts:85` `expect(errors).toEqual(['[CARD_NOT_FOUND] Invalid --card "${value}": expected a positive integer card id.'])` for `abc`, `1.5`, `0`, `-2`; built CLI: all four exit 3 with the code |
| 2 | BOARD-57/43: `INVALID_EDIT` and an ungiven ref at the handler (P8) | Closed | `tests/board-handlers.test.ts:495-508` |
| 3 | BOARD-07: absolute form of a relative missing path (P9) | Closed | `tests/board-project.test.ts:99-100` |
| 4 | BOARD-36: revision `0` (P10) | Closed | `tests/board-store-spec.test.ts:156`, `:159`; `tests/board-routes.test.ts:174-193` through the real handler |
| 5 | BOARD-16: author on `move`, `spec`, `edit`, `archive` (P11, P11b) | Closed | `tests/board-cli-spec.test.ts:237-264` (five writes, five flag/env cases); `add` at `tests/board-cli.test.ts:94-97` |
| 6 | BOARD-36: the page on an HTTP 500 (P12) | Closed | `tests/board-page.test.ts:487-513` |

### The six residuals of round 3

| # | Round-3 residual | Now | Evidence |
| - | ---------------- | --- | -------- |
| P13 | `archive` on an archived card with a live session | Closed: spec decided (spec.md:59), now pinned | `tests/board-handlers.test.ts:510-518` |
| P14 | no-op `move`/`edit`/`spec` on an archived card | Closed: BOARD-40 reworded (spec.md:223), pinned | `tests/board-store-archive.test.ts:171-184` |
| P15 | fields of a revision item on the page | Closed (pinned) | `tests/board-page.test.ts:145-146` |
| P22 | fields of a log entry on the page | Closed (pinned) | `tests/board-page.test.ts:147-148` |
| P23 | `add --spec-file` read before the daemon | Closed: BOARD-20 now names it (spec.md:128), pinned | `tests/board-cli-spec.test.ts:266-272` |
| P24 | page when one card read fails | Closed (pinned) | `tests/board-page.test.ts:487-513` |

**12 of 12 round-3 gaps closed, 0 open.**

---

## Spec-Anchored Acceptance Criteria

Re-derived from scratch. Paths are under `tests/`. "Q<n>" refers to the sensor table. "PASS" means the asserted value equals the spec outcome and no probed mutant survived on it; "GAP (test)" means evidence exists but a spec-bound mutant survived.

### P1: Cards per project

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-01 | card in the caller's project, stage `backlog`, title trimmed, id printed | `board-store.test.ts:41-48` `toMatchObject({ project: "/repo", title: "Login flow", stage: "backlog", ... })`; `board-cli.test.ts:84` `expect(logs).toEqual(["7"])` | PASS |
| BOARD-02 | checkout, worktree and symlinks share one key; bare repo is its own dir; non-git is the real path | `board-project.test.ts:53-56` `toBe(expected)` x4; `:69-71`; `:80-81` | PASS |
| BOARD-03 | `INVALID_TITLE` for empty or over 200 code points, nothing changed | `board-store.test.ts:215-225`, `:236-240`, `:248-252`; `board-rules.test.ts:47-49`, `:53-56` | PASS |
| BOARD-04 | `CARD_NOT_FOUND` for unknown, zero, negative or non-numeric id on every command, nothing changed | `board-store.test.ts:260-263`; `board-handlers.test.ts:453`; `board-cli.test.ts:333-335` `expect(JSON.parse(errors[0]!).error.code).toBe("CARD_NOT_FOUND")`, `expect(request).not.toHaveBeenCalled()` over 7 subcommands x 3 ids; `run-card.test.ts:84-85` | PASS |
| BOARD-05 | daemon started; else `DAEMON_UNAVAILABLE`, non-zero, nothing written | `board-cli.test.ts:76`; `:366-373` | PASS |
| BOARD-06 | non-archived cards of the project, id ascending, with id, title, stage, column, attention, ref, session count | `board-store.test.ts:69-71`; `board-handlers.test.ts:93-95`; `board-cli.test.ts:118-120`, `:139-141` | GAP (test): every list test that has sessions has one card, so nothing checks that a card gets only its own sessions (Q59, Q85). Code is right (`src/daemon/board-handlers.ts:58-65`) |
| BOARD-07 | `--project` resolved like BOARD-02 when it exists, absolute form when not | `board-project.test.ts:91`, `:98`, `:100`; `board-cli.test.ts:116` | PASS |
| BOARD-52 | `INVALID_PROJECT`, nothing created | `board-project.test.ts:106`; `board-cli.test.ts:77` `toHaveBeenCalledWith("/repo", "write")` | PASS |
| BOARD-08 | stage stored | `board-store.test.ts:126`; `board-handlers.test.ts:125`; `board-cli.test.ts:243-248` | PASS |
| BOARD-44 | `INVALID_STAGE`, nothing changed | `board-rules.test.ts:31`; `board-handlers.test.ts:465-466` | PASS |
| BOARD-09 | success, no change, no log entry | `board-store.test.ts:145-146` `expect(same).toEqual(card)`, log length 1 | PASS |
| BOARD-43 | given values stored, empty `--ref` clears, equal value is no change | `board-store.test.ts:174-187`, `:197-198`; `board-store-archive.test.ts:161-166`; `board-handlers.test.ts:504-507`; `board-cli.test.ts:229-234`; `board-cli-archive.test.ts:230` | GAP (test): "equal" is asserted only with the identical value. A store that compares case-insensitively drops `--title "login flow"` on `Login flow` and passes every test (Q57, Q58). Code is right (`src/store/board.ts:208`, `:211`) |
| BOARD-57 | `INVALID_EDIT` when neither flag is given | `board-store.test.ts:206`; `board-handlers.test.ts:499-503` | PASS |
| BOARD-10 | one JSON object on success; `{error:{code,message}}` on stderr + non-zero; readable line with the code otherwise | `board-cli.test.ts:105-106`; `:344-348`; `:356-358` | PASS |

### P1: Spec on the card

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-11 | next revision, from 1, no gaps | `board-store-spec.test.ts:37-41` `toEqual([1, 2])`; `board-cli-spec.test.ts:103`, `:114` | PASS |
| BOARD-47 | `INVALID_SPEC_INPUT`, nothing stored | `board-cli-spec.test.ts:120-123`, `:129-132` | PASS |
| BOARD-12 | number kept and no log entry only for a byte-identical text | `board-store-spec.test.ts:57-60` `toMatchObject({ revision: 1, changed: false })` | GAP (test): only the identical side is asserted. A store that compares trimmed text silently drops a write that differs in whitespace and passes every test (Q24). Code is right (`src/store/board.ts:251`) |
| BOARD-13 | two concurrent writes kept as consecutive revisions, the later commit current | `board-store-spec.test.ts:135`, `:140-144` | PASS |
| BOARD-19 | title, stage, column, attention, ref, linked sessions, revision number, full text | `board-cli.test.ts:200-211` `expect(logs).toEqual([... 10 lines ...])` | GAP (test), minor: the spec fixture has no surrounding whitespace, so a `show` that prints the text trimmed passes (Q77). The `--json` path is exact (`board-cli-spec.test.ts:229`, `:233`). Code is right (`src/cli/commands/board.ts:267`) |
| BOARD-48 | revision `0`, JSON `spec: null` | `board-cli.test.ts:167`, `:219`; `board-handlers.test.ts:114-115` | PASS |
| BOARD-21 | revision `n` printed | `board-cli-spec.test.ts:193-195`, `:203`, `:233`; `board-handlers.test.ts:207` | PASS |
| BOARD-45 | `REVISION_NOT_FOUND` for a missing revision, zero, negative or non-number | `board-cli-spec.test.ts:183-185`; `board-store-spec.test.ts:156-160`; `board-handlers.test.ts:216` | PASS |
| BOARD-18 | `SPEC_TOO_LARGE`, nothing stored | `board-rules.test.ts:81`, `:85`; `board-handlers.test.ts:193-198`; `board-store-spec.test.ts:244-250` | PASS |
| BOARD-20 | `SPEC_UNREADABLE` before the daemon, for `spec --file` and `add --spec-file` | `board-cli-spec.test.ts:138-140`; `:268-270` | PASS |
| BOARD-23 | card and revision 1 in one transaction; `created` and `spec_revised` logged | `board-store-spec.test.ts:203-212`, `:227-233`; `board-handlers.test.ts:245-247`; `board-cli-spec.test.ts:152-154`, `:164-166` | PASS |

### P1: Audit log

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-14 | one entry per change with type, author, ISO 8601 UTC time, old/new value or revision number | `board-store.test.ts:292-316`; `:130-135`; `:178-187`; `board-store-spec.test.ts:45-46`; `board-store-link.test.ts:51-56` | PASS |
| BOARD-15 | strictly increasing sequence; `board log` in commit order, each line with sequence, type, author, time, data | `board-store.test.ts:157-162`; `board-schema.test.ts:181`; `board-cli.test.ts:293-303` | PASS |
| BOARD-16 | author is `--session`, else `CODEDECK_SESSION_ID`, else `human`, trimmed, on every write | `board-cli.test.ts:379-382`; `:94-97` (`add`); `board-cli-spec.test.ts:238-262` (`move`, `spec`, `edit`, `archive`, `note`) | PASS |
| BOARD-17 | nothing deletes a card or edits/deletes an entry or revision | `board-schema.test.ts:140-144` `expectAppendOnly(...)` x5, counts `:155-157`; no delete in `src/daemon/protocol.ts:25-34`, the store or the CLI (by reading) | PASS |
| BOARD-24 | `note` entry with trimmed text | `board-store-archive.test.ts:35-41`; `board-handlers.test.ts:261-267` | PASS |
| BOARD-46 | `INVALID_NOTE`, nothing appended | `board-rules.test.ts:72-73`; `board-store-archive.test.ts:49-51`; `board-handlers.test.ts:275-279` | PASS |
| BOARD-30 | entries keep the author id after the session row is removed | `board-store.test.ts:329-331` | PASS |

### P1: Sessions linked to cards

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-25 | card stored on the session; `session_linked` by `system` | `board-linkage.test.ts:150-157`, `:128`, `:183-187`; `board-store-link.test.ts:45-56`; `run-card.test.ts:68` | PASS |
| BOARD-26 | child inherits the parent's card with its own entry | `board-linkage.test.ts:167-173`, `:140-142` | PASS |
| BOARD-27 | `CARD_NOT_FOUND` / `CARD_ARCHIVED` before worktree, row or process; code in `run` output | `board-linkage.test.ts:88-95`, `:111-118`; `run-card.test.ts:96-97`, `:85` | PASS |
| BOARD-22 | `backlog` card moves to `doing`, logged by `system`; other stages stay | `board-store-link.test.ts:92-99`, `:118-124`; `board-linkage.test.ts:158` | PASS |
| BOARD-50 | `send` adds no entry and moves no stage | `board-linkage.test.ts:221-222` `toEqual(logBefore)` | PASS |
| BOARD-28 | `attention: true`, column `attention` for the five statuses | `board-rules.test.ts:109-111`; `board-attention.test.ts:67`; `board-handlers.test.ts:162` | PASS for one card (shares the Q59 gap with BOARD-06 when a project lists several cards) |
| BOARD-55 | `attention: false`, column = stage when `done` or no such session | `board-rules.test.ts:114-131`; `board-attention.test.ts:96`, `:126` | PASS |
| BOARD-56 | live status; gone process is `dead`; `stopped` not counted | `board-attention.test.ts:105-107`, `:116`; `board-rules.test.ts:114` | PASS |
| BOARD-29 | each session with id, role, agent, live status, creation time | `board-attention.test.ts:136-144`; `board-handlers.test.ts:153-161` | GAP (test): every fixture has `createdAt` equal to `updatedAt`, so a view that serves the update time as the creation time passes (Q61). Code is right (`src/daemon/board-handlers.ts:43`) |

### P2: Board page

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-32 | `projects`, selected `project` (parameter, else the one with the most recent log entry on any of its cards), its non-archived `cards` | `board-routes.test.ts:67-70`, `:76`, `:83`; `board-store.test.ts:100`, `:108-111`; `board-store-link.test.ts:93`, `:119` | GAP (test): recency is pinned for `add`, `note` and a link, with one card per project. `MIN(updated_at)` in place of `MAX` passes (Q70), and so does a `move`, `spec`, `edit` or `archive` that does not bump the card's time (Q73 to Q76); each makes the default project wrong. Code is right (`src/store/board.ts:185`, `:218`, `:235`, `:259`, `:315`) |
| BOARD-51 | card, spec text, revisions (number, author, time), log; `revision=<n>` selects | `board-routes.test.ts:112-114`, `:131-133`; `board-handlers.test.ts:225-234` | PASS |
| BOARD-33 | self-contained page, "Board" in the navigation, five columns, refreshed every 2 s | `board-page.test.ts:94-95`, `:432-434`, `:245-254`, `:477-481`; `web-cli.test.ts:304-305` | PASS |
| BOARD-34 | selector when more than one project; choice remembered across visits | `board-page.test.ts:125-129`, `:313-315`, `:378-380`, `:432` | PASS |
| BOARD-35 | selecting a card shows its current spec as escaped plain text, its revision list and log; loads a chosen revision; selection survives refresh | `board-page.test.ts:137-148`, `:183-186`, `:283-291`, `:345-348`, `:462-472` | GAP (test): no test selects a second card after a revision was chosen. A page that keeps the old revision number then asks for `/api/board/card?id=<new>&revision=<old>` and shows a non-current spec, or an error, and passes (Q53). Code is right (`src/web/board-page.ts:202-203`) |
| BOARD-36 | API 500; page keeps last state with an error line; unknown card or revision is 404 | `board-routes.test.ts:93-94`, `:148`, `:159`, `:170`, `:188`; `board-page.test.ts:408-410`, `:510-512` | PASS |

### P2: Agents are taught the board

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-37 | five steps in the spec's order | `board-prose.test.ts:22-34` `expect(at, step).toBeGreaterThan(cursor)` | PASS |
| BOARD-38 | dispatching roles require a card; reviewer limited in prose to `show`, `log`, `note` on its own card | `board-prose.test.ts:80-81`, `:85`, `:96-98`, `:104-105`, `:118` | PASS |
| BOARD-39 | the skill no longer requires `--no-worktree` for a spec on a card | `board-prose.test.ts:59-64` | GAP (test): the three regexes accept the opposite rule. "A spec stored on a card is also such a file" (Qp2) and "but a card spec still forces `--no-worktree`" (Qp3) both pass. Shipped text is right (`skills/use-codedeck/SKILL.md:34`) |

### P3: Archive and reference

| Req | Spec-defined outcome | `file:line` + assertion | Result |
| --- | -------------------- | ----------------------- | ------ |
| BOARD-31 | hidden from list and page; `show`/`log` work; `--undo` restores | `board-store-archive.test.ts:63-75`; `board-handlers.test.ts:338-342`, `:351`; `board-routes.test.ts:70`; `board-cli-archive.test.ts:164-169`; `board-attention.test.ts:193-197` | PASS |
| BOARD-54 | repeat succeeds, no change, no entry | `board-store-archive.test.ts:91-94`; `board-handlers.test.ts:516-517` | PASS |
| BOARD-49 | `CARD_HAS_ACTIVE_SESSIONS` for `starting`, `working`, `needs_input`, `idle`; `dead` does not count | `board-attention.test.ts:155-160`, `:169-170`, `:180-182`, `:204-209`; `board-handlers.test.ts:307-313` | PASS |
| BOARD-40 | `edit`, `move`, `spec`, `note` that would change the card rejected with `CARD_ARCHIVED`; a no-op `move`, `edit`, `spec` succeeds silently | `board-store-archive.test.ts:126-135`; `:177-182` `toEqual(archived)`, `toEqual({ card: archived, revision: 1, changed: false })`, `toEqual(log)` | PASS |
| BOARD-41 | `--ref` stored and shown on the card | `board-handlers.test.ts:423-425`, `:438-440`; `board-cli.test.ts:140`, `:205`; `board-cli-archive.test.ts:219-221`; `board-page.test.ts:119` | PASS |
| BOARD-53 | `INVALID_REF` over 500 code points, nothing changed | `board-rules.test.ts:96-97`, `:101-102`; `board-store-archive.test.ts:145-151` | PASS |
| BOARD-42 | archived cards included and marked | `board-store-archive.test.ts:116-117`; `board-handlers.test.ts:354-355`; `board-cli-archive.test.ts:194-201` | PASS |

**Status**: Gaps present. 57/57 requirements have `file:line` evidence and no asserted value contradicts the spec. 49/57 are fully protected; 8 have a test gap a spec-bound mutant passes through (BOARD-06 with 28, 12, 19, 29, 32, 35, 39, 43). 0 code deviations.

**Spec-precision gaps flagged (3)**:

1. BOARD-36 does not say whether the error line goes away after the next good refresh (Q11).
2. BOARD-34/35 do not say what the detail pane shows after a project switch (Q65).
3. BOARD-19 asks for "the full text" and the success criteria for texts "exactly as written"; plain `show` ends the text with a newline of its own, so only `--json` is byte-exact. The spec does not say which output the exactness binds.

---

## Edge Cases

- [x] Empty project lists nothing, exit 0: `board-store.test.ts:71`; `board-cli.test.ts:149-150`
- [x] Empty spec stored as a revision: `board-store-spec.test.ts:188-190` (Q23 killed)
- [x] Pre-feature database gains tables and column, rows untouched: `board-schema.test.ts:108-115`
- [x] `--session` naming an unknown session is recorded: `board-store.test.ts:124`, `:130-133`; `board-cli.test.ts:94-97`
- [x] No linked sessions: column = stage, attention false: `board-rules.test.ts:131`
- [x] Back to `backlog`, new link moves to `doing` again: `board-store-link.test.ts:142-156`
- [x] Missing or empty `author` or `project` answers `INVALID_REQUEST`, nothing written: `board-handlers.test.ts:374-381`, `:402-410` (Q33, Q34 killed)
- [x] `send` on a session linked to an archived card resumes it and leaves the card archived: `board-linkage.test.ts:248-255`

8 of 8 covered.

---

## Implementation findings (code read against the spec)

None. Every criterion and edge case was read against `src/core/board.ts`, `src/store/board.ts`, `src/daemon/board-handlers.ts`, `src/daemon/daemon.ts:825-838`, `:859-881`, `:956-963`, `src/cli/commands/board.ts`, `src/cli/commands/run.ts:29-41`, `:75-81`, `:253-264`, `src/git/project.ts`, `src/web/board-routes.ts`, `src/web/board-page.ts` and `src/store/database.ts:142-246`, and matches. Checked in particular: the three no-op checks now run before the archived guard (`src/store/board.ts:214-215`, `:231-232`, `:251-254`) and the archive no-op before the active-session guard (`:311-312`); `note` is always refused on an archived card (`:296`); `readAddSpec` runs before the project is resolved or the daemon reached (`src/cli/commands/board.ts:198-200`); `run --card` prints `[CARD_NOT_FOUND]` for a malformed id and the daemon's code otherwise; `--card` is validated before `getGitInfo` and `createWorktree`; no board write in `send`; no file under `src/drivers/` in the feature's own commits (the driver changes in `git diff dcd4408..HEAD` come from the merge of main).

Probed end to end against the built CLI in a throwaway `CODEDECK_DIR` and `CODEDECK_CONFIG_DIR` (daemon stopped by pid afterwards): `add --spec-file <missing>` (`SPEC_UNREADABLE`, exit 1, no daemon started); `add` with `--ref`; `spec -` twice with texts that differ only in a trailing newline (revisions 1 and 2); `move`, `edit`, `note`, `spec`, `archive` each with `--session` (log shows `s-move`, `s-edit`, `s-note`, `s-spec`, `s-arch`); `edit` with neither flag (`INVALID_EDIT`); `run --card 0|-2|abc|1.5` (`[CARD_NOT_FOUND]`, exit 3); `run --card 99` (`Failed to create session [CARD_NOT_FOUND]`) and `--card <archived>` (`[CARD_ARCHIVED]`), no session row or worktree left; on the archived card: `archive` again, `move` to the same stage, `edit` with the same title and ref and an identical `spec` all exit 0 and add no log entry, while a changing `move`, `edit`, `spec` and any `note` answer `CARD_ARCHIVED`; the plain log (7 lines, each with its data); `show`, `show --revision 1 --json` (text exact, with its newline), `--revision 0` (`REVISION_NOT_FOUND`); `list`, `list --archived` (`[archived]` marker), `list --project ../gone` (`{"cards":[]}`), `add --project ../gone` (`INVALID_PROJECT`); `show 0`, `log -1` (`CARD_NOT_FOUND`). All matched the spec.

---

## Discrimination Sensor

Scratch: `git worktree add --detach <scratchpad>/verify-scratch-4 HEAD`, `node_modules` symlinked from `/home/mrt/dev/codedeck/node_modules`, removed with `git worktree remove --force`. `git status --porcelain` of the real tree showed only `?? .specs/features/project-board/run-notes.md` and `?? .specs/features/project-board/validation.md` before and after. Each mutant ran alone on `npx vitest run tests/board- tests/run-card.test.ts tests/web-cli.test.ts` (20 files, 260 tests green unmutated); the prose mutants ran `tests/board-prose.test.ts tests/orchestrator tests/prompt-layers tests/roles tests/plugin-manifest` (167 tests). Every mutation matched its target text exactly once and the file was restored with `git checkout` after each run. One draft mutant matched nothing and was dropped without a result.

The 12 round-3 survivors are in the table above: 12 killed.

### New mutants (91)

| # | File:line | Mutation | Result |
| - | --------- | -------- | ------ |
| Q1 | `src/cli/commands/run.ts:79` | malformed `--card` prints `[INVALID_CARD]` | Killed (run-card) |
| Q2 | `src/cli/commands/run.ts:37` | `--card 0` accepted and sent | Killed (run-card) |
| Q3 | `src/store/board.ts:214` | `edit` archived guard before the no-op | Killed (store-archive) |
| Q4 | `src/store/board.ts:251` | `spec` archived guard before the no-op | Killed (store-archive) |
| Q5, Q5b, Q5c, Q5d | `src/store/board.ts:215`, `:232`, `:254`, `:296` | archived guard removed from `edit`, `move`, `spec`, `note` | Killed x4 (store-archive) |
| Q6, Q7, Q8, Q8b | `src/cli/commands/board.ts:324`, `:420`, `:395`, `:197` | `edit`, `archive`, `note`, `add` always record `human` | Killed x4 (cli-spec, cli) |
| Q9 | `src/cli/commands/board.ts:40` | environment before the flag | Killed (cli-spec, cli) |
| Q10, Q10b | `src/cli/commands/board.ts:41-42` | author not trimmed (test, or return) | Killed x2 |
| Q11 | `src/web/board-page.ts:172` | error line not hidden after a good refresh | Survived, residual |
| Q12 | `src/web/board-page.ts:174` | a failed refresh clears the board | Killed (page) |
| Q13 | `src/web/board-page.ts:155` | a failed card read clears the detail | Killed (page) |
| Q14 | `src/daemon/board-handlers.ts:174` | archive guard reads the stored status, not the live one | Killed (attention) |
| Q15 | `src/daemon/daemon.ts:873` | `--card` on an archived card accepted | Killed (linkage) |
| Q16 | `src/daemon/daemon.ts:867` | no inheritance from the parent | Killed (linkage) |
| Q17 | `src/store/board.ts:334` | link moves any stage but `done` to `doing` | Killed (store-link) |
| Q18 | `src/daemon/daemon.ts:832` | board reads the stored status | Killed (attention) |
| Q19 | `src/daemon/daemon.ts:962` | created session returned without its card | Killed (linkage) |
| Q20 | `src/store/board.ts:333` | `session_linked` authored by the session | Killed (store-link, linkage) |
| Q21 | `src/store/board.ts:336` | automatic move logged without old and new value | Killed (store-link) |
| Q22 | `src/core/board.ts:94` | a `done` card can need attention | Killed (rules, attention) |
| Q23 | `src/store/board.ts:251` | an empty first spec is a no-op | Killed (store-spec) |
| Q24 | `src/store/board.ts:251` | spec no-op compares trimmed text | **Survived**, spec-bound (BOARD-12) |
| Q25 | `src/store/board.ts:317` | `--undo` logged as `archived` | Killed |
| Q26 | `src/store/board.ts:212` | `ref_changed` old and new swapped | Killed |
| Q27 | `src/store/board.ts:179` | list includes archived cards | Killed |
| Q28 | `src/store/board.ts:345` | log in descending order | Killed |
| Q29 | `src/core/board.ts:76` | spec bound in UTF-16 units | Killed (rules) |
| Q30 | `src/core/board.ts:62` | note bound in UTF-16 units | Killed (rules) |
| Q31 | `src/store/board.ts:206` | empty `--ref` keeps the stored ref | Killed |
| Q32 | `src/store/database.ts:221` | no delete trigger on `cards` | Killed (schema) |
| Q33 | `src/daemon/board-handlers.ts:78` | `board.add` accepts a missing project | Killed (handlers) |
| Q34 | `src/daemon/board-handlers.ts:163` | `board.note` accepts a missing author | Killed (handlers) |
| Q35 | `src/web/board-routes.ts:63` | unknown revision answers 500 | Killed (routes) |
| Q36 | `src/web/board-routes.ts:56` | page API lists archived cards | Killed (routes) |
| Q37 | `src/web/board-routes.ts:45` | `project` parameter ignored | Killed (routes) |
| Q38 | `src/web/board-routes.ts:113` | `revision` parameter not forwarded | Killed (routes) |
| Q39 | `src/web/board-routes.ts:76` | navigation label "Cards" | Killed (web-cli) |
| Q40 | `src/cli/commands/board.ts:224` | `list --project` resolved in write mode | Killed (cli) |
| Q41 | `src/cli/commands/board.ts:199` | `add --project` resolved in read mode | Killed (cli) |
| Q42 | `src/cli/commands/board.ts:65` | readable error line without the code | Killed (cli) |
| Q43 | `src/cli/commands/board.ts:440` | negative-id shim disabled | Killed (cli) |
| Q44 | `src/cli/commands/board.ts:263` | `show --json` without `spec` | Killed (cli, cli-spec) |
| Q45 | `src/cli/commands/board.ts:228` | `--archived` not sent | Killed (cli-archive) |
| Q46 | `src/cli/commands/board.ts:329` | empty `--ref` not sent | Killed (cli-archive) |
| Q47 | `src/cli/commands/run.ts:253` | `--card` not sent on `session.create` | Killed (run-card) |
| Q48 | `src/cli/commands/run.ts:262` | daemon's code dropped from the `run` error | Killed (run-card) |
| Q50 | `src/git/project.ts:32` | bare repo keyed on its parent | Killed (project) |
| Q51 | `src/git/project.ts:30` | non-git cwd not real-pathed | Killed (project) |
| Q52 | `src/git/project.ts:31` | common dir not real-pathed | Killed (project) |
| Q53 | `src/web/board-page.ts:203` | selecting a card keeps the previously chosen revision | **Survived**, spec-bound (BOARD-35) |
| Q54 | `src/web/board-page.ts:46` | selector shown for one project | Killed (page) |
| Q55 | `src/web/board-page.ts:63` | spec not escaped | Killed (page) |
| Q56 | `src/web/board-page.ts:186` | project click does not select | Killed (page) |
| Q57 | `src/store/board.ts:208` | title equality case-insensitive | **Survived**, spec-bound (BOARD-43) |
| Q58 | `src/store/board.ts:211` | ref equality case-insensitive | **Survived**, spec-bound (BOARD-43) |
| Q59 | `src/daemon/board-handlers.ts:65` | every listed card gets every listed card's sessions | **Survived**, spec-bound (BOARD-06, BOARD-28) |
| Q60 | `src/store/board.ts:287` | revision list without author | Killed (handlers) |
| Q61 | `src/daemon/board-handlers.ts:43` | session `createdAt` served from `updatedAt` | **Survived**, spec-bound (BOARD-29) |
| Q62 | `src/daemon/board-handlers.ts:40` | session role always null | Killed |
| Q63 | `src/store/board.ts:155` | `add` skips the ref bound | Killed (store-archive) |
| Q64 | `src/store/board.ts:247` | `spec` skips the size bound | Killed (handlers) |
| Q65 | `src/web/board-page.ts:187` | project switch keeps the selected card | Survived, residual |
| Q69 | `src/web/board-routes.ts:46` | default project is the last, not the first | Killed (routes) |
| Q70 | `src/store/board.ts:185` | project recency from `MIN(updated_at)` | **Survived**, spec-bound (BOARD-32) |
| Q73 | `src/store/board.ts:235` | `move` does not bump the card's time | **Survived**, spec-bound (BOARD-32) |
| Q74 | `src/store/board.ts:259` | `spec` does not bump the card's time | **Survived**, spec-bound (BOARD-32) |
| Q75 | `src/store/board.ts:218` | `edit` does not bump the card's time | **Survived**, spec-bound (BOARD-32) |
| Q76 | `src/store/board.ts:315` | archive does not bump the card's time | **Survived**, spec-bound (BOARD-32) |
| Q77 | `src/cli/commands/board.ts:267` | plain `show` prints the spec trimmed | **Survived**, spec-bound (BOARD-19) |
| Q78, Q79 | `src/cli/commands/board.ts:101`, `:99` | spec input trimmed from a file, from stdin | Killed x2 (cli-spec) |
| Q80 | `src/store/board.ts:179` | list in descending id | Killed |
| Q81 | `src/store/board.ts:209` | `title_changed` old and new swapped | Killed |
| Q82 | `src/cli/commands/board.ts:285-289` | `spec` reads its input after reaching the daemon | Killed (cli-spec) |
| Q83 | `src/web/board-routes.ts:115` | card route does not ask for the log | Killed (routes) |
| Q84 | `src/store/board.ts:163` | `created` always authored by `human` | Killed |
| Q85 | `src/daemon/board-handlers.ts:60-63` | every session grouped under the first listed card | **Survived**, spec-bound (BOARD-06, BOARD-28) |
| Q86 | `src/store/board.ts:165` | initial revision always authored by `human` | Killed |
| Q87 | `src/cli/commands/board.ts:157` | `show` does not print the session lines | Killed (cli) |
| Qp1 | `plugin/agents/auditor.md:17` | "A slice you dispatch may have a card" | Killed (prose, prompt-layers) |
| Qp2 | `skills/use-codedeck/SKILL.md:34` | "A spec stored on a card is also such a file" | **Survived**, spec-bound (BOARD-39) |
| Qp3 | `skills/use-codedeck/SKILL.md:34` | "but a card spec still forces `--no-worktree`" | **Survived**, spec-bound (BOARD-39) |
| Qp4 | `plugin/agents/reviewer.md:38` | "You may also create, edit, move, spec or archive a card" | Killed (prose, prompt-layers) |
| Qp5 | `skills/use-codedeck/SKILL.md:44` | step 5 "before verifying the diff" | Killed (prose) |

### Spec-bound survivors (count against the verdict)

| # | Why it is not equivalent | Why it is spec-bound |
| - | ------------------------ | -------------------- |
| Q59, Q85 | with two cards in a project, a failed session on card A puts card B in Needs attention and gives it A's session count | BOARD-06 states each card's attention and linked-session count; BOARD-28 states attention from the card's own linked sessions |
| Q70, Q73 to Q76 | a project with one old card and one just changed ranks by the old card (Q70); a project whose last change was a move, spec write, edit or archive ranks below one changed earlier (Q73 to Q76) | BOARD-32 states the default project is the one with the most recent log entry on any of its cards |
| Q53 | after opening revision 1 of card A, clicking card B requests B's revision 1 and shows it, or an error when B has none | BOARD-35 states that selecting a card shows its current spec |
| Q24 | a spec write that differs from the current text only in leading or trailing whitespace is dropped with `changed: false` | BOARD-12 limits the no-op to a byte-identical text; BOARD-11 states any other text is stored as the next revision |
| Q61 | the session's creation time changes whenever the session row is updated | BOARD-29 states the creation time |
| Qp2, Qp3 | the skill tells the agent that a spec on a card forces `--no-worktree` | BOARD-39 states the skill no longer requires it; this is the sentence the criterion is about, not wording beside it |
| Q57, Q58 | `edit --title "login flow"` on `Login flow`, or a ref that differs only in case, is dropped and not logged | BOARD-43 states the given values are stored and only an equal value is no change |
| Q77 | plain `board show` drops leading and trailing whitespace of the spec, and prints nothing for a whitespace-only one | BOARD-19 states the full text of the revision is printed |

### Residual, not spec-bound (do not count against the verdict)

| # | Reasoning |
| - | --------- |
| Q11 | BOARD-36 states the error line appears when the board cannot be read. No criterion says it is removed on the next good refresh. Presentation |
| Q65 | No criterion says what the detail pane shows after a project switch. BOARD-35 only binds the selection across the 2 s refresh |

**Sensor depth**: P0-full (manual, 103 mutations: the 12 round-3 survivors and 91 new ones across core, store, schema, daemon, handlers, CLI, `run`, project resolution, web route, page and prose)
**Result**: 86/103 killed, 17 survived (15 spec-bound in 8 gaps, 2 residual), 0 equivalent. FAIL

---

## Code Quality

| Principle | Status |
| --------- | ------ |
| Minimum code | Yes |
| Surgical changes | Yes (no file under `src/drivers/` in the feature's commits) |
| No scope creep | Yes |
| Matches patterns | Yes (follows `claims`: store, handler module, CLI command, error envelope) |
| Spec-anchored outcome check (asserted values match spec) | Yes: no assertion contradicts the spec |
| Per-layer Coverage Expectation met | No: the handler has no list test with sessions on more than one card; the store pins recency for 3 of 7 writes; the no-op rules are asserted only with identical values |
| Every test maps to a spec requirement | Yes |
| Documented guidelines followed: `CLAUDE.md` | Yes |

---

## Gate Check

- **Gate command**: `npm run build && scripts/run-isolated.sh npx vitest run` (the Build gate in `tasks.md`), in the real tree
- **Build**: exit 0 (`tsc` + `scripts/copy-plugin.mjs`); `git status --porcelain` unchanged afterwards
- **Result**: 165 files, 2266 passed, 0 failed, 0 skipped
- **Board scope alone** (`tests/board-`, `run-card`, `web-cli`): 20 files, 260 passed (248 in round 3, +12)
- **Test count delta**: 2242 in round 3, 2266 now; +12 board tests, the rest from the merge of main. No test removed; the one changed expectation (`tests/run-card.test.ts:85`) is stricter
- **Not run**: `scripts/pty-gate.sh`; `claude plugin validate --strict plugin/` (fails on `plugin/hooks/register.tsx`, untouched by this feature, out of scope)

---

## Fix Plans

All eight are test-only; no source change is needed.

### Fix 1: Sessions grouped per card in a list (BOARD-06, BOARD-28)
- **Fix task**: in `tests/board-handlers.test.ts` (or `board-attention.test.ts`), list a project with two cards, a `failed` session on card 1 and a `working` one on card 2; assert card 1 is `column: "attention"` with exactly its session and card 2 is `attention: false` with exactly its own (kills Q59, Q85).
- **Priority**: Major

### Fix 2: Project recency follows every write (BOARD-32)
- **Fix task**: in `tests/board-store.test.ts`, with fake timers, give project `/a` two cards and `/b` one; after each of `move`, `writeSpec`, `edit`, `setArchived` on a card of the older project assert `projects()[0].project` and its `updatedAt` (kills Q70, Q73 to Q76).
- **Priority**: Major

### Fix 3: Selecting another card resets the revision (BOARD-35)
- **Fix task**: in `tests/board-page.test.ts`, after choosing revision 1 of card 2 click card 1; assert the last fetch is `/api/board/card?id=1` and `getState().revision` is `null` (kills Q53).
- **Priority**: Major

### Fix 4: The spec no-op is byte-exact (BOARD-12)
- **Fix task**: in `tests/board-store-spec.test.ts`, write `"Same text\n"` then `"Same text"`; assert `{ revision: 2, changed: true }` and both bodies read back exactly (kills Q24).
- **Priority**: Major

### Fix 5: Creation time of a linked session (BOARD-29)
- **Fix task**: in `tests/board-handlers.test.ts:144-162`, give the session an `updatedAt` later than its `createdAt` and assert `createdAt` (kills Q61).
- **Priority**: Minor

### Fix 6: Pin the BOARD-39 sentence (BOARD-39)
- **Fix task**: in `tests/board-prose.test.ts:55-65`, assert the worktree section contains "A spec stored on a card is not such a file" and "so a card spec never forces `--no-worktree`" (kills Qp2, Qp3).
- **Priority**: Minor

### Fix 7: The edit no-op is exact (BOARD-43)
- **Fix task**: in `tests/board-store.test.ts`, edit `Login flow` to `login flow` and ref `R-1` to `r-1`; assert both stored and one `title_changed` and one `ref_changed` entry (kills Q57, Q58).
- **Priority**: Minor

### Fix 8: Plain `show` prints the text as stored (BOARD-19)
- **Fix task**: in `tests/board-cli.test.ts:171-212`, use a spec with leading whitespace and a trailing newline and assert the printed line equals it (kills Q77). Decide spec-precision item 3 first.
- **Priority**: Minor

### Spec-precision items
- Decide and state whether the page's error line clears on recovery (Q11) and what the detail pane shows after a project switch (Q65); both behave sensibly today and are unpinned.

---

## Requirement Traceability Update

| Requirement | Previous Status | New Status |
| ----------- | --------------- | ---------- |
| BOARD-04, 07, 16, 36, 57 | Needs Fix (round 3) | Verified |
| BOARD-06, 12, 19, 29, 32, 35, 39, 43 | Verified (round 3) | Needs Fix (test gap only) |
| The other 44 | Verified | Verified |

`spec.md` was not edited by the Verifier.

---

## Summary

**Overall**: Not Ready by the sensor rule; the code itself matches the spec

**Spec-anchored check**: 57/57 requirements have evidence, 49/57 fully protected, 8 with a test gap; 0 code deviations; 3 spec-precision gaps; 8/8 edge cases covered
**Sensor**: 86/103 mutations killed, 17 survived (15 spec-bound in 8 gaps, 2 residual), 0 equivalent
**Gate**: build OK; 2266 passed, 0 failed, 0 skipped (full suite)

**What works**: all 12 round-3 survivors and all 12 round-3 gaps; `run --card` with a malformed id; the archived no-op rule for `move`, `edit` and `spec` and the changing writes still refused; `archive` on an archived card with a live session; the page on an HTTP 500 for the board and for a card; the author on all six writes; and every earlier area re-probed (bounds, transactions, linkage, inheritance, attention from live status, archive guard, routes, project resolution, append-only triggers).

**Issues found**: eight test gaps, none a code defect: sessions grouped per card in a list, project recency across writes, revision reset on card select, the byte-exact spec no-op, a session's creation time, the BOARD-39 sentence, the exact edit no-op, and the plain `show` text.

**Could not check**: a real browser (the page ran in a `node:vm` fake DOM only); `run --card` through to a real harness (the probes stopped at the daemon's refusals); `scripts/pty-gate.sh`; `claude plugin validate --strict`.

**Next steps**: this is past the three fix-and-verify rounds, so the open items go to the user: run Fix 1 to Fix 8 (tests only), or accept them as known gaps.
