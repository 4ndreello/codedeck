# Validation: Web console redesign (P1) - PASS

**Date**: 2026-12-19 (third pass)
**Spec**: `.specs/features/web-console-redesign/spec.md` (P1 stories SHELL, NOW, ACT, RUNS; P2/P3 not judged)
**Diff range**: `627b175^..HEAD` on `feat/sessions-page` (26 commits, HEAD `0543aa1`)
**Verifier**: independent sub-agent (author ≠ verifier), third pass
**Tree verified**: the committed tree (`git archive HEAD`) in a scratch copy. The real working tree was not touched; `git status --porcelain` was identical before and after, apart from this file.

Verdict in one paragraph: all 44 P1 criteria are met and each has a test that fails when the behaviour is broken. Both gaps of the second pass are closed by `0543aa1`: the Now page drops a late events answer for an item the user left, and every action control is pinned while a request is in flight. No fault that touches a stated criterion survives. Four faults still survive on behaviour the spec does not define; they are notes, not failures. Two declared deviations still wait for the user's decision and do not affect a criterion.

---

## First pass (HEAD `4986a02`) and how each item stands now

The first pass ended FAIL: 36 PASS, 2 FAIL, 6 GAP; 51 of 59 faults caught.

| First-pass item | Then | Now | Evidence |
| --------------- | ---- | --- | -------- |
| NOW 7: no "last events" on the Now detail | FAIL | Built and tested, including a late answer | code `src/web/now-page.ts:122-130`, `src/web/now-page.ts:214-228`; tests `tests/web-now-page.test.ts:286`, `tests/web-now-page.test.ts:305` |
| SHELL 5: type sizes and radii not tokens | FAIL | PASS against the text the user narrowed in `be9ff68` | `spec.md:78`; `tests/web-pages.test.ts:74` |
| ACT 7 on Runs (M44) | GAP | Closed, fault killed | `tests/web-runs-page.test.ts:341` |
| ACT 11 on Runs (M49) | GAP | Closed, fault killed | `tests/web-runs-page.test.ts:329` |
| ACT 13: Now "Stop run" (M57), Runs Stop (M48) | GAP | Both killed; the other controls were pinned in the third pass | `tests/web-now-page.test.ts:216`, `tests/web-runs-page.test.ts:291` |
| ACT 14 on Runs (M35, M36) | GAP | Closed, both killed | `tests/web-runs-page.test.ts:276` |
| RUNS 1 order inside a group (M51) | GAP | Closed, fault killed | `tests/web-sessions-routes.test.ts:108` |
| RUNS 3 event time on the page (M55) | GAP | Closed, fault killed | `tests/web-runs-page.test.ts:352` |
| Guard skipped every `fill`/`stroke` attribute | Deviation | Closed: guard scans painted attributes, exempting only the logo and `hi-*` symbols | `tests/web-pages.test.ts:33-39`, `tests/web-pages.test.ts:109` |
| Stale `SPEC_DEVIATION` comment | Note | Removed | `src/web/session-actions-routes.ts:10-12` |

---

## Second pass (HEAD `be9ff68`) and how each item stands now

The second pass ended FAIL: 42 met, 2 GAP; 19 of 28 faults caught, 5 of the 9 survivors on a stated criterion.

| Second-pass item | Then | Now | Evidence |
| ---------------- | ---- | --- | -------- |
| NOW 7: previous item's events could show under a new selection (N2, N8); no stale-answer guard | GAP | Closed. Guard at `src/web/now-page.ts:220` and `:224`; N2 killed; N8 can no longer differ from the code | `tests/web-now-page.test.ts:305` |
| ACT 13: Runs Reply (N10), Runs Retry (N11), Now Retry (N14) unpinned in flight | GAP | Closed, all three killed | `tests/web-runs-page.test.ts:303`, `tests/web-runs-page.test.ts:317`, `tests/web-now-page.test.ts:340` |
| Now event time column untested (N5) | Note | Closed, killed | `tests/web-now-page.test.ts:330` |
| Run time basis (N12), failed events read (N16), single-quoted paint (G4) | Notes | Still notes; the spec defines none of them | see Spec-precision gaps |

