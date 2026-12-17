# Model and effort as separate choices on every harness

Status: done (2026-12-17), verified PASS; O1–O4 resolved with the recommended options.

## Problem Statement

A role binding already stores `model` and `effort` apart
(`src/config/config.ts:38`), but two harnesses do not take them apart.
Antigravity lists every effort as its own model id (`gemini-4-neon-medium`), so
the setup picker shows about 20 rows for 7 models. Worse, `codedeck run` cannot
start a role whose meter differs from its suffix, and cannot start a model that
has no variants. Opencode accepts `provider/model#variant`, yet CodeDeck drops
every effort for it.

Measured on 2026-12-17 against agy 1.5.28 and opencode v2.5.1
(`docs/harness-behaviour.md`, "Effort and model ids outside the flag
harnesses"):

- `agy --model gemini-4-neon-medium --effort high` exits 1 with a conflict. The
  run path always forwards an effort (`src/cli/commands/run.ts:121`,
  `src/drivers/antigravity/driver.ts:104`).
- `agy --model gemini-pro-orchestrator --effort <any>` exits 1: the model takes
  no effort.
- `agy --model gemini-4-neon --effort xhigh` runs. The base id is valid even
  though `agy models` never prints it, and each base reports its own levels
  (`gemini-4-carbon` stops at `high`). The driver's `xhigh`/`max` to `high`
  clamp is stale.
- `opencode run -m opencode-go/gpt-5.6-luna#high` runs. An unknown variant
  exits 0 with a `provider.no-route` error event. `opencode models` prints bare
  ids, but `opencode api model.list` lists each model's variants (found after
  validation, when `opencode-go/deepseek-v4.1-flash-fast#xhigh` failed live:
  that model lists `low, high, max`).

## Goals

- [ ] The antigravity catalog shows one model per base, with its levels, and every
  (model, level) pair a user can pick in setup starts without a harness
  conflict.
- [ ] Opencode receives the bound effort as `#<effort>` in both `run` and `open`, fitted to the variants `opencode api model.list` reports.
- [ ] No stored config needs rewriting: old suffixed bindings keep working.

## Out of Scope

| Feature | Reason |
| --- | --- |
| Changing `REASONING_EFFORTS` or how claude, codex, omp and grok spell effort | They already take effort as a flag; nothing is broken there |
| Rewriting existing `config.json` files | Read-time resolution (EFF-08) makes a migration unnecessary |
| `none` as an effort level | No measured model accepts it (O4) |
| Effort for antigravity under `codedeck open` | `open` does not launch antigravity (`src/open/launchers/` has claude, codex, opencode) |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| O1: an effort above or below a model's levels | Clamp to the highest listed level not above the request; when the request is below every listed level, use the lowest. Print one warning; store the applied level | A role bound once keeps working when its model changes; matches grok's existing `max` to `xhigh` | y |
| O2: opencode effort | Append `#<effort>` when the model id has no `#`; a model id that already has `#` passes untouched and the effort is dropped with a warning. The catalog takes each model's levels from `opencode api model.list` variants, keeping only CodeDeck levels | Opencode's own variant channel; with the levels in the catalog, EFF-09 clamps before spawn; an unknown variant still fails through the parser's `session.failed` | y |
| O3: `codedeck models` output | One row per base; the existing `[effort: …]` suffix (`src/cli/commands/models.ts:124`) prints the levels | Falls out of the grouped catalog, no new printing code | y |
| O4: `none` | Not added to `REASONING_EFFORTS` | No measured model accepts it | y |
| Known-no-levels vs unknown levels | `reasoningEfforts: []` means the model takes no effort; an absent field means the catalog does not say | Grok, opencode and some omp models list no levels and must keep working with any level | y |
| Stale disk catalog | The models cache (4 h TTL) may still hold ungrouped antigravity rows; the driver still splits a suffixed id (EFF-04), so runs work before the cache refreshes | Avoids a cache-version mechanism for one parser change | y |
| Effort suffix pattern | `-(low\|medium\|high\|xhigh\|max)$` on the id, only when at least one sibling row shares the base | `gemini-pro-orchestrator-neon` ends in a non-effort word and stays whole; a lone `-high` row with no siblings still groups (its base has one level) | y |

**Open questions:** none.

---

## User Stories

### P1: Antigravity models carry their levels ⭐ MVP

**User Story**: As a user binding a role to antigravity, I want one row per
model and an effort meter that shows that model's own levels, so that any pair
I can pick actually runs.

**Why P1**: Today a mismatched pair and every variant-less model fail at spawn.

**Acceptance Criteria**:

1. WHEN `agy models` prints rows `<base>-<level>` THEN the antigravity catalog SHALL contain one model with id `<base>`, `reasoningEfforts` equal to those levels in `REASONING_EFFORTS` order, and `aliases` equal to the suffixed ids. <!-- EFF-01 -->
2. WHEN an `agy models` row has no effort suffix THEN the catalog SHALL list it with `reasoningEfforts: []`. <!-- EFF-02 -->
3. WHEN the antigravity driver starts with model `<base>` and effort `<e>` THEN the args SHALL contain `--model <base>` and `--effort <e>`. <!-- EFF-03 -->
4. WHEN the antigravity driver starts with a suffixed id `<base>-<s>` THEN the args SHALL contain `--model <base>` and `--effort <e>` if an effort `<e>` was given, otherwise `--effort <s>`. <!-- EFF-04 -->
5. WHEN the antigravity driver starts with no effort and a model id with no effort suffix THEN the args SHALL contain no `--effort`. <!-- EFF-05 -->

**Independent Test**: `codedeck models --agent antigravity` lists `gemini-4-neon [effort: low, medium, high, xhigh]`; `codedeck run --agent antigravity --model gemini-pro-orchestrator "…"` starts.

