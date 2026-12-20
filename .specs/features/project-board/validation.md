# Project Board Validation

**Date**: 2026-12-20
**Round**: 6
**Spec**: .specs/features/project-board/spec.md
**Diff range**: d38c9d4...1e2329f (64 files, 8673 insertions, 40 deletions). Four test commits and one spec commit since c58385f.
**Verifier**: independent verifier (author ≠ verifier)

**Verdict: FAIL**

All eleven round-five spec-bound mutants are killed. Further mutations survive on specified behavior. The build and full gate pass.

## Task Completion

128 checked task boxes in tasks.md, zero unchecked.

## Round 5 gaps

| Gap | Status | Matching evidence |
| --- | --- | --- |
| BOARD-43 title-only edit | Closed (N14 killed) | tests/board-cli.test.ts:191-194 exact `request.mock.calls.toStrictEqual` with title-only and ref-only objects |
| BOARD-23 empty initial spec | Closed (N15/N16/N17 killed) | tests/board-cli-spec.test.ts:108-113 exact request with spec ""; tests/board-store-spec.test.ts:224-230 and tests/board-handlers.test.ts:287-293 `revision.toBe(1)`, body "", exact created/spec_revised entries |
| BOARD-11/19/51 preserved text | Closed on prior probes (N35/N36/N40/N41/N42 killed) | tests/board-handlers.test.ts:223-229 exact `store.revision(1)?.body.toBe(body)`, get spec equals body and ""; tests/board-routes.test.ts:130-133 exact JSON and :212 `spec.toBe(body)` |
| BOARD-25/26/22 fallback link | Closed (N1 killed) | tests/daemon-cooldown.test.ts:106-114,121-128 parent/child cardId equals card.id in response and stored row, stage doing, exact system events |
| BOARD-38 reviewer own card | Closed (Np6 killed) | tests/board-prose.test.ts:107 `expect(body).toContain("## Your card\n\nWhen the briefing names a board card, read it first:")` in both prompts |

5 closed, 0 open as originally defined. New gaps below.

## Spec-Anchored Acceptance Criteria

Test paths are relative to tests/, implementation paths relative to src/ unless explicit plugin/skill paths. Matching evidence is counted even where a separate mutant survives.

