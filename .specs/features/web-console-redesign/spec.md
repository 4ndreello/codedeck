# Web console redesign specification

## Problem Statement

`codedeck ui` opens a home page that is a list of four links. Sessions, Review, Setup and Usage are separate pages, each with its own CSS and layout, and Sessions is read-only: to answer a worker, retry a crash or stop a run the user goes back to the terminal. The console shows what is happening but offers no way to resolve it.

The redesign makes every page the same three columns (sidebar, list, detail), opens on what waits for the user, and puts the actions the daemon already supports next to the thing they change.

Design reference: https://claude.ai/artifact/LNfWBtvv7AZF8sLbkh7tZD (artboards Now, Runs, Review, Usage, Setup, Design system). The Design system artboard is the source for tokens, type, icons and the status vocabulary.

## Goals

- [ ] One shell (sidebar, tokens, fonts, icon set) is shared by every console page; no page defines its own palette or navigation.
- [ ] `/` answers "what needs me" with the action on the item: reply, retry, review, dismiss.
- [ ] A worker can be answered, retried and stopped from the browser without touching the terminal.
- [ ] Pages stay self-contained HTML served by the local web server, with no network request to another origin.

## Current state (verified)

- `createUiRoutes` composes home, sessions, review, setup and usage into one route table and builds the nav from each page route's `label` (src/cli/commands/ui.ts:29-57). Home is `renderHomePage`, a link list with its own inline palette (src/web/home-page.ts:6-41).
- `BRAND_CSS` defines the shared tokens, with a font stack of `"Geist", "Inter", system-ui` and no font file served (src/web/brand.ts:4-38). `renderTopBar` renders a top bar with the logo and nav links (src/web/brand.ts:58-64).
- The sessions page serves `GET /sessions` and `GET /api/sessions`, builds a run tree and an `activity` label per node from the last 12 events, and polls every 2 s (src/web/sessions-routes.ts:10, :99, :186, :279-295). It calls only `session.list` and `session.get` (src/web/sessions-routes.ts:270, :275). Actions are out of scope in its spec (.specs/features/sessions-page/spec.md, "Out of scope").
- The daemon already exposes `session.create`, `session.send`, `session.stop` and `session.diff` (src/daemon/protocol.ts:50-53, :116-134).
- `session.send` on a busy headless session stores the message in a one-slot queue and answers `{ ok: true, queued: true }`; on a resumable terminal session it starts a new turn (src/daemon/daemon.ts:1159-1238). It answers `CAPABILITY_NOT_SUPPORTED` for an interactive `open` session and for an agent that cannot resume (src/daemon/daemon.ts:1170-1179), and `SESSION_BUSY` when another lifecycle operation holds the session (src/daemon/daemon.ts:1185-1192).
- `checkWebRequest` requires the token cookie and a matching Origin on every POST (src/web/security.ts:110, :141). Setup already mutates state through POST routes (src/web/setup-routes.ts:572-575).
- `permission.requested` and `permission.resolved` exist as event types (src/core/events.ts:13-14), but no driver emits them: the only references outside the type file are renderers (src/cli/commands/logs.ts:35, src/web/sessions-routes.ts:109). The claude driver passes `--dangerously-skip-permissions` (src/drivers/claude/driver.ts:21-22). Harnesses run detached with output to log files and no input channel; `send` spawns a new process (.specs/features/send-queue/spec.md, "Current behavior").
- Terminal statuses are `completed`, `failed`, `stopped`, `orphaned`, `interrupted`; active ones are `starting`, `working`, `needs_input`, `idle` (src/core/session.ts:104-110).
- `run --role` resolves harness and model from the role binding and composes the role prompt before `session.create` (src/cli/commands/run.ts:65, :98, :214).

## Out of Scope

