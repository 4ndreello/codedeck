# Web console redesign tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Design**: `.specs/features/web-console-redesign/design.md`
**Status**: In Progress
**Scope**: P1 only (SHELL, NOW, ACT, RUNS). NEW-01, NEW-02, REV-01 and LAY-01 are not broken into tasks yet.

---

## Test Coverage Matrix

> Generated from codebase, project guidelines, and spec - confirm before Execute. Guidelines found: `CLAUDE.md` (scoped vitest runs, never the full suite; `node:sqlite` shim; daemon seam), `vitest.config.ts`.

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| --- | --- | --- | --- | --- |
| Web server and request guard (`src/web/server.ts`, `src/web/security.ts`, font and action routes behind a real listener) | integration (loopback listener on port 0) | Every AC of the task: happy, rejected and error paths | `tests/web-*.test.ts` | `npx vitest run tests/<file>` |
| Route modules and pure derivation (`src/web/*-routes.ts`) | unit (handlers with injected daemon functions) | All branches; 1:1 to the task's ACs and every listed edge case | `tests/web-*.test.ts` | `npx vitest run tests/<file>` |
| Page renderers and page scripts (`src/web/shell.ts`, `src/web/*-page.ts`, `src/web/brand.ts`, `src/web/icons.ts`) | unit (rendered string; script run in `node:vm` with fake `fetch` and DOM stubs) | 1:1 to the task's ACs | `tests/web-*.test.ts`, `tests/review.test.ts`, `tests/setup-page.test.ts`, `tests/usage-page.test.ts` | `npx vitest run tests/<file>` |
| Store (`src/store/*.ts`) | unit over a temp database (`CODEDECK_DIR`) | Key paths plus migration of an old database | `tests/session-store.test.ts` | `npx vitest run tests/session-store.test.ts` |
| Daemon IPC handlers (`src/daemon/daemon.ts`) | unit through `tests/helpers/daemon-seam.ts` | 1:1 to the task's ACs | `tests/daemon-*.test.ts` | `npx vitest run tests/<file>` |
| Route composition (`src/cli/commands/ui.ts`) | unit with injected dependencies | 1:1 to the task's ACs | `tests/ui-render.test.ts`, `tests/web-pages.test.ts` | `npx vitest run tests/<file>` |
| Types, protocol declarations, docs | none | build gate only | - | - |

## Gate Check Commands

> Generated from codebase - confirm before Execute. The repo has no lint script; the type check stands in for it.

| Gate Level | When to Use | Command |
| --- | --- | --- |
| Quick | Every task | `npx vitest run <the task's test file>` + `npx tsc --noEmit` |
| Full | Last task of each phase | Quick gate over every test file touched in the phase, one file per run |
| Build | Last task | `npm run build`, `scripts/pty-gate.sh`, then the smoke run in T18 |

---

## Execution Plan

Phases are ordered and run sequentially - each phase completes before the next begins, and tasks within a phase execute in order.

### Phase 1: Shell foundation

```
T1 → T2 → T3 → T4 → T5
```

### Phase 2: Dismiss in the daemon

```
T6 → T7
```

### Phase 3: Now and actions

```
T8 → T9 → T10 → T11
```

### Phase 4: Runs

```
T12 → T13
```

### Phase 5: Integration

```
T14 → T15 → T16 → T17 → T18
```

---

## Task Breakdown

### T1: Replace the brand tokens

**What**: Set `BRAND_CSS` to the token values of the design (colors, tints, radii, Inter and JetBrains Mono stacks, `@font-face` rules pointing at `/assets/fonts/`), keeping the chart variables Usage reads.
**Where**: `src/web/brand.ts`
**Depends on**: None
**Reuses**: Existing variable names in `src/web/brand.ts:4-38`
**Requirement**: SHELL-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `BRAND_CSS` declares every token listed in design.md with the exact hex value
- [x] `--font-sans` starts with `"Inter"` and `--font-mono` with `"JetBrains Mono"`
- [x] `@font-face` rules reference only `/assets/fonts/` URLs
- [x] Every variable name `src/web/usage-page.ts`, `setup-page.ts` and `review-page.ts` read still exists
- [x] Gate check passes: `npx vitest run tests/web-brand.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Replace the console brand tokens`

---

### T2: Add the icon set