---

## Task Completion

| Task | Status | Notes |
| ---- | ------ | ----- |
| T1-T13, T15-T17 | Done | 147 "Done when" boxes checked in `tasks.md`. |
| T14 | Partial | One box open (`tasks.md:515`): `src/web/sessions-page.ts` and its tests were kept. Declared deviation. |
| T18 | Partial | One box open (`tasks.md:630`): `renderTopBar` and `WebPageLink` remain in `src/web/brand.ts`. Declared deviation. |

---

## Spec-Anchored Acceptance Criteria

Test paths are under `tests/`, code paths under `src/`. Rows not touched since the first pass keep its evidence with line numbers updated; only four test files changed since then (`git diff 4986a02..HEAD`), and the whole suite was re-run on this HEAD.

### SHELL: One shell for every page

| AC | Spec-defined outcome | Evidence (`file:line` + assertion) | Verdict |
| -- | -------------------- | ---------------------------------- | ------- |
| 1 | One sidebar: logo, "New run", then Now, Runs, Review, Usage, Setup in order | `tests/web-shell.test.ts:12` exact `[label, path]` list; `tests/web-shell.test.ts:24`; `tests/web-cli.test.ts:158`; code `src/web/shell.ts:4-10` | PASS |
| 2 | Current destination carries `aria-current="page"` | `tests/web-shell.test.ts:19`; `tests/web-pages.test.ts:89` over the served pages | PASS |
| 3 | Counts next to Now and Runs | `tests/web-shell-routes.test.ts:16` `{ needsYou: 3, runningRuns: 2, ... }`; `tests/web-shell.test.ts:53`; `tests/web-cli.test.ts:210` | PASS |
| 4 | "Daemon running" with harnesses out of six | `tests/web-shell.test.ts:66` `"Daemon running · 4/6 harnesses"`; `tests/web-shell-routes.test.ts:16` `total: 6` | PASS |
| 5 | Colors of every page from one token set; no color literal outside it, except the CodeDeck logo and the harness logos (narrowed text, `spec.md:78`) | `tests/web-pages.test.ts:74` over all five served pages: style blocks, style attributes, scripts (`tests/web-pages.test.ts:22-26`) and now `fill`/`stroke`/`stop-color`/`flood-color`/`color` attributes in markup (`tests/web-pages.test.ts:33-39`). The guard is itself tested: `tests/web-pages.test.ts:98` accepts the logo and an `hi-*` symbol, `tests/web-pages.test.ts:109` rejects `stroke="#3b82f6"` and a non-logo symbol. Token values `tests/web-brand.test.ts:5`. Three injected colors (G1, G2, G3) were caught | PASS |
| 6 | Inter and JetBrains Mono as woff2 from the console origin | `tests/web-fonts.test.ts:31` 200, `font/woff2`, no cookie; `tests/web-fonts.test.ts:25`; `tests/web-server.test.ts:409` | PASS |
| 7 | No URL of another origin on any page | `tests/web-pages.test.ts:79` all five pages; `tests/web-brand.test.ts:20` | PASS |
| 8 | Below 768 px the columns stack | `tests/web-shell.test.ts:39` the `@media (max-width: 767px)` rule; `tests/web-shell.test.ts:30` DOM order. String check, no layout engine | PASS |
| 9 | `/sessions` answers 303 with `Location: /runs` | `tests/web-cli.test.ts:189`; code `src/cli/commands/ui.ts:59-66` | PASS |

### NOW: Now shows what needs me

