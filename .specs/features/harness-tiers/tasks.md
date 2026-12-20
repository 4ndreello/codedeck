# Harness Tiers Tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Design**: `.specs/features/harness-tiers/design.md`
**Status**: Draft

---

## Test Coverage Matrix

> Gerada a partir do repositório, convenções em `CLAUDE.md` e spec em `.specs/features/harness-tiers/spec.md`. Guidelines encontradas: `CLAUDE.md`, `vitest.config.ts`, `.github/workflows/ci.yml`.

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| ---------- | ------------------ | -------------------- | ---------------- | ----------- |
| Core (`errors`, `events`, `config`, `roles`) | unit | Todas as ramificações; mapeamento 1:1 com ACs e edge cases da spec | `tests/*.test.ts` | `npx vitest run <arquivo>` |
| Drivers e parsers | unit | Fixtures reais de limite (codex, antigravity, opencode), cálculo de `resetsAt`, sem falso positivo em saída comum | `tests/*-driver.test.ts`, `tests/*-parser*.test.ts`, `tests/terminal-synth.test.ts`, `tests/session-runtime.test.ts` | `npx vitest run <arquivo>` |
| Store (`sessions`, `events`, `cooldowns`, `database`) | integration | Schema, dedupe, upsert de cooldown mais tardio, persistência entre conexões | `tests/*store*.test.ts`, `tests/events.test.ts` | `npx vitest run <arquivo>` |
| Daemon (`fallback.ts`, `daemon.ts`) | integration | Via `tests/helpers/daemon-seam.ts`: descida de tier, não terminal durante troca, `stop`/SIGTERM, boot recovery, duplicata codex, cooldown | `tests/daemon-fallback.test.ts`, `tests/daemon-cooldown.test.ts` | `npx vitest run <arquivo>` |
| CLI (`run`, `show`, `logs`, `doctor`, `setup`) | unit | Saída humana e JSON, avisos em stderr, preservação de `fallbacks` | `tests/run-role.test.ts`, `tests/show-tiers.test.ts`, `tests/logs-format.test.ts`, `tests/doctor-roles.test.ts`, `tests/setup-*.test.ts` | `npx vitest run <arquivo>` |
| Web (`sessions-routes`, `runs-page`, `setup-routes`, `setup-page`) | unit | Rotas HTTP, renderização de origem -> atual e `USAGE_LIMIT`, edição e bloqueio de duplicatas | `tests/web-*.test.ts`, `tests/setup-web.test.ts`, `tests/setup-page.test.ts` | `npx vitest run <arquivo>` |
| Tipos / Contratos / Protocolo (`driver.ts`, `protocol.ts`) | none | Checagem de tipos via `tsc --noEmit` | - | `npx tsc --noEmit -p .` |
| Documentação (`README.md`, `docs/protocol.md`, `skills/use-codedeck/SKILL.md`) | none | Conferência de texto e links | - | `git diff --stat` |

## Gate Check Commands

> Comandos escopados conforme `CLAUDE.md` (nunca `npm test` sem escopo).

| Gate Level | When to Use | Command |
| ---------- | ----------- | ------- |
| Quick | Tasks com testes unitários apenas (sem mudança de tipos exportados) | `npx vitest run <arquivo>` |
| Full | Tasks que mudam tipos/contratos ou integração com daemon/store | `npx vitest run <arquivo> && npx tsc --noEmit -p .` |
| Build | Ao concluir uma fase ou em tasks `Tests: none` de tipos | `npx tsc --noEmit -p . && npm run build` |

---

## Execution Plan

As fases executam em ordem estrita. As Fases 1, 2 e 3 entregam todo o **P1 (TIER-01..TIER-13)** completo e demonstrável antes de qualquer tarefa P2 (Fases 4, 5 e 6). Apenas uma task por fase toca `src/daemon/daemon.ts`.

### Phase 1: Taxonomia de limite (`USAGE_LIMIT`)

Base P1 (TIER-01, TIER-02, TIER-03): reconhecer limite de conta com amostras reais de codex, antigravity e opencode, calcular `resetsAt` e garantir `failure` preenchido em todos os caminhos de falha.

```
T1 -> T2
T1 -> T3
T1 -> T4
T1 -> T5
T1 -> T6
T1 -> T7
```

### Phase 2: Config de tiers e aviso no `doctor`

Base P1 (TIER-04, TIER-05, TIER-06) + preservação de `fallbacks` ao salvar bindings (TIER-20).

```
T8 -> T9 -> T10
T8 -> T11
```

### Phase 3: Engine de fallback no daemon

Entrega final do P1 (TIER-07..TIER-13): evento `session.fallback`, lógica pura, rotação de logs com `sourceKey` por geração, recuperação no boot e integração única em `src/daemon/daemon.ts`.

```
T12 -> T13 -> T17 -> T21
T12 -> T14 -> T15 -> T16 -> T21
T12 -> T18 -> T21
T12 -> T19 -> T20 -> T21
T13 -> T21
```

### Phase 4: Cooldown persistente

P2 (TIER-14, TIER-15, TIER-16): tabela SQLite `harness_cooldowns`, store atômico, seleção do tier inicial em `session.create` e aviso em `stderr`.

```
T22 -> T23 -> T24 -> T25
```

### Phase 5: Visibilidade CLI e Web

P2 (TIER-17, TIER-18) + seção `Cooldowns` em `codedeck doctor`.

```
T26 -> T27
T26 -> T28
T26 -> T30 -> T31 -> T32
```

### Phase 6: Edição de tiers no Setup e documentação

P2 (TIER-19, TIER-20) + atualização de documentação de contrato.

```
T33 -> T34 -> T35
```

---

## Task Breakdown

### Phase 1: Taxonomia de limite (`USAGE_LIMIT`)

### T1: Adicionar `USAGE_LIMIT` e `resetsAt` em `classifyFailure`