**What**: Create `icon(name, size)` and `ICON_PATHS` with the icons the design uses (navigation, status, roles, metadata).
**Where**: `src/web/icons.ts`
**Depends on**: T1
**Reuses**: Path data from the Design system artboard
**Requirement**: SHELL-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `icon()` returns an `<svg>` with `viewBox="0 0 24 24"`, `stroke-width="1.75"`, `stroke="currentColor"`, `aria-hidden="true"`
- [x] Names exist for: inbox, layers, review, chart, sliders, question, alert, spin, check, stop, branch, clock, coin, file, cpu, box, msg, plus, flow, terminal, eye, shield
- [x] An unknown name is a TypeScript error (`IconName` union)
- [x] Gate check passes: `npx vitest run tests/web-icons.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Add the console icon set`

---

### T3: Add the asset route kind

**What**: Extend `WebRoute.kind` with `"asset"` and make the dispatcher guard it with the Host check only, GET only (the policy change in `src/web/security.ts` is part of this task).
**Where**: `src/web/server.ts`
**Depends on**: T2
**Reuses**: `checkWebRequest` in `src/web/security.ts:100-133`
**Requirement**: SHELL-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A GET to an `asset` route without the token cookie answers 200
- [x] A GET to an `asset` route with a foreign Host answers 403
- [x] A POST to an `asset` route answers 405
- [x] `page` and `api` routes keep their current guard (existing `tests/web-security.test.ts` and `tests/web-server.test.ts` cases still pass)
- [x] Gate check passes: `npx vitest run tests/web-server.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: integration
**Gate**: quick

**Commit**: `feat(web): Add an asset route kind without the token cookie`

---

### T4: Serve the bundled fonts

**What**: Add `@fontsource-variable/inter` and `@fontsource/jetbrains-mono` as devDependencies, copy their latin woff2 files to `dist/web/fonts` in `scripts/copy-plugin.mjs`, and create `createFontRoutes()` with one `asset` route per file.
**Where**: `src/web/font-routes.ts`
**Depends on**: T3
**Reuses**: `cpSync` step in `scripts/copy-plugin.mjs:185`
**Requirement**: SHELL-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] File names are read from the installed packages, and the `@font-face` URLs written in T1 match them
- [x] Each font route answers `content-type: font/woff2` and `cache-control: public, max-age=31536000, immutable`
- [x] A file missing on disk answers 404 without throwing
- [x] `npm run build` leaves the woff2 files under `dist/web/fonts`
- [x] The route list is fixed at creation; no request path reaches the filesystem
- [x] Gate check passes: `npx vitest run tests/web-fonts.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: integration
**Gate**: quick

**Commit**: `feat(web): Serve Inter and JetBrains Mono from the console`

---

### T5: Render the shell

**What**: Create `renderShell()` with the sidebar (logo, disabled New run, five destinations, daemon line), the list and detail columns, the 768 px stacking rule and the script that fills counts from `/api/shell` every 10 s.
**Where**: `src/web/shell.ts`
**Depends on**: T4
**Reuses**: `renderLogoSvg`, `BRAND_CSS`, `icon()`
**Requirement**: SHELL-01, SHELL-04

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Sidebar lists Now, Runs, Review, Usage, Setup in that order with hrefs `/`, `/runs`, `/review`, `/usage`, `/setup`
- [x] Only the `active` destination carries `aria-current="page"`
- [x] New run renders with `aria-disabled="true"`
- [x] Script (run in `node:vm` with a fake `fetch`) writes `needsYou` next to Now, `runningRuns` next to Runs and `Daemon running · <detected>/6 harnesses`
- [x] A rejected fetch writes `Daemon not reachable`
- [x] CSS contains a `max-width: 767px` rule that sets one column
- [x] Omitting `list` renders no list column
- [x] Output contains no `http://` or `https://` URL
- [x] Gate check passes: `npx vitest run tests/web-shell.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Add the three-column console shell`

---

### T6: Store dismissedAt on the session

**What**: Add the `dismissed_at` column (create statement and idempotent migration list in `src/store/database.ts`), map it in the session store and add `dismissedAt` to `Session` in `src/core/session.ts`.
**Where**: `src/store/sessions.ts`
**Depends on**: None (previous phase complete)
**Reuses**: `pending_at` handling in `src/store/database.ts:172-177`, `src/store/sessions.ts:109, :311`
**Requirement**: ACT-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A store opened on a database created before this change gains the column and keeps its rows
- [x] `update(id, { dismissedAt })` persists and `get(id)` returns it
- [x] `update(id, { dismissedAt: null })` clears it
- [x] A new session has `dismissedAt` undefined
- [x] Gate check passes: `npx vitest run tests/session-store.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(store): Persist when a session was dismissed`