| Requirement | Outcome | Test assertion evidence | Implementation | Result |
| --- | --- | --- | --- | --- |
| BOARD-01 | trimmed title, caller project, backlog, id | board-store.test.ts:10-17 `toMatchObject({project:"/repo",title:"Login flow",stage:"backlog"})`; board-cli.test.ts:22 `logs.toEqual(["7"])` | store/board.ts:152-169; cli/commands/board.ts:179-189 | PASS (matching outcome) |
| BOARD-02 | real common dir, parent for .git, bare and non-git | board-project.test.ts:53-56,69-71,80-81 `resolveProject(...).toBe(expected)`, distinct bare repo | git/project.ts:15-33 | GAP (test) |
| BOARD-03 | INVALID_TITLE empty or >200 code points, no write | board-store.test.ts:251-261,272-288 `store.list(...).toEqual([])`, unchanged title; board-rules.test.ts:38-56 code | core/board.ts:50-57; store/board.ts:154 | PASS (matching outcome) |
| BOARD-04 | CARD_NOT_FOUND, no write | board-cli.test.ts:292-294 `error.code.toBe("CARD_NOT_FOUND")`, exit 1, no request; board-handlers.test.ts:511-516 | cli/commands/board.ts:50-58; store/board.ts:350-355 | PASS (matching outcome) |
| BOARD-05 | daemon start; DAEMON_UNAVAILABLE, nonzero and no write | board-cli.test.ts:14 `ensureDaemonStarted.toHaveBeenCalledOnce()`; :325-332 no request, error envelope and exit 1 | cli/commands/board.ts:108-119 | PASS (matching outcome) |
| BOARD-06 | project-only ascending nonarchived cards with fields/count | board-store.test.ts:38-40 `map(id).toEqual([first.id,third.id])`; board-handlers.test.ts:179-192 exact per-card session arrays; board-cli.test.ts:56-79 output | store/board.ts:176-180; daemon/board-handlers.ts:56-65; cli/commands/board.ts:214-220 | GAP (test) |
| BOARD-07 | explicit existing path resolved, missing absolute | board-project.test.ts:91,98,100 `resolveProjectArg(...).toBe(path.resolve(...))`; board-cli.test.ts:54 | git/project.ts:35-50 | GAP (test) |
| BOARD-08 | four valid stages stored | board-rules.test.ts:23-25 `parseStage(stage).toBe(stage)`; board-store.test.ts:146,173-175 stage moves | core/board.ts:4,43-48; store/board.ts:227-239 | PASS (matching outcome) |
| BOARD-09 | same move no change/log | board-store.test.ts:165-166 `same.toEqual(card)`, log length 1 | store/board.ts:231 | PASS (matching outcome) |
| BOARD-10 | JSON success object, error envelope stderr exit 1, plain code | board-cli.test.ts:43-44 `JSON.parse(logs[0]).toEqual({card})`, length 1; :303-307 exact error and empty logs, :315-317 code and exit | cli/commands/board.ts:188-191; cli/command-errors.ts:18-29 | PASS (matching outcome) |
| BOARD-11 | next revision, full input | board-store-spec.test.ts:18-22 `revisions.map(...).toEqual([1,2])`; board-cli-spec.test.ts:48,59 exact body request; board-handlers.test.ts:223 `store.revision(1)?.body.toBe(body)` | store/board.ts:242-263; daemon/board-handlers.ts:143-154 | PASS (matching outcome) |
| BOARD-12 | byte-identical unchanged, no event | board-store-spec.test.ts:38-41 `again.toMatchObject({revision:1,changed:false})` log unchanged; :51-64 distinct whitespace and exact bodies | store/board.ts:250-252 | PASS (matching outcome) |
| BOARD-13 | concurrent commits kept consecutively, latest current | board-store-spec.test.ts:139,144-148 `map(revision).toEqual([1,2,3])`, exact contender text and revision 3 | store/board.ts:256-262,395-404 | PASS (matching outcome) |
| BOARD-14 | one log per change, old/new or revision, author, UTC time | board-store.test.ts:328-352 exact types/times; :150-155,198-207 exact data; board-store-spec.test.ts:26-27 revision events; board-store-link.test.ts:19-24 system link | store/board.ts:163-167,208-222,237,261,299,317,333-336,378-392 | PASS (matching outcome) |
| BOARD-15 | strictly increasing seq, log order with metadata | board-store.test.ts:177-182 `seqs[index].toBeGreaterThan(seqs[index-1])`; board-cli.test.ts:252-262 exact formatted log | store/board.ts:342-347; cli/commands/board.ts:142-157 | PASS (matching outcome) |
| BOARD-16 | trimmed option then env then human | board-cli.test.ts:338-341 `resolveAuthor(...).toBe("flag-session"/"env-session"/"human")`; board-cli-spec.test.ts:215-219 exact request | cli/commands/board.ts:40-46 | PASS (matching outcome) |
| BOARD-17 | append-only, no delete interface | board-schema.test.ts:140-157 `expectAppendOnly(...)` and counts 1; source surface inspected | store/database.ts:229-252; store/board.ts:149-406; daemon/board-handlers.ts:75-195 | PASS (matching outcome) |
| BOARD-18 | SPEC_TOO_LARGE, no revision | board-handlers.test.ts:238-243 exact error, revision 0, log created; board-rules.test.ts:79-85 byte limits | core/board.ts:75-79; store/board.ts:156,247 | PASS (matching outcome) |
| BOARD-19 | show fields and full current text | board-cli.test.ts:138-149 exact printed lines; :158 `logs.at(-1).toBe(spec)`; board-handlers.test.ts:224,228 exact text | cli/commands/board.ts:129-140,233-247; daemon/board-handlers.ts:102-116 | GAP (test) |
| BOARD-20 | unreadable file rejected before daemon | board-cli-spec.test.ts:83-86,226-229 `ensureDaemonStarted.not.toHaveBeenCalled()`, SPEC_UNREADABLE exit 1 | cli/commands/board.ts:72-106,178-180,265-269 | PASS (matching outcome) |
| BOARD-21 | selected revision text | board-cli-spec.test.ts:151-161 `logs.toContain("first text")`, revision 1, JSON spec; board-handlers.test.ts:229,252 exact old body | store/board.ts:266-278; cli/commands/board.ts:236-247 | GAP (test) |
| BOARD-22 | link backlog to doing with system event | board-store-link.test.ts:60-67 exact stage + event; daemon-cooldown.test.ts:108-114 stage and event array | store/board.ts:334-336; daemon/daemon.ts:1088-1091 | PASS (matching outcome) |
| BOARD-23 | atomic add with revision 1 and both entries including empty | board-store-spec.test.ts:224-230 revision 1 body "", exact log; :244-250 failed insertion rolls back all rows; board-cli-spec.test.ts:108-113 empty spec request; board-handlers.test.ts:287-293 | store/board.ts:152-169,395-404; cli/commands/board.ts:178-185; daemon/board-handlers.ts:76-84 | PASS (matching outcome) |
| BOARD-24 | trimmed note event | board-store-archive.test.ts:12-18 exact event, log equality; board-handlers.test.ts:319-325 | core/board.ts:60-65; store/board.ts:292-300 | PASS (matching outcome) |
| BOARD-25 | explicit card linked, system event | run-card.test.ts:68 `params.cardId.toBe(12)`; board-linkage.test.ts:150-158; daemon-cooldown.test.ts:106-114 row, result, events | cli/commands/run.ts:254; daemon/daemon.ts:991-1008,1088-1091; store/board.ts:331-333 | PASS (matching outcome) |
| BOARD-26 | inherited card and system link | board-linkage.test.ts:167-173 exact child link; daemon-cooldown.test.ts:121-128 exact row and event array | daemon/daemon.ts:994,1088-1091 | PASS (matching outcome) |
| BOARD-27 | bad/archived card before row/worktree/process | board-linkage.test.ts:88-95,111-118 exact error, no worktree, rows or spawn; run-card.test.ts:85,96-97 code | daemon/daemon.ts:998-1008; cli/commands/run.ts:29-40,75-81 | PASS (matching outcome) |
| BOARD-28 | attention statuses on non-done | board-rules.test.ts:109-111 `cardColumn(...).toEqual({column:"attention",attention:true})`; board-attention.test.ts:67 | core/board.ts:81-97; daemon/board-handlers.ts:37-49 | PASS (matching outcome) |
| BOARD-29 | linked session id role agent live status creation | board-handlers.test.ts:155-163 exact array; board-attention.test.ts:136-144 | daemon/board-handlers.ts:37-49 | GAP (test) |
| BOARD-30 | author persists after session deletion | board-store.test.ts:365-367 `log.map(author).toEqual(["session-a","session-a"])` | store/database.ts:165-173; store/board.ts:385-388 | PASS (matching outcome) |
| BOARD-31 | archive hidden, show/log accessible, undo restored | board-store-archive.test.ts:40-52 `list.toEqual([])`, restored list and log; board-cli-archive.test.ts:87-105 archive requests and output | store/board.ts:176-180,303-319; web/board-routes.ts:54 | PASS (matching outcome) |
| BOARD-32 | projects, selected/default recency, card fields | board-routes.test.ts:67-70,76-83 exact snapshot and requests; board-store.test.ts:104-107,127-131 exact recency | store/board.ts:183-194; web/board-routes.ts:38-55 | PASS (matching outcome) |
| BOARD-33 | page nav, five columns, 2s | board-page.test.ts:94-95 sorted positions; :228,253,441 interval 2000; web-cli.test.ts:352-355 nav link and active | web/board-page.ts:9-15,116,234; web/shell.ts:7 | PASS (matching outcome) |
| BOARD-34 | selector and remembered choice | board-page.test.ts:125-129 selector/one project empty; :385-387 stored "/other", request and selected; :439 stored project used | web/board-page.ts:45-51,122,168-170,184-191 | PASS (matching outcome) |
| BOARD-35 | selected spec escaped plain, revisions/log, chosen revision and refresh | board-page.test.ts:137-148 escaped markup and history; :290-298 exact revision fetch and text retained; :494-497 reset on selection | web/board-page.ts:54-90,143-178,194-205 | GAP (test) |
| BOARD-36 | 500 and retain render/error, unknown 404 | board-routes.test.ts:93-94,163-175,185-186,204-205 exact statuses; board-page.test.ts:535-537 same render, error visible | web/board-routes.ts:88-93,121-126; web/board-page.ts:154-178 | PASS (matching outcome) |
| BOARD-37 | skill sequence | board-prose.test.ts:22-34 `expect(at,step).toBeGreaterThan(cursor)` | skills/use-codedeck/SKILL.md:36-44 | PASS (matching outcome) |
| BOARD-38 | card per slice, reviewer scope | board-prose.test.ts:83-84,99-109 `toContain("Every slice you dispatch has a card")`, three commands and exact own-card heading/sentence | plugin/prompts/_partials/board.md:1; plugin/agents/reviewer.md:34-38; plugin/prompts/roles/reviewer.md:31-35 | PASS (matching outcome) |
| BOARD-39 | card spec doesn't force no-worktree | board-prose.test.ts:59-66 exact sentence `toContain(...card spec never forces --no-worktree...)` | skills/use-codedeck/SKILL.md:34 | PASS (matching outcome) |
| BOARD-40 | archived changing writes refused, no-op succeeds | board-store-archive.test.ts:103-112 exact error and unchanged fields/log; :154-159 `toEqual(archived)`, `toEqual(log)` | store/board.ts:214-215,231-232,251-254,296 | PASS (matching outcome) |
| BOARD-41 | ref stored and shown | board-handlers.test.ts:481-484,496-499 `ref.toBe("LINEAR-7"/"LINEAR-8")`; board-cli.test.ts:77-79,138-149 ref display | store/board.ts:155,206,212,219; cli/commands/board.ts:134,218 | PASS (matching outcome) |
| BOARD-42 | archived list includes and marks | board-store-archive.test.ts:93-94 `map(archived).toEqual([false,true])`; board-cli-archive.test.ts:130-137 exact request and lines | store/board.ts:176-180; cli/commands/board.ts:208-220 | PASS (matching outcome) |
| BOARD-43 | edit supplied fields only, clear ref, equal no-op | board-cli.test.ts:191-194 exact strict request calls; board-store.test.ts:194-207,220-234 values and log; board-handlers.test.ts:562-565 | cli/commands/board.ts:306-310; store/board.ts:205-223 | PASS (matching outcome) |
| BOARD-44 | invalid stage code, no change | board-handlers.test.ts:523-524 `error.code.toBe("INVALID_STAGE")`, stage backlog | core/board.ts:43-48; store/board.ts:228 | PASS (matching outcome) |
| BOARD-45 | unknown invalid revision code | board-cli-spec.test.ts:141-143 `error.code.toBe("REVISION_NOT_FOUND")`, no request; board-handlers.test.ts:261 | cli/commands/board.ts:61-69; store/board.ts:266-278 | PASS (matching outcome) |
| BOARD-46 | invalid note no entry | board-handlers.test.ts:333-337 exact INVALID_NOTE and log length 1; board-rules.test.ts:68-73 | core/board.ts:60-65; store/board.ts:293 | PASS (matching outcome) |
| BOARD-47 | both/no spec input invalid | board-cli-spec.test.ts:65-77 `INVALID_SPEC_INPUT`, no daemon or request | cli/commands/board.ts:72-78 | PASS (matching outcome) |
| BOARD-48 | no revision 0, JSON null | board-cli.test.ts:105,166 `JSON.parse(logs[0]).toEqual({card,spec:null})`; board-handlers.test.ts:114-115 | store/board.ts:268-271; daemon/board-handlers.ts:113 | GAP (test) |
| BOARD-49 | active prevents archive, dead does not | board-attention.test.ts:155-182 exact code and unchanged log, :204-213 dead and archive true | daemon/board-handlers.ts:172-180; store/board.ts:312 | PASS (matching outcome) |
| BOARD-50 | resume no new link or move | board-linkage.test.ts:219-222 `log.toEqual(logBefore)`, stage unchanged | daemon/daemon.ts:1084-1091,1367-1462 | PASS (matching outcome) |
| BOARD-51 | API exact spec, history, selected revision | board-routes.test.ts:113-118 exact envelope, :130-133 exact empty/null/whitespace parameterized; :147 selected text; :209-216 real handler body exact | web/board-routes.ts:105-120 | GAP (test) |
| BOARD-52 | missing add project invalid | board-project.test.ts:106-108 `rejects.toMatchObject({code:"INVALID_PROJECT"})`; board-cli.test.ts:15 write mode | git/project.ts:39-49; cli/commands/board.ts:179-180 | PASS (matching outcome) |
| BOARD-53 | ref >500 code points invalid, unchanged | board-rules.test.ts:96-102 code and boundary; board-store-archive.test.ts:122-128 null ref, only original card | core/board.ts:68-72; store/board.ts:155,206 | PASS (matching outcome) |
| BOARD-54 | repeat archive no log | board-store-archive.test.ts:68-71 archived flags and log lengths; board-handlers.test.ts:574-575 before and log equality | store/board.ts:311 | PASS (matching outcome) |
| BOARD-55 | done or no attention status -> stage, false | board-rules.test.ts:113-132 exact column/attention; board-attention.test.ts:96,126 | core/board.ts:93-97 | PASS (matching outcome) |
| BOARD-56 | live status, dead counts, stopped not | board-attention.test.ts:105-107 exact dead and attention; :116 false; board-rules.test.ts:114 | daemon/board-handlers.ts:42,47; core/board.ts:81-97 | PASS (matching outcome) |
| BOARD-57 | no edit flags INVALID_EDIT | board-handlers.test.ts:557-561 exact code and unchanged card/log | store/board.ts:202 | PASS (matching outcome) |