**What**: Adicionar `USAGE_LIMIT` a `FailureCode`, `resetsAt?: string` a `FailureInfo`, parâmetro opcional `options?: { now?: Date }` em `classifyFailure`, padrões reais de codex/antigravity/opencode e parser de duração `"Resets in ..."` com prioridade abaixo de `STORE_BUSY` e acima de `HARNESS_CRASH_PATTERNS`.
**Where**: `src/core/errors.ts`
**Depends on**: None
**Reuses**: `STORE_BUSY_PATTERN`, `HARNESS_CRASH_PATTERNS`, `exitCodeForOutcome` (`src/core/errors.ts:61-143`)
**Requirement**: TIER-01, TIER-02, TIER-03

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `classifyFailure` retorna `{ code: "USAGE_LIMIT", blame: "infra", retryable: true }` para amostras reais de codex (`"You've hit your usage limit..."`, `"Usage limit reached"`), antigravity (`"Individual quota reached... Resets in 1h57m10s."`, `"Resets in 36m17s."`) e opencode (`"OpenCode Go weekly usage limit reached..."`)
- [x] Nenhum padrão inventado para `claude`, `grok` ou `omp`
- [x] `resetsAt` é ISO 8601 calculado a partir de `options.now` quando há `"Resets in ..."`, e omitido quando não há
- [x] Texto contendo `STORE_BUSY` e limite de conta retorna `STORE_BUSY`
- [x] `exitCodeForOutcome` retorna `3` para `failed` com `USAGE_LIMIT` (`blame: "infra"`)
- [x] Testes adicionados em `tests/failure.test.ts` (cobrir todos os ACs acima)
- [x] Gate passa: `npx vitest run tests/failure.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(errors): Classify USAGE_LIMIT failures with optional resetsAt`

---

### T2: Adicionar fixture de limite e timestamp de evento no parser Antigravity

**What**: Criar `tests/fixtures/antigravity/usage-limit.jsonl` com a amostra real de cota atingida e passar `{ now: new Date(ts) }` para `classifyFailure` nas três chamadas de `src/drivers/antigravity/parser.ts` (usando `obj.timestamp` se presente).
**Where**: `src/drivers/antigravity/parser.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`)
**Requirement**: TIER-01, TIER-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Fixture `tests/fixtures/antigravity/usage-limit.jsonl` contém a amostra real `"Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m10s."`
- [x] `src/drivers/antigravity/parser.ts` (linhas 77, 189, 236) repassa `{ now: new Date(ts) }` para `classifyFailure`
- [x] Mensagem comum de assistente contendo `"Individual quota reached"` não emite `session.failed`
- [x] Caso de teste adicionado em `tests/antigravity-driver.test.ts` validando `USAGE_LIMIT` e `resetsAt` a partir da fixture
- [x] Gate passa: `npx vitest run tests/antigravity-driver.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(antigravity): Pass event timestamp when classifying usage limit`

---

### T3: Adicionar fixture de limite e timestamp de evento no parser OpenCode

**What**: Criar `tests/fixtures/opencode/usage-limit.jsonl` com a amostra real de limite semanal e passar `{ now: new Date(ts) }` para `classifyFailure` em `src/drivers/opencode/parser.ts` (usando `obj.timestamp` se presente).
**Where**: `src/drivers/opencode/parser.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`)
**Requirement**: TIER-01, TIER-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Fixture `tests/fixtures/opencode/usage-limit.jsonl` contém a amostra real `"OpenCode Go weekly usage limit reached..."`
- [x] `src/drivers/opencode/parser.ts` (linha 30) repassa `{ now: new Date(ts) }` para `classifyFailure`
- [x] Saída `text` contendo o texto de limite não emite `session.failed`
- [x] Caso de teste adicionado em `tests/opencode-parser.test.ts` validando `USAGE_LIMIT` sem `resetsAt` a partir da fixture
- [x] Gate passa: `npx vitest run tests/opencode-parser.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(opencode): Classify usage limit errors from event stream`

---

### T4: Classificar `session.failed` no parser Codex

**What**: Preencher o campo `failure` via `classifyFailure(..., { now: new Date(ts) })` nos três pontos de `session.failed` em `src/drivers/codex/parser.ts` (linhas 147-161 e 186-192).
**Where**: `src/drivers/codex/parser.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`), `tests/fixtures/codex/error-turn-failed.jsonl`
**Requirement**: TIER-01, TIER-11

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `turn.completed` com erro/status `failed` e `turn.failed`/`thread.failed` emitem `session.failed` com `failure` estruturado
- [x] Fixture `tests/fixtures/codex/error-turn-failed.jsonl` produz um evento `error` não terminal e um único `session.failed` com `failure.code === "USAGE_LIMIT"` e `blame === "infra"`
- [x] Casos adicionados em `tests/codex-parser-errors.test.ts`
- [x] Gate passa: `npx vitest run tests/codex-parser-errors.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(codex): Populate structured failure on session.failed frames`

---

### T5: Classificar `session.failed` no parser Claude (e Grok)

**What**: Preencher `failure` via `classifyFailure(errorText, obj.exit_code, undefined, { now: new Date(ts) })` no ramo `isError` de `src/drivers/claude/parser.ts:99-106` (Grok reutiliza `parseClaudeLine` em `src/drivers/grok/parser.ts:20-25`).
**Where**: `src/drivers/claude/parser.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`)
**Requirement**: TIER-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `result` com `is_error: true` em Claude e Grok emite `session.failed` com `failure` preenchido
- [x] `tests/grok-driver.test.ts` (e novo teste de erro no parser Claude em `tests/failure.test.ts` ou `tests/events.test.ts`) confirma `failure` sem inventar padrão de `USAGE_LIMIT` para Claude/Grok
- [x] Gate passa: `npx vitest run tests/grok-driver.test.ts tests/failure.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(claude): Populate structured failure on error results`

---

### T6: Repassar timestamp do evento em `synthesizeTerminalEvent`

**What**: Passar `{ now: new Date(ts) }` para `classifyFailure` nas duas emissões de `session.failed` de `src/drivers/terminal.ts` (linhas 50 e 77).
**Where**: `src/drivers/terminal.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`)
**Requirement**: TIER-01, TIER-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `stderr` com mensagem de limite do antigravity (sem frame terminal) sintetiza `session.failed` com `USAGE_LIMIT` e `resetsAt` calculado a partir de `ts`
- [x] Caso adicionado em `tests/terminal-synth.test.ts`
- [x] Gate passa: `npx vitest run tests/terminal-synth.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(drivers): Pass synthesis timestamp to classifyFailure`

---

### T7: Repassar timestamp do evento no driver OMP

**What**: Passar `{ now: new Date(ts) }` para `classifyFailure` nas duas emissões de `session.failed` de `src/drivers/omp/driver.ts` (linhas 26 e 198).
**Where**: `src/drivers/omp/driver.ts`
**Depends on**: T1
**Reuses**: `classifyFailure` (`src/core/errors.ts:92`)
**Requirement**: TIER-01, TIER-02

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `src/drivers/omp/driver.ts` (linhas 26 e 198) passa `{ now: new Date(ts) }` para `classifyFailure`
- [x] Testes em `tests/omp-driver.test.ts` continuam passando com caso cobrindo `failure` preenchido
- [x] Gate passa: `npx vitest run tests/omp-driver.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(omp): Pass event timestamp to classifyFailure`

