# Usage Limit Retry Tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Design**: `.specs/features/usage-limit-retry/design.md`
**Status**: Approved

---

## Test Coverage Matrix

> Guidelines encontradas: `CLAUDE.md`, `vitest.config.ts`, `.github/workflows/ci.yml`.

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| ---------- | ------------------ | -------------------- | ---------------- | ----------- |
| Drivers e parsers | unit | Fixtures reais de limite e de não limite | `tests/*-driver.test.ts` | `npx vitest run <arquivo>` |
| Core (`quota`, `events`, `session`, `config`) | unit | Todas as ramificações; 1:1 com os ACs | `tests/*.test.ts` | `npx vitest run <arquivo>` |
| Store (`cooldowns`, `sessions`, `database`) | integration | Schema, migração, escopo, limpeza de `retry_at` | `tests/*store*.test.ts` | `npx vitest run <arquivo>` |
| Daemon (`limit-retry.ts`) | unit | Planejamento, piso, teto, relógio falso | `tests/limit-retry.test.ts` | `npx vitest run <arquivo>` |
| Daemon (`daemon.ts`) | integration | Via `tests/helpers/daemon-seam.ts`: espera, retomada, stop, send, boot, shutdown | `tests/daemon-limit-retry.test.ts` | `npx vitest run <arquivo>` |
| CLI e Web | unit | Saída humana e JSON com a sessão em espera | `tests/*.test.ts` | `npx vitest run <arquivo>` |
| Documentação | none | Conferência de texto | - | `git diff --stat` |

## Gate Check Commands

| Gate Level | When to Use | Command |
| ---------- | ----------- | ------- |
| Quick | Só testes unitários | `npx vitest run <arquivo>` |
| Full | Muda tipos, daemon ou store | `npx vitest run <arquivo> && npx tsc --noEmit -p .` |
| Build | Fim de fase | `npm run build && npx vitest run` |

---

## Execution Plan

### Phase 1: Horário do reset

```
T1    T2    T3
```

### Phase 2: Cooldown por provider

```
T4 -> T5 -> T6
```

### Phase 3: Espera e retomada

```
T7 -> T10
T8 -> T10
T9 -> T10
T10 -> T11 -> T12
```

### Phase 4: Visibilidade e documentação

```
T13 -> T15
T14 -> T15
```

---

## Task Breakdown

### T1: Classificar limite do claude pelo frame estruturado

**What**: Parser com estado que lembra o `rate_limit_event` e classifica o `result` como `USAGE_LIMIT` com `resetsAt`
**Where**: `src/drivers/claude/parser.ts`
**Depends on**: None
**Reuses**: estado por sessão de `src/drivers/antigravity/driver.ts`
**Requirement**: LIMIT-16

**Done when**:

- [x] Fixtures capturadas do `claude` 2.1.358 (limite de conta e 429 temporário)
- [x] Limite vira `USAGE_LIMIT` com `resetsAt`; 429 temporário não
- [x] Estado não vaza entre rodadas nem entre sessões
- [x] Gate passa: `npx vitest run tests/claude-driver.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

### T2: Ler `retry-after` do frame de erro do opencode

**What**: `resetsAt` a partir do header, em segundos ou data HTTP, só quando a falha é `USAGE_LIMIT`
**Where**: `src/drivers/opencode/parser.ts`
**Depends on**: None
**Reuses**: `classifyFailure`
**Requirement**: LIMIT-17

**Done when**:

- [x] Segundos, data HTTP, valor inválido e header ausente cobertos
- [x] Gate passa: `npx vitest run tests/opencode-driver.test.ts`

**Tests**: unit
**Gate**: quick

### T3: Reset da janela esgotada do codex

**What**: `codexLimitReset(quota, now)`: reset futuro mais tardio entre as janelas com 100% de uso
**Where**: `src/core/quota.ts`
**Depends on**: None
**Reuses**: `readCodexQuota`
**Requirement**: LIMIT-18

**Done when**:

- [x] Nenhuma, uma e duas janelas esgotadas, e reset passado, cobertos
- [x] Gate passa: `npx vitest run tests/quota.test.ts`

**Tests**: unit
**Gate**: quick

### T4: Cooldown com provider no store

**What**: `cooldownProvider`, tabela `provider_cooldowns`, movimento das linhas antigas, `set`/`clear`/`listActive` com escopo
**Where**: `src/store/cooldowns.ts`
**Depends on**: None
**Reuses**: upsert do mais tardio que já existe
**Requirement**: LIMIT-13, LIMIT-14

**Done when**:

- [x] Banco com `harness_cooldowns` preenchida mantém o cooldown, e um `clear` posterior não o ressuscita
- [x] Gate passa: `npx vitest run tests/cooldown-store.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

