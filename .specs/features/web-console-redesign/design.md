# Web console redesign design

**Spec**: `.specs/features/web-console-redesign/spec.md`
**Status**: Draft
**Scope of this design**: P1 (SHELL-01..05, NOW-01..03, ACT-01..04, RUNS-01..02). P2 and P3 get their own design pass.

`.specs/STATE.md` does not exist, so no earlier project decision constrains this design.

---

## Architecture Overview

The console stays what it is: HTML strings rendered by the web child process (`src/web/child.ts`), which reaches the daemon over IPC. Nothing in the browser talks to the daemon directly.

Three things are new:

1. A **shell** module renders the sidebar and the three-column frame. Every page calls it instead of `renderTopBar`.
2. A **now** module derives "what needs the user" from sessions, their last assistant message and their diff.
3. An **actions** module exposes three POST routes that forward to daemon methods. One of those methods, `session.dismiss`, is new.

```mermaid
graph TD
    B[Browser page] -->|GET /api/now, /api/sessions, /api/shell| W[Web child routes]
    B -->|POST /api/sessions/send, stop, dismiss| A[session-actions-routes]
    B -->|GET /assets/fonts/*.woff2| F[font-routes]
    W --> N[now-routes: classify + cache]
    W --> S[sessions-routes: run tree]
    N -->|session.list, session.get, session.diff| D[Daemon]
    S -->|session.list, session.get| D
    A -->|session.send, session.stop, session.dismiss| D
    D --> DB[(SQLite: sessions.dismissed_at)]
```

Request guard per route kind after this change:

| Kind | Host check | Token cookie | Origin on POST |
| --- | --- | --- | --- |
| `page` | yes | yes | n/a |
| `api` | yes | yes | yes |
| `asset` (new) | yes | no | n/a (GET only) |

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --- | --- | --- |
| `buildSessionTree`, `describeActivity`, `SessionNode` | `src/web/sessions-routes.ts:12-34, :99, :186` | Runs keeps this tree. Now reuses `describeActivity` for the one-line detail of running workers. |
| `loadSessionsSnapshot` injection pattern (`listSessions`, `recentEvents`, `now`) | `src/web/sessions-routes.ts:51-56, :256` | New route modules take the same injected functions, so tests need no daemon. |
| `checkWebRequest` | `src/web/security.ts:100-133` | POST routes get the cookie and Origin check for free by being `kind: "api"`. |
| Route table and exact-path dispatch | `src/web/server.ts:14-19, :253` | New routes are added to the same table; each font file is its own route because matching is by exact path. |
| Idempotent column migration | `src/store/database.ts:172-177` | `dismissed_at` is added to the same list as `pending_at`. |
| `sendSessionNotFound`, `SESSION_BUSY`, `CAPABILITY_NOT_SUPPORTED` | `src/daemon/daemon.ts:804-805, :1170-1192` | The actions routes map these codes to HTTP statuses; no new error code. |
| `renderLogoSvg`, `LOGO_FAVICON_HREF` | `src/web/brand.ts:40-46` | Sidebar logo and favicon, unchanged. |
| Page script tests in `node:vm` | `tests/sessions-page.test.ts`, `tests/setup-page.test.ts` | Same technique for the Now and Runs page scripts. |
| Daemon seam | `tests/helpers/daemon-seam.ts` | Tests for `session.dismiss` and for clearing on a new turn. |

### Integration Points

| System | Integration Method |
| --- | --- |
| Daemon IPC | Existing `session.list`, `session.get { recent }`, `session.diff`, `session.send`, `session.stop`; new `session.dismiss { id }`. Documented in `docs/protocol.md`. |
| SQLite | One nullable column `sessions.dismissed_at TEXT`, mapped to `Session.dismissedAt`. |
| Build | `scripts/copy-plugin.mjs` gains a step that copies the font files to `dist/web/fonts`. |
| `createUiRoutes` | `src/cli/commands/ui.ts:29-57` composes the new modules; `/` serves Now, `/sessions` redirects. |

---

## Components

### Tokens