---

### Phase 2: Config de tiers e aviso no `doctor`

### T8: Adicionar `fallbacks`, `tiers.cooldownMinutes` e `resolveRoleTiers`

**What**: Definir `RoleTier`, `TiersConfig`, adicionar `fallbacks?: RoleTier[]` em `RoleBinding` e `tiers?: TiersConfig` em `CodedeckConfig`, e implementar `resolveRoleTiers` (validação igual a `resolveRoleBinding` + deduplicação por `harness` + `model`) e `resolveCooldownMinutes` (padrão 60).
**Where**: `src/config/config.ts`
**Depends on**: T1
**Reuses**: `resolveRoleBinding`, `isAgentId`, `parseEffort` (`src/config/config.ts:77-95`)
**Requirement**: TIER-04, TIER-05

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `resolveRoleTiers` retorna `[primary, ...fallbacks]` na ordem do arquivo
- [x] Entradas inválidas (harness desconhecido, modelo vazio) são descartadas sem afetar as demais
- [x] `fallbacks` ausente ou não-array retorna `[primary]`
- [x] Entradas que repetem `(harness, model)` de um tier anterior (incluindo o primário) são descartadas
- [x] `resolveCooldownMinutes` retorna `60` por padrão e ignora valores não finitos ou `<= 0`
- [x] Novo arquivo `tests/config-tiers.test.ts` cobre todos os casos acima
- [x] Gate passa: `npx vitest run tests/config-tiers.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(config): Add role fallback tiers and cooldown config resolution`

---

### T9: Preservar `fallbacks` em `buildSetupPlan`

**What**: Em `buildSetupPlan` (`src/config/setup.ts:333-343`), preservar `currentAgents[role].fallbacks` quando `selections.agents[role]` não traz propriedade própria `fallbacks`; quando traz `fallbacks: []`, omitir a chave para limpar a lista.
**Where**: `src/config/setup.ts`
**Depends on**: T8
**Reuses**: `buildSetupPlan` (`src/config/setup.ts:333`)
**Requirement**: TIER-20

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Alterar binding principal sem informar `fallbacks` mantém `fallbacks` existente no `proposedConfig`
- [x] Enviar `fallbacks: []` explicitamente remove `fallbacks` do binding proposto
- [x] Casos adicionados em `tests/setup-plan.test.ts` (e `tests/setup-cli-contract.test.ts` confirma `runSetupBatch` preservando `fallbacks`)
- [x] Gate passa: `npx vitest run tests/setup-plan.test.ts tests/setup-cli-contract.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(setup): Preserve existing role fallbacks when saving bindings`

---

### T10: Preservar `fallbacks` em `collectSelections` do wizard TUI

**What**: Em `collectSelections` (`src/cli/commands/setup.ts:609-613`), copiar `existing?.[role]?.fallbacks` quando o usuário escolhe um novo binding principal para a role.
**Where**: `src/cli/commands/setup.ts`
**Depends on**: T9
**Reuses**: `buildSetupPlan` (`src/config/setup.ts:333`)
**Requirement**: TIER-20

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `collectSelections` mantém `fallbacks` pré-existentes ao substituir harness/modelo de uma role
- [x] Caso adicionado em `tests/setup-wizard.test.ts`
- [x] Gate passa: `npx vitest run tests/setup-wizard.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(setup): Preserve role fallbacks in TUI wizard selections`

---

### T11: Exibir tiers e avisar sobre fallback não detectado em `codedeck doctor`

**What**: Estender `resolveRoleReadiness` com `tiers?: RoleTier[]` (incluído apenas quando `tiers.length > 1` para preservar `tests/doctor-roles.test.ts:37-42`) e atualizar `renderRolesSection` para listar os tiers em ordem e avisar (com role e harness) quando qualquer tier de fallback não estiver em `installedAgents`.
**Where**: `src/cli/commands/doctor.ts`
**Depends on**: T8
**Reuses**: `resolveRoleTiers` (`src/config/config.ts`), `resolveRoleReadiness` (`src/cli/commands/doctor.ts:52-70`)
**Requirement**: TIER-04, TIER-06

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Role com fallbacks mostra a cadeia em ordem na seção `Roles` e no `--json`
- [x] Role sem fallbacks mantém o formato atual de `RoleReadiness` (sem quebrar `tests/doctor-roles.test.ts:37-42`)
- [x] Fallback apontando para harness com `installed: false` emite aviso explícito nomeando a role e o harness
- [x] Testes adicionados em `tests/doctor-roles.test.ts`
- [x] Gate passa: `npx vitest run tests/doctor-roles.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(doctor): Show role tier order and warn on missing fallback harness`

---

### Phase 3: Engine de fallback no daemon

### T12: Adicionar evento `session.fallback`

**What**: Adicionar `"session.fallback"` a `AgentEventType`, declarar `SessionFallbackEvent` (`from`, `to`, `reason: "USAGE_LIMIT" | "COOLDOWN"`, `tier: number`) e incluí-lo na união `AgentEvent` sem torná-lo terminal em `isTerminalEvent`.
**Where**: `src/core/events.ts`
**Depends on**: T8
**Reuses**: `BaseAgentEvent` (`src/core/events.ts:21-31`)
**Requirement**: TIER-10

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `SessionFallbackEvent` exportado e incluído em `AgentEvent`
- [x] `isTerminalEvent` retorna `false` para `session.fallback`
- [x] Caso adicionado em `tests/events.test.ts`
- [x] Gate passa: `npx vitest run tests/events.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(events): Add session.fallback normalized event type`

---

### T13: Criar módulo puro `src/daemon/fallback.ts`