57/57 matching evidence, nine requirements touched by new faults. Three precision items: error-line recovery (BOARD-36), project-switch detail (BOARD-34/35), and CLI output framing newline (BOARD-19). The empty revision versus no revision distinction is explicit now.

## Edge Cases

- PASS: empty project, tests/board-store.test.ts:40 and tests/board-cli.test.ts:87-88 exact empty list/no exitCode.
- GAP: empty revision. tests/board-store-spec.test.ts:192-194,224-230; tests/board-handlers.test.ts:221-229; tests/board-routes.test.ts:209-216; tests/board-page.test.ts:192-197 empty pre and no placeholder. CLI plain/JSON remain unprotected (N38/V11).
- PASS: pre-feature schema, tests/board-schema.test.ts:108-121 exact old row and new tables/card_id.
- PASS: unknown session author, tests/board-store.test.ts:144-155 exact author; tests/board-cli.test.ts:32-35.
- PASS: no sessions, tests/board-rules.test.ts:131 exact backlog/false.
- PASS: relink backlog, tests/board-store-link.test.ts:110-124 doing and event.
- PASS: missing/empty author/project, tests/board-handlers.test.ts:432-439,460-468 exact errors and unchanged state.
- PASS: resume archived, tests/board-linkage.test.ts:248-256 working, same card, archived true, same log and stage.