### T5: Daemon e escolha de tier por provider

**What**: `pickStartingTier` compara escopo; o daemon grava e limpa cooldown no escopo do modelo
**Where**: `src/daemon/fallback.ts`
**Depends on**: T4
**Reuses**: `pickStartingTier`
**Requirement**: LIMIT-13

**Done when**:

- [x] Limite em `opencode-go/*` não pula `openrouter/*`; harness inteiro ainda pula
- [x] Gate passa: `npx vitest run tests/fallback.test.ts tests/daemon-cooldown.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

### T6: Provider em `doctor`, `run` e barra lateral

**What**: Mostrar `opencode (opencode-go)` e expor `provider` no JSON
**Where**: `src/cli/commands/doctor.ts`
**Depends on**: T5
**Reuses**: render de cooldown atual
**Requirement**: LIMIT-15

**Done when**:

- [x] Saída humana e JSON cobertas; a barra lateral fica com o cooldown mais tardio do harness
- [x] Gate passa: `npx vitest run tests/doctor tests/quota.test.ts tests/web-shell`

**Tests**: unit
**Gate**: full

### T7: Config `limitRetry`

**What**: `resolveLimitRetry(config)` com `enabled` (padrão `true`) e `maxWaitHours` (padrão 12)
**Where**: `src/config/config.ts`
**Depends on**: None
**Reuses**: `resolveCooldownMinutes`
**Requirement**: LIMIT-05, LIMIT-07

**Done when**:

- [x] Ausente, desligado, válido e inválidos cobertos
- [x] Gate passa: `npx vitest run tests/config-tiers.test.ts`

**Tests**: unit
**Gate**: quick

### T8: Evento `session.waiting` no contrato v1

**What**: Tipo, campos obrigatórios, teste de contrato e `docs/events.md`
**Where**: `src/core/events.ts`
**Depends on**: None
**Reuses**: `SessionFallbackEvent`
**Requirement**: LIMIT-01, LIMIT-21

**Done when**:

- [x] `EVENT_SCHEMA_VERSION` continua 1
- [x] Gate passa: `npx vitest run tests/event-contract-v1.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

### T9: `retryAt` na sessão

**What**: Coluna `retry_at`, leitura, escrita, limpeza em status terminal, `listWaiting`, `nextRetryAt`, `isWaitingOnLimit`
**Where**: `src/store/sessions.ts`
**Depends on**: None
**Reuses**: `pending_at`
**Requirement**: LIMIT-01, LIMIT-11

**Done when**:

- [x] Todo status terminal apaga `retry_at`; banco antigo ganha a coluna
- [x] Gate passa: `npx vitest run tests/session-store.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

### T10: Planejador e timer

**What**: `limit-retry.ts` com sequência, piso, teto, decisão de retomada, prompt e `LimitRetryScheduler`
**Where**: `src/daemon/limit-retry.ts`
**Depends on**: T7, T8, T9
**Reuses**: `deriveTierProgress`, `RoleTier`
**Requirement**: LIMIT-02, LIMIT-04, LIMIT-05, LIMIT-06, LIMIT-08, LIMIT-10

**Done when**:

- [x] Reset + 1s exato; piso 1, 2, 4... 60; teto; sequência zera com `tool.started` e com `send`
- [x] Timer com relógio falso: dispara no instante, e em até 30s depois de um salto de relógio
- [x] Gate passa: `npx vitest run tests/limit-retry.test.ts && npx tsc --noEmit -p .`

**Tests**: unit
**Gate**: full

### T11: Entrar na espera e retomar no daemon

**What**: `persistDriverEvent`, `attachDriverEvents`, `retryAfterLimit` e `mode: "restart"` em `executeFallback`
**Where**: `src/daemon/daemon.ts`
**Depends on**: T10
**Reuses**: `executeFallback`, `runResumeTurn`
**Requirement**: LIMIT-01, LIMIT-02, LIMIT-03, LIMIT-04, LIMIT-05, LIMIT-06, LIMIT-07, LIMIT-08, LIMIT-18

**Done when**:

- [ ] Espera, retomada, recomeço sem id nativo, troca de tier, nova espera e desistência cobertos
- [ ] Frame duplicado do codex não derruba a espera
- [ ] Gate passa: `npx vitest run tests/daemon-limit-retry.test.ts tests/daemon-fallback.test.ts tests/daemon-cooldown.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

