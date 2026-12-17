# Model and effort: tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Spec**: `.specs/features/model-effort/spec.md`
**Design**: `.specs/features/model-effort/design.md`
**Status**: In Progress

---

## Test Coverage Matrix

> Generated from codebase, project guidelines, and spec - confirm before Execute. Guidelines found: `CLAUDE.md` (vitest over `tests/**/*.test.ts` against `src/`, scoped runs), `vitest.config.ts`, `.github/workflows/ci.yml` (build + tests + pty gate).

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| --- | --- | --- | --- | --- |
| Core domain (`src/core/models.ts` resolver) | unit | All branches; 1:1 to EFF-06..10; every listed edge case | `tests/model-effort.test.ts` | `npx vitest run tests/model-effort.test.ts` |
| Driver parsers and arg builders | unit | 1:1 to EFF-01..05, EFF-11, EFF-13; edge cases (lone suffix row, non-effort suffix, stale suffixed id) | `tests/<harness>-driver.test.ts` | `npx vitest run tests/antigravity-driver.test.ts tests/opencode-driver.test.ts` |
| Open launcher + CLI wiring (`open`, `run`) | unit (commander-level, existing pattern in `tests/run-role.test.ts`, `tests/open-args.test.ts`) | Happy + warning + no-effort paths for EFF-06..09, EFF-12..14 | `tests/run-*.test.ts`, `tests/open-*.test.ts` | `npx vitest run tests/run- tests/open-` |
| Setup page controller | unit (DOM controller tests, existing pattern) | EFF-15, EFF-16 | `tests/setup-page.test.ts` | `npx vitest run tests/setup-page.test.ts` |
| Docs / spec artifacts | none | build gate only | - | build gate only |

## Gate Check Commands

> Generated from codebase - confirm before Execute.

| Gate Level | When to Use | Command |
| --- | --- | --- |
| Quick | After tasks with unit tests only | `npx vitest run <task test files>` |
| Full | After wiring tasks (run/open/setup) | `npx vitest run tests/model-effort.test.ts tests/antigravity-driver.test.ts tests/opencode-driver.test.ts tests/run- tests/open- tests/setup-` |
| Build | After each phase | `npm run build && npx vitest run` |

---

## Execution Plan

### Phase 1: Core resolver

```
T1 → T2
```

### Phase 2: Antigravity driver

```
T3 → T4
```

### Phase 3: Opencode variant

```
T5 → T6 → T7
```

### Phase 4: CLI and setup wiring

```
T8 → T9
```

---

## Task Breakdown

### T1: Add `EFFORT_SUFFIX` and `clampEffort` to the core models module

**What**: Export `EFFORT_SUFFIX` (`/-(low|medium|high|xhigh|max)$/`) and a pure `clampEffort(levels, requested)` that returns the highest listed level at or below the request, or the lowest listed level when none is lower.
**Where**: `src/core/models.ts`
**Depends on**: None
**Reuses**: `REASONING_EFFORTS` order from `src/core/driver.ts:21`
**Requirement**: EFF-09

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `clampEffort(["low","medium","high"], "max")` is `"high"`; `clampEffort(["high","xhigh"], "low")` is `"high"`; a listed level returns itself
- [x] `EFFORT_SUFFIX` matches `gemini-4-neon-xhigh` and not `gemini-pro-orchestrator-neon`
- [x] Gate check passes: `npx vitest run tests/model-effort.test.ts`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: quick

**Commit**: `feat(models): Add effort suffix pattern and level clamp`

---

### T2: Add `findCatalogModel` and `resolveModelEffort`

**What**: The catalog lookup by id or alias, plus the five-rule resolver from the design, returning `{ model, effort?, warning? }`.
**Where**: `src/core/models.ts`
**Depends on**: T1
**Reuses**: `flattenModels` (`src/core/models.ts:428`), `clampEffort`, `EFFORT_SUFFIX`
**Requirement**: EFF-06, EFF-07, EFF-08, EFF-09, EFF-10

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Unknown entry passes the pair through unchanged (EFF-10)
- [x] Alias with no effort resolves to base id + alias level; alias with an effort keeps the given effort (EFF-08)
- [x] `reasoningEfforts: []` returns no effort; with a given effort it also returns a warning naming the model (EFF-06, EFF-07)
- [x] Absent `reasoningEfforts` returns the effort unchanged with no warning
- [x] Unlisted effort is clamped with a warning naming both levels (EFF-09)
- [x] Gate check passes: `npx vitest run tests/model-effort.test.ts`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: quick