---

### T7: Add session.dismiss to the daemon

**What**: Add the `session.dismiss { id }` request type in `src/daemon/protocol.ts`, handle it in the daemon, clear `dismissedAt` at the start of `runResumeTurn`, and document the method in `docs/protocol.md`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T6
**Reuses**: `sendSessionNotFound` (`src/daemon/daemon.ts:804`), `tests/helpers/daemon-seam.ts`
**Requirement**: ACT-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `session.dismiss` on a known id answers `{ ok: true }` and the row has `dismissedAt` set to an ISO time
- [x] `session.dismiss` on an unknown id answers `SESSION_NOT_FOUND`
- [x] Calling it twice answers `{ ok: true }` both times
- [x] A turn started by `session.send` on a dismissed session leaves `dismissedAt` null
- [x] A queued message dispatched on a dismissed session leaves `dismissedAt` null
- [x] `docs/protocol.md` lists the method with params and result
- [x] Gate check passes: `npx vitest run tests/daemon-dismiss.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: full

**Commit**: `feat(daemon): Add session.dismiss and clear it on a new turn`

---

### T8: Classify and snapshot what needs the user

**What**: Create `classifyNeed`, `buildNowSnapshot`, `loadNowSnapshot` with the fact cache, and the `GET /api/now` route.
**Where**: `src/web/now-routes.ts`
**Depends on**: None (previous phase complete)
**Reuses**: `buildSessionTree`, `describeActivity`, injection pattern of `loadSessionsSnapshot`
**Requirement**: NOW-01, NOW-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `failed` → `failed`; `interrupted` → `interrupted`
- [x] `completed` with last assistant message `"Keep it?  "` → `question`; with `"Done."` and a diff → `review`; with `"Done."` and no diff → not listed; with an empty message → not a question
- [x] A later user `message` event does not change the classification
- [x] A session that is both a question and has a diff is listed once, as `question`
- [x] A dismissed session is not listed
- [x] Order is question, failed, interrupted, review, newest first inside a kind
- [x] 51 qualifying sessions return 50 items and `more: 1`
- [x] `origin: "open"` yields `canAct: false`
- [x] `running` holds one entry per run with an active session, with worker activity labels
- [x] `recentEvents` throwing for one session still lists it with `lastEvent` as detail
- [x] `sessionDiff` throwing for one session is treated as no diff and the response is 200
- [x] Two loads over unchanged sessions call `sessionDiff` and `recentEvents` once per completed session
- [x] `listSessions` throwing answers 500 with `{ error }`; a non-GET answers 405
- [x] Gate check passes: `npx vitest run tests/web-now-routes.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Derive what needs the user in /api/now`

---

### T9: Add the session action routes

**What**: Create `POST /api/sessions/send`, `/stop` and `/dismiss` with body validation and the daemon-error-to-status mapping.
**Where**: `src/web/session-actions-routes.ts`
**Depends on**: T8
**Reuses**: `IpcClient`, JSON body reading as in `src/web/setup-routes.ts:271`
**Requirement**: ACT-01, ACT-04

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] send forwards `{ id, message }` to `session.send` and answers 200 `{ ok: true, queued }` with the daemon's `queued` value (true and false cases)
- [x] stop forwards to `session.stop` and answers 200 `{ ok: true }`
- [x] dismiss forwards to `session.dismiss` and answers 200 `{ ok: true }`
- [x] Empty message, whitespace-only message and a 100001-character message answer 400 and the daemon is not called; 100000 characters is accepted
- [x] Missing or non-string `id` answers 400 and the daemon is not called
- [x] Malformed JSON answers 400
- [x] `SESSION_BUSY` → 409, `CAPABILITY_NOT_SUPPORTED` → 409, `SESSION_NOT_FOUND` → 404, any other code → 502, each with `{ error: { code, message } }`
- [x] GET answers 405
- [x] Through a real listener: a POST without the cookie answers 403, and with a foreign Origin answers 403, daemon not called
- [x] Two concurrent sends are both forwarded and each gets its own daemon answer
- [x] Gate check passes: `npx vitest run tests/web-session-actions.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: integration
**Gate**: quick

**Commit**: `feat(web): Send, stop and dismiss sessions from the console`

---

### T10: Add the shell status route