---

### P1: Effort is resolved against the model before spawn ⭐ MVP

**User Story**: As a user running a bound role, I want CodeDeck to fit my
effort to the model before it starts, so that a run never dies on a level the
model does not have.

**Why P1**: Without it, EFF-01 only moves the failure from the meter to the run.

**Acceptance Criteria**:

1. WHEN the catalog lists the model with `reasoningEfforts: []` THEN `run` SHALL start without requiring an effort and SHALL pass no effort to the driver. <!-- EFF-06 -->
2. IF an effort is given for a model with `reasoningEfforts: []` THEN `run` SHALL print one warning naming the model and SHALL store no effort on the session. <!-- EFF-07 -->
3. WHEN the model id is a catalog alias and no effort is bound or passed THEN `run` SHALL use the alias's base id and the alias's level. <!-- EFF-08 -->
4. IF the effort is not in the model's non-empty `reasoningEfforts` THEN `run` SHALL apply the highest listed level not above it (the lowest listed level when none is lower), print one warning naming both levels, and store the applied level on the session. <!-- EFF-09 -->
5. IF the catalog is unavailable or does not list the model THEN the (model, effort) pair SHALL reach the driver unchanged. <!-- EFF-10 -->

**Independent Test**: bind `reviewer` to `antigravity:gemini-4-carbon:max`; `codedeck run --role reviewer` warns `max` → `high` and the session row shows `high`.

---

### P2: Opencode gets effort through its variant

**User Story**: As a user binding a role to opencode, I want the effort meter
to reach the harness, so that opencode roles are tuned like the others.

**Why P2**: Opencode works today without it; this adds a capability.

**Acceptance Criteria**:

1. WHEN the opencode driver starts with effort `<e>` and a model id with no `#` THEN the `--model` argument SHALL be `<model>#<e>`. <!-- EFF-11 -->
2. WHEN `open` launches opencode with a bound or passed effort `<e>` and a model id with no `#` THEN the `--model` argument SHALL be `<model>#<e>`. <!-- EFF-12 -->
3. IF the opencode model id already contains `#` and an effort is given THEN the model SHALL pass unchanged and one warning SHALL say the effort was dropped. <!-- EFF-13 -->
4. WHEN opencode has no effort bound or passed THEN `run` and `open` SHALL start with the model id unchanged and without failing. <!-- EFF-14 -->

**Independent Test**: bind `general` to `opencode:opencode-go/gpt-5.6-luna:high`; `codedeck run --role general "…"` spawns `opencode run -m opencode-go/gpt-5.6-luna#high`.

---

### P2: The setup meter follows the model, not the harness

**User Story**: As a user in the setup page, I want the meter to disable only
for models that take no effort, so that opencode and variant-less antigravity
models read correctly.

**Why P2**: Cosmetic once P1 holds, but the page currently says "opencode sets its own effort", which O2 makes false.

**Acceptance Criteria**:

1. WHEN the selected model lists `reasoningEfforts: []` THEN the setup meter SHALL disable every level and show the note "This model takes no effort". <!-- EFF-15 -->
2. WHEN the selected model is on opencode THEN the setup meter SHALL enable the model's listed levels (every level when the catalog lists none) and save the chosen effort. <!-- EFF-16 -->

**Independent Test**: in `codedeck setup --web`, pick `antigravity / Orchestrator (Carbon)`: the meter greys out with the note; pick an opencode model: the meter is live and the saved binding carries the effort.

---

## Edge Cases

- IF a suffixed id's base is not otherwise known (stale cache, hand-typed) THEN the antigravity driver SHALL still split it by the suffix pattern (EFF-04).
- WHEN `agy models` lists a base with a single suffixed row THEN the catalog SHALL group it into a base with one level (EFF-01).
- WHEN `opencode api model.list` lists a model THEN the opencode catalog SHALL give it `reasoningEfforts` equal to its variants that are CodeDeck levels, `[]` when none are (EFF-16, EFF-09).
- IF `opencode api model.list` fails or omits a model THEN that model SHALL have no `reasoningEfforts` field (EFF-10).
- IF opencode rejects the variant THEN the session SHALL fail through the existing `type: "error"` mapping in `src/drivers/opencode/parser.ts:21`, with no new handling.

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| --- | --- | --- | --- |
| EFF-01 | P1: Antigravity levels | Validate | Verified |
| EFF-02 | P1: Antigravity levels | Validate | Verified |
| EFF-03 | P1: Antigravity levels | Validate | Verified |
| EFF-04 | P1: Antigravity levels | Validate | Verified |
| EFF-05 | P1: Antigravity levels | Validate | Verified |
| EFF-06 | P1: Resolve before spawn | Validate | Verified |
| EFF-07 | P1: Resolve before spawn | Validate | Verified |
| EFF-08 | P1: Resolve before spawn | Validate | Verified |
| EFF-09 | P1: Resolve before spawn | Validate | Verified |
| EFF-10 | P1: Resolve before spawn | Validate | Verified |
| EFF-11 | P2: Opencode variant | Validate | Verified |
| EFF-12 | P2: Opencode variant | Validate | Verified |
| EFF-13 | P2: Opencode variant | Validate | Verified |
| EFF-14 | P2: Opencode variant | Validate | Verified |
| EFF-15 | P2: Setup meter | Validate | Verified |
| EFF-16 | P2: Setup meter | Validate | Verified |

**Coverage:** 16 total, 16 mapped to tasks, 0 unmapped.

---

## Success Criteria

- [ ] Every antigravity (model, level) pair the setup meter allows starts without an agy `invalid model selection` error.
- [ ] `gemini-pro-orchestrator` runs from a bound role.
- [ ] An existing config bound to `gemini-4-neon-medium` runs unchanged.