| Feature | Reason |
| --- | --- |
| Allow / Deny of a permission request from the web | No driver emits `permission.requested`, harnesses skip permissions, and a detached harness has no input channel. It needs a live channel to the harness and is its own feature. |
| Redesigning the inside of Setup and Usage in P1 | Both keep their current content and behavior inside the new shell. Their three-column layout is P3. |
| Changing `run`, `send`, `stop`, `wait`, `ps` or any CLI contract | The console calls existing daemon methods. CLI output and exit codes stay as they are. |
| Actions on interactive `open` sessions | The daemon has no wire to their pty; `session.send` answers `CAPABILITY_NOT_SUPPORTED` for them. |
| A frontend framework, bundler or build step for pages | Pages remain HTML strings with inline CSS and JavaScript, as the web-console spec set. |
| Light theme | The console is dark only today and the design reference has no light variant. |
| Replacing the TUI agents band (`plugin/mods/agents`) | Unrelated surface. |
| Line comments in Review sent to a worker | Depends on the Review redesign (P3); listed there, not in P1 or P2. |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| First delivery | P1 is the shell, Now and Runs with Reply, Retry, Stop and Dismiss. Review, Usage and Setup only move into the shell. | User choice on 2026-12-19. | y |
| How a session counts as a question | A session whose status is `completed`, whose last `message` event text ends with `?` after trimming whitespace, and that is not dismissed. | User choice on 2026-12-19. Simple and needs no prompt change; an occasional false positive costs one Dismiss. | y |
| Where Dismiss and Mark reviewed are stored | A nullable `dismissedAt` timestamp on the session row in SQLite, written through a new daemon method. | User choice on 2026-12-19. Survives a browser change. | y |
| Fonts | Inter (400, 500, 600) and JetBrains Mono (400, 500) woff2 files ship in the package and are served by the local web server. | User choice on 2026-12-19. Same look on every machine, no outside request. | y |
| Old Sessions views | Board, Map and Timeline are removed. `/sessions` answers 303 to `/runs`. | The three-column Runs page replaces them; keeping both doubles the surface. Not asked: it follows from choosing the Inbox direction. | n |
| UI language | English, as in the design reference and every current page but Review's two Portuguese labels, which become English. | Consistency with the CLI. | n |
| What "ready to review" means | A `completed`, not dismissed session whose `session.diff` is not empty and whose last message does not end with `?`. | Matches the design; a session with no diff has nothing to review. | n |
| What Retry does | It calls `session.send` on the failed session with the fixed message `Continue from where you stopped.` | The daemon resumes a terminal session through `send`; there is no separate retry method. | n |
| Refresh | Now and Runs poll their API every 2 s, as Sessions does today. | No reason to change a working cadence. | n |
| New run from the browser | P2. It reuses the role resolution `run --role` performs today, moved to a function both callers share. | Dispatch needs prompt composition that lives in the CLI command; P1 stays inside existing daemon methods. | n |

**Open questions:** none - all resolved or logged above.

---

## User Stories

### P1: One shell for every page ⭐ MVP

**User Story**: As a CodeDeck user, I want every console page to share one sidebar and one look so that I always know where I am and the console reads as one product.

**Why P1**: Every other story renders inside this shell.

**Acceptance Criteria**:

1. The system SHALL render every console page (`/`, `/runs`, `/review`, `/usage`, `/setup`) with one sidebar containing the logo, a "New run" control and the destinations Now, Runs, Review, Usage and Setup in that order.
2. The system SHALL mark the destination of the current page with `aria-current="page"` in the sidebar.
3. The system SHALL show next to Now the count of items that need the user and next to Runs the count of runs with an active session.
4. The system SHALL show the daemon state in the sidebar as "Daemon running" with the count of detected harnesses out of the six supported.
5. The system SHALL take the colors of every console page from one exported token set, and no page SHALL declare a color literal outside it, except the CodeDeck logo and the harness logos, which keep their own artwork colors. (Narrowed to colors for P1 by the user on 2026-12-19; type sizes and radii of Review, Usage and Setup stay as literals until a later story.)
6. The system SHALL serve Inter and JetBrains Mono as woff2 files from the console's own origin.
7. The system SHALL NOT reference any URL of another origin from a console page.
8. WHEN the viewport is narrower than 768 px THEN the system SHALL stack sidebar, list and detail vertically in that order.
9. WHEN a request arrives for `/sessions` THEN the system SHALL answer 303 with `Location: /runs`.

**Independent Test**: Open each of the five paths and see the same sidebar with the right destination marked; the browser network log shows requests to the console origin only.

---

### P1: Now shows what needs me ⭐ MVP

**User Story**: As a CodeDeck user, I want the home page to list what waits for me, with the reason and the context, so that I act on it without hunting through sessions.

**Why P1**: It is the answer to the stated problem: today nothing tells the user what is pending.

**Acceptance Criteria**:

1. WHEN a request arrives for `GET /api/now` THEN the system SHALL answer a JSON body with two lists, `needsYou` and `running`.
2. The system SHALL include in `needsYou` every session that is not dismissed and is one of: failed (`status` is `failed`), interrupted (`status` is `interrupted`), question (`status` is `completed` and the text of its last `message` event ends with `?` after trimming), or review (`status` is `completed`, its diff is not empty and it is not a question).
3. The system SHALL give every `needsYou` item a `kind` of `question`, `failed`, `interrupted` or `review`, the session id, name, role, harness, model, run label, the time since it entered that state, and a one-line detail.
4. The system SHALL order `needsYou` by kind in the order question, failed, interrupted, review, and newest first within a kind.
5. The system SHALL include in `running` one entry per run that has an active session, with its workers and each worker's activity label.
6. WHEN the page at `/` loads THEN the system SHALL render the list column with the groups "Needs you" and "Running", and the detail column with the first `needsYou` item selected.
7. WHEN the user selects an item in the list THEN the system SHALL render its detail: kind, title, branch, role and harness, elapsed time, cost, the plain-words explanation, and the last events of that session.
8. WHILE the page at `/` is open the system SHALL refresh from `/api/now` every 2 s and SHALL keep the selected item selected when it is still present.
9. WHEN `needsYou` is empty THEN the system SHALL show "Nothing is waiting on you." in the list column and select the first running run.
10. IF reading the events of one session fails THEN the system SHALL still list that session with its `lastEvent` as detail.
11. IF listing sessions fails THEN the system SHALL answer `GET /api/now` with status 500 and a JSON body carrying `error`.

**Independent Test**: With one failed session, one completed session whose last message ends in `?` and one working session in the store, `GET /api/now` returns two `needsYou` items in the order question, failed and one `running` run.

---

### P1: Reply, retry, stop and dismiss from the browser ⭐ MVP

**User Story**: As a CodeDeck user, I want to answer a worker, retry a failure, stop a session and clear an item from the page so that I never need the terminal to resolve what the console shows me.

**Why P1**: Without actions the redesign is the same read-only page with a new look.

**Acceptance Criteria**:

1. WHEN a `POST /api/sessions/send` arrives with a session `id` and a non-empty `message` THEN the system SHALL call `session.send` with them and answer 200 with `{ "ok": true, "queued": <boolean> }` as the daemon returned it.
2. WHEN a `POST /api/sessions/stop` arrives with a session `id` THEN the system SHALL call `session.stop` with it and answer 200 with `{ "ok": true }`.
3. WHEN a `POST /api/sessions/dismiss` arrives with a session `id` THEN the system SHALL set that session's `dismissedAt` to the current time and answer 200 with `{ "ok": true }`.
4. WHEN a turn starts on a session through `session.send` THEN the system SHALL clear that session's `dismissedAt`.
5. WHEN the user presses Reply on a question item with text in the answer field THEN the system SHALL send that text through `POST /api/sessions/send`.
6. WHEN the user presses Retry on a failed or interrupted item THEN the system SHALL send the message `Continue from where you stopped.` through `POST /api/sessions/send`.
7. WHEN a send answers with `queued: true` THEN the system SHALL show "Queued. It runs when the current turn ends." next to the control.
8. IF `message` is empty or longer than 100000 characters THEN the system SHALL answer `POST /api/sessions/send` with 400 and SHALL NOT call the daemon.
9. IF `id` is missing or is not a string THEN the system SHALL answer 400 and SHALL NOT call the daemon.
10. IF the daemon answers with an error THEN the system SHALL answer 409 for `SESSION_BUSY`, `CAPABILITY_NOT_SUPPORTED` and `SESSION_NOT_RUNNING`, 404 for an unknown session, 400 for `INVALID` and 502 otherwise, with the daemon's `code` and `message` in the JSON body.
11. IF an action request fails THEN the system SHALL show the returned `message` next to the control that sent it and SHALL keep the typed text in the field.
12. IF a POST arrives without the valid token cookie or with a foreign Origin THEN the system SHALL answer 403 and SHALL NOT call the daemon.
13. WHILE an action request for a session is in flight the system SHALL disable the action controls of that session.
14. WHERE a session's origin is `open` the system SHALL NOT render Reply, Retry or Stop for it.
15. WHEN the user presses Stop run THEN the system SHALL ask for confirmation naming the run and the number of active sessions before it sends any request.

**Independent Test**: With a completed resumable session in the store, POST a message to `/api/sessions/send` with the token cookie and see the session leave `needsYou` and appear under `running` on the next `GET /api/now`.

---

### P1: Runs shows a run, its workers and their activity ⭐ MVP

**User Story**: As a CodeDeck user, I want to open a run and see each worker, what it did and what it is doing so that I follow the work without reading raw logs.

**Why P1**: It replaces the Sessions page, which the shell removes.

**Acceptance Criteria**:

1. WHEN the page at `/runs` loads THEN the system SHALL list runs in the groups "Running" and "Finished today", running first, newest first within a group.
2. WHEN the user selects a run THEN the system SHALL render its title, branch, worker count, start time, elapsed time and cost, and its workers as a tree by `parentId`.
3. WHEN the user selects a worker THEN the system SHALL render that worker's role, harness, model, effort, tokens and cost, and its last 12 events with time, event kind and main argument.
4. WHERE the selected worker is a question the system SHALL render its last message and an answer field above the events.
5. WHEN the page is opened with `?run=<id>` THEN the system SHALL select that run, and with `&session=<id>` that worker.
6. WHEN the user changes the selected run or worker THEN the system SHALL update the query string without reloading the page.
7. WHILE the page at `/runs` is open the system SHALL refresh every 2 s and SHALL keep the selected run and worker selected when they are still present.
8. IF the `run` in the query string matches no run THEN the system SHALL select the first run in the list and show "That run is no longer listed."
9. WHEN "Show older" is pressed THEN the system SHALL add to the list the runs that finished before today.
10. WHEN the user types in "Search runs" THEN the system SHALL list only the loaded runs whose title, folder or workers' name, role, harness, branch or id hold every typed word (case ignored), keep the query in `?q=` across refreshes, show a run that finished before today under "Older" when it matches, select by the first-visit rule when the selected run stops matching (on typing or on a refresh), say when nothing matches, and say that only the last 24 hours are searched until "Show older" is pressed and only the loaded runs while "Show more" can load more. Escape SHALL clear it and "/" SHALL focus it.

**Independent Test**: Open `/runs?run=<id>&session=<id>` for a stored run and see that worker selected with its events; pick another worker and see the URL change.

---

### P2: Start a run from the browser

**User Story**: As a CodeDeck user, I want to describe a task and dispatch it from the console so that starting work does not require a terminal either.

**Why P2**: The pending-work loop closes without it; it needs role resolution moved out of the CLI command first.

**Acceptance Criteria**:

1. WHEN the user presses "New run" THEN the system SHALL show a form with a task field, a role choice of general, orchestrator, reviewer and auditor, and the harness and model that role is bound to.
2. WHEN a `POST /api/runs` arrives with a `prompt` and a `role` THEN the system SHALL resolve harness, model and effort from that role's binding, start the session through `session.create` with the same parameters `codedeck run --role <role>` produces for that prompt, and answer 200 with the new session id.
3. WHEN a run is created THEN the system SHALL navigate to `/runs?run=<id>`.
4. IF `prompt` is empty or `role` is not one of the four roles THEN the system SHALL answer 400 and SHALL NOT call the daemon.
5. IF the harness bound to the role is not detected THEN the system SHALL answer 409 with the harness name in the message.
6. The system SHALL start a browser-dispatched run in the directory the console was opened for.

**Independent Test**: Submit the form with role `general` and a prompt; a session with that role and the binding's harness appears in `codedeck ps` and under Running.

---

### P2: Review inside the shell, reached from the run

**User Story**: As a CodeDeck user, I want to open the changes of a finished run from the item that told me it is ready so that review is one click from the notice.

**Why P2**: Review already works standalone; this links it to the flow.

**Acceptance Criteria**:

1. WHEN the user presses Review on a review item or "Review changes" on a run THEN the system SHALL open `/review?session=<id>`.
2. WHEN `/review` is opened with `session=<id>` THEN the system SHALL show the diff the daemon returns from `session.diff` for that session.
3. WHEN `/review` is opened without `session` THEN the system SHALL show the changes of the working directory, as it does today.
4. WHEN the user presses "Mark reviewed" THEN the system SHALL dismiss that session through `POST /api/sessions/dismiss` and return to `/`.
5. IF `session.diff` answers with an error THEN the system SHALL show the daemon's message in the detail column and SHALL keep the sidebar usable.

**Independent Test**: From a review item press Review, see that session's diff, press "Mark reviewed" and see the item gone from Now.

---

### P3: Usage, Setup and Review in three columns

**User Story**: As a CodeDeck user, I want Usage, Setup and Review laid out as list and detail like the rest of the console so that every page reads the same way.

**Why P3**: P1 already puts them in the shell with their current content; this is layout only.

**Acceptance Criteria**:

1. WHEN `/usage` loads THEN the system SHALL render period and grouping controls with the breakdown rows in the list column, and totals, spend over time and sessions by outcome in the detail column.
2. WHEN `/setup` loads THEN the system SHALL render worker roles and runtime settings in the list column and the selected role's harness, model and effort in the detail column.
3. WHEN `/review` loads THEN the system SHALL render changed files in the list column and the selected file's diff in the detail column.
4. The system SHALL keep every filter, export, dry-run and apply behavior of Usage and Setup that exists before this story.