**What**: Create `GET /api/shell` returning the two sidebar counts and the detected harness count, with detection cached for 60 s.
**Where**: `src/web/shell-routes.ts`
**Depends on**: T9
**Reuses**: `loadNowSnapshot`, `DriverRegistry` detection (`src/drivers/registry.ts:46`)
**Requirement**: SHELL-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Answers `{ needsYou, runningRuns, harnesses: { detected, total: 6 } }` from injected snapshot and detection
- [x] `needsYou` counts items plus `more`
- [x] Two requests within 60 s call detection once; a request after 60 s calls it again
- [x] A failing snapshot answers 500 with `{ error }`
- [x] Gate check passes: `npx vitest run tests/web-shell-routes.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Report sidebar counts in /api/shell`

---

### T11: Render the Now page

**What**: Create `renderNowPage()` in the shell with the list groups, the detail pane, the 2 s refresh and the action controls.
**Where**: `src/web/now-page.ts`
**Depends on**: T10
**Reuses**: `renderShell`, `ICON_PATHS`, `node:vm` page-script tests
**Requirement**: NOW-02, ACT-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] First render selects the first `needsYou` item and shows kind, title, branch, role and harness, elapsed time, cost and detail
- [x] Selecting another row renders its detail
- [x] A refresh that still contains the selected id keeps it selected; one that does not selects the first item
- [x] Empty `needsYou` shows `Nothing is waiting on you.` and selects the first running run
- [x] question shows an answer field and Reply; Reply posts the typed text to `/api/sessions/send`
- [x] failed and interrupted show Retry; Retry posts `Continue from where you stopped.`
- [x] Every item shows Dismiss, which posts to `/api/sessions/dismiss`
- [x] `queued: true` shows `Queued. It runs when the current turn ends.`
- [x] A failed action shows the returned message next to the control and the field keeps its text
- [x] While a request is in flight the controls of that session are disabled
- [x] `canAct: false` renders no Reply, Retry or Stop
- [x] Stop run asks `Stop <run> and its <n> active sessions?` and posts nothing when declined
- [x] A failed refresh keeps the list and shows `Could not refresh`
- [x] Session text is inserted with `textContent`, never as HTML
- [x] Gate check passes: `npx vitest run tests/web-now-page.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Add the Now page with actions`

---

### T12: Extend the sessions API for Runs

**What**: Add `?all=1` to `GET /api/sessions`, add `GET /api/sessions/events?id=`, and add `need` to `SessionNode`.
**Where**: `src/web/sessions-routes.ts`
**Depends on**: None (previous phase complete)
**Reuses**: `buildSessionTree`, `toolArgument`, `classifyNeed`
**Requirement**: RUNS-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `?all=1` calls `listSessions` with `all: true`; without it `all: false`
- [x] events answers the last 12 events of the id as `{ time, kind, argument }`
- [x] events without `id` answers 400; an unknown id answers 404
- [x] `need` is `question` for a completed worker whose last assistant message ends in `?`, else the classified kind or null
- [x] The tree and activity cases of `tests/sessions-page.test.ts` move to this file and pass
- [x] Gate check passes: `npx vitest run tests/web-sessions-routes.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Expose older runs and worker events to the console`

---

### T13: Render the Runs page

**What**: Create `renderRunsPage()` in the shell: run list in two groups, worker tree, worker detail with events, selection mirrored in the query string.
**Where**: `src/web/runs-page.ts`
**Depends on**: T12
**Reuses**: `renderShell`, action posting as in the Now page
**Requirement**: RUNS-01, RUNS-02, ACT-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Runs are grouped `Running` then `Finished today`, newest first inside a group
- [x] Selecting a run shows title, branch, worker count, start, elapsed, cost and the worker tree by `parentId`
- [x] Selecting a worker shows role, harness, model, effort, tokens, cost and its events
- [x] A worker with `need: "question"` shows its last message and an answer field above the events
- [x] `?run=A&session=B` selects run A and worker B on load
- [x] Changing the selection calls `history.replaceState` with the new `run` and `session` and does not reload
- [x] A refresh keeps run and worker selected while they exist
- [x] An unknown `run` selects the first run and shows `That run is no longer listed.`
- [x] `Show older` refetches with `?all=1` and adds runs finished before today
- [x] Stop on a worker posts to `/api/sessions/stop`; `origin: "open"` shows no Stop
- [x] Gate check passes: `npx vitest run tests/web-runs-page.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Add the Runs page`

