# Skill-First Orchestration & Retirement of `codedeck open`

> Status: Revised after Consultant / Reviewer feedback (`CHANGES_NEEDED` -> addressing D1–D4, hidden couplings, and P1/P2 alignment).
> Context: CodeDeck originally assumed interactive orchestration lived inside `codedeck open` (wrapping `claude`, `codex`, or `opencode` TUIs in a PTY to inject role prompts, themes, statuslines, and `/rename`). In practice, orchestration increasingly runs from host apps like Claude Desktop or Antigravity where `codedeck open` cannot wrap the session, while `skills/use-codedeck/SKILL.md` already drives CodeDeck workers via CLI.

## Problem Statement

1. **Interactive TUI wrapping (`codedeck open`) is brittle and inapplicable to Desktop/IDE hosts:**
   - `src/open/` + `src/cli/commands/open.ts` (3,596 lines, plus `plugin/pty-shim.mjs`, `plugin/themes/`, `plugin/statusline.sh`, `plugin/mods/`, `plugin/hooks/register.tsx`, and `scripts/*-gate.sh`) depend on upstream TUI CLI flags, PTY keystroke injection, and Claude-specific hook/UI internals.
   - Upstream CLI shifts break this layer (for example, `opencode v2.5.1` removed `--agent` and `--model` from its root TUI command, breaking `src/open/launchers/opencode.ts` while `OpencodeDriver` via `opencode run` remains intact), and desktop hosts (Claude Desktop, Antigravity) cannot be launched or injected via a PTY wrapper.
2. **`/use-codedeck` lacks automatic policy and orchestrator-contract injection:**
   - Today, `skills/use-codedeck/SKILL.md` teaches a host agent how to dispatch workers (`codedeck run --role ... --bg --json`, `wait`, `ps`, `diff --stat`, `logs`), but it does **not**:
     - Read the user's configured `orchestrator` policy (`dispatcher` / `balanced` / `explorer` / `custom`, `investigate`, `selfWork`, `tools`, `parallelism`) from `codedeck setup`.
     - Distinguish *one-off worker dispatch* from an explicit *orchestrator mode* (e.g., `/use-codedeck quero que você orquestre...`), so the orchestration loop (plan, slice registry, artifact proof, final `--role reviewer`, teardown) from `plugin/prompts/roles/orchestrator.md` is lost outside `codedeck open`.
   - `codedeck doctor` spawns the daemon and runs `--version`/`detectAll()` across all 6 harnesses (too slow/heavy to run on every `/use-codedeck` turn), and `doctor --json` omits `orchestrator` policy and `defaultAgent` (and `RoleReadiness` omits `effort` in its TS interface and text table, even though `resolveRoleBinding` spreads `effort` into JSON at runtime).
3. **`codedeck setup` over-promises on the `orchestrator` model binding:**
   - `SETUP_ROLE_ORDER` (`src/web/setup-page.ts:165-168`) puts `orchestrator` first in the roster ("The orchestrator leads the roster because it is the role the others work for").
   - When the user orchestrates from Claude Desktop or Antigravity, the host app's own model selector chooses the orchestrating model — the `orchestrator` binding in `config.json` has zero effect on the host session and only matters for headless `codedeck run --role orchestrator`.

## Goals

- [ ] Make `/use-codedeck` a complete, first-class orchestration entry point across Claude Desktop, Antigravity, Claude Code, Codex, and OpenCode — reading the user's `codedeck setup` policy and role bindings automatically when invoked in orchestrator mode.
- [ ] Provide a fast, daemon-free CLI inspection command (`codedeck context [--json]`) and enrich `codedeck doctor --json` with `orchestrator` policy, `defaultAgent`, and typed `effort`.
- [ ] Make `codedeck setup` honest about primary worker roles (`general`, `reviewer`, `auditor`) vs. the optional headless `orchestrator` role, without breaking `codedeck doctor` or existing configs.
- [ ] Deprecate `codedeck open` in P1 and define a complete, dependency-safe P2 removal inventory.

## Out of Scope