| AC | Spec-defined outcome | Evidence | Verdict |
| -- | -------------------- | -------- | ------- |
| 1 | `GET /api/now` answers `needsYou` and `running` | `tests/web-now-routes.test.ts:244` | PASS |
| 2 | failed, interrupted, question, review; never dismissed | `tests/web-now-routes.test.ts:46`, `:51`, `:56`, `:61`, `:67`, `:71`, `:78`; code `src/web/now-routes.ts:71-82` | PASS (precision notes below) |
| 3 | Each item: kind, id, name, role, harness, model, run label, time, detail | `tests/web-now-routes.test.ts:129` `toEqual` on the whole item | PASS |
| 4 | Order question, failed, interrupted, review; newest first inside a kind | `tests/web-now-routes.test.ts:138` | PASS |
| 5 | `running`: one entry per run with an active session | `tests/web-now-routes.test.ts:181` | PASS |
| 6 | Groups "Needs you" and "Running"; first `needsYou` item selected | `tests/web-now-page.test.ts:86` | PASS |
| 7 | Detail: kind, title, branch, role and harness, elapsed, cost, explanation, and the last events of that session | Head and meta: `tests/web-now-page.test.ts:96`. Events: `tests/web-now-page.test.ts:286` asserts the fetch of `/api/sessions/events?id=q`, the kinds and arguments under "Last events", the absence of the other item's events, then the same for `f` after the selection moves. `tests/web-now-page.test.ts:305` holds the answer for `q`, moves to `f`, releases a late answer for `q` and asserts `f` keeps its own events and never shows `late.ts`, then that `q` does not show `f`'s on the way back. `tests/web-now-page.test.ts:330` each line is `[clock, kind, argument]`; `tests/web-now-page.test.ts:353` the empty case. Code `src/web/now-page.ts:122-130`, guard `src/web/now-page.ts:220`. Faults N1 to N7, N9, T1, T3 killed | PASS |
| 8 | Refresh every 2 s; selection kept | `tests/web-now-page.test.ts:101` `[2000]`; `tests/web-now-page.test.ts:116` | PASS |
| 9 | Empty: "Nothing is waiting on you." and first running run selected | `tests/web-now-page.test.ts:128` | PASS |
| 10 | Events unreadable: session still listed with `lastEvent` | `tests/web-now-routes.test.ts:195` | PASS |
| 11 | Listing fails: 500 with `error` | `tests/web-now-routes.test.ts:252` | PASS |

### ACT: Reply, retry, stop and dismiss