## Discrimination Sensor

Detached scratch at /tmp/claude-1000/s/160330410051/scratchpad/verify-scratch-6b with requested dependency symlink. One fault at a time; finally restored each file. N16 coordinated both initial-spec checks; Np6 mutated corresponding source and generated prompt. V5 excluded because exact search matched twice. V12 repeats N33 behavior, excluded from new-fault count.

| ID | File:line | Fault | Scoped tests (tests/<name>.test.ts) | Result |
| --- | --- | --- | --- | --- | --- |
| N1 | src/daemon/daemon.ts:1088 | if (cardId !== undefined) {           this.board.linkSession → if (cardId !== undefined && !(startingTier && startingTier.index > 0)) {           this.board.linkSession | daemon-cooldown board-linkage | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  1 failed / 19 passed (20) |
| N14 | src/cli/commands/board.ts:309 | ...(options.ref !== undefined ? { ref: options.ref } : {}),           author,         });         if (options.json) console.log(JSON.stringify({ card: result.card }));         else console.log(Edited → ref: options.ref ?? "",           author,         });         if (options.json) console.log(JSON.stringify({ card: result.card }));         else console.log(Edited | board-cli board-cli-archive | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  1 failed / 32 passed (33) |
| N15 | src/cli/commands/board.ts:185 | ...(spec !== undefined ? { spec } : {}) → ...(spec ? { spec } : {}) | board-cli-spec | Killed (assertion failure); Test Files  1 failed (1) / Tests  1 failed / 20 passed (21) |
| N16 | src/store/board.ts:161 | input.spec === undefined ? 0 : 1 → !input.spec ? 0 : 1; initial insert guard becomes if (input.spec) | board-store-spec board-handlers board-routes | Killed (assertion failure); Test Files  2 failed / 1 passed (3) / Tests  2 failed / 57 passed (59) |
| N17 | src/daemon/board-handlers.ts:81 | typeof params.spec === "string" ? params.spec : undefined → typeof params.spec === "string" && params.spec ? params.spec : undefined | board-handlers board-routes | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  1 failed / 45 passed (46) |
| N35 | src/daemon/board-handlers.ts:113 | spec?.body ?? null → spec?.body &#124;&#124; null | board-handlers board-routes | Killed (assertion failure); Test Files  2 failed (2) / Tests  2 failed / 44 passed (46) |
| N36 | src/web/board-routes.ts:117 | result.spec ?? null → result.spec &#124;&#124; null | board-routes | Killed (assertion failure); Test Files  1 failed (1) / Tests  2 failed / 10 passed (12) |
| N37 | src/web/board-page.ts:61 | detail.spec === null → !detail.spec | board-page | Killed (assertion failure); Test Files  1 failed (1) / Tests  1 failed / 22 passed (23) |
| N38 | src/cli/commands/board.ts:247 | if (result.spec !== null) console.log(result.spec) → if (result.spec) console.log(result.spec) | board-cli board-cli-spec | Survived (spec-bound); Test Files  2 passed (2) / Tests  44 passed (44) |
| N40 | src/daemon/board-handlers.ts:146 | typeof params.body === "string" ? params.body : "" → typeof params.body === "string" ? params.body.trimEnd() : "" | board-handlers board-routes | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  1 failed / 45 passed (46) |
| N41 | src/daemon/board-handlers.ts:113 | spec?.body ?? null → spec?.body.trim() ?? null | board-handlers board-routes | Killed (assertion failure); Test Files  2 failed (2) / Tests  2 failed / 44 passed (46) |
| N42 | src/web/board-routes.ts:117 | result.spec ?? null → result.spec?.trim() ?? null | board-routes | Killed (assertion failure); Test Files  1 failed (1) / Tests  2 failed / 10 passed (12) |
| N43 | src/web/board-page.ts:63 | escapeBoardHtml(detail.spec) → escapeBoardHtml(detail.spec.trim()) | board-page | Survived (spec-bound); Test Files  1 passed (1) / Tests  23 passed (23) |
| Np6 | plugin/agents/reviewer.md:34 and plugin/prompts/roles/reviewer.md:31 | ## Your card  When the briefing names a board card, read it first: → ## Any card  Read any board card you like: | board-prose | Killed (assertion failure); Test Files  1 failed (1) / Tests  2 failed / 11 passed (13) |
| V1 | src/web/board-page.ts:48 | project.project.split(/[\\/]/).filter(Boolean).pop() → project.project.split(/[\\/]/).filter(Boolean).shift() | board-page | Survived (residual); Test Files  1 passed (1) / Tests  23 passed (23) |
| V2 | src/web/board-page.ts:27 | card.sessions.length === 1 → card.sessions.length === 2 | board-page | Survived (residual); Test Files  1 passed (1) / Tests  23 passed (23) |
| V3 | src/web/board-page.ts:81 | escapeBoardHtml(event.createdAt) → escapeBoardHtml(event.author) | board-page | Killed (assertion failure); Test Files  1 failed (1) / Tests  1 failed / 22 passed (23) |
| V4 | src/web/board-page.ts:66 | escapeBoardHtml(revision.createdAt) → escapeBoardHtml(revision.author) | board-page | Killed (assertion failure); Test Files  1 failed (1) / Tests  1 failed / 22 passed (23) |
| V6 | src/daemon/board-handlers.ts:40 | role: session.role ?? null → role: session.role ?? "general" | board-handlers board-attention | Survived (spec-bound); Test Files  2 passed (2) / Tests  49 passed (49) |
| V7 | src/daemon/board-handlers.ts:34 | return value; → return value.trim(); | board-handlers | Survived (spec-bound); Test Files  1 passed (1) / Tests  34 passed (34) |
| V8 | src/store/board.ts:185 | project, COUNT(*) AS cards → project, COUNT(ref) AS cards | board-store board-store-link | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  7 failed / 23 passed (30) |
| V9 | src/store/board.ts:188 | ORDER BY updated_at DESC, project ASC → ORDER BY updated_at DESC, project DESC | board-store | Survived (residual); Test Files  1 passed (1) / Tests  23 passed (23) |
| V10 | src/store/board.ts:143 | body: row.body → body: row.body.replace(/\r\n/g, "\n") | board-store-spec board-handlers board-routes | Survived (spec-bound); Test Files  3 passed (3) / Tests  59 passed (59) |
| V11 | src/cli/commands/board.ts:243 | spec: result.spec } → spec: result.spec &#124;&#124; null } | board-cli board-cli-spec | Survived (spec-bound); Test Files  2 passed (2) / Tests  44 passed (44) |
| V12 | src/cli/commands/board.ts:246 | revision ?? result.card.revision → result.card.revision ?? revision | board-cli board-cli-spec | Killed (assertion failure); Test Files  1 failed / 1 passed (2) / Tests  1 failed / 43 passed (44) |
| V13 | src/web/board-page.ts:88 | escapeBoardHtml(shownRevision) → escapeBoardHtml(card.revision) | board-page | Killed (assertion failure); Test Files  1 failed (1) / Tests  2 failed / 21 passed (23) |
| V14 | src/web/board-routes.ts:118 | revisions: result.revisions ?? [] → revisions: (result.revisions ?? []).slice(0, 1) | board-routes | Survived (spec-bound); Test Files  1 passed (1) / Tests  12 passed (12) |
| V15 | src/cli/commands/board.ts:308 | title: options.title → title: options.title.trimEnd() | board-cli board-cli-spec board-handlers | Survived (equivalent); Test Files  3 passed (3) / Tests  78 passed (78) |
| V16 | src/web/board-page.ts:82 | escapeBoardHtml(describe(event.data)) → escapeBoardHtml(describe(event.data).trim()) | board-page | Survived (residual); Test Files  1 passed (1) / Tests  23 passed (23) |
| V17 | src/daemon/board-handlers.ts:106 | params.revision === undefined ? undefined : Number(params.revision) → params.revision == null ? undefined : Number(params.revision) | board-handlers board-routes | Survived (residual); Test Files  2 passed (2) / Tests  46 passed (46) |
| V18 | src/store/board.ts:143 | body: row.body → body: row.body.normalize() | board-store-spec board-handlers board-routes | Survived (spec-bound); Test Files  3 passed (3) / Tests  59 passed (59) |