| Item | Reason |
| --- | --- |
| Building an MCP server for CodeDeck | CLI + `skills/use-codedeck` already works across Claude Desktop, Antigravity, and terminal agents; MCP can be evaluated separately later if needed. |
| Changing `codedeck run`, daemon supervision, SQLite store, worktrees, `usage`, or `review` | These are the core headless runtime and stay intact. |
| `runId` / `parentId` session lineage from Desktop/Antigravity (`--run-id`) | `CODEDECK_RUN_ID` is unset outside `open`/daemon; workers dispatched from `/use-codedeck` keep `runId: null` in P1. Grouping via `--run-id` is deferred to a separate spec if needed. |
| `/autonomous` (`plugin/commands/autonomous.md`, `run-report.md`, Bucket 1/2 rubric) | Unattended `/autonomous` mode stays `open`-only until P2 or a dedicated skill flow is requested. |
| Changing `setup --tui` ("the frozen terminal setup wizard") | `setup.ts:1315` explicitly treats `--tui` as frozen; `codedeck setup` defaults to the web UI, which is updated here along with `--bind`. |
| Auto-launching or patching Claude Desktop binary/config | Repeats the same fragile host-coupling problem as `codedeck open`. |

---

## Key Architectural Decisions (Resolved)

| Decision | Choice | Rationale |
| --- | --- | --- |
| **D1: Context command vs `doctor --json`** | Add fast `codedeck context [--json]` (daemon-free, reads config via `readConfigForSetup()`) **and** enrich `doctor --json` with `orchestrator` + `defaultAgent` + typed `effort` | `doctor` starts the daemon + SQLite + 6 harness `detectAll()` subprocesses; `context` runs in ~1–5ms and works even in daemon-restricted sandboxes. |
| **D2: `orchestrator` in `ROLES` & `setup`** | Keep `orchestrator` in `ROLES` (`src/core/roles.ts`); demote it in `setup` web UI into a collapsed optional **"Headless sub-orchestrator"** section while `PRIMARY_WORKER_ROLES = ["general", "reviewer", "auditor"]` leads the roster; update `doctor` so unbound `orchestrator` is informational rather than red `✗` | Preserves `codedeck run --role orchestrator`, `prompt-layers.test.ts`, `--bind orchestrator=...`, and existing `config.json` files without triggering false `doctor` failures. |
| **D3: Two-phase retirement of `codedeck open`** | **P1:** deprecate `codedeck open` with a stderr warning pointing to `/use-codedeck` + shift docs. **P2:** remove `src/open/`, `commands/open.ts`, TUI/PTY `plugin/` chrome, and `*-gate.sh` after extracting shared symbols (`SESSION_ID_PATTERN`) and keeping `claude plugin validate --strict plugin/` green | Lets the user dogfood `/use-codedeck` in Claude Desktop & Antigravity before deleting ~3,600 lines and 15+ test suites. |
| **D4: Dual-mode `/use-codedeck` + progressive disclosure** | Keep `SKILL.md` lean for **Worker Dispatch Mode**; load `skills/use-codedeck/references/orchestrator.md` when entering **Orchestrator Mode**; embed `ultra.md` inviolables, all 4 `OrchestratorMode` axes, conditional `tlc-spec-driven`, registry-scoped `parallelism`, and host-aware waiting | Avoids turning single-worker requests into heavy multi-phase runs while preserving full orchestration discipline without `disallowedTools`. |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| `codedeck context` error handling | Uses `readConfigForSetup()` so legacy `~/.codedeck/config.json` is respected and invalid/corrupt JSON fails loud (exit non-zero) | Follows `plugin/ultra.md` ("Never round failure to success"); `loadConfig()` silently masks parse errors | Yes |
| `composeOrchestratorGuidance` for `dispatcher` | Dedicated helper (in `src/config/orchestrator-mode.ts` or `src/cli/commands/context.ts`) produces non-empty guidance for all modes including `dispatcher`; `src/open/orchestrator-prose.ts` stays untouched in P1 | `tests/orchestrator-prose.test.ts` pins `composeOrchestratorProse(DISPATCHER_PRESET) === ""` | Yes |
| `setup --tui` frozen status | Keep `--tui` frozen in P1 (still 7 screens) | Primary `codedeck setup` opens the web UI; avoids churning 20 frozen wizard tests unnecessarily | Yes |
| `codedeck run --role orchestrator` and `config.orchestrator` | `run --role orchestrator` keeps using `plugin/agents/orchestrator.md` and does NOT read `config.orchestrator` | `config.orchestrator` governs the interactive orchestrator (`/use-codedeck` and deprecated `open`), not `run.ts` | Yes |
| Cross-host skill packaging | Keep `skills/use-codedeck/` out of `plugin/skills/` (so `composeRunSection()` does not inject it into `reviewer` workers); add `skills` to `package.json` `"files"` and document host symlink/install paths | Putting it in `plugin/skills/` would let restricted workers see dispatch docs | Yes |