- **Purpose**: One set of colors, type sizes, radii and `@font-face` rules for every page.
- **Location**: `src/web/brand.ts` (replaces the values in `BRAND_CSS`)
- **Interfaces**: `BRAND_CSS: string`, unchanged export name so current importers keep working.
- **Values** (from the Design system artboard): `--bg #0a0a0a`, `--surface-hover #111111`, `--surface-selected #161616`, `--hairline #1a1a1a`, `--line #242424`, `--control-line #2e2e2e`, `--text #ededed`, `--text-muted #a1a1a1`, `--text-dim #8f8f8f`, `--blue #0070f3`, `--link #52a8ff`, `--amber #ff990a`, `--red #ff6166`, `--green #62c073`, tile tints `--tint-amber #2b1d05`, `--tint-red #2d1114`, `--tint-green #10251a`, `--tint-blue #0b1e3a`, `--tint-grey #1a1a1a`. Font stacks: `"Inter", system-ui, sans-serif` and `"JetBrains Mono", ui-monospace, monospace`. The chart blues Usage uses today (`--blue-chart`, `--blue-2`..`--blue-6`, `--neutral`, `--neutral-dark`) stay in the set.
- **Reuses**: existing variable names where the meaning is the same, so the three migrated pages change little.

### Icons

- **Purpose**: The stroke icon set as data, so every page draws the same glyphs.
- **Location**: `src/web/icons.ts`
- **Interfaces**: `icon(name: IconName, size?: number): string` returns an inline `<svg>` (24 grid, stroke 1.75, round caps, `currentColor`); `ICON_PATHS` for the page scripts that render rows client-side.
- **Dependencies**: none. `src/web/setup-icons.ts` (harness logos) is a different set and stays.

### Font routes

- **Purpose**: Serve Inter and JetBrains Mono from the console origin.
- **Location**: `src/web/font-routes.ts`
- **Interfaces**: `createFontRoutes(dir?: string): WebRoute[]`, one `kind: "asset"` route per file under `/assets/fonts/`, answering `font/woff2` with `cache-control: public, max-age=31536000, immutable`.
- **Dependencies**: the files in `dist/web/fonts` (see Tech Decisions), and the new `asset` kind in `src/web/server.ts` and `src/web/security.ts`.

### Shell

- **Purpose**: Render the document frame: head, sidebar, list column, detail column.
- **Location**: `src/web/shell.ts`
- **Interfaces**:
  - `renderShell(options: { active: ShellPath; title: string; list?: string; detail: string; css?: string; script?: string }): string`. When `list` is omitted the detail takes both columns; Review, Usage and Setup use that in P1.
  - `SHELL_DESTINATIONS`: Now `/`, Runs `/runs`, Review `/review`, Usage `/usage`, Setup `/setup`.
- **Behavior**: The sidebar marks the active destination with `aria-current="page"`. A small script fetches `/api/shell` on load and every 10 s to fill the two counts and the daemon line; on a failed fetch it shows "Daemon not reachable". Below 768 px the grid collapses to one column.
- **Reuses**: `renderLogoSvg`, `BRAND_CSS`, `icon()`.

### Shell status route

- **Purpose**: The numbers the sidebar shows.
- **Location**: `src/web/shell-routes.ts`
- **Interfaces**: `GET /api/shell` → `{ needsYou: number, runningRuns: number, harnesses: { detected: number, total: 6 } }`.
- **Dependencies**: the Now snapshot (for both counts) and harness detection through `DriverRegistry`, cached for 60 s because `detect()` spawns each harness binary.

### Now routes

- **Purpose**: Decide what needs the user and what is running.
- **Location**: `src/web/now-routes.ts`
- **Interfaces**:
  - `classifyNeed(session, lastAssistantMessage: string | null, hasDiff: boolean): NeedKind | null`, pure.
  - `buildNowSnapshot(sessions, facts, now): NowSnapshot`, pure; orders and caps at 50.
  - `loadNowSnapshot(deps)`, gathers facts through injected `listSessions`, `recentEvents`, `sessionDiff`.
  - `GET /api/now`.
- **Classification**, first match wins, dismissed sessions skipped:
  1. `status === "failed"` → `failed`
  2. `status === "interrupted"` → `interrupted`
  3. `status === "completed"` and the last `message` event with `role: "assistant"` has `content` ending in `?` after trim → `question`
  4. `status === "completed"` and the diff is not empty → `review`