**Sensor:** 31 injected, 17 killed, 14 survived. 16 new probes, one repeated earlier behavior, 14 requested re-injections.

### Spec-bound survivors
- N38: BOARD-19 / empty edge: suppresses empty text output; CLI must return empty string for a revision.
- N43: BOARD-35: trimming changes displayed spec, including turning whitespace-only text into empty text.
- V6: BOARD-29: absent role becomes general, a role the session does not have.
- V7: BOARD-02/06/07: trimming a canonical project path changes directory names with trailing whitespace.
- V10: BOARD-19/21: CRLF becomes LF on read, violating full stored text.
- V11: BOARD-19/48, empty edge: CLI JSON returns null for an empty revision.
- V14: BOARD-51: only one revision returned, losing history.
- V18: BOARD-19/21: decomposed Unicode text changes under NFC normalization on read.

### Residual, not spec-bound
- V1: BOARD-34 does not specify basename label; full path and selection still preserved.
- V2: BOARD-33 does not specify session-count pluralization.
- V9: BOARD-32 does not specify tie order for equal timestamps.
- V16: BOARD-35 does not specify whitespace framing in rendered log descriptions; API data remains unchanged.
- V17: Raw socket null revision is unspecified; not a CLI or HTTP numeric revision.
- Q11 and Q65 prior residuals were not re-injected; recovery and project-switch detail remain unspecified.