**What**: Implementar funções puras de decisão e composição para fallback e cooldown: `FALLBACK_NOTICE`, `buildFallbackPrompt`, `deriveTierProgress`, `resolveFallbackEffort`, `nextFallbackTier`, `pickStartingTier`, `extractOriginalPrompt` e `findPendingBootFallback`.
**Where**: `src/daemon/fallback.ts`
**Depends on**: T12
**Reuses**: padrão funcional de `src/daemon/auto-resume.ts:3-28`
**Requirement**: TIER-07, TIER-08, TIER-10, TIER-11, TIER-12, TIER-13, TIER-15

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `nextFallbackTier` rejeita `open`, sem role, sem binding, erro não-`USAGE_LIMIT`, `shuttingDown`, `stopRequested` e último tier
- [x] `deriveTierProgress` deriva índice atual, tiers tentados e `usageLimitFallbacks` exclusivamente dos eventos `session.fallback`
- [x] `resolveFallbackEffort` usa `tier.effort ?? sessionEffort` e `undefined` para `opencode`
- [x] `pickStartingTier` pula harnesses em cooldown ativo e retorna índice `0` se todos estiverem em cooldown
- [x] `extractOriginalPrompt` prioriza `raw.rawPrompt` do primeiro `turn.started` e cai para `event.prompt` em sessões legadas
- [x] `findPendingBootFallback` cobre os dois casos de restart (`emit_and_start` e `start_only`)
- [x] Testes unitários criados em `tests/fallback.test.ts` cobrindo todas as funções e edge cases
- [x] Gate passa: `npx vitest run tests/fallback.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(daemon): Add pure fallback and cooldown decision helpers`

---

### T14: Adicionar `logGeneration` em `StartOptions` e `ReattachRequest`

**What**: Adicionar campo opcional `logGeneration?: number` em `StartOptions` e `ReattachRequest` em `src/core/driver.ts`.
**Where**: `src/core/driver.ts`
**Depends on**: T12
**Reuses**: `StartOptions`, `ReattachRequest` (`src/core/driver.ts`)
**Requirement**: TIER-09

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `logGeneration?: number` declarado em `StartOptions` e `ReattachRequest`
- [ ] Gate passa: `npx tsc --noEmit -p . && npm run build`

**Tests**: none
**Gate**: build

**Commit**: `feat(driver): Add optional logGeneration to start and reattach options`

---

### T15: Adicionar `rotateSessionLogs` e prefixo de `sourceKey` por geração em `SessionRuntime`

**What**: Exportar `rotateSessionLogs(sessionId, archiveIndex)` em `src/drivers/session-runtime.ts` (renomeando `<sessionId>.{ndjson,stderr.log,process.json}` para `<sessionId>.tier-<archiveIndex>.*`) e prefixar `sourceKey` com `t${logGeneration}:` quando `logGeneration > 0` em `spawn`/`reattach`.
**Where**: `src/drivers/session-runtime.ts`
**Depends on**: T14
**Reuses**: `sessionLogPaths`, `SessionRuntime` (`src/drivers/session-runtime.ts:49-280`)
**Requirement**: TIER-09, TIER-13

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `rotateSessionLogs` move stdout/stderr/process.json para `.tier-<n>.*` ignorando `ENOENT`
- [x] Com `logGeneration > 0`, `event.sourceKey` usa `t${logGeneration}:${stream}:${offset}:${idx}` sem colidir com `generation === 0`
- [x] Com `logGeneration` ausente ou `0`, `sourceKey` mantém exatamente o formato atual
- [x] Casos adicionados em `tests/session-runtime.test.ts`
- [x] Gate passa: `npx vitest run tests/session-runtime.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(runtime): Rotate logs and namespace sourceKey per tier generation`

---

### T16: Encaminhar `logGeneration` em `SessionDriver`

**What**: Repassar `options.logGeneration` em `SessionDriver.start` e `req.logGeneration` em `SessionDriver.attach` para `SessionRuntime.spawn` / `SessionRuntime.reattach`.
**Where**: `src/drivers/session-driver.ts`
**Depends on**: T15
**Reuses**: `SessionRuntime.spawn`, `SessionRuntime.reattach` (`src/drivers/session-runtime.ts:125-203`)
**Requirement**: TIER-09, TIER-13

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `SessionDriver.start` e `SessionDriver.attach` encaminham `logGeneration`
- [x] Gate passa: `npx vitest run tests/session-driver-sandbox.test.ts tests/session-runtime.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(driver): Forward logGeneration through SessionDriver`

---

### T17: Permitir limpar `nativeSessionId` e `effort` em `SessionUpdate`

**What**: Atualizar o tipo `SessionUpdate` (`src/store/sessions.ts:120-129`) para aceitar `nativeSessionId?: string | null` e `effort?: ReasoningEffort | null` e normalizar `effort` para `null` na linha 300.
**Where**: `src/store/sessions.ts`
**Depends on**: T13
**Reuses**: `SessionStore.update` (`src/store/sessions.ts:271-332`)
**Requirement**: TIER-09

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `sessions.update(id, { nativeSessionId: null, effort: null })` persiste `NULL` no SQLite e retorna `undefined` ao ler de volta
- [x] Caso adicionado em `tests/session-store.test.ts`
- [x] Gate passa: `npx vitest run tests/session-store.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(store): Allow clearing nativeSessionId and effort on tier switch`

---

### T18: Adicionar consultas de histórico de eventos em `EventStore`

**What**: Adicionar `listAll(sessionId)`, `listByType(sessionId, type)` e `listFirstFallbackBySession(sessionIds)` (query única sem N+1) em `src/store/events.ts`.
**Where**: `src/store/events.ts`
**Depends on**: T12
**Reuses**: `EventStore` (`src/store/events.ts:15-73`)
**Requirement**: TIER-10, TIER-11, TIER-17, TIER-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `listAll` retorna todos os eventos em ordem crescente de `sequence`
- [x] `listByType` retorna apenas eventos do tipo pedido em ordem de `sequence`
- [x] `listFirstFallbackBySession` retorna um `Map` com o primeiro `from` de cada sessão em uma única query SQL
- [x] Casos adicionados em `tests/events.test.ts`
- [x] Gate passa: `npx vitest run tests/events.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(store): Add EventStore helpers for fallback history queries`

---

### T19: Adicionar `rawPrompt` em `RunOptions`

**What**: Adicionar campo opcional `rawPrompt?: string` em `RunOptions` (`src/daemon/protocol.ts:31-48`) para que o daemon recupere o prompt original sem duplicar o prefixo da role no fallback.
**Where**: `src/daemon/protocol.ts`
**Depends on**: T12
**Reuses**: `RunOptions` (`src/daemon/protocol.ts:31-48`)
**Requirement**: TIER-08

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `RunOptions` inclui `rawPrompt?: string`
- [ ] Gate passa: `npx tsc --noEmit -p . && npm run build`

**Tests**: none
**Gate**: build

**Commit**: `feat(protocol): Add optional rawPrompt to session.create options`

---

### T20: Enviar `rawPrompt` em `codedeck run`