- **Fact cache**: last assistant message and diff emptiness are read only for `completed` sessions and cached in the route closure by `id + updatedAt`. A terminal session's `updatedAt` does not move, so each is read once.
- **Reuses**: `buildSessionTree` for the `running` list, `describeActivity` for worker lines.

### Session actions routes

- **Purpose**: Let the page act on a session.
- **Location**: `src/web/session-actions-routes.ts`
- **Interfaces**: `POST /api/sessions/send { id, message }`, `POST /api/sessions/stop { id }`, `POST /api/sessions/dismiss { id }`. Bodies are JSON, capped at 256 KB.
- **Status mapping**: validation failure 400; `SESSION_NOT_FOUND` 404; `SESSION_BUSY` and `CAPABILITY_NOT_SUPPORTED` 409; any other daemon error 502; non-POST 405. Error bodies are `{ error: { code, message } }`.
- **Dependencies**: injected `request(method, params)` defaulting to `IpcClient`.

### Daemon: dismiss

- **Purpose**: Persist that the user cleared an item.
- **Location**: `src/daemon/daemon.ts`, `src/daemon/protocol.ts`, `src/store/sessions.ts`, `src/store/database.ts`, `src/core/session.ts`
- **Interfaces**: `session.dismiss { id }` → `{ ok: true }`; sets `dismissedAt` to now. `runResumeTurn` (`src/daemon/daemon.ts:1717`) clears it before the turn starts, which covers `session.send` and the queued-message path.

### Now page

- **Purpose**: `/`, the Inbox.
- **Location**: `src/web/now-page.ts`
- **Interfaces**: `renderNowPage(): string`. The page script polls `/api/now` every 2 s, renders the "Needs you" and "Running" groups, keeps the selection by session id, and posts actions.
- **Controls by kind**: question → answer field + Reply, Dismiss; failed and interrupted → Retry, Dismiss; review → Dismiss (the Review button arrives with P2); running run → Stop run with a confirmation that names the run and the active count. Sessions with `origin: "open"` render no Reply, Retry or Stop.

### Runs page

- **Purpose**: `/runs`, a run, its worker tree and one worker's events.
- **Location**: `src/web/runs-page.ts`
- **Interfaces**: `renderRunsPage(): string`. Polls `/api/sessions`; reads `run` and `session` from the query string and writes them back with `history.replaceState`.
- **Dependencies**: two additions to `src/web/sessions-routes.ts`: `GET /api/sessions?all=1` (maps to `session.list { all: true }` for "Show older") and `GET /api/sessions/events?id=` (last 12 events of one worker, shaped as time, kind, argument). `SessionNode` gains `need: NeedKind | null` so a worker that asked a question shows the answer field.

### Composition

- **Purpose**: Wire the console.
- **Location**: `src/cli/commands/ui.ts`
- **Changes**: `/` renders Now; `/runs` renders Runs; `/sessions` answers 303 to `/runs`; font, shell, now and action routes join the table; `src/web/home-page.ts` and `src/web/sessions-page.ts` are deleted; `WebPageLink` plumbing (`pages`) goes away because the shell owns navigation.

### Existing pages in the shell

- **Location**: `src/web/review-page.ts`, `src/web/setup-page.ts`, `src/web/usage-page.ts`
- **Changes**: each drops its own document head and `renderTopBar` call and passes its body to `renderShell` as `detail`. Color literals in their CSS become token variables (32 lines in review, 11 in setup, 9 in usage carry a hex today). Behavior and markup inside the body do not change.

---

## Data Models

```typescript
type NeedKind = "question" | "failed" | "interrupted" | "review";

interface NeedItem {
  kind: NeedKind;
  id: string;
  name: string | null;
  role: string | null;
  agent: string;
  model: string | null;
  runLabel: string;        // run name, or directory for unlinked workers
  branch: string | null;
  since: string;           // ISO time it entered this state
  detail: string;          // question text, failure message, or changed-file count
  cost: number | null;
  canAct: boolean;         // false for origin "open"
}

interface NowSnapshot {
  generatedAt: string;
  needsYou: NeedItem[];    // at most 50
  more: number;            // items beyond the cap
  running: SessionRun[];   // from buildSessionTree, runs with active > 0
}

// src/core/session.ts
interface Session { /* ... */ dismissedAt?: string | null }
```