---

### T14: Compose the console routes

**What**: Make `/` render Now and `/runs` render Runs, answer `/sessions` with 303 to `/runs`, add font, shell, now and action routes, and delete `src/web/home-page.ts` and `src/web/sessions-page.ts` with their tests.
**Where**: `src/cli/commands/ui.ts`
**Depends on**: None (previous phase complete)
**Reuses**: `createUiRoutes` (`src/cli/commands/ui.ts:29-57`)
**Requirement**: SHELL-05, SHELL-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `createUiRoutes()` has page routes `/`, `/runs`, `/review`, `/usage`, `/setup`
- [x] `GET /sessions` answers 303 with `Location: /runs`
- [x] The table contains `/api/now`, `/api/shell`, the three action routes, `/api/sessions`, `/api/sessions/events` and the font routes
- [x] `/` and `/runs` responses contain the sidebar with the right `aria-current`
- [ ] No import of `home-page` or `sessions-page` remains (`npx tsc --noEmit` passes). `home-page` is gone. DEVIATION: `src/web/sessions-page.ts` and its tests stay on disk, unreachable from `codedeck ui`, because the file holds uncommitted work of the user; deleting it waits for their answer.
- [x] Gate check passes: `npx vitest run tests/ui-render.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `feat(web): Open the console on Now and route Runs`

---

### T15: Move Review into the shell

**What**: Render the review page body through `renderShell` and replace its color literals with tokens; turn its two Portuguese labels into English.
**Where**: `src/web/review-page.ts`
**Depends on**: T14
**Reuses**: `renderShell`
**Requirement**: SHELL-01, SHELL-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `/review` contains the sidebar with Review marked current
- [x] The page source has no hex color literal
- [x] No `renderTopBar` call remains in the file
- [x] Diff loading, drafts and line comments behave as before (existing review test cases pass with only selector updates)
- [x] Gate check passes: `npx vitest run tests/review.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `refactor(web): Render Review inside the console shell`

---

### T16: Move Setup into the shell

**What**: Render the setup page body through `renderShell` and replace its color literals with tokens.
**Where**: `src/web/setup-page.ts`
**Depends on**: T15
**Reuses**: `renderShell`
**Requirement**: SHELL-01, SHELL-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `/setup` contains the sidebar with Setup marked current
- [x] The page source has no hex color literal
- [x] No `renderTopBar` call remains in the file
- [x] State, dry-run and apply behave as before (existing setup page test cases pass with only selector updates)
- [x] Gate check passes: `npx vitest run tests/setup-page.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `refactor(web): Render Setup inside the console shell`

---

### T17: Move Usage into the shell

**What**: Render the usage page body through `renderShell` and replace its color literals with tokens.
**Where**: `src/web/usage-page.ts`
**Depends on**: T16
**Reuses**: `renderShell`
**Requirement**: SHELL-01, SHELL-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `/usage` contains the sidebar with Usage marked current
- [x] The page source has no hex color literal
- [x] No `renderTopBar` call remains in the file
- [x] Filters, grouping and export behave as before (existing usage page test cases pass with only selector updates)
- [x] Gate check passes: `npx vitest run tests/usage-page.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: quick

**Commit**: `refactor(web): Render Usage inside the console shell`

---

### T18: Guard tokens and origin across the console

**What**: Remove `renderTopBar` and `WebPageLink` from `src/web/brand.ts`, add a test that renders all five pages and fails on a hex literal outside `BRAND_CSS` or on any absolute URL, and update the README section on `codedeck ui`.
**Where**: `tests/web-pages.test.ts`
**Depends on**: T17
**Reuses**: `createUiRoutes` with injected dependencies
**Requirement**: SHELL-02, SHELL-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] For each of `/`, `/runs`, `/review`, `/usage`, `/setup`: the response minus the `BRAND_CSS` block matches no `#[0-9a-fA-F]{3,8}` color and no `https?://`
- [x] Adding a hex literal to any page makes the test fail (checked once by hand, then reverted)
- [ ] `renderTopBar` no longer exists. DEVIATION: no console page calls it any more, but `renderTopBar` and `WebPageLink` stay in `src/web/brand.ts` because the kept `src/web/sessions-page.ts` (see T14) still imports them; they go with that file.
- [x] README describes Now, Runs and the actions
- [x] `npm run build` passes and `scripts/pty-gate.sh` passes
- [x] Smoke: `node dist/cli/index.js ui --no-open` prints a URL; opening it shows the sidebar, Inter loaded from `/assets/fonts/`, and zero requests to another origin
- [x] Gate check passes: `npx vitest run tests/web-pages.test.ts` + `npx tsc --noEmit`
- [x] Test count: the file's count does not drop below its count before the task, except where the task deletes a page