| AC | Spec-defined outcome | Evidence | Verdict |
| -- | -------------------- | -------- | ------- |
| 1 | send forwards `id` and `message`, 200 `{ ok, queued }` | `tests/web-session-actions.test.ts:27` | PASS |
| 2 | stop forwards, 200 `{ ok: true }` | `tests/web-session-actions.test.ts:70` | PASS |
| 3 | dismiss sets `dismissedAt`, 200 `{ ok: true }` | `tests/web-session-actions.test.ts:70`; `tests/daemon-dismiss.test.ts:49`; `tests/session-store.test.ts:285` | PASS |
| 4 | A new turn clears `dismissedAt` | `tests/daemon-dismiss.test.ts:81`, `:94` | PASS |
| 5 | Reply sends the typed text | `tests/web-now-page.test.ts:136`; `tests/web-runs-page.test.ts:132` | PASS |
| 6 | Retry sends `Continue from where you stopped.` | `tests/web-now-page.test.ts:154`; `tests/web-runs-page.test.ts:215` | PASS |
| 7 | `queued: true` shows "Queued. It runs when the current turn ends." | Now `tests/web-now-page.test.ts:179`; Runs `tests/web-runs-page.test.ts:341` exact text (M44 killed) | PASS |
| 8 | Empty or over 100000 chars: 400, daemon not called | `tests/web-session-actions.test.ts:35`, `:49` | PASS |
| 9 | Missing or non-string `id`: 400 | `tests/web-session-actions.test.ts:85` | PASS |
| 10 | 409 / 404 / 400 / 502 mapping with daemon `code` and `message` | `tests/web-session-actions.test.ts:108`, `:168`, `:123`; code `src/web/session-actions-routes.ts:13-19` | PASS (against the amended text; see deviations) |
| 11 | Failure: message next to the control, typed text kept | Now `tests/web-now-page.test.ts:188`; Runs `tests/web-runs-page.test.ts:329` message, `field().value` `"Keep it."` (M49 killed) | PASS |
| 12 | POST without cookie or foreign Origin: 403 | `tests/web-session-actions.test.ts:147`, `:153`, `:159` | PASS |
| 13 | Controls of a session disabled while its request is in flight | All eight controls pinned with a held request. Now: Reply, answer field, Dismiss `tests/web-now-page.test.ts:201`; Retry `tests/web-now-page.test.ts:340`; "Stop run" `tests/web-now-page.test.ts:216`. Runs: Stop `tests/web-runs-page.test.ts:291`; Reply and answer field `tests/web-runs-page.test.ts:303`; Retry `tests/web-runs-page.test.ts:317`. Faults M48, M57, N10, N11, N13, N14, N15, T4 killed | PASS |
| 14 | No Reply, Retry or Stop for `origin: "open"` | Now `tests/web-now-page.test.ts:228`; Runs Stop `tests/web-runs-page.test.ts:205`; Runs Reply, field and Retry `tests/web-runs-page.test.ts:276` (M35, M36 killed) | PASS |
| 15 | Stop run asks first, naming the run and the active count | `tests/web-now-page.test.ts:242` exact text, nothing posted when declined; `:253` | PASS |

### RUNS: Runs shows a run, its workers and their activity

| AC | Spec-defined outcome | Evidence | Verdict |
| -- | -------------------- | -------- | ------- |
| 1 | "Running" and "Finished today", running first, newest first inside a group | Groups `tests/web-runs-page.test.ts:93`; order `tests/web-sessions-routes.test.ts:108` exact `["live-new", "live-old", "new", "mid", "old"]` over five runs given out of order (M51, M52 killed); code `src/web/sessions-routes.ts:267-270` | PASS (precision note: which time "newest" means) |
| 2 | Run title, branch, worker count, start, elapsed, cost; tree by `parentId` | `tests/web-runs-page.test.ts:107` | PASS |
| 3 | Worker figures; last 12 events with time, kind, argument | `tests/web-runs-page.test.ts:119`; `tests/web-sessions-routes.test.ts:207`, `:226`; time column `tests/web-runs-page.test.ts:352` `[clock, "Read", "x.ts"]` per line, clock computed in the test's own zone (M55 killed) | PASS |
| 4 | Question worker: last message and answer field above the events | `tests/web-runs-page.test.ts:132` | PASS |
| 5 | `?run=` and `&session=` select run and worker | `tests/web-runs-page.test.ts:144` | PASS |
| 6 | Selection updates the query string without reload | `tests/web-runs-page.test.ts:152` | PASS |
| 7 | Refresh every 2 s, selection kept | `tests/web-runs-page.test.ts:93`, `:163` | PASS |
| 8 | Unknown `run`: first run selected and the notice | `tests/web-runs-page.test.ts:172`, `:179` | PASS |
| 9 | "Show older" adds runs finished before today | `tests/web-runs-page.test.ts:185`; `tests/web-sessions-routes.test.ts:154` | PASS |

**Status**: 44 of 44 P1 criteria met and proven. 0 unmet, 0 gaps.

### Spec-precision gaps

