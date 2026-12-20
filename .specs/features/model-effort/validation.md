# Model and effort as separate choices Validation

**Date**: 2026-12-17
**Spec**: `.specs/features/model-effort/spec.md`
**Diff range**: `36d365d..94c86b3` (feature commits `0479934..64d0cb1`, 9 commits, plus test-only fix `94c86b3`)
**Verifier**: independent sub-agent (author ≠ verifier)

**Verdict**: PASS

Re-verification after `94c86b3` (test-only, `tests/setup-page.test.ts`; no `src/` change since `64d0cb1`). Round 1 found one surviving mutant (M24) and one spec-precision gap (EFF-16); both are closed. 27/27 mutants killed, all 16 ACs have spec-matching evidence.

---

## Task Completion

| Task | Status | Notes |
| ---- | ------ | ----- |
| T1 | ✅ Done | `EFFORT_SUFFIX`, `clampEffort` (`src/core/models.ts`) |
| T2 | ✅ Done | `findCatalogModel`, `resolveModelEffort` |
| T3 | ✅ Done | `parseAntigravityModelsList` groups by base |
| T4 | ✅ Done | `buildAntigravityArgs` splits suffixed ids, stale clamp removed |
| T5 | ✅ Done | `withOpencodeVariant` + opencode driver |
| T6 | ✅ Done | opencode `open` launcher `buildArgs` |
| T7 | ✅ Done | `resolveOpencodeEffort` + `open` wiring |
| T8 | ✅ Done | `run` fits model/effort before `session.create` |
| T9 | ✅ Done | Meter logic; the `selectBinding` no-effort reset is now covered by `tests/setup-page.test.ts:613` (fix `94c86b3`) |

---

## Spec-Anchored Acceptance Criteria

| Criterion | Spec-defined outcome | `file:line` + assertion | Result |
| --------- | -------------------- | ----------------------- | ------ |
| EFF-01 group `<base>-<level>` rows | one id `<base>`, levels in `REASONING_EFFORTS` order, aliases = suffixed ids | `tests/antigravity-driver.test.ts:563` - `expect(neon?.reasoningEfforts).toEqual(["low","medium","high","xhigh"])` (input rows unordered); `:564` - `expect(neon?.aliases).toEqual([...-low,...-medium,...-high,...-xhigh])`; `:571` - `expect(byId("gemini-4-neon-medium")).toBeUndefined()`; `:577` ids list each base once | ✅ PASS |
| EFF-02 row with no suffix | `reasoningEfforts: []` | `tests/antigravity-driver.test.ts:588` - `expect(byId("gemini-pro-orchestrator")?.reasoningEfforts).toEqual([])`; `:590` same for `-neon` | ✅ PASS |
| EFF-03 base + effort | `--model <base>` and `--effort <e>` | `tests/antigravity-driver.test.ts:72-73` - `flag(args,"--model")).toBe("gemini-4-neon")`, `flag(args,"--effort")).toBe("xhigh")`; `:74` max stays `max` | ✅ PASS |
| EFF-04 suffixed id | `--model <base>`; given effort wins, else suffix | `tests/antigravity-driver.test.ts:79-81` - `--model` `gemini-4-neon`, `--effort` `high`, `not.toContain("gemini-4-neon-medium")`; `:86-87` - `--effort` `medium` | ✅ PASS |
| EFF-05 no effort, no suffix | no `--effort` | `tests/antigravity-driver.test.ts:92` - `expect(args).not.toContain("--effort")` | ✅ PASS |
| EFF-06 `[]` model in run | starts, no effort to driver | `tests/run-effort.test.ts:129` - `expect(params.effort).toBeUndefined()`; `:130` - `not.toContain("No effort bound")`; unit `tests/model-effort.test.ts:92` | ✅ PASS |
| EFF-07 effort on `[]` model | one warning naming model; no stored effort | `tests/run-effort.test.ts:138` - `expect(params.effort).toBeUndefined()`; `:140` - `expect(warnings).toHaveLength(1)` (lines containing `gemini-pro-orchestrator`); unit `tests/model-effort.test.ts:98-99` | ✅ PASS |
| EFF-08 alias, no effort | base id + alias level | `tests/run-effort.test.ts:148-149` - `params.model` `gemini-4-neon`, `params.effort` `medium`; unit `tests/model-effort.test.ts:80` | ✅ PASS |
| EFF-09 unlisted effort | highest listed ≤ request (lowest if none), one warning naming both, applied level stored | `tests/run-effort.test.ts:117` - `expect(params.effort).toBe("high")`; `:119-120` - one `"max"` warning containing `"high"`; `tests/model-effort.test.ts:7,12,16` - clamp above, below-all (`high`), gap (`low`) | ✅ PASS |
| EFF-10 catalog missing/unlisted | pair unchanged | `tests/run-effort.test.ts:157-158` - `params.model` `gemini-9-unknown-max`, `params.effort` `max`; `tests/model-effort.test.ts:75` - `resolveModelEffort(undefined,...)` equal input; `:69` - `findCatalogModel(null,...)` undefined | ✅ PASS (no run-level test with no cache file; unit chain covers it) |
| EFF-11 opencode driver | `--model <model>#<e>` | `tests/opencode-driver.test.ts:80` - `toBe("opencode-go/gpt-5.6-luna#high")`; run forwards effort `tests/run-effort.test.ts:174`, `tests/run-sandbox.test.ts:238` - `expect(params.effort).toBe("max")` | ✅ PASS |
| EFF-12 open opencode | `--model <model>#<e>` (passed or bound) | `tests/open-action.test.ts:395` - `spawnedModel()).toBe("prov/m#high")` (explicit); `:406` (bound); `tests/open-opencode.test.ts:239` | ✅ PASS |
| EFF-13 model already has `#` | model unchanged, one warning, effort dropped | `tests/opencode-driver.test.ts:84`; `tests/run-effort.test.ts:191-193` - model `prov/m#low`, effort undefined, one warning; `tests/open-action.test.ts:428-431` - `toHaveBeenCalledTimes(1)` | ✅ PASS |
| EFF-14 opencode no effort | model unchanged, no failure (run + open) | `tests/run-effort.test.ts:183` - `params.effort` undefined (session created); `tests/open-action.test.ts:416` - `toBe("prov/m")`; `tests/opencode-driver.test.ts:92`; `tests/open-opencode.test.ts:244` | ✅ PASS |
| EFF-15 setup meter `[]` | every level disabled; note "This model takes no effort" | `tests/setup-page.test.ts:609` - `toBe("This model takes no effort")`; `:610` - every `REASONING_EFFORTS` level `.disabled).toBe(true)`; `:624` - after switching from `gemini-4-carbon:high`, `buildSelection().agents?.general` toEqual `{ harness: "antigravity", model: "gemini-pro-orchestrator" }` (no effort saved) | ✅ PASS |
| EFF-16 setup meter opencode | every level enabled; chosen effort saved | `tests/setup-page.test.ts:225-226` - class not `none`, note `""`; `:227` - `for (const effort of REASONING_EFFORTS) expect(el(\`effort-orchestrator-${effort}\`).disabled).toBe(false)`; `:656` - saved `{ harness: "opencode", model: "code-model", effort: "high" }` | ✅ PASS |