---

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| --- | --- | --- |
| `session.list` fails | `GET /api/now` answers 500 `{ error }` | List keeps the last good data and shows "Could not refresh". |
| Events of one session unreadable | Item is listed with `lastEvent` as detail, not classified as question | Item still visible. |
| `session.diff` fails for one session | Treated as no diff | Session is not offered for review. |
| Daemon unreachable | `/api/shell` fetch fails | Sidebar shows "Daemon not reachable". |
| Action rejected by the daemon | Mapped status + daemon message | Message next to the control; typed text stays. |
| Action on a session that vanished | 404 | Message shown; item drops on the next refresh. |
| Font file missing in `dist` | Route answers 404 | Text falls back to `system-ui`; nothing else breaks. |

---

## Risks & Concerns

| Concern | Location (file:line) | Impact | Mitigation |
| --- | --- | --- | --- |
| `session.diff` runs git for one session per call | `src/daemon/daemon.ts:1380-1386` | Classifying review items on every 2 s poll would run git dozens of times a second | Fact cache keyed by `id + updatedAt`; only `completed`, non-question, non-dismissed sessions are diffed, once each. |
| `session.list` caps at 100 rows inside a 24 h window | `src/daemon/daemon.ts:1129`, `src/store/sessions.ts:233-239` | A failure older than 24 h never reaches Now | Accepted for P1 and stated in the page footer as "Showing the last 24 hours"; Runs has "Show older". |
| "Ends with `?`" is a heuristic | spec assumption | A rhetorical question lists a finished worker as Question | Dismiss clears it; the kind is derived on read, so a better rule later needs no migration. |
| The `open` orchestrator is terminal the same way as a worker | `src/core/session.ts:46` | Reply or Stop on it answers `CAPABILITY_NOT_SUPPORTED` | `canAct: false` hides the controls; the route still maps the error to 409. |
| Three pages keep large inline CSS with hex literals | `src/web/review-page.ts`, `src/web/setup-page.ts`, `src/web/usage-page.ts` | Token migration can shift a color no test pins | One task per page, plus a guard test that fails on any hex literal outside `BRAND_CSS`. |
| Existing tests pin the top bar and the Sessions page | `tests/sessions-page.test.ts`, `tests/web-brand.test.ts`, `tests/ui-render.test.ts`, `tests/web-pages.test.ts` | They fail once the shell lands | Each task rewrites the tests of the file it changes against the spec ACs; `sessions-page.test.ts` is replaced by Runs tests. |
| `detect()` spawns six binaries | `src/drivers/registry.ts:46` | Sidebar status could add seconds to a page load | Not on the page render path; `/api/shell` caches detection for 60 s. |
| Fonts add an unauthenticated route | new `asset` kind | A wider guard hole if reused carelessly | `asset` still checks Host, is GET only, and serves a fixed list of files, never a path from the request. |

---

## Tech Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Where the font files come from | `@fontsource-variable/inter` and `@fontsource/jetbrains-mono` as devDependencies; the build copies the latin woff2 files to `dist/web/fonts` | Both are OFL. No binary files in git, licenses ship with the packages. The exact file names inside those packages are read from `node_modules` when the task runs, not assumed here. |
| Fonts as routes, not base64 in the page | `kind: "asset"` routes | Embedding would add the fonts to every HTML response on a 2 s-polling console. |
| Sidebar counts | Fetched from `/api/shell` by the shell script | Keeps `renderShell` synchronous and identical for every page. |
| "New run" in P1 | Rendered in the sidebar with `aria-disabled="true"` and the hint "Use codedeck run for now" | SHELL-01 requires the control; the dispatch behind it is P2. This is the one place P1 shows a control that does nothing. |
| Last message source | Last `message` event with `role: "assistant"`, field `content` | The spec says "last message"; a queued user message must not count. |
| Retry | `session.send` with `Continue from where you stopped.` | Per spec assumption; no new daemon method. |
| Old Sessions page | Deleted, not kept behind a flag | The spec redirects `/sessions`; two pages for one job is the problem being fixed. |

No decision here binds features outside the web console, so none is recorded as a project-level `AD`.