**What**: Incluir `rawPrompt: prompt` no payload `session.create` em `src/cli/commands/run.ts:199-215`.
**Where**: `src/cli/commands/run.ts`
**Depends on**: T19
**Reuses**: `registerRunCommand` (`src/cli/commands/run.ts:27-220`)
**Requirement**: TIER-08

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `session.create` recebe tanto `prompt: rolePrompt` quanto `rawPrompt: prompt`
- [x] Caso adicionado em `tests/run-role.test.ts`
- [x] Gate passa: `npx vitest run tests/run-role.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(cli): Send rawPrompt in run session.create requests`

---

### T21: Integrar engine de fallback, `stop`/SIGTERM e boot recovery no daemon

**What**: Integrar em `src/daemon/daemon.ts` o salvamento de `rawPrompt` no `raw` do primeiro `turn.started`, interceptação de `session.failed` com `USAGE_LIMIT` em `persistDriverEvent`/`attachDriverEvents` sem broadcast terminal nem status `failed`, `executeFallback` (rotação de log, reset de `nativeSessionId`/offsets, `resolveRolePrompt` + `buildFallbackPrompt`, `fallbackInFlight`/`cancellingFallback` para `stop` e `SIGTERM`), enriquecimento de `failure.detail` no último tier, preenchimento defensivo de `last.failure` na linha 1942 e `revivePendingFallbacks` em `recover()`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T13, T16, T17, T18, T20
**Reuses**: `src/daemon/fallback.ts`, `rotateSessionLogs`, `resolveRolePrompt`, `reviveStoreBusyFailures`
**Requirement**: TIER-07, TIER-08, TIER-09, TIER-10, TIER-11, TIER-12, TIER-13

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Sessão `run --role` que falha com `USAGE_LIMIT` desce para o próximo tier mantendo `id`, `runId`, `parentId`, `role`, `name` e diretório de trabalho (`worktree || cwd`), sem ficar terminal nem enviar `done` aos subscribers
- [x] Novo tier recebe `resolveRolePrompt` + `buildFallbackPrompt` com `rawPrompt`, atualiza `agent`/`model`/`effort`, reseta `nativeSessionId` e offsets, rotaciona logs e grava `session.fallback`
- [x] Último tier falhando com `USAGE_LIMIT` termina `failed` com tiers tentados em `failure.detail`; falha diferente de `USAGE_LIMIT` (incluindo `SPAWN_FAILED`) não desce de tier
- [x] Sessão `origin: open`, sem role ou sem binding nunca sofre fallback
- [x] `error` seguido de `turn.failed` do Codex desce apenas um tier
- [x] `send` após fallback usa o harness em que a sessão terminou
- [x] `stop` durante a troca cancela e fecha `stopped`; `SIGTERM` fecha `interrupted` com `SHUTDOWN`
- [x] `recover()` retoma fallback pendente (`emit_and_start` e `start_only`) sem repetir tier
- [x] Novo arquivo `tests/daemon-fallback.test.ts` (usando `tests/helpers/daemon-seam.ts`) cobre todos os critérios TIER-07..TIER-13
- [x] Gate passa: `npx vitest run tests/daemon-fallback.test.ts tests/daemon-store-busy.test.ts tests/daemon-heal-store-busy.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Add automatic harness tier fallback on USAGE_LIMIT`

---

### Phase 4: Cooldown persistente

### T22: Criar tabela `harness_cooldowns` no schema SQLite

**What**: Adicionar `CREATE TABLE IF NOT EXISTS harness_cooldowns (harness TEXT PRIMARY KEY, until TEXT NOT NULL, reason TEXT, updated_at TEXT NOT NULL)` em `Database.migrate()` (`src/store/database.ts:36-149`).
**Where**: `src/store/database.ts`
**Depends on**: T21
**Reuses**: `Database.migrate` (`src/store/database.ts:36`)
**Requirement**: TIER-14, TIER-16

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Banco novo e banco existente ganham a tabela `harness_cooldowns` de forma idempotente
- [x] Caso adicionado em `tests/power-database.test.ts`
- [x] Gate passa: `npx vitest run tests/power-database.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(store): Add harness_cooldowns SQLite table`

---

### T23: Criar `CooldownStore` em `src/store/cooldowns.ts`

**What**: Implementar `CooldownStore` com `set(harness, until, reason?)` (upsert mantendo o `until` mais tardio), `listActive(now?)` e `clear(harness)`.
**Where**: `src/store/cooldowns.ts`
**Depends on**: T22
**Reuses**: padrão de store em `src/store/claims.ts`
**Requirement**: TIER-14, TIER-16

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `set` mantém o `until` mais tardio quando chamado duas vezes com horários diferentes
- [x] `listActive` oculta cooldowns expirados (`until <= now`) e sobrevive ao fechamento/reabertura do banco
- [x] `clear` remove o cooldown do harness imediatamente
- [x] Novo arquivo `tests/cooldown-store.test.ts` cobre todos os comportamentos acima
- [x] Gate passa: `npx vitest run tests/cooldown-store.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(store): Implement persistent CooldownStore with latest-wins upsert`

---

### T24: Integrar cooldown no daemon (`USAGE_LIMIT`, `completed`, `session.create`, `doctor`)

**What**: Instanciar `CooldownStore` em `Daemon`; marcar cooldown em `USAGE_LIMIT` (`resetsAt` ou `now + resolveCooldownMinutes(cfg)`); limpar em `session.completed`; em `session.create` usar `pickStartingTier`, gravar `session.fallback` com `reason: "COOLDOWN"` e devolver `skippedTiers`; incluir `cooldowns` no handler `doctor`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T23
**Reuses**: `CooldownStore`, `pickStartingTier`, `resolveCooldownMinutes`
**Requirement**: TIER-14, TIER-15, TIER-16

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] `USAGE_LIMIT` marca cooldown até `resetsAt` (ou `now + tiers.cooldownMinutes`, padrão 60) mesmo sem fallback
- [x] Dois workers batendo no limite simultaneamente deixam o `until` mais tardio
- [x] `session.completed` num harness limpa o cooldown dele
- [x] `session.create` de role pula harnesses em cooldown, grava `session.fallback` com `reason: "COOLDOWN"` e devolve `skippedTiers`; se todos estiverem em cooldown, começa pelo principal
- [x] Handler `doctor` inclui `cooldowns` ativos
- [x] Novo arquivo `tests/daemon-cooldown.test.ts` cobre todos os ACs TIER-14..TIER-16
- [x] Gate passa: `npx vitest run tests/daemon-cooldown.test.ts tests/daemon-fallback.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Enforce persistent harness cooldowns across runs`

---