**Open questions:** none for P1; in P2 confirm whether `plugin/prompts/roles/orchestrator-{read,edit}.md` (currently `open`-only) are retired alongside `src/open/`.

---

## User Stories

### P1: Policy & Context Snapshot (`codedeck context` + `doctor --json`)

**User Story:** As a host agent (Claude Desktop, Antigravity, Claude Code) running `/use-codedeck`, I want one fast, daemon-free command that returns the user's configured worker bindings and orchestrator policy so I follow their setup without probing `~/.config` or spawning all harness checks.

**Acceptance Criteria:**

1. **C1:** `codedeck context --json` SHALL exit 0 when config is missing or valid without starting or contacting the daemon, and SHALL output JSON with:
   - `config`: `{ status: "ok" | "missing", source: "canonical" | "legacy" | "none", path: string }`
   - `defaultAgent`: `AgentId` (resolved from config or `DEFAULT_CONFIG.defaultAgent`)
   - `roles`: array of `{ role: Role, harness?: AgentId, model?: string, effort?: ReasoningEffort, fallback: AgentId, optional: boolean }` (where `optional` is `true` for `orchestrator` and `false` for `general`, `reviewer`, `auditor`; unset fields omitted)
   - `orchestrator`: `{ label: OrchestratorModeLabel, investigate: InvestigateMode, selfWork: SelfWorkMode, tools: OrchestratorTools, parallelism: number | null, guidance: string }` where `guidance` is always non-empty (explicitly describing `dispatcher`, `balanced`, `explorer`, or `custom` constraints plus any `parallelism` cap)
   - `sandbox`: `CodexSandbox | null`
   - `autocompact`: `{ enabled: boolean } | null`
2. **C2:** WHEN `readConfigForSetup()` returns `status === "invalid"` (malformed JSON or unreadable config file) THEN `codedeck context` (text and `--json`) SHALL fail loud with a non-zero exit code and explicit error message instead of silently falling back to `DEFAULT_CONFIG`.
3. **C3:** `codedeck context` (without `--json`) SHALL print a concise, token-efficient summary of `defaultAgent`, `orchestrator` policy (with guidance), and `roles` (showing `harness`, `model`, and `effort` when bound).
4. **C4:** `codedeck doctor --json` SHALL type `effort?: ReasoningEffort` on `RoleReadiness`, include `defaultAgent` and `orchestrator` (`{ label, investigate, selfWork, tools, parallelism }`), and `renderRolesSection()` SHALL display bound `effort` in text output and render an unbound `orchestrator` as informational/optional (`optional headless role, runs on <fallback>`) rather than a red `✗` failure.

### P1: Dual-Mode `/use-codedeck` (Worker Dispatch + Orchestrator Mode)

**User Story:** As a user in Claude Desktop or Antigravity, I want `/use-codedeck quero que você orquestre...` to automatically read my `setup` policy and act as CodeDeck's orchestrator, while keeping simple `/use-codedeck` worker dispatches lightweight.

**Acceptance Criteria:**