**Status**: ✅ All 16 ACs have spec-matching evidence; no spec-precision gaps.

---

## Discrimination Sensor

Round 2: fresh scratch worktree at `94c86b3` (`.../scratchpad/verify-wt2`, node_modules symlinked), 8 in-scope test files, baseline 214/214. All 26 round-1 mutants re-applied, plus M27 for EFF-16. Real worktree `git status --porcelain` identical before and after (only this report untracked); scratch removed.

| # | File | Mutation | Killed? | By |
| - | ---- | -------- | ------- | -- |
| M1 | `src/core/models.ts` resolveModelEffort | drop clamp (`applied = resolvedEffort`) | ✅ | model-effort EFF-09, run-effort EFF-09 |
| M2 | `src/core/models.ts` clampEffort | below-all fallback → highest | ✅ | model-effort "lowest listed level" |
| M3 | `src/drivers/antigravity/driver.ts` | keep suffixed id | ✅ | antigravity EFF-04 (x2) |
| M4 | same | ignore suffix level | ✅ | antigravity EFF-04 suffix |
| M5 | same | suffix overrides given effort | ✅ | antigravity EFF-04 given wins |
| M6 | `src/drivers/opencode/driver.ts` | never append `#effort` | ✅ | opencode-driver EFF-11, open-opencode EFF-12, open-action EFF-12 x2 |
| M7 | same | ignore existing `#` | ✅ | opencode-driver, run-effort, open-action EFF-13 |
| M8 | `src/core/models.ts` | treat `[]` like absent | ✅ | model-effort + run-effort EFF-07 |
| M9 | `src/cli/commands/run.ts` | `takesNoEffort = false` | ✅ | run-effort EFF-06, EFF-07 |
| M10 | `src/core/models.ts` | skip alias → base split | ✅ | model-effort EFF-08 x2, run-effort EFF-08 |
| M11 | same | alias level not taken | ✅ | model-effort + run-effort EFF-08 |
| M12 | antigravity parser | no grouping (`baseId = id`) | ✅ | antigravity EFF-01 (5 tests) |
| M13 | antigravity parser | no-suffix row → field absent | ✅ | antigravity EFF-02 |
| M14 | antigravity parser | no level sort | ✅ | antigravity EFF-01 |
| M15 | `src/web/setup-page.ts` | meter disabled for opencode | ✅ | setup-page "renders the saved bindings" (EFF-16) |
| M16 | same | old note text | ✅ | setup-page EFF-15 |
| M17 | same `buildSetupSelection` | opencode effort not saved | ✅ | setup-page selection (EFF-16) |
| M18 | `src/cli/commands/open.ts` | effort not passed to opencode args | ✅ | open-action EFF-12 x2 |
| M19 | same | ignore opencode role binding effort | ✅ | open-action EFF-12, EFF-13 |
| M20 | `src/cli/commands/run.ts` | keep effort when model has `#` | ✅ | run-effort EFF-13 |
| M21 | `src/cli/commands/open.ts` | keep effort when model has `#` | ✅ | open-action EFF-13 |
| M22 | `src/core/models.ts` | no EFF-07 warning | ✅ | model-effort + run-effort EFF-07 |
| M23 | `src/core/models.ts` | suffix regex also matches `neon` | ✅ | EFFORT_SUFFIX, antigravity EFF-01/02/03 |
| M24 | `src/web/setup-page.ts:1124-1125` selectBinding | drop the `takesNoEffort → effort = ""` reset | ✅ (round 1: survived) | setup-page "EFF-15: switching ... saves no effort" (`:613`) |
| M25 | `src/cli/commands/open.ts` | banner always `default` | ✅ | open-action EFF-12 |
| M26 | `src/cli/commands/run.ts` | do not print fitted warning | ✅ | run-effort EFF-09, EFF-07 |
| M27 | `src/web/setup-page.ts:956` | disable `max` on opencode meter | ✅ | setup-page "renders the saved bindings" (EFF-16 loop, `:227`) |