- NOW 2 says "last `message` event"; the code takes the last assistant message within the last 12 events (`src/web/now-routes.ts:63-69`). Unchanged from the first pass.
- NOW 2 says "every session"; the source is a 24 h window with a 100-row cap (`src/web/now-routes.ts:144`). Unchanged.
- RUNS 1 "newest first" does not say by which time. The code uses the latest activity of any worker in the run (`src/web/sessions-routes.ts:263`); the new test uses one-session runs, so ordering by the root's own time passes it too (N12 survived). The spec should name the time.
- NOW 7 does not say what the detail shows while events load or when the read fails. The page says "Loading events"; a failed read on first load says "No events yet." (`src/web/now-page.ts:225`), which is not true of a session that has events (N16 survived). A late failure for an item the user left is dropped by `src/web/now-page.ts:224`; without that line the current item would say "Loading events" until the next poll, and no test notices (T2 survived).
- SHELL 5: the guard reads double-quoted attributes only (`tests/web-pages.test.ts:38`); a single-quoted `fill='#...'` passes (G4 survived). Every page writes double quotes today.

---

## Discrimination Sensor

32 faults since the first pass (28 in the second pass, the 9 survivors of which were re-injected here, plus 4 new), one at a time, in the scratch copy only, each run scoped to the owning test file(s). The first pass's other 51 faults were all killed then and are not repeated.

### The 8 that survived the first pass (re-injected in the second pass)

| # | File:line | Fault | Outcome |
| - | --------- | ----- | ------- |
| M35 | `src/web/runs-page.ts:190` | Runs: Retry on an open session | Killed, `web-runs-page.test.ts:276` |
| M36 | `src/web/runs-page.ts:176` | Runs: answer field and Reply on an open session | Killed, `web-runs-page.test.ts:276` |
| M44 | `src/web/runs-page.ts:133` | Runs: queued notice dropped | Killed, `web-runs-page.test.ts:341` |
| M48 | `src/web/runs-page.ts:196` | Runs: Stop enabled in flight | Killed, `web-runs-page.test.ts:291` |
| M49 | `src/web/runs-page.ts:124` | Runs: draft lost on a failed send | Killed, `web-runs-page.test.ts:329` |
| M51 | `src/web/sessions-routes.ts:269` | Runs ordered oldest first inside a group | Killed, `web-sessions-routes.test.ts:108` |
| M55 | `src/web/runs-page.ts:206` | Runs: event time column dropped | Killed, `web-runs-page.test.ts:352` |
| M57 | `src/web/now-page.ts:156` | Now: Stop run enabled in flight | Killed, `web-now-page.test.ts:216` |

### Second-pass faults killed then (not repeated)

N1, N3, N4, N6, N7, N9 (events on Now), N13, N15 (Now Reply and field in flight), G1, G2, G3 (painted markup): 11 killed.

### The 9 that survived the second pass, re-injected at `0543aa1`

| # | File:line | Fault | Outcome | Touches a stated AC? |
| - | --------- | ----- | ------- | -------------------- |
| N2 | `src/web/now-page.ts:122` | Events shown without checking they belong to the selected item | Killed, `web-now-page.test.ts:305` | NOW 7 |
| N5 | `src/web/now-page.ts:129` | Now: event time column dropped | Killed, `web-now-page.test.ts:330` | no |
| N8 | `src/web/now-page.ts:221` | A late answer stored under the currently selected id | Survived, now equivalent: the guard at `:220` returns first, so the two ids are always equal | no (cannot change behaviour) |
| N10 | `src/web/runs-page.ts:184` | Runs: Reply enabled in flight | Killed, `web-runs-page.test.ts:303` | ACT 13 |
| N11 | `src/web/runs-page.ts:191` | Runs: Retry enabled in flight | Killed, `web-runs-page.test.ts:317` | ACT 13 |
| N12 | `src/web/sessions-routes.ts:263` | Run time taken from the root only, not the latest worker | Survived | no (RUNS 1 does not name the time) |
| N14 | `src/web/now-page.ts:112` | Now: Retry enabled in flight | Killed, `web-now-page.test.ts:340` | ACT 13 |
| N16 | `src/web/now-page.ts:225` | A failed events read wipes events already shown | Survived | no (failure of the read is not specified) |
| G4 | `src/web/icons.ts:34` | Hex `fill` in single quotes | Survived | no (guard limitation; no page writes single quotes) |