### T12: Boot, shutdown, stop e send durante a espera

**What**: `recover` pula e rearma; shutdown preserva; `stop` cancela; `send` entra na fila
**Where**: `src/daemon/daemon.ts`
**Depends on**: T11
**Reuses**: `tests/helpers/daemon-seam.ts`
**Requirement**: LIMIT-09, LIMIT-11, LIMIT-12

**Done when**:

- [ ] Crash entre disparar e gravar o PID volta para a espera
- [ ] Gate passa: `npx vitest run tests/daemon-limit-retry.test.ts tests/power- tests/send-queue.test.ts && npx tsc --noEmit -p .`

**Tests**: integration
**Gate**: full

### T13: Espera em `ps`, `show`, `logs` e `run`

**What**: Horário da retomada nas quatro saídas
**Where**: `src/cli/commands/ps.ts`
**Depends on**: None
**Reuses**: `formatEvent`, `displayStatus`
**Requirement**: LIMIT-19

**Done when**:

- [ ] Saída humana e JSON cobertas; `run` não sai na espera
- [ ] Gate passa: `npx vitest run tests/ps tests/logs-format.test.ts tests/show-tiers.test.ts tests/run-fallback.test.ts`

**Tests**: unit
**Gate**: full

### T14: Espera na página Runs e no painel do plugin

**What**: Atividade "usage limit" com horário; `idle` com rótulo no painel
**Where**: `src/web/sessions-routes.ts`
**Depends on**: None
**Reuses**: `describeActivity`
**Requirement**: LIMIT-20

**Done when**:

- [ ] Gate passa: `npx vitest run tests/web-sessions tests/sessions- tests/pane`

**Tests**: unit
**Gate**: full

### T15: Documentação

**What**: `README.md`, `docs/protocol.md`, `skills/use-codedeck/SKILL.md`
**Where**: `README.md`
**Depends on**: T13, T14
**Reuses**: seção de tiers
**Requirement**: LIMIT-21

**Done when**:

- [ ] Config, evento, cooldown por provider e o efeito em `run`/`wait` descritos
- [ ] Gate passa: `npm run build && npx vitest run`

**Tests**: none
**Gate**: build

---

## Task Granularity Check

| Task | Scope | Status |
| ---- | ----- | ------ |
| T1-T3 | Uma fonte de reset cada | ✅ Granular |
| T4-T6 | Store, uso, exibição do cooldown | ✅ Granular |
| T7-T9 | Um contrato cada | ✅ Granular |
| T10 | Um módulo puro | ✅ Granular |
| T11 | Um ciclo só: entrar na espera sem retomar deixaria sessões presas | ✅ Coeso |
| T12 | Os quatro eventos externos sobre a mesma linha | ✅ Coeso |
| T13-T15 | Uma superfície cada | ✅ Granular |

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| ---- | ---------------------- | ------------- | ------ |
| T1 | None | None | ✅ Match |
| T2 | None | None | ✅ Match |
| T3 | None | None | ✅ Match |
| T4 | None | None | ✅ Match |
| T5 | T4 | T4 | ✅ Match |
| T6 | T5 | T5 | ✅ Match |
| T7 | None | None | ✅ Match |
| T8 | None | None | ✅ Match |
| T9 | None | None | ✅ Match |
| T10 | T7, T8, T9 | T7, T8, T9 | ✅ Match |
| T11 | T10 | T10 | ✅ Match |
| T12 | T11 | T11 | ✅ Match |
| T13 | None | None | ✅ Match |
| T14 | None | None | ✅ Match |
| T15 | T13, T14 | T13, T14 | ✅ Match |

## Test Co-location Validation

| Task | Code Layer | Matrix Requires | Task Says | Status |
| ---- | ---------- | --------------- | --------- | ------ |
| T1, T2 | Drivers e parsers | unit | unit | ✅ OK |
| T3, T7, T8 | Core | unit | unit | ✅ OK |
| T4, T9 | Store | integration | integration | ✅ OK |
| T5, T11, T12 | Daemon | integration | integration | ✅ OK |
| T10 | Daemon (puro) | unit | unit | ✅ OK |
| T6, T13, T14 | CLI e Web | unit | unit | ✅ OK |
| T15 | Documentação | none | none | ✅ OK |