1. **S1:** `skills/use-codedeck/SKILL.md` SHALL stay concise for targeted **Worker Dispatch Mode** and define an **Orchestrator Mode** trigger (when asked to orchestrate, coordinate, or deliver end-to-end with CodeDeck) that loads `skills/use-codedeck/references/orchestrator.md` (progressive disclosure).
2. **S2:** Upon entering Orchestrator Mode, the skill SHALL instruct the agent to run `codedeck context --json` first and bind its behavior to all 4 `orchestrator` fields:
   - `investigate` (`none` | `read` | `free`): when `none`, dispatch `general` workers to inspect/discover rather than reading/grepping repo files directly; when `read`, inspect directly to plan; when `free`, investigate freely.
   - `selfWork` (`none` | `trivial` | `small`): when `none`, never edit repo files directly; when `trivial` or `small`, limit direct edits accordingly and dispatch larger slices.
   - `tools` (`dispatch` | `read` | `edit`): when `dispatch`, treat non-`codedeck` repo commands (grep/cat/git/tests/builds) as red flags to delegate (`--no-worktree` for uncommitted/live-tree inspection); respect `read` vs `edit` allowances when `Custom` is chosen.
   - `parallelism`: cap active concurrent workers tracked in the orchestrator's own registry (cross-checked with `codedeck ps --json`) to at most `parallelism` when non-null (ignoring unrelated sessions from other runs/repos).
3. **S3:** `skills/use-codedeck/references/orchestrator.md` SHALL carry the full orchestration contract from `plugin/prompts/roles/orchestrator.md` + `plugin/ultra.md`:
   - `ultra.md` inviolables ("Never round failure to success", "Evidence over assertion", "The scope asked for is the deliverable").
   - Plan & non-overlapping slices, compact worker registry (session id, role, slice, files, status, evidence, disposition), and conditional workflow sizing (trivial tasks -> implement + verify + review; feature/bug tasks -> `tlc-spec-driven` when available).
   - Artifact-only verification (`codedeck diff <id> --stat`, `codedeck logs <id>`), slice integration with max 1 corrective pass on failure, CI check verification when pushing/opening PRs, final `codedeck run --role reviewer --no-worktree` pass over the full scope, and teardown (`codedeck stop` / `codedeck ps`).
   - Host-aware waiting preserved from `SKILL.md` (Claude Code terminal/desktop `run_in_background: true` vs non-waking harnesses).
4. **S4:** When the user only asks for a single worker or status inspection (not orchestration), `/use-codedeck` SHALL NOT enforce Orchestrator Mode restrictions or require loading `references/orchestrator.md`.
5. **S5:** `skills/use-codedeck/SKILL.md` SHALL replace `codedeck doctor` binding discovery notes with `codedeck context --json` (keeping `codedeck doctor` for environment/daemon health) and remove `open <role>` as a recommended interactive path.
6. **S6:** `package.json` `"files"` SHALL include `skills` so `skills/use-codedeck/` ships with the package, and `README.md` SHALL document installation/symlink paths for supported hosts (`~/.claude/skills/`, `~/.agents/skills/`, `~/.codex/skills/`, `~/.config/opencode/skills/`).

### P1: Honest Role Roster in `codedeck setup` & `open` Deprecation Notice

**User Story:** As a user configuring CodeDeck in `codedeck setup`, I want the primary roster to highlight the workers CodeDeck dispatches (`general`, `reviewer`, `auditor`) and clearly state that Orchestrator Policy governs `/use-codedeck` orchestration.

**Acceptance Criteria:**

1. **U1:** `src/web/setup-page.ts` SHALL define `PRIMARY_WORKER_ROLES = ["general", "reviewer", "auditor"]` as the main visible roster table and move `"orchestrator"` into a collapsed optional `<details>` section labeled for headless sub-orchestrator runs (`codedeck run --role orchestrator`), while keeping `"orchestrator"` in `options.roles` passed to `createSetupPageController` so existing `agents.orchestrator` bindings remain editable and valid.
2. **U2:** `src/web/setup-page.ts` SHALL update `Orchestrator policy` copy (and `ROLE_COPY.orchestrator`) to clarify that the policy configures `/use-codedeck` orchestration (and legacy `open`) rather than desktop model selection.
3. **U3:** `codedeck run --role orchestrator` and `codedeck setup --bind orchestrator=...` SHALL continue to work identically.
4. **U4 (Deprecation):** `codedeck open` SHALL print a one-line deprecation notice to stderr pointing to `/use-codedeck` (`codedeck run --role ...` for workers), while preserving its existing launch behavior during P1.

