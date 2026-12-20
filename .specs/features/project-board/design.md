# Project Board Design

**Spec**: `.specs/features/project-board/spec.md`
**Status**: Approved

---

## Architecture Overview

The board is a fourth store in the daemon, next to sessions, events and claims. The CLI resolves the things only the caller knows (its project, from its cwd, and its author, from its environment) and sends them as plain values; the daemon validates, writes inside one transaction and answers. Everything that reads a card's column asks the daemon, because attention depends on live session status, which only the daemon computes. The web child never opens the database: it calls the same protocol methods the CLI uses.

```mermaid
graph TD
    A[codedeck board ...] -->|resolveProject, resolveAuthor| C[IpcClient]
    R[codedeck run --card] --> C
    W[web child: /board, /api/board] --> C
    C -->|NDJSON board.* / session.create| D[Daemon]
    D --> H[board-handlers.ts]
    H --> B[BoardStore]
    H --> S[SessionStore.listByCards]
    H --> K[core/board.ts cardColumn]
    D -->|session.create: validate card, then link| B
    B --> DB[(codedeck.db: cards, card_revisions, card_events, sessions.card_id)]
    S --> DB
```

One write, end to end: `board spec 12 --file s.md` reads the file in the CLI, sends `board.spec { cardId, body, author }`, the store opens `BEGIN IMMEDIATE`, compares the body with the current revision, inserts revision `n+1`, bumps `cards.revision`, appends a `spec_revised` event and commits.