### T25: Imprimir harnesses pulados por cooldown em `stderr` no `codedeck run`

**What**: Ler `result.skippedTiers` na resposta de `session.create` em `src/cli/commands/run.ts:219-236` e imprimir em `stderr` cada harness pulado e o horário de fim do cooldown.
**Where**: `src/cli/commands/run.ts`
**Depends on**: T24
**Reuses**: padrão de avisos `console.error` em `src/cli/commands/run.ts:71-89`
**Requirement**: TIER-15

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Com `skippedTiers` não vazio, `codedeck run` escreve em `stderr` o harness pulado e o `until` (sem poluir `stdout` em `--json`)
- [x] Caso adicionado em `tests/run-role.test.ts`
- [x] Gate passa: `npx vitest run tests/run-role.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(cli): Print skipped cooldown harnesses on stderr in run`

---

### Phase 5: Visibilidade CLI e Web

### T26: Expor `fallbacks` em `session.get` e `originAgent` em `session.list` no daemon

**What**: No handler `session.get` (`src/daemon/daemon.ts:1135-1147`), incluir `fallbacks` via `events.listByType(s.id, "session.fallback")`. No handler `session.list` (`src/daemon/daemon.ts:1126-1133`), enriquecer cada sessão com `originAgent` usando uma única consulta `events.listFirstFallbackBySession`.
**Where**: `src/daemon/daemon.ts`
**Depends on**: T24
**Reuses**: `EventStore.listByType`, `EventStore.listFirstFallbackBySession` (`src/store/events.ts`), padrão `withLiveStatus` (`src/daemon/daemon.ts:65`)
**Requirement**: TIER-17, TIER-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `session.get` devolve `fallbacks` em ordem mesmo quando a sessão tem mais de 10 eventos
- [ ] `session.list` inclui `originAgent` nas sessões que tiveram `session.fallback`, em uma única query
- [ ] Testes adicionados em `tests/daemon-fallback.test.ts`
- [ ] Gate passa: `npx vitest run tests/daemon-fallback.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

**Commit**: `feat(daemon): Expose fallback history in session.get and session.list`

---

### T27: Exibir caminho de tiers em `codedeck show`

**What**: Renderizar bloco `Tiers` na saída humana de `src/cli/commands/show.ts` listando cada troca de `result.fallbacks` em ordem com motivo (`USAGE_LIMIT` / `COOLDOWN`), mantendo `result.fallbacks` em `--json`.
**Where**: `src/cli/commands/show.ts`
**Depends on**: T26
**Reuses**: `formatShowJson` (`src/cli/commands/show.ts:5-7`)
**Requirement**: TIER-17

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Sessão com `fallbacks` mostra cada par `from -> to` e o motivo na saída humana e no `--json`
- [ ] Sessão sem `fallbacks` mantém a saída inalterada
- [ ] Novo arquivo `tests/show-tiers.test.ts` cobre ambos os casos
- [ ] Gate passa: `npx vitest run tests/show-tiers.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(cli): Display tier fallback path in codedeck show`

---

### T28: Formatar `session.fallback` em `codedeck logs`

**What**: Adicionar `case "session.fallback":` em `formatEvent` (`src/cli/commands/logs.ts:4-40`).
**Where**: `src/cli/commands/logs.ts`
**Depends on**: T26
**Reuses**: `formatEvent` (`src/cli/commands/logs.ts:4`)
**Requirement**: TIER-17

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `formatEvent` formata `session.fallback` com `tier`, `from`, `to` e `reason`
- [ ] Caso adicionado em `tests/logs-format.test.ts`
- [ ] Gate passa: `npx vitest run tests/logs-format.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(cli): Format session.fallback events in codedeck logs`

---

### T29: Exibir cooldowns ativos em `codedeck doctor`

**What**: Adicionar `renderCooldownsSection` em `src/cli/commands/doctor.ts` e incluir `cooldowns` na saída JSON e humana quando `result.cooldowns?.length > 0`.
**Where**: `src/cli/commands/doctor.ts`
**Depends on**: T24
**Reuses**: `renderPowerSection`, `renderRolesSection` (`src/cli/commands/doctor.ts:37-70`)
**Requirement**: TIER-14, TIER-16

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Com cooldowns ativos, `doctor` exibe cada harness e seu horário `until`
- [ ] Sem cooldowns ativos, saída humana não ganha seção vazia
- [ ] Testes adicionados em `tests/doctor-roles.test.ts`
- [ ] Gate passa: `npx vitest run tests/doctor-roles.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(doctor): Report active harness cooldowns`

---

### T30: Expor `originAgent`, `failure` e linha `fallback` em `sessions-routes.ts`

**What**: Estender `SessionNode` com `originAgent` e `failure`, adicionar `case "session.fallback":` em `describeEvent` e rotular `USAGE_LIMIT` como `"Account limit reached"` (com `resetsAt` se existir) em `describeActivity` (`src/web/sessions-routes.ts`).
**Where**: `src/web/sessions-routes.ts`
**Depends on**: T26
**Reuses**: `describeEvent`, `describeActivity`, `toNode` (`src/web/sessions-routes.ts:105-202`)
**Requirement**: TIER-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `SessionNode` inclui `originAgent` e `failure` (incluindo `resetsAt`)
- [ ] `describeEvent` gera linha `fallback` legível com `from`, `to` e `reason`
- [ ] `describeActivity` mostra `"Account limit reached"` (e `resetsAt` quando presente) para `USAGE_LIMIT`
- [ ] Testes adicionados em `tests/web-sessions-routes.test.ts`
- [ ] Gate passa: `npx vitest run tests/web-sessions-routes.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Expose fallback origin and account limit metadata in sessions API`

---

### T31: Mapear ícone de evento `fallback` em `console-client.ts`

**What**: Adicionar mapeamento para `name === "fallback"` em `eventIcon` (`src/web/console-client.ts:86-93`) usando um ícone já presente em `ICON_PATHS`.
**Where**: `src/web/console-client.ts`
**Depends on**: T30
**Reuses**: `eventIcon` (`src/web/console-client.ts:86`), `ICON_PATHS` (`src/web/icons.ts`)
**Requirement**: TIER-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `eventIcon("fallback")` retorna ícone válido de `ICON_PATHS` (ex.: `"flow"` ou `"retry"`)
- [ ] Gate passa: `npx vitest run tests/web-icons.test.ts tests/web-runs-page.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Map fallback event kind to console icon`

---

### T32: Renderizar origem -> atual e `USAGE_LIMIT` com `resetsAt` em `runs-page.ts`

**What**: Na linha do worker (`tree`, `src/web/runs-page.ts:153`), exibir `${originAgent} → ${agent}` quando `originAgent && originAgent !== agent`; no detalhe (`workerDetail`, `src/web/runs-page.ts:172-180`), exibir rótulo `"Account limit"` e `resetsAt` quando `node.failure?.code === "USAGE_LIMIT"`.
**Where**: `src/web/runs-page.ts`
**Depends on**: T31
**Reuses**: `who`, `metaItem`, `RUNS_PAGE_SCRIPT` (`src/web/runs-page.ts`)
**Requirement**: TIER-18

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Worker que desceu de tier mostra harness de origem e atual (ex.: `"claude → opencode"`) na lista
- [ ] Detalhe de falha `USAGE_LIMIT` exibe `"Account limit"` e `resetsAt` quando presente
- [ ] Testes adicionados em `tests/web-runs-page.test.ts`
- [ ] Gate passa: `npx vitest run tests/web-runs-page.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Show fallback path and account limit reset in Runs page`

---

### Phase 6: Edição de tiers no Setup e documentação

### T33: Aceitar e validar `fallbacks` em `setup-routes.ts`

**What**: Permitir `"fallbacks"` em `isRoleBinding` (`src/web/setup-routes.ts:227-238`), validar itens (`isAgentId`, `MODEL_PATTERN`, `REASONING_EFFORTS`), recusar com HTTP 422 pares `(harness, model)` duplicados na mesma role e incluir fallbacks alterados em `changedBindings` (`src/web/setup-routes.ts:296-308`).
**Where**: `src/web/setup-routes.ts`
**Depends on**: T9
**Reuses**: `isRoleBinding`, `isSetupSelection`, `changedBindings` (`src/web/setup-routes.ts:227-308`)
**Requirement**: TIER-19

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `POST /api/setup/apply` salva `agents.<role>.fallbacks` na ordem enviada
- [ ] `POST /api/setup/apply` e `dry-run` recusam (422) duplicata entre primário e fallback ou entre dois fallbacks, apontando a linha repetida
- [ ] Remover todos os fallbacks (`fallbacks: []`) remove a chave do arquivo salvo
- [ ] Testes adicionados em `tests/setup-web.test.ts`
- [ ] Gate passa: `npx vitest run tests/setup-web.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Validate and persist role fallbacks in setup routes`

---

### T34: Adicionar edição ordenada de fallbacks na página Setup

**What**: Estender `setup-page.ts` (`SetupDraftBinding`, `SetupRoleFormValue`, `savedDraft`, `roleChanged`, `buildSetupSelection`, `renderRoleRow`, `update`, `onClick`) para adicionar, remover e reordenar fallbacks por role reutilizando o picker e o estilo visual existentes, destacando duplicatas e bloqueando salvar até corrigir.
**Where**: `src/web/setup-page.ts`
**Depends on**: T33
**Reuses**: picker existente (`ui.pickerRole`), classes `r-row`, `model-trigger`, `tag warn`, `icon-btn` (`src/web/setup-page.ts:810-1626`)
**Requirement**: TIER-19

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Usuário consegue adicionar, remover e mover fallbacks para cima/baixo na role e salvar na ordem exibida
- [ ] Escolher `(harness, model)` duplicado em outro tier da role marca a linha repetida e bloqueia `setup-review`/`setup-apply`
- [ ] Remover o último fallback envia `fallbacks: []` quando havia fallbacks salvos
- [ ] Testes adicionados em `tests/setup-page.test.ts`
- [ ] Gate passa: `npx vitest run tests/setup-page.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(web): Add fallback tier editor to Setup page`

---

### T35: Atualizar documentação de contrato e skill

**What**: Documentar `USAGE_LIMIT` (e `resetsAt`), tabela de exit codes atualizada, chaves `agents.<role>.fallbacks` e `tiers.cooldownMinutes`, evento `session.fallback`, `rawPrompt`, `skippedTiers`, `fallbacks` em `session.get`, `originAgent` em `session.list` e `cooldowns` em `doctor`.
**Where**: `README.md`, `docs/protocol.md`, `skills/use-codedeck/SKILL.md`
**Depends on**: T34
**Reuses**: seções existentes `Agent contract`, `Exit codes`, `Protocolo IPC` e `Completion contract`
**Requirement**: TIER-01, TIER-03, TIER-04, TIER-10, TIER-14, TIER-15

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `README.md` documenta `USAGE_LIMIT`, `agents.<role>.fallbacks`, `tiers.cooldownMinutes` e `session.fallback`
- [ ] `docs/protocol.md` documenta `rawPrompt`, `skippedTiers`, `session.fallback`, `fallbacks` em `session.get`, `originAgent` em `session.list` e `cooldowns` em `doctor`
- [ ] `skills/use-codedeck/SKILL.md` explica que `USAGE_LIMIT` sai com código 3 e é tratado automaticamente quando há fallbacks configurados
- [ ] Checagem de texto: `tests/web-host-docs.test.ts` continua passando (se afetado, verificar) e `git diff --stat` mostra apenas os três arquivos de doc
- [ ] Gate passa: `npx vitest run tests/web-host-docs.test.ts`

**Tests**: none
**Gate**: quick

**Commit**: `docs: Document USAGE_LIMIT, role fallbacks and cooldown protocol`

---

## Phase Execution Map

```
Phase 1:
T1 -> T2
T1 -> T3
T1 -> T4
T1 -> T5
T1 -> T6
T1 -> T7