**Tests**: unit
**Gate**: build

**Commit**: `test(web): Guard console tokens and same-origin assets`

---

## Phase Execution Map

```
Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5

Phase 1:  T1 → T2 → T3 → T4 → T5
Phase 2:  T6 → T7
Phase 3:  T8 → T9 → T10 → T11
Phase 4:  T12 → T13
Phase 5:  T14 → T15 → T16 → T17 → T18
```

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| --- | --- | --- | --- |
| T1 | None | first task of its phase | ✅ Match |
| T2 | T1 | T1 | ✅ Match |
| T3 | T2 | T2 | ✅ Match |
| T4 | T3 | T3 | ✅ Match |
| T5 | T4 | T4 | ✅ Match |
| T6 | None (previous phase complete) | first task of its phase | ✅ Match |
| T7 | T6 | T6 | ✅ Match |
| T8 | None (previous phase complete) | first task of its phase | ✅ Match |
| T9 | T8 | T8 | ✅ Match |
| T10 | T9 | T9 | ✅ Match |
| T11 | T10 | T10 | ✅ Match |
| T12 | None (previous phase complete) | first task of its phase | ✅ Match |
| T13 | T12 | T12 | ✅ Match |
| T14 | None (previous phase complete) | first task of its phase | ✅ Match |
| T15 | T14 | T14 | ✅ Match |
| T16 | T15 | T15 | ✅ Match |
| T17 | T16 | T16 | ✅ Match |
| T18 | T17 | T17 | ✅ Match |

Each phase is one chain. The first task of a phase starts when the phase before it is complete.

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| --- | --- | --- | --- | --- |
| T1: Replace the brand tokens | Page renderers (tokens) | unit | unit | ✅ OK |
| T2: Add the icon set | Page renderers (icons) | unit | unit | ✅ OK |
| T3: Add the asset route kind | Web server and request guard | integration | integration | ✅ OK |
| T4: Serve the bundled fonts | Web server (font routes behind a listener) | integration | integration | ✅ OK |
| T5: Render the shell | Page renderers and scripts | unit | unit | ✅ OK |
| T6: Store dismissedAt on the session | Store | unit | unit | ✅ OK |
| T7: Add session.dismiss to the daemon | Daemon IPC handlers | unit | unit | ✅ OK |
| T8: Classify and snapshot what needs the user | Route modules and pure derivation | unit | unit | ✅ OK |
| T9: Add the session action routes | Route modules + request guard (highest: integration) | integration | integration | ✅ OK |
| T10: Add the shell status route | Route modules | unit | unit | ✅ OK |
| T11: Render the Now page | Page renderers and scripts | unit | unit | ✅ OK |
| T12: Extend the sessions API for Runs | Route modules | unit | unit | ✅ OK |
| T13: Render the Runs page | Page renderers and scripts | unit | unit | ✅ OK |
| T14: Compose the console routes | Route composition | unit | unit | ✅ OK |
| T15: Move Review into the shell | Page renderers | unit | unit | ✅ OK |
| T16: Move Setup into the shell | Page renderers | unit | unit | ✅ OK |
| T17: Move Usage into the shell | Page renderers | unit | unit | ✅ OK |
| T18: Guard tokens and origin across the console | Route composition + docs | unit | unit | ✅ OK |

## Requirement coverage

| Requirement | Tasks |
| --- | --- |
| SHELL-01 | T2, T5, T10, T14, T15, T16, T17 |
| SHELL-02 | T1, T15, T16, T17, T18 |
| SHELL-03 | T3, T4, T18 |
| SHELL-04 | T5 |
| SHELL-05 | T14 |
| NOW-01 | T8 |
| NOW-02 | T11 |
| NOW-03 | T8 |
| ACT-01 | T9 |
| ACT-02 | T6, T7 |
| ACT-03 | T11, T13 |
| ACT-04 | T9 |
| RUNS-01 | T12, T13 |
| RUNS-02 | T13 |

**Tools per task:** no MCP or skill is assigned. The work is local TypeScript and vitest; the design canvas is read for path data in T2 only.