Session linking happens in two places inside `session.create`. The card is validated right after the parent lookup, before `getGitInfo` and `createWorktree`, so a bad `--card` leaves nothing behind (BOARD-27). The link itself (`sessions.card_id`, the `session_linked` event and the `backlog` to `doing` move) is written in one transaction right after `sessions.create` and before the driver starts.

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --------- | -------- | ---------- |
| `ClaimsStore` and its `withOperation` (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`) | `src/store/claims.ts:182` | Same shape for `BoardStore`; every write is one such transaction |
| `CodedeckError` with a `code` | `src/core/errors.ts:1` | One subclass per board error code; the daemon already turns it into `{ error: { code, message } }` |
| `handleClaimRequest` | `src/daemon/daemon.ts:781` | Pattern for catching `CodedeckError` and answering; the board gets its own handler module |
| `addMissingColumns` | `src/store/database.ts:153` | Adds `sessions.card_id` to existing databases |
| `withLiveStatus` | `src/daemon/daemon.ts:65` | Applied to a card's sessions before the column is computed (BOARD-56) |
| Parent lookup in `session.create` | `src/daemon/daemon.ts:834` | `parent.cardId` is the inherited card (BOARD-26) |
| `claims` CLI command | `src/cli/commands/claims.ts` | Structure, `--json` envelope and `ensureDaemonStarted()` call for `board.ts` |
| `createSessionsRoutes` + `renderSessionsPage` | `src/web/sessions-routes.ts:280`, `src/web/sessions-page.ts` | Same split (routes that call `IpcClient`, a self-contained page that polls) for the board page |
| Route registration and nav `pages` | `src/cli/commands/ui.ts:33` | Add the board routes and the "Board" link |
| Shared page chrome | `src/web/brand.ts` | Header, navigation and tokens, so the page matches the console |
| `tests/helpers/daemon-seam.ts`, `tests/claims-*.test.ts` | `tests/` | Drive the handlers without a socket; the claims tests are the template for store, daemon, socket and CLI tests |

### Integration Points

| System | Integration Method |
| ------ | ------------------ |
| SQLite | Three new tables created in `migrate()`, one new column and one index on `sessions` |
| Protocol | Ten `board.*` methods added to `RequestMethod`; `RunOptions` gains `cardId` |
| `session.create` | Validate the card early, link after the row exists |
| `Session` type | New optional `cardId: number`, read and written by `SessionStore` |
| `run` CLI | New `--card <id>` option; its error line prints the daemon's error code |
| Console | Two API routes, one page, one nav entry |
| Skill and role prompts | `skills/use-codedeck/SKILL.md`, `plugin/prompts/roles/*.md`, then `npm run build:plugin` |
| Docs | `docs/protocol.md` gains the `board.*` methods |

---

## Components

### Board rules (pure)

- **Purpose**: The rules that need no database: stage names, the column and attention of a card, input bounds.
- **Location**: `src/core/board.ts`
- **Interfaces**:
  - `CARD_STAGES: readonly ["backlog", "doing", "review", "done"]`
  - `parseStage(value: string): CardStage` - throws `InvalidStageError`
  - `cardColumn(stage: CardStage, liveStatuses: readonly string[]): { column: CardColumn; attention: boolean }` - BOARD-28, BOARD-55, BOARD-56
  - `normalizeTitle(raw: string): string`, `normalizeNote(raw: string): string`, `checkRef(raw: string): string | null`, `checkSpecSize(body: string): void` - trim and bound, in UTF-8 bytes where the spec says bytes
- **Dependencies**: `src/core/errors.ts`
- **Reuses**: `LiveSessionStatus` from `src/core/session.ts:116`

### Project resolver

- **Purpose**: Turn a cwd or a `--project` path into the board's project key.
- **Location**: `src/git/project.ts`
- **Interfaces**:
  - `resolveProject(cwd: string): Promise<string>` - `git rev-parse --git-common-dir`, resolved against `cwd`, then `realpath`; its parent when the last segment is `.git`, itself otherwise; `realpath(cwd)` outside git (BOARD-02)
  - `resolveProjectArg(path: string, mode: "read" | "write"): Promise<string>` - existing path goes through `resolveProject`; a missing path is returned as `path.resolve(path)` for `read` and throws `InvalidProjectError` for `write` (BOARD-07, BOARD-52)
- **Dependencies**: `git`, `node:fs`
- **Reuses**: the `execFileAsync` pattern of `src/git/repository.ts`

### BoardStore

- **Purpose**: Own the three board tables and every write to them; the only place a card changes.
- **Location**: `src/store/board.ts`
- **Interfaces**:
  - `add(input: { project; title; ref?; spec?; author }): Card`
  - `get(cardId: number): Card` - throws `CardNotFoundError`
  - `list(project: string, opts: { archived?: boolean }): Card[]` - ordered by id
  - `projects(): Array<{ project: string; cards: number; updatedAt: string }>`
  - `edit(cardId, patch: { title?; ref? }, author): Card`
  - `move(cardId, stage, author): Card`
  - `writeSpec(cardId, body, author): { card: Card; revision: number; changed: boolean }`
  - `revision(cardId, n?: number): CardRevision | null` - throws `RevisionNotFoundError` for an unknown `n`
  - `revisions(cardId): Array<Omit<CardRevision, "body">>`
  - `note(cardId, text, author): CardEvent`
  - `setArchived(cardId, archived: boolean, author, hasActiveSessions: boolean): Card`
  - `linkSession(cardId, sessionId): Card` - sets `sessions.card_id`, appends `session_linked`, moves `backlog` to `doing`; all authored by `system`
  - `log(cardId): CardEvent[]`
- **Dependencies**: the `DatabaseSync` handle, `src/core/board.ts`
- **Reuses**: `withOperation` shape from `ClaimsStore`

There is no `delete`, no `updateEvent` and no `updateRevision`. Every method that writes also appends its event inside the same transaction, and a write that changes nothing returns before appending (BOARD-09, BOARD-12, BOARD-43, BOARD-54).

### Board handlers

- **Purpose**: Translate `board.*` requests into store calls, add linked sessions and the computed column to each card, and map `CodedeckError` to a protocol error.
- **Location**: `src/daemon/board-handlers.ts`, called from one `default`-adjacent branch in `Daemon.handleRequest` for any method starting with `board.`
- **Interfaces**:
  - `handleBoardRequest(method, params, deps: { board; sessions; liveStatus }, send): void`
  - `decorate(card: Card, sessions: Session[]): CardView` - attaches `sessions`, `column`, `attention`
- **Dependencies**: `BoardStore`, `SessionStore.listByCards`, `withLiveStatus`
- **Reuses**: the error mapping of `handleClaimRequest`

### Session linkage

- **Purpose**: Carry the card on a session and resolve it at creation.
- **Location**: `src/core/session.ts`, `src/store/sessions.ts`, `src/daemon/daemon.ts` (`session.create`), `src/cli/commands/run.ts`
- **Interfaces**:
  - `Session.cardId?: number`
  - `SessionStore.listByCards(cardIds: number[]): Session[]`
  - `RunOptions.cardId?: number`
  - `run --card <id>`
- **Dependencies**: `BoardStore.get`, `BoardStore.linkSession`
- **Reuses**: the existing parent lookup; `send` needs no change, because it never calls `linkSession` (BOARD-50)

### `board` CLI command

- **Purpose**: The agent-facing surface.
- **Location**: `src/cli/commands/board.ts`, registered in `src/cli/index.ts`
- **Interfaces**: `add`, `list`, `show`, `edit`, `move`, `spec`, `note`, `log`, `archive`, each with `--json`; `add` and `list` take `--project`; every write takes `--session`
  - `resolveAuthor(option: string | undefined, env: NodeJS.ProcessEnv): string` - BOARD-16
  - `readSpecInput(opts): string` - `--file` or `-`, never both (BOARD-47, BOARD-20)
- **Dependencies**: `IpcClient`, `resolveProject`
- **Reuses**: the error reporting of `claims.ts`, with `DAEMON_UNAVAILABLE` for a failed `ensureDaemonStarted()`

### Board page

- **Purpose**: The human's read-only view.
- **Location**: `src/web/board-routes.ts`, `src/web/board-page.ts`, registered in `src/cli/commands/ui.ts`
- **Interfaces**:
  - `GET /api/board[?project=]` -> `{ projects, project, cards }`
  - `GET /api/board/card?id=&revision=` -> `{ card, spec, revisions, log }`; 404 for an unknown id or revision
  - `GET /board` -> self-contained page, five columns, project selector, card detail, 2 s poll
- **Dependencies**: `IpcClient` (`board.projects`, `board.list`, `board.get`)
- **Reuses**: the pure-render-plus-`startPage` structure of `sessions-page.ts`, so rendering is unit-tested without a browser; the look follows the console's existing pages

### Skill and role prose

- **Purpose**: Make the board the default path for dispatching agents.
- **Location**: `skills/use-codedeck/SKILL.md`, `plugin/prompts/roles/{orchestrator,orchestrator-edit,orchestrator-read,general,auditor,reviewer}.md`
- **Dependencies**: `npm run build:plugin`; the tests that pin prose (`orchestrator-prose`, `prompt-layers`, `roles`)

---

## Data Models

```sql
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,
  ref TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_project ON cards(project, archived, id);

CREATE TABLE IF NOT EXISTS card_revisions (
  card_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (card_id, revision)
);

CREATE TABLE IF NOT EXISTS card_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_card_events_card ON card_events(card_id, id);

-- sessions.card_id INTEGER, added through addMissingColumns
CREATE INDEX IF NOT EXISTS idx_sessions_card ON sessions(card_id) WHERE card_id IS NOT NULL;
```

```typescript
type CardStage = "backlog" | "doing" | "review" | "done";
type CardColumn = CardStage | "attention";

interface Card {
  id: number;
  project: string;
  title: string;
  stage: CardStage;
  ref: string | null;
  revision: number; // 0 when the card has no spec
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

interface CardView extends Card {
  column: CardColumn;
  attention: boolean;
  sessions: Array<{ id: string; role: string | null; agent: string; status: string; createdAt: string }>;
}

interface CardRevision {
  cardId: number;
  revision: number;
  body: string;
  author: string;
  createdAt: string;
}

type CardEventType =
  | "created" | "title_changed" | "ref_changed" | "stage_changed"
  | "spec_revised" | "note" | "session_linked" | "archived" | "unarchived";

interface CardEvent {
  seq: number; // card_events.id
  cardId: number;
  type: CardEventType;
  author: string; // a session id, "human" or "system"
  createdAt: string;
  data: Record<string, unknown>; // { from, to } | { revision } | { text } | { sessionId }
}
```

**Relationships**: a session points at one card through `sessions.card_id`; a card never points at a session. `card_events.author` and the `sessionId` inside an event are plain text with no foreign key, so removing a session row leaves the log intact (BOARD-30).

Three triggers back BOARD-17 at the database level: `BEFORE UPDATE` and `BEFORE DELETE` on `card_events` and on `card_revisions`, and `BEFORE DELETE` on `cards`, each `RAISE(ABORT, 'board history is append-only')`.

### Protocol methods

| Method | Params | Result |
| ------ | ------ | ------ |
| `board.add` | `{ project, title, ref?, spec?, author }` | `{ card }` |
| `board.list` | `{ project, archived? }` | `{ cards }` |
| `board.projects` | `{}` | `{ projects }` |
| `board.get` | `{ cardId, revision?, revisions?, log? }` | `{ card, spec, revisions?, log? }` |
| `board.edit` | `{ cardId, title?, ref?, author }` | `{ card }` |
| `board.move` | `{ cardId, stage, author }` | `{ card }` |
| `board.spec` | `{ cardId, body, author }` | `{ card, revision, changed }` |
| `board.note` | `{ cardId, text, author }` | `{ event }` |
| `board.archive` | `{ cardId, archived, author }` | `{ card }` |
| `board.log` | `{ cardId }` | `{ log }` |

Every `card` in a result is a `CardView`.

---

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| -------------- | -------- | ----------- |
| Unknown card | `CardNotFoundError` (`CARD_NOT_FOUND`) from the store | CLI exits 1 with the code; `/api/board/card` answers 404 |
| Write on an archived card | `CardArchivedError` (`CARD_ARCHIVED`), checked inside the transaction | Nothing changes |
| Bad input (`INVALID_TITLE`, `INVALID_STAGE`, `INVALID_NOTE`, `INVALID_REF`, `INVALID_EDIT`, `SPEC_TOO_LARGE`, `REVISION_NOT_FOUND`) | Validated in the daemon through `src/core/board.ts`, so the CLI and any other client get the same answer | Exit 1 with the code |
| Bad CLI input that never reaches the daemon (`INVALID_SPEC_INPUT`, `SPEC_UNREADABLE`, `INVALID_PROJECT`) | Raised in `board.ts` before any request | Exit 1 with the code |
| Daemon cannot be started | `ensureDaemonStarted()` failure mapped to `DAEMON_UNAVAILABLE` | Exit 3, nothing written |
| Archive with running work | Handler counts active linked sessions and passes the fact to `setArchived` | `CARD_HAS_ACTIVE_SESSIONS` |
| `run --card` with a bad card | Checked before `getGitInfo`; the session id is released | `run` prints `Failed to create session [CARD_NOT_FOUND]: ...`, exit 3, no worktree, no row |
| Store busy | `busy_timeout = 5000` waits; a timeout rolls the transaction back | The write fails whole; no half-written card |
| Board unreadable from the page | Route catches and answers 500 | Page keeps its last render and shows an error line |

---

## Risks & Concerns

| Concern | Location (file:line) | Impact | Mitigation |
| ------- | -------------------- | ------ | ---------- |
| `handleRequest` is one switch of about 750 lines | `src/daemon/daemon.ts:798` | Ten more cases would make it harder to review and to test | Board cases live in `src/daemon/board-handlers.ts`; the switch gains one branch |
| `session.create` awaits git between the parent lookup and the row insert | `src/daemon/daemon.ts:845`, `:863` | A card can be archived after it was validated and before the link is written | `linkSession` does not re-check `archived`; the link is recorded and logged either way. Archive is already refused while a session is active, so the window only covers a session that does not exist yet |
| `run` prints the daemon error message without its code | `src/cli/commands/run.ts:235` | BOARD-27 needs the code in the output | The catch prints the code when the error carries one; covered by a `run` test |
| `SessionStore.delete` exists | `src/store/sessions.ts:338` | A deleted session could take board history with it if the log referenced it by foreign key | No foreign key from board tables to `sessions`; a test deletes a session and reads the log |
| `session.list` is windowed to 100 rows | `src/daemon/daemon.ts:1129` | A card's older sessions would vanish if the board read through it | The board reads with `listByCards`, indexed on `card_id`, never through `session.list` |
| The page polls every 2 s and each active session costs a liveness check | `src/daemon/daemon.ts:65` | Load grows with active linked sessions per project | Only non-archived cards of one project are decorated per request; the check is a `/proc` read per active session, the same cost the Sessions page already pays |
| Prose-only enforcement outside claude | `skills/use-codedeck/SKILL.md:16` | A worker on codex or opencode can run `board move` despite the role text | Accepted: the log shows who did it. Hard enforcement would need authenticated sessions, which the spec leaves out |
| Triggers block future schema repairs on board history | new, `src/store/database.ts` | A later migration that must rewrite `card_events` has to drop the trigger first | Stated here so that migration is deliberate; the triggers are created with `IF NOT EXISTS` and named |

---

## Tech Decisions

| Decision | Choice | Rationale |
| -------- | ------ | --------- |
| Where the project and the author are resolved | In the CLI, sent as values | Only the caller knows its cwd and environment; the daemon's own cwd is unrelated |
| Where input is validated | In the daemon, through pure functions in `src/core/board.ts` | One set of rules for the CLI, the web child and any future client; pure functions are cheap to test |
| Card link | A `card_id` column on `sessions`, not a join table | The spec allows one card per session and no re-linking; a column gives inheritance and the index for free |
| Audit log | Its own `card_events` table, not the session `events` table | `events` is keyed by session and cascades on session delete; the board log must outlive sessions |
| Log sequence | The global autoincrement `card_events.id` | Strictly increasing per card without a per-card counter to maintain |
| Append-only guarantee | SQLite triggers plus a store with no mutating method | The store API covers the code path; the triggers cover a stray SQL statement and make BOARD-17 testable |
| Current spec lookup | `cards.revision` holds the current number | `show` reads one row by primary key instead of a `MAX()` scan; the gapless rule is one `revision + 1` inside the transaction |
| Attention | Computed on read from live status, never stored | A stored flag would go stale when a process dies without an event |
| Atomicity of create plus link | `sessions.create`, then `linkSession` in its own transaction, before the driver starts | `SessionStore.create` is a single statement today; wrapping both would mean changing its contract for a failure (a crash between two local writes) that leaves a session with no card, which a note can explain |
| Web data path | The web child calls `board.*` over `IpcClient` | Same as the Sessions page; the child never opens the database, and the column needs the daemon's live status |

No decision here binds other features, so nothing is added to `.specs/STATE.md`.

---

## Requirement coverage

| Component | Requirements |
| --------- | ------------ |
| Board rules | BOARD-03, 08, 44, 18, 46, 53, 28, 55, 56 |
| Project resolver | BOARD-02, 07, 52 |
| BoardStore | BOARD-01, 04, 09, 11, 12, 13, 14, 15, 17, 21, 23, 24, 30, 31, 40, 41, 43, 45, 48, 49, 54, 57 |
| Board handlers | BOARD-06, 19, 29, 42 |
| Session linkage | BOARD-22, 25, 26, 27, 50 |
| `board` CLI | BOARD-05, 10, 16, 20, 47 |
| Board page | BOARD-32, 33, 34, 35, 36, 51 |
| Skill and role prose | BOARD-37, 38, 39 |

## Suggested build order

Each step is a vertical slice that can be demonstrated on its own.

1. Rules, tables and `BoardStore` with `add`, `get`, `list`, `move`, `edit` and the log; `board.*` handlers; `board add | list | show | move | edit | log`.
2. Spec revisions: `writeSpec`, `revision`, `board spec`, `show --revision`, `add --spec-file`.
3. Notes, archive, ref.
4. Session linkage: `cardId` on sessions, `run --card`, inheritance, automatic move, attention.
5. Board page and its two API routes.
6. Skill and role prose, `docs/protocol.md`.