Phase 2:
T8 -> T9 -> T10
T8 -> T11

Phase 3:
T12 -> T13 -> T17 -> T21
T12 -> T14 -> T15 -> T16 -> T21
T12 -> T18 -> T21
T12 -> T19 -> T20 -> T21
T13 -> T21

Phase 4:
T22 -> T23 -> T24 -> T25

Phase 5:
T26 -> T27
T26 -> T28
T26 -> T30 -> T31 -> T32

Phase 6:
T33 -> T34 -> T35
```

---

## Task Granularity Check

| Task | Scope | Status |
| ---- | ----- | ------ |
| T1..T34 | 1 arquivo de produção por task (+ seu teste co-localizado) | ✅ Granular |
| T35 | 3 arquivos de documentação exigidos como task final única | ✅ Granular (exceção explícita do escopo) |

---

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| ---- | ---------------------- | ------------- | ------ |
| T1 | None | raiz Fase 1 | ✅ Match |
| T2 | T1 | T1 -> T2 | ✅ Match |
| T3 | T1 | T1 -> T3 | ✅ Match |
| T4 | T1 | T1 -> T4 | ✅ Match |
| T5 | T1 | T1 -> T5 | ✅ Match |
| T6 | T1 | T1 -> T6 | ✅ Match |
| T7 | T1 | T1 -> T7 | ✅ Match |
| T8 | T1 (cross-phase) | raiz Fase 2 | ✅ Match |
| T9 | T8 | T8 -> T9 | ✅ Match |
| T10 | T9 | T9 -> T10 | ✅ Match |
| T11 | T8 | T8 -> T11 | ✅ Match |
| T12 | T8 (cross-phase) | raiz Fase 3 | ✅ Match |
| T13 | T12 | T12 -> T13 | ✅ Match |
| T14 | T12 | T12 -> T14 | ✅ Match |
| T15 | T14 | T14 -> T15 | ✅ Match |
| T16 | T15 | T15 -> T16 | ✅ Match |
| T17 | T13 | T13 -> T17 | ✅ Match |
| T18 | T12 | T12 -> T18 | ✅ Match |
| T19 | T12 | T12 -> T19 | ✅ Match |
| T20 | T19 | T19 -> T20 | ✅ Match |
| T21 | T13, T16, T17, T18, T20 | T13/T16/T17/T18/T20 -> T21 | ✅ Match |
| T22 | T21 (cross-phase) | raiz Fase 4 | ✅ Match |
| T23 | T22 | T22 -> T23 | ✅ Match |
| T24 | T23 | T23 -> T24 | ✅ Match |
| T25 | T24 | T24 -> T25 | ✅ Match |
| T26 | T24 (cross-phase) | raiz Fase 5 | ✅ Match |
| T27 | T26 | T26 -> T27 | ✅ Match |
| T28 | T26 | T26 -> T28 | ✅ Match |
| T29 | T24 (cross-phase) | raiz independente Fase 5 | ✅ Match |
| T30 | T26 | T26 -> T30 | ✅ Match |
| T31 | T30 | T30 -> T31 | ✅ Match |
| T32 | T31 | T31 -> T32 | ✅ Match |
| T33 | T9 (cross-phase) | raiz Fase 6 | ✅ Match |
| T34 | T33 | T33 -> T34 | ✅ Match |
| T35 | T34 | T34 -> T35 | ✅ Match |

---

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| ---- | --------------------------- | --------------- | --------- | ------ |
| T1: `src/core/errors.ts` | Core | unit | unit | ✅ OK |
| T2: `src/drivers/antigravity/parser.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T3: `src/drivers/opencode/parser.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T4: `src/drivers/codex/parser.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T5: `src/drivers/claude/parser.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T6: `src/drivers/terminal.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T7: `src/drivers/omp/driver.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T8: `src/config/config.ts` | Core | unit | unit | ✅ OK |
| T9: `src/config/setup.ts` | Core | unit | unit | ✅ OK |
| T10: `src/cli/commands/setup.ts` | CLI | unit | unit | ✅ OK |
| T11: `src/cli/commands/doctor.ts` | CLI | unit | unit | ✅ OK |
| T12: `src/core/events.ts` | Core | unit | unit | ✅ OK |
| T13: `src/daemon/fallback.ts` | Daemon | unit | unit | ✅ OK |
| T14: `src/core/driver.ts` | Tipos / Contratos / Protocolo | none | none | ✅ OK |
| T15: `src/drivers/session-runtime.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T16: `src/drivers/session-driver.ts` | Drivers e parsers | unit | unit | ✅ OK |
| T17: `src/store/sessions.ts` | Store | integration | integration | ✅ OK |
| T18: `src/store/events.ts` | Store | integration | integration | ✅ OK |
| T19: `src/daemon/protocol.ts` | Tipos / Contratos / Protocolo | none | none | ✅ OK |
| T20: `src/cli/commands/run.ts` | CLI | unit | unit | ✅ OK |
| T21: `src/daemon/daemon.ts` | Daemon | integration | integration | ✅ OK |
| T22: `src/store/database.ts` | Store | integration | integration | ✅ OK |
| T23: `src/store/cooldowns.ts` | Store | integration | integration | ✅ OK |
| T24: `src/daemon/daemon.ts` | Daemon | integration | integration | ✅ OK |
| T25: `src/cli/commands/run.ts` | CLI | unit | unit | ✅ OK |
| T26: `src/daemon/daemon.ts` | Daemon | integration | integration | ✅ OK |
| T27: `src/cli/commands/show.ts` | CLI | unit | unit | ✅ OK |
| T28: `src/cli/commands/logs.ts` | CLI | unit | unit | ✅ OK |
| T29: `src/cli/commands/doctor.ts` | CLI | unit | unit | ✅ OK |
| T30: `src/web/sessions-routes.ts` | Web | unit | unit | ✅ OK |
| T31: `src/web/console-client.ts` | Web | unit | unit | ✅ OK |
| T32: `src/web/runs-page.ts` | Web | unit | unit | ✅ OK |
| T33: `src/web/setup-routes.ts` | Web | unit | unit | ✅ OK |
| T34: `src/web/setup-page.ts` | Web | unit | unit | ✅ OK |
| T35: docs | Documentação | none | none | ✅ OK |

