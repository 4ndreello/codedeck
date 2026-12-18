# Sessions page

## Goal

Show, in the local console (`codedeck ui`), which agents are running on which
task, with which harness, model, effort and role, and what each one is doing
right now. The Claude Code desktop app hides this: its background-task panel
shows only `codedeck wait <id>` and the raw JSON once a worker finishes. The
page opens in the desktop's browser pane next to the chat.

## Verified ground

- Session rows already carry `runId`, `parentId`, `origin`, `role`, `name`,
  `agent`, `model`, `effort`, `status`, `branch`, `worktree`, `cwd`, `usage`,
  `failure` and timestamps (`src/core/session.ts`).
- `lastEvent` is written only on send, stop and terminal transitions, never per
  event, so it cannot tell what a worker is doing mid-turn.
- `session.get` returned the first 10 events (ascending), not the latest.

## Acceptance criteria

- AC1: `session.get` SHALL accept `recent: n` and then return the last `n`
  events in sequence order. Without `recent` it SHALL behave as before.
- AC2: `GET /api/sessions` SHALL return the sessions grouped by run, each run a
  tree where a session hangs from its `parentId` when that parent is in the
  list, else from the run root. A session with no `runId`, `parentId` or
  `open` origin (a worker dispatched from the Claude desktop app, which sets
  no `CODEDECK_RUN_ID`) SHALL be grouped with others in the same working
  directory (worktree before cwd), and the group SHALL be labelled by it.
- AC3: Every node SHALL carry harness, model, effort, role, status, name,
  timestamps, usage, directory (worktree before cwd) and an `activity` label.
- AC4: For an active session the activity SHALL come from its latest events
  (tool started with its main argument, file changed, permission requested,
  message); for a terminal one it SHALL be the failure or `lastEvent`.
- AC5: Runs with any active session SHALL sort first; within a level, active
  sessions sort before finished ones, newest first.
- AC6: `GET /sessions` SHALL render a self-contained page that polls
  `/api/sessions` every 2 s, hides finished runs unless asked, and is listed
  in the console navigation as "Sessions".
- AC7: If fetching events for one session fails, that node SHALL still render
  with the fallback activity; if listing fails the API SHALL answer 500.

- AC8: The page SHALL offer three views, remembered across visits: Board
  (default; columns Running, Needs attention for failed or input-waiting
  sessions, and Done grouped by run with more than four rows collapsed), Map
  (each run a cluster of nodes sized by tokens and joined to their dispatcher,
  with a detail panel for the selected node) and Timeline (bars on one clock
  over a 15m, 1h, 6h or 24h window; runs that ended before it collapse into one
  line).
- AC9: A selection, expanded run or window choice SHALL survive the 2 s
  repaint.

## Out of scope

- Actions (stop, send) from the page. Read-only for now.
- Replacing the TUI agents band (`plugin/mods/agents`).