### New faults on the lines `0543aa1` changed

| # | File:line | Fault | Outcome | Touches a stated AC? |
| - | --------- | ----- | ------- | -------------------- |
| T1 | `src/web/now-page.ts:220` | Guard on a late answer removed | Killed, `web-now-page.test.ts:305` | NOW 7 |
| T2 | `src/web/now-page.ts:224` | Guard on a late failure removed | Survived | no (shows "Loading events" for up to one poll, never another item's events) |
| T3 | `src/web/now-page.ts:220` | Guard inverted: the current item's answer dropped | Killed, `web-now-page.test.ts:286`, `:305`, `:330` | NOW 7 |
| T4 | `src/web/runs-page.ts:178` | Runs: answer field enabled in flight | Killed, `web-runs-page.test.ts:303` | ACT 13 |

**Sensor depth**: P0-full by count (manual faults; no mutation tool in the repo)
**Result**: 27/32 killed; 0 survivors on a stated criterion - PASS

The 5 survivors are N8 (equivalent to the code since the guard), and N12, N16, G4, T2 on behaviour the spec does not define. They are recorded as notes below.

**Isolation**: after the last fault, `diff -r` of the scratch `src/` against a pristine copy showed no difference. The scratch copy was deleted. `git status --porcelain` of the real tree matched the baseline.

---

## Code Quality

| Principle | Status |
| --------- | ------ |
| Minimum code | Yes, with the leftover already declared: `createSessionsRoutes` builds the old `/sessions` page route and `ui.ts` filters it out (`src/cli/commands/ui.ts:71`) |
| Surgical changes | Yes. `0543aa1` adds three lines to `src/web/now-page.ts` and five tests |
| No scope creep | Yes |
| Matches patterns | Yes. The Now page now drops a stale answer as Runs does (`src/web/runs-page.ts:265`). It still formats the clock inline (`src/web/now-page.ts:127-128`) instead of the shared `clock()` |
| Spec-anchored outcome check | Yes for all 44 criteria; exact values asserted |
| Per-layer coverage expectation | Met: routes, daemon, store and both page scripts |
| Every test maps to a requirement | Yes. `tests/sessions-page.test.ts` still duplicates `tests/web-sessions-routes.test.ts` for a page nothing serves |
| Documented guidelines followed (`CLAUDE.md`: scoped vitest, sqlite shim, daemon seam) | Yes |

One behaviour to know about, intended by the code comment at `src/web/now-page.ts:185-187`: while an answer is being typed the event list is frozen. If the user starts typing before the first events arrive, "Loading events" stays until the draft is sent or cleared.

---

## Edge Cases

- [x] Question with a diff is listed once, as a question: `tests/web-now-routes.test.ts:67`
- [x] Empty last message is not a question: `tests/web-now-routes.test.ts:61`
- [x] Action on a vanished session answers 404: `tests/web-session-actions.test.ts:108`; the item leaves on the next refresh: `tests/web-now-page.test.ts:116`
- [x] Two concurrent sends are both forwarded: `tests/web-session-actions.test.ts:57`
- [x] A dismissed session is listed again after a new turn: `tests/daemon-dismiss.test.ts:81` clears the flag; the kind is derived on every read (`src/web/now-routes.ts:71-82`)
- [x] A failing diff counts as no diff: `tests/web-now-routes.test.ts:204`
- [x] More than 50 items: first 50 and `more`: `tests/web-now-routes.test.ts:332`
- [x] `limit` pages `GET /api/now`, capped at 1000, bad values fall back to 50: `tests/web-now-routes.test.ts:340`
- [x] Show more loads the next page and keeps it on refresh: `tests/web-now-page.test.ts:426`; the cap says where the list stops: `tests/web-now-page.test.ts:445`
- [x] Daemon unreachable shows "Daemon not reachable": `tests/web-shell.test.ts:82`
- [x] A selected item with no events says "No events yet.": `tests/web-now-page.test.ts:353`
- [x] An events answer that arrives after the user moved on is dropped: `tests/web-now-page.test.ts:305`

---

## Gate Check

- **Commands** (scratch copy of `0543aa1`, scoped by file, never the bare suite): `npx vitest run tests/web- tests/review.test.ts tests/review-command.test.ts tests/usage-page.test.ts tests/usage-web.test.ts tests/setup-page.test.ts tests/setup-web.test.ts tests/setup-wizard.test.ts tests/sessions-page.test.ts tests/session-store.test.ts tests/daemon-dismiss.test.ts tests/daemon-web.test.ts tests/send-queue.test.ts`, then `npx tsc --noEmit`
- **Tests**: 32 files, 648 passed, 0 failed, 0 skipped
- **Type check**: exit 0, no output
- **Reconciled**: 643 in the second pass + 5 new tests (3 Now page, 2 Runs page) = 648. No test was lost.
- **Not run**: `npm run build`, `scripts/pty-gate.sh` and the T18 smoke run (the last two start the daemon or the console, which this verification was told not to do)

---

## Declared deviations, judged

| Deviation | Judgement | Blocks this verdict? |
| --------- | --------- | -------------------- |
| `src/web/sessions-page.ts`, its tests, `renderTopBar` and `WebPageLink` kept (T14, T18) | Right not to delete a file that holds the user's uncommitted work. No P1 criterion depends on it: SHELL 9 passes and nothing serves the old page. It leaves two task boxes open, one route built and filtered out, and a duplicated test file. | No. It keeps T14 and T18 open; the user decides whether to delete it once their work is committed. |
| ACT 10 amended in an implementing commit (409 `SESSION_NOT_RUNNING`, 400 `INVALID`) | The mapping is right: both are the caller's situation and 502 would misreport them. But the author changed the spec to fit the code, so the user should say yes explicitly. | No, provided the user confirms. If the user rejects it, ACT 10 fails as written before the amendment and this verdict no longer holds for that criterion. |
| SHELL 5 narrowed to colors (`be9ff68`) | Made at the user's instruction; the spec line records it. Judged against the narrowed text. | No. |
| Capitalized commit subjects | Follows `CLAUDE.md`. Not a finding. | No. |

---

## Open notes (no fix required for this verdict)

- N12: add a worker newer than its root to the run-order test (`tests/web-sessions-routes.test.ts:108`), and say in RUNS 1 that "newest" is the latest activity of any worker.
- N16: on a failed first read say "Could not load events" instead of "No events yet." (`src/web/now-page.ts:225`), and say in NOW 7 what a failed read shows.
- T2: a test with a held events read that rejects after the selection moved would pin `src/web/now-page.ts:224`.
- G4: let the guard's attribute pattern accept either quote (`tests/web-pages.test.ts:38`).

---

## Requirement Traceability Update

Not written to `spec.md` (this run may only write this file). Proposed statuses:

| Requirement | Proposed status |
| ----------- | --------------- |
| SHELL-01 to SHELL-05 | Verified |
| NOW-01 to NOW-03 | Verified |
| ACT-01 to ACT-04 | Verified (ACT 10 pending the user's confirmation of the amendment) |
| RUNS-01, RUNS-02 | Verified |

---

## Summary

**Overall**: P1 is verified. Every criterion is met and guarded by a test that fails when it breaks.

**Spec-anchored check**: 44 of 44 P1 criteria matched the spec outcome; 5 spec-precision notes.
**Sensor**: 27 of 32 faults caught since the first pass; no survivor touches a stated criterion.
**Gate**: 648 tests green in 32 files, type check clean.

**Left for the user**: confirm the ACT 10 amendment, and decide the fate of `sessions-page.ts` so T14 and T18 can close.