**Commit**: `feat(models): Resolve a model and effort against the catalog`

---

### T3: Group antigravity catalog rows by base model

**What**: `parseAntigravityModelsList` returns one model per base with sorted `reasoningEfforts`, suffixed `aliases`, a display name without the level, and `reasoningEfforts: []` for rows with no suffix.
**Where**: `src/drivers/antigravity/driver.ts`
**Depends on**: None (runs after Phase 1)
**Reuses**: `EFFORT_SUFFIX`
**Requirement**: EFF-01, EFF-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] The measured `agy models` output (2026-12-17, in `docs/harness-behaviour.md`) parses to `gemini-4-neon` with `low, medium, high, xhigh` and four aliases, and `gemini-pro-orchestrator` with `[]`
- [x] A lone suffixed row groups into a base with one level
- [x] Existing provider grouping (google / anthropic / openai) still holds
- [x] Gate check passes: `npx vitest run tests/antigravity-driver.test.ts`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: quick

**Commit**: `feat(antigravity): List one catalog model per base with its levels`

---

### T4: Send the base id and the effort from `buildAntigravityArgs`

**What**: Split a suffixed model id, prefer the given effort over the suffix, omit `--effort` when neither exists, and remove the `xhigh`/`max` clamp.
**Where**: `src/drivers/antigravity/driver.ts`
**Depends on**: T3
**Reuses**: `EFFORT_SUFFIX`
**Requirement**: EFF-03, EFF-04, EFF-05

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `{ model: "gemini-4-neon", effort: "xhigh" }` yields `--model gemini-4-neon --effort xhigh` (EFF-03)
- [x] `{ model: "gemini-4-neon-medium", effort: "high" }` yields `--model gemini-4-neon --effort high`; with no effort yields `--effort medium` (EFF-04)
- [x] `{ model: "gemini-pro-orchestrator" }` yields no `--effort` (EFF-05)
- [x] The tests that pinned the clamp and the suffixed `--model` (`tests/antigravity-driver.test.ts:59-66`) assert the spec outcomes instead
- [x] Gate check passes: `npm run build && npx vitest run`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: build

**Commit**: `fix(antigravity): Send the base model and effort as separate flags`

---

### T5: Add `withOpencodeVariant` and use it in the opencode driver

**What**: `withOpencodeVariant(model, effort)` returns `model#effort` when the id has no `#`, and returns the id unchanged with `dropped: true` when it already has one. The driver's `buildArgs` uses it.
**Where**: `src/drivers/opencode/driver.ts`
**Depends on**: None (runs after Phase 2)
**Reuses**: existing `buildArgs`
**Requirement**: EFF-11, EFF-13, EFF-14

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Effort `high` with `opencode-go/gpt-5.6-luna` yields `--model opencode-go/gpt-5.6-luna#high` (EFF-11)
- [x] A `#`-bearing id passes unchanged and reports `dropped` (EFF-13)
- [x] No effort leaves the id unchanged (EFF-14)
- [x] Gate check passes: `npx vitest run tests/opencode-driver.test.ts`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: quick

**Commit**: `feat(opencode): Pass effort as the model variant`

---

### T6: Append the variant in the opencode `open` launcher

**What**: The launcher's `buildArgs` applies `withOpencodeVariant` to `flags.model` when `flags.effort` is set, after the `MODEL_SHAPE` check.
**Where**: `src/open/launchers/opencode.ts`
**Depends on**: T5
**Reuses**: `withOpencodeVariant`
**Requirement**: EFF-12

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `buildArgs("general", { model: "prov/m", effort: "high" }, [])` contains `--model prov/m#high` (EFF-12)
- [x] With no effort the model is unchanged (EFF-14)
- [x] Gate check passes: `npx vitest run tests/open-opencode.test.ts`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: quick

**Commit**: `feat(open): Pass effort to opencode as the model variant`

---

### T7: Resolve and forward opencode effort in `open`

**What**: `resolveOpenEffort` stops skipping opencode bindings but stays optional for opencode, and `open` forwards the effort to the launcher and session row. The "no mapped reader" warnings go, and the `#`-already-present case warns once (EFF-13).
**Where**: `src/cli/commands/open.ts`
**Depends on**: T6
**Reuses**: `resolveOpenEffort` (`src/cli/commands/open.ts:280`)
**Requirement**: EFF-12, EFF-13, EFF-14

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A role bound to `opencode:prov/m:high` opens with `--model prov/m#high` and the adopted session carries `effort: "high"`
- [x] An opencode role with no effort opens without error (EFF-14)
- [x] Gate check passes: `npm run build && npx vitest run`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: build

