# Event schema v1

Agents that call CodeDeck read its events from `codedeck run --json` (NDJSON on stdout), `codedeck logs <id> --json`, `codedeck show <id> --json` and the daemon socket (`session.subscribe`, `session.logs`; see [protocol.md](protocol.md)). This page is the contract for those events, the failure object they carry and the exit codes of `run` and `wait`. It is version 1, and it is frozen.

`tests/event-contract-v1.test.ts` pins everything here, and `src/core/events.ts` checks at compile time that the lists below match the TypeScript interfaces.

## Version

Every event CodeDeck persists or streams carries `"schemaVersion": 1`. Events stored before the field existed read back with it, so a consumer never has to treat a missing version as anything but 1.

The constant is `EVENT_SCHEMA_VERSION` in `src/core/events.ts`.

### What keeps v1, and what needs v2

These changes stay inside v1, so consumers must ignore event types, failure codes and fields they do not know:

- a new event type
- a new failure `code`
- a new optional field on an event or on the failure object

These are breaking and raise the version to 2:

- removing or renaming an event type, a field, a failure code or a blame
- making an optional field required, or a required field optional
- changing the type or the meaning of a value, including which `blame` a `code` carries
- changing what an exit code means

## Events

Every event has `type`, `sessionId` (CodeDeck's session ID) and `timestamp` (ISO 8601). It may also have `agent` (the harness), `sequence` (position in the session's log, from 1), `raw` (the harness's original payload, kept for debugging), `sourceKey` (used internally to drop duplicates after a daemon restart) and `schemaVersion`.

| `type` | Required fields | Optional fields |
| --- | --- | --- |
| `session.started` | | `nativeSessionId` |
| `turn.started` | | `turnId`, `prompt` |
| `text.delta` | `delta` | `turnId` |
| `message` | `role` (`assistant`, `user`, `system`), `content` | `turnId` |
| `message.queued` | `prompt`, `pendingAt` | |
| `tool.started` | `tool { name, id?, input? }` | |
| `tool.completed` | `tool { name, id?, output?, success?, error? }` | `durationMs` |
| `file.changed` | `path`, `change` (`created`, `modified`, `deleted`, `renamed`) | `from` |
| `permission.requested` | | `tool`, `requestId`, `description` |
| `permission.resolved` | `approved` | `requestId` |
| `usage.updated` | `usage { inputTokens?, outputTokens?, cachedTokens?, cost?, model? }` | `incremental` |
| `turn.completed` | | `turnId`, `reason` |
| `session.completed` | | `reason`, `exitCode` |
| `session.failed` | `error` | `failure`, `exitCode` |
| `session.fallback` | `from { harness, model }`, `to { harness, model }`, `reason` (`USAGE_LIMIT`, `COOLDOWN`), `tier` | |
| `error` | `error` | |

A session ends with exactly one terminal event, `session.completed` or `session.failed`. A harness that dies without one gets a synthesized `session.failed`; it is never reported as `session.completed`.

`usage.updated` with `incremental: true` is a delta for one step; without it, the usage is the session's running total.

## Failure object

`session.failed` carries `failure`, and the same object is on the session as `session.failure` (`codedeck show <id> --json`).

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | string, required | one of the codes below |
| `blame` | `harness`, `task` or `infra`, required | who has to act |
| `retryable` | boolean, required | whether running the same thing again can succeed |
| `reason` | string | e.g. `unhandled_rejection`, `EPIPE`, `segfault` |
| `detail` | string | the first 300 characters of the error text |
| `where` | string | where inside the harness it failed |
| `signal` | string | the fatal signal, e.g. `SIGSEGV` |
| `resetsAt` | ISO 8601 string | when a usage limit resets, if the harness said |

| `code` | `blame` | `retryable` | When |
| --- | --- | --- | --- |
| `HARNESS_CRASH` | `harness` | true | the harness process died: EPIPE, unhandled rejection, fatal signal |
| `TASK_ERROR` | `task` | false | the agent's work failed; running it unchanged won't help |
| `SPAWN_FAILED` | `infra` | false when the binary is missing (`ENOENT`), true otherwise | the harness binary could not start |
| `TIMEOUT` | | | reserved; nothing emits it today |
| `SHUTDOWN` | `infra` | true | the daemon shut down (poweroff, reboot, logout); the session is `interrupted` |
| `STORE_BUSY` | `infra` | true | CodeDeck's SQLite store was locked; the harness may still be running |
| `USAGE_LIMIT` | `infra` | true | the harness account hit its usage limit; may carry `resetsAt` |
| `UNKNOWN` | `harness` | true | the stream ended with no recognizable cause |

`USAGE_LIMIT` is detected for codex, antigravity and opencode, the harnesses with captured samples.

## Exit codes

`codedeck run` (blocking) and `codedeck wait` exit with:

| Code | Meaning |
| --- | --- |
| 0 | completed or stopped, or interrupted without an infra failure |
| 1 | `blame: task`, or a failure with no classification: change the task |
| 2 | `blame: harness`: the harness crashed; resume with `send` or retry |
| 3 | `blame: infra`: no tier left after `USAGE_LIMIT`, daemon, worktree, spawn, or an `interrupted` session after shutdown |