### Equivalent
- V15: Store normalizes title with trim, so extra trimEnd in CLI leaves same persisted state and error.
- N39 prior equivalent not re-injected; missing body defaults to "" at src/daemon/board-handlers.ts:146.

## Code Quality

- No source changes since round five; no drivers in feature diff.
- Per-layer coverage FAIL: surviving faults at CLI, store, handler and page.
- Matching output evidence at least once for each AC.
- CLAUDE.md scoped mutant runs; one full-suite gate.

## Gate Check

- npm run build: exit 0, tsc and copy-plugin.
- scripts/run-isolated.sh npx vitest run: exit 0, 184 files, 2687 passed, 0 failed, 0 skipped, 29.30s on the initial run; after scratch cleanup the build and identical full gate passed again (23.43s, 184 files, 2687 tests).
- Round-five recorded 2677, delta +10. No test removed in c58385f..HEAD. Pre-feature baseline not rerun.

## Fix Plans

1. Major — BOARD-19/21/48: assert CLI JSON empty spec and plain empty output, plus CRLF/decomposed Unicode exact store round-trip (N38, V11, V10, V18).
2. Major — BOARD-51: assert full multi-revision API history (V14).
3. Major — BOARD-02/06/07: canonical project with trailing whitespace preserved at handler add/list (V7).
4. Major — BOARD-29: assert role-less session role null (V6).
5. Major — BOARD-35: assert escaped rendered exact whitespace-bearing spec (N43).

## Requirement Traceability Update

Spec left unedited. Nine requirements marked GAP in table need further tests.

## Summary

- Overall: FAIL. No established implementation defect in reviewed criteria.
- 57/57 matching evidence; 3 precision items; 7/8 edges fully covered on tested behavior.
- 31 injections, 17 killed, 14 survived (8 spec-bound, 5 residual, 1 equivalent).
- 2687 passed, zero failures/skips.
- Not covered: real harness process and real browser UAT; pty gate, plugin validation; earlier Q11/Q65/N39 re-injection; pre-feature baseline; complete earlier mutation history beyond supplied round-five table. No direct lessons or state scripts run. Scratch removed with git worktree remove --force. Real-tree porcelain before scratch creation and after removal: only M .specs/features/project-board/validation.md.