**Sensor depth**: expanded (27 manual mutations)
**Result**: 27/27 killed - PASS ✅

---

## Code Quality

| Principle | Status |
| --------- | ------ |
| Minimum code | ✅ |
| Surgical changes | ✅ (diff confined to models, two drivers, open, run, setup page) |
| No scope creep | ✅ |
| Matches patterns | ✅ |
| Spec-anchored outcome check | ✅ |
| Per-layer Coverage Expectation met | ✅ |
| Every test maps to a spec requirement | ✅ (unlabelled tests map to edge cases / O1 / "known vs unknown levels" assumption) |
| Documented guidelines followed: `CLAUDE.md` | ✅ |

---

## Edge Cases

- [x] Stale/hand-typed suffixed id still split by the driver: `tests/antigravity-driver.test.ts:79-87` (driver splits with no catalog); run passes unlisted model unchanged `tests/run-effort.test.ts:157`.
- [x] Lone suffixed row groups into one-level base: `tests/antigravity-driver.test.ts:596-599` - id `gpt-oss-120b`, levels `["medium"]`, aliases `["gpt-oss-120b-medium"]`.
- [x] Opencode rejects variant → existing `type: "error"` mapping, no new handling: pre-existing `tests/opencode-parser.test.ts:184`; no parser change in the diff.

---

## Gate Check

- **Commands run**: `npx tsc --noEmit -p .` (exit 0); `npx vitest run` (real worktree). `npm run build` not run (it rewrites generated files; tsc covers type-check).
- **Result** (at `94c86b3`): tsc exit 0; 145 files, 1989 passed, 0 failed, 0 skipped
- **Test count before feature** (`36d365d`): 1947 (143 files)
- **Test count after feature**: 1989 (145 files)
- **Delta**: +42
- **Weakened assertions**: old opencode "no effect" tests were replaced, intentionally, by EFF-11..14 assertions; old antigravity clamp test replaced by EFF-03 (spec makes the clamp stale).

---

## Fix Plans

Round 1 fixes, both applied in `94c86b3` and re-verified:

- Fix 1 (M24): `tests/setup-page.test.ts:613-625` picks `gemini-pro-orchestrator` over a `gemini-4-carbon:high` binding and asserts the saved binding has no effort. Kills M24.
- Fix 2 (EFF-16): `tests/setup-page.test.ts:227` loops over `REASONING_EFFORTS`. Kills M27.

No open fixes.

---

## Requirement Traceability Update

| Requirement | Previous Status | New Status |
| ----------- | --------------- | ---------- |
| EFF-01..EFF-16 | Implementing | ✅ Verified |

---

## Summary

**Overall**: ✅ Ready

**Spec-anchored check**: 16/16 ACs matched spec outcome, 0 spec-precision gaps
**Sensor**: 27/27 mutations killed
**Gate**: tsc clean; 1989 passed, 0 failed

**What works**: grouped antigravity catalog, base+effort args, suffixed-id split, run-time clamp/alias/no-effort resolution, opencode `#variant` in run and open, setup meter per model including the effort reset on a no-effort pick.

**Issues found**: none open (round-1 M24 and EFF-16 gaps closed by `94c86b3`).

**Next steps**: none for validation.