**Independent Test**: Each of the three pages shows a list column and a detail column, and the existing setup-page and usage tests pass unchanged in behavior.

---

## Edge Cases

- IF a session is both a question and has a non-empty diff THEN the system SHALL list it once, as a question.
- IF the last `message` event of a completed session has empty text THEN the system SHALL NOT classify it as a question.
- IF a session named in an action no longer exists THEN the system SHALL answer 404 and the page SHALL drop the item on its next refresh.
- IF two send requests for the same session arrive while the first is in flight THEN the system SHALL forward both and SHALL return each daemon answer unchanged.
- WHEN a dismissed session fails or completes again after a new turn THEN the system SHALL list it in `needsYou` again.
- IF computing the diff of one session fails THEN the system SHALL treat that session as having no diff and SHALL still answer `GET /api/now`.
- WHEN more than 50 sessions qualify for `needsYou` THEN the system SHALL return the first 50 and a `more` count.
- IF the daemon cannot be reached THEN the system SHALL show "Daemon not reachable" in the sidebar in place of "Daemon running".

---

## Implicit-requirement dimensions

| Dimension | Resolution |
| --- | --- |
| Input validation & bounds | Actions AC 8, 9; New run AC 4; edge case on 50 items. |
| Failure / partial-failure states | Now AC 10, 11; Actions AC 10, 11; edge case on diff failure. |
| Idempotency / retry / duplicate handling | Dismiss is idempotent by construction (sets a timestamp). Duplicate sends are forwarded as the daemon defines them (edge case). |
| Auth boundaries & rate limits | Actions AC 12 reuses the token cookie and Origin check. Rate limits N/A because the server binds to loopback for one local user. |
| Concurrency / ordering | Actions AC 13 and the edge case on two sends; the daemon's `SESSION_BUSY` maps to 409 (AC 10). |
| Data lifecycle / expiry | `dismissedAt` is cleared when a new turn starts (Actions AC 4). No expiry beyond that; it is deleted with the session row. |
| Observability | N/A because actions go through daemon methods that already append events (`message.queued`, turn events) to the session log. |
| External-dependency failure | Daemon unreachable: edge case. No other external dependency: fonts are local (Shell AC 6, 7). |
| State-transition integrity | Kinds are derived from status on every read (Now AC 2); a new turn clears dismissal (Actions AC 4, edge case on re-listing). |

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| --- | --- | --- | --- |
| SHELL-01 | P1: One shell (AC 1-4, sidebar) | Execute | Verified |
| SHELL-02 | P1: One shell (AC 5, tokens) | Execute | Verified |
| SHELL-03 | P1: One shell (AC 6-7, fonts, no outside origin) | Execute | Verified |
| SHELL-04 | P1: One shell (AC 8, narrow layout) | Execute | Verified |
| SHELL-05 | P1: One shell (AC 9, `/sessions` redirect) | Execute | Verified |
| NOW-01 | P1: Now (AC 1-5, `/api/now`) | Execute | Verified |
| NOW-02 | P1: Now (AC 6-9, page) | Execute | Verified |
| NOW-03 | P1: Now (AC 10-11, failures) | Execute | Verified |
| ACT-01 | P1: Actions (AC 1-2, send and stop routes) | Execute | Verified |
| ACT-02 | P1: Actions (AC 3-4, dismiss) | Execute | Verified |
| ACT-03 | P1: Actions (AC 5-7, 11, 13-15, page controls) | Execute | Verified |
| ACT-04 | P1: Actions (AC 8-10, 12, validation and errors) | Execute | Verified |
| RUNS-01 | P1: Runs (AC 1-4, 9, page) | Execute | Verified |
| RUNS-02 | P1: Runs (AC 5-8, selection in the URL) | Execute | Verified |
| NEW-01 | P2: Start a run (AC 1, 3) | - | Pending |
| NEW-02 | P2: Start a run (AC 2, 4-6) | - | Pending |
| REV-01 | P2: Review in the flow (AC 1-5) | - | Pending |
| LAY-01 | P3: Three columns (AC 1-4) | - | Pending |

**Coverage:** 18 total, 14 mapped to tasks (P1), 4 unmapped (P2 and P3).

---

## Success Criteria

- [ ] A failed worker, a worker that ended on a question and an interrupted session can each be resolved from the browser with no terminal command.
- [ ] Every console page renders the same sidebar, and no page file declares a color outside the shared tokens.
- [ ] Loading any console page produces zero requests to another origin.
- [ ] `/` shows the pending items of a store with 200 sessions within one 2 s refresh.
