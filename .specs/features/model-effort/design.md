# Model and effort: design

Spec: `.specs/features/model-effort/spec.md`

## Architecture Overview

The effort a user picks moves through three layers. Each layer gets one job:

```
agy models / catalog ──► ModelInfo { id: base, reasoningEfforts, aliases }      (driver parser: EFF-01, EFF-02)
                               │
setup page meter ◄─────────────┤  levels per model, [] = takes none               (EFF-15, EFF-16)
                               │
run / open CLI ── resolveModelEffort(catalog entry, model, effort) ──► { model, effort?, warning? }
                               │   alias → base + level, clamp, drop             (EFF-06..10)
                               ▼
driver buildArgs ── harness spelling only: agy --model base --effort e,           (EFF-03..05, EFF-11..14)
                    opencode model#e; splits a stray suffix as a fallback
```

The resolver is pure and runs in the CLI before the IPC request, so the session
row stores the level that is actually applied. Drivers stay pure functions of
`StartOptions`. They never read the catalog.

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --- | --- | --- |
| `ModelInfo.aliases`, `ModelInfo.reasoningEfforts` | `src/core/models.ts:13` | Carry suffixed ids and levels; no new fields |
| `loadDiskModelsCache`, `flattenModels` | `src/core/models.ts:48`, `:428` | `run` already reads the cache at `src/cli/commands/run.ts:167` for its typo warning; the resolver reads the same entry |
| `REASONING_EFFORTS` order | `src/core/driver.ts:21` | Sort and clamp order |
| `catalogModel` alias matching | `src/web/setup-page.ts:490` | Already matches aliases; old suffixed bindings resolve to the base row |
| `[effort: …]` printing | `src/cli/commands/models.ts:124` | O3 needs no new code |
| Opencode `type: "error"` mapping | `src/drivers/opencode/parser.ts:21` | Unknown variant already becomes `session.failed` |

### Integration Points

| System | Integration Method |
| --- | --- |
| `run` | Replace the opencode special case at `src/cli/commands/run.ts:106-128` with a resolver call; the effort requirement applies only when the resolved model is not known to take none and the harness is not opencode |
| `open` | `resolveOpenEffort` stops skipping opencode; the launcher appends `#effort` |
| Setup page | `noEffort` becomes "model lists `[]`" instead of "harness is opencode" |
| Daemon / store | Unchanged: they receive the resolved `model` and `effort` |

## Components

### `resolveModelEffort` (src/core/models.ts)

```ts
export interface ModelEffortResolution {
  model: string;               // base id when the input was a known alias
  effort?: ReasoningEffort;    // undefined: pass no effort
  warning?: string;            // one line for stderr, already worded
}

export function resolveModelEffort(
  entry: ModelInfo | undefined, // catalog entry matched by id or alias; undefined = unknown
  model: string,
  effort: ReasoningEffort | undefined,
): ModelEffortResolution;
```

Rules, in order:

1. `entry` undefined: return `{ model, effort }` (EFF-10).
2. `model` is in `entry.aliases`: the model becomes `entry.id`, and the alias's
   level (its suffix) fills `effort` when `effort` is undefined (EFF-08).
3. `entry.reasoningEfforts` is `[]`: return no effort, plus a warning if one was
   given (EFF-06, EFF-07).
4. `entry.reasoningEfforts` is absent: return the effort unchanged.
5. The effort is not listed: clamp to the highest listed level at or below the
   request, or to the lowest listed level when none is lower, and warn (EFF-09).

The catalog lookup (`findCatalogModel(harness, model)`, matching id or alias)
lives beside it, so `run` and `open` share it.

### `groupAntigravityModels` (inside `parseAntigravityModelsList`)

Suffix regex `EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/`, exported from
`src/core/models.ts` (core, so no driver import goes upward). Rows are grouped by base and
levels are sorted by `REASONING_EFFORTS` index. The display name drops a
trailing ` (Low|Medium|High|XHigh|Max)`. A row with no suffix gets
`reasoningEfforts: []`. `supportsThinking` becomes
`reasoningEfforts.length > 0`.

### `buildAntigravityArgs`

Splits a suffixed `options.model` with `EFFORT_SUFFIX` from `src/core/models.ts`
(the same regex the parser and the resolver use), so they cannot disagree. It sends
`--effort` only when an effort is given or a suffix supplies one. The clamp
goes.

### Opencode `#effort`

There is one helper, `withOpencodeVariant(model, effort): { model, dropped }`,
in `src/drivers/opencode/driver.ts`. The driver's `buildArgs` and the `open`
launcher's `buildArgs` (`src/open/launchers/opencode.ts:123`) both use it.

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| --- | --- | --- |
| Effort above the model's levels | Clamp before spawn (EFF-09) | One stderr warning; run proceeds |
| Effort for a model that takes none | Drop before spawn (EFF-07) | One stderr warning; run proceeds |
| Catalog missing or stale | Pass through; driver splits suffix | Harness's own error if the pair is still wrong |
| Opencode unknown variant | Existing parser mapping | Session fails with "Variant unavailable for …" |

## Risks & Concerns

| Concern | Location (file:line) | Impact | Mitigation |
| --- | --- | --- | --- |
| Tests pin the clamp and a suffixed `--model` | `tests/antigravity-driver.test.ts:59-66` | They fail by design | T4 rewrites them to the spec outcomes |
| `run` effort guard names opencode explicitly | `src/cli/commands/run.ts:121-128` | Opencode would start requiring effort | EFF-14: the guard keeps opencode optional |
| `open` warnings promise "no mapped reader" | `src/cli/commands/open.ts:690-705` | Wrong after O2 | T7 removes them |
| Grok/omp catalogs list no levels for some models | `src/drivers/grok/driver.ts:64` | Must not be read as "takes none" | Absent field ≠ `[]` (rule 4) |

## Tech Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Where effort is fitted to the model | CLI, before IPC | The session row stores the applied level; drivers stay catalog-free |
| "Takes no effort" encoding | `reasoningEfforts: []` | No new field; absent keeps today's meaning |
| One suffix regex | `EFFORT_SUFFIX` exported from `src/core/models.ts` | Resolver, parser and args builder agree by construction |