### P2: Retire `codedeck open` & TUI/PTY Chrome (Follow-up Milestone)

**User Story:** As the maintainer of CodeDeck, I want to delete the TUI/PTY wrapper layer cleanly once `/use-codedeck` replaces it in daily use, keeping `codedeck run`, `usage`, `review`, `setup`, and `claude plugin validate --strict plugin/` intact.

**Acceptance Criteria:**

1. **O1 (Shared symbol extraction):** Move `SESSION_ID_PATTERN` out of `src/open/runtime.ts` (e.g. to `src/core/session.ts`) so `src/cli/commands/usage.ts` and `src/cli/commands/usage-backfill.ts` build cleanly without `src/open/`.
2. **O2 (Source & plugin cleanup):** Remove `src/cli/commands/open.ts`, `src/open/`, `plugin/pty-shim.mjs`, `plugin/themes/`, `plugin/statusline.sh`, `plugin/mods/`, `plugin/hooks/register.tsx`, `plugin/hooks/pane-ticker.ts`, `plugin/hooks/pane-toggle.ts`, `plugin/hooks/session-id.sh`, `plugin/hooks/session-name*`, `scripts/{pty,theme,rename}-gate.sh`, and the CI `pty-gate.sh` step; update `plugin/hooks/hooks.json` (remove `modules` / `open`-only hooks) and `plugin/.claude-plugin/plugin.json` (remove `experimental.themes`) so `claude plugin validate --strict plugin/` passes.
3. **O3 (Prompts, tests & backwards compatibility):**
   - Keep `plugin/ultra.md`, `plugin/prompts/roles/{general,reviewer,auditor,orchestrator}.md`, and `plugin/agents/` intact for `codedeck run --role ...`; explicitly decide/retire `open`-only `orchestrator-{read,edit}.md` variants with matching updates to `tests/prompt-layers.test.ts` and `tests/orchestrator-agents.test.ts`.
   - Remove or decouple all `open`-dependent test suites (`tests/open-*.test.ts`, `tests/helpers/open-harness.ts`, `tests/autocompact.test.ts`, `tests/link-watcher.test.ts`, `tests/orchestrator-prose.test.ts`, `tests/statusline.test.ts`, `tests/session-id-hook.test.ts`, `tests/session-name.test.ts`, `tests/hooks/pane-toggle.test.ts`, `tests/mods-agents/*`, and `open` imports in `tests/{prompt-layers,plugin-manifest,setup-cli-contract,run-linkage,session-runtime,windows-compat}.test.ts`).
   - Preserve `origin: "open"` and `session.adopt` / `session.release` (`codedeck done`) handling in daemon/SQLite store for existing historical session rows.

---

## Independent Verification Plan

- **P1:**
  - Unit tests for `codedeck context` (text + `--json` with valid, missing, legacy, and corrupt config; daemon-free execution; non-empty guidance for all 4 presets including `dispatcher`) and updated `tests/doctor-roles.test.ts` (unbound `orchestrator` informational, bound `effort` shown, `orchestrator` policy in JSON).
  - Updated `tests/setup-page.test.ts` verifying `PRIMARY_WORKER_ROLES` leading the table, collapsed optional `orchestrator` section, and updated policy copy.
  - Updated `tests/open-action.test.ts` / CLI contract verifying deprecation stderr notice on `codedeck open`.
  - Manual dogfood check in Claude Desktop / Antigravity invoking `/use-codedeck` with orchestration intent under `Dispatcher` vs `Explorer` policy.
- **P2:**
  - `npm run build`, `npm test`, and `claude plugin validate --strict plugin/` passing cleanly after removal.