---

### Phase 7: Teto de tiers (adicionada durante a execução)

### T36: Limitar a role a 3 tiers em `resolveRoleTiers` e avisar no `doctor`

**What**: `resolveRoleTiers` devolve no máximo 3 tiers (principal + 2 fallbacks válidos e distintos, na ordem do arquivo). Exportar a constante `MAX_ROLE_TIERS = 3` e uma função que lista as entradas válidas descartadas pelo teto. `codedeck doctor` lista um aviso por role com cada harness e modelo ignorado.
**Where**: `src/config/config.ts`
**Depends on**: T11
**Reuses**: `resolveRoleTiers` (`src/config/config.ts`), seção de tiers de `src/cli/commands/doctor.ts`
**Requirement**: TIER-21

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [x] Binding com 4 fallbacks válidos e distintos resolve exatamente 3 tiers: o principal e os 2 primeiros fallbacks
- [x] Entradas inválidas ou repetidas não contam para o teto (principal + 1 inválido + 2 válidos resolve 3 tiers)
- [x] `codedeck doctor` (humano e `--json`) avisa a role e cada harness e modelo ignorado pelo teto; sem excedente não há aviso
- [x] Gate passa: `npx vitest run tests/config-tiers.test.ts tests/doctor-roles.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

**Commit**: `feat(config): Cap role tiers at three`