**Commit**: `feat(open): Forward the bound effort to opencode`

---

### T8: Resolve model and effort in `run` before the session starts

**What**: `run` looks up the catalog entry, calls `resolveModelEffort`, prints its warning, and sends the resolved pair. The effort requirement is skipped for opencode and for models with `reasoningEfforts: []`. The opencode drop-effort branch goes away.
**Where**: `src/cli/commands/run.ts`
**Depends on**: None (runs after Phase 3)
**Reuses**: `findCatalogModel`, `resolveModelEffort`, the cache read at `src/cli/commands/run.ts:167`
**Requirement**: EFF-06, EFF-07, EFF-08, EFF-09, EFF-10, EFF-11, EFF-14

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] A bound `antigravity:gemini-4-carbon:max` run sends `gemini-4-carbon` + `high` and prints one warning (EFF-09)
- [x] `antigravity:gemini-pro-orchestrator` with no effort starts; with `--effort high` it warns and sends none (EFF-06, EFF-07)
- [x] `antigravity:gemini-4-neon-medium` with no effort sends `gemini-4-neon` + `medium` (EFF-08)
- [x] An opencode run with effort sends that effort to the daemon (EFF-11); one without effort still starts (EFF-14)
- [x] A model missing from the cache passes through unchanged (EFF-10)
- [x] Gate check passes: `npx vitest run tests/run-`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: full

**Commit**: `fix(run): Fit the effort to the model before starting a session`

---

### T9: Drive the setup meter from the model's levels

**What**: `noEffort` becomes "the selected model lists `reasoningEfforts: []`". `effortOf` stops blanking opencode, the note reads "This model takes no effort", and the provider summary stops saying "sets its own effort".
**Where**: `src/web/setup-page.ts`
**Depends on**: T8
**Reuses**: `catalogModel`, `supportedEfforts` (`src/web/setup-page.ts:490-497`)
**Requirement**: EFF-15, EFF-16

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Selecting a model with `[]` disables every level and shows the note (EFF-15)
- [x] Selecting an opencode model enables every level and the saved binding carries the effort (EFF-16)
- [x] Gate check passes: `npm run build && npx vitest run`

**Status**: ✅ Complete
**Tests**: unit
**Gate**: build

**Commit**: `feat(setup): Enable the effort meter per model instead of per harness`

---

## Phase Execution Map

```
Phase 1 → Phase 2 → Phase 3 → Phase 4

Phase 1:  T1 ------→ T2
Phase 2:  T3 ------→ T4
Phase 3:  T5 ------→ T6 ------→ T7
Phase 4:  T8 ------→ T9
```

## Task Granularity Check

| Task | Scope | Status |
| --- | --- | --- |
| T1 | 1 constant + 1 function | ✅ Granular |
| T2 | 2 cohesive functions, same file | ✅ OK (cohesive) |
| T3 | 1 function | ✅ Granular |
| T4 | 1 function | ✅ Granular |
| T5 | 1 helper + its one call site | ✅ OK (cohesive) |
| T6 | 1 function | ✅ Granular |
| T7 | 1 command's effort path | ✅ Granular |
| T8 | 1 command's model/effort path | ✅ Granular |
| T9 | 1 controller rule | ✅ Granular |

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| --- | --- | --- | --- |
| T1 | None | start of Phase 1 | ✅ Match |
| T2 | T1 | T1 → T2 | ✅ Match |
| T3 | None (after Phase 1) | start of Phase 2 | ✅ Match |
| T4 | T3 | T3 → T4 | ✅ Match |
| T5 | None (after Phase 2) | start of Phase 3 | ✅ Match |
| T6 | T5 | T5 → T6 | ✅ Match |
| T7 | T6 | T6 → T7 | ✅ Match |
| T8 | None (after Phase 3) | start of Phase 4 | ✅ Match |
| T9 | T8 | T8 → T9 | ✅ Match |

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| --- | --- | --- | --- | --- |
| T1 | Core domain | unit | unit | ✅ OK |
| T2 | Core domain | unit | unit | ✅ OK |
| T3 | Driver parser | unit | unit | ✅ OK |
| T4 | Driver arg builder | unit | unit | ✅ OK |
| T5 | Driver arg builder | unit | unit | ✅ OK |
| T6 | Open launcher | unit | unit | ✅ OK |
| T7 | CLI wiring | unit | unit | ✅ OK |
| T8 | CLI wiring | unit | unit | ✅ OK |
| T9 | Setup page controller | unit | unit | ✅ OK |
