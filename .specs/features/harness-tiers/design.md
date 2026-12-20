# Harness Tiers Design

**Spec**: `.specs/features/harness-tiers/spec.md`
**Status**: Draft

---

## Architecture Overview

A feature adiciona uma camada de resiliência de conta ao caminho `codedeck run --role`, sem alterar `codedeck open` nem exigir um segundo id de sessão. A arquitetura segue o fluxo existente CLI -> IPC -> Daemon -> Drivers/SQLite, introduzindo três módulos pequenos e puros para isolar decisões testáveis fora de `src/daemon/daemon.ts` (que já tem 2245 linhas):

1. **Taxonomia de limite** em `src/core/errors.ts`: novo código `USAGE_LIMIT` com `blame: "infra"`, `retryable: true` e `resetsAt` opcional, alimentado pelos parsers e por `synthesizeTerminalEvent` com o timestamp do evento.
2. **Resolução de tiers** em `src/config/config.ts`: `RoleBinding.fallbacks` e `tiers.cooldownMinutes`, resolvidos em lista ordenada e deduplicada por `resolveRoleTiers`.
3. **Decisão pura de fallback e cooldown** em `src/daemon/fallback.ts` (no molde de `src/daemon/auto-resume.ts`) + **persistência de cooldown** em `src/store/cooldowns.ts`.

O daemon coordena a descida de tier mantendo o mesmo `session.id`, `runId`, `parentId`, `role`, `name` e diretório de trabalho (`worktree || cwd`). O histórico de trocas vive no próprio log de eventos como `session.fallback`, e o índice do tier atual é derivado desses eventos em vez de uma coluna nova em `sessions`.

```mermaid
flowchart TD
    CLI["codedeck run --role"] -->|"session.create (prompt, rawPrompt, role)"| Daemon["Daemon (src/daemon/daemon.ts)"]
    Daemon -->|"resolveRoleTiers"| Config["src/config/config.ts"]
    Daemon -->|"pickStartingTier"| Fallback["src/daemon/fallback.ts"]
    Daemon -->|"listActive / set / clear"| Cooldowns["src/store/cooldowns.ts"]
    Daemon -->|"spawn / reattach (logGeneration)"| Runtime["SessionRuntime (src/drivers/session-runtime.ts)"]
    Runtime -->|"parse + classifyFailure(text, ..., now)"| Errors["src/core/errors.ts"]
    Runtime -->|"AgentEvent"| Daemon
    Daemon -->|"session.fallback / session.failed"| Events["EventStore (src/store/events.ts)"]
    Events --> Show["codedeck show / logs"]
    Daemon -->|"doctor / session.list"| Web["Runs & Setup Web UI"]
```

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --------- | -------- | ---------- |
| `classifyFailure` / `exitCodeForOutcome` | `src/core/errors.ts:92-143` | Estender com `USAGE_LIMIT` e `resetsAt`; `blame: "infra"` já retorna exit code 3 em `exitCodeForOutcome` (`src/core/errors.ts:139`) |
| `resolveRoleBinding` | `src/config/config.ts:77-95` | Reaproveitar a mesma validação (`isAgentId`, `model.trim()`, `parseEffort`) para cada item de `fallbacks` |
| `isAutoResumeEligible` / `AUTO_RESUME_PROMPT` | `src/daemon/auto-resume.ts:3-28` | Modelo de função pura e texto de aviso para inspecionar `git status` e `git diff` antes de continuar |
| `resolveRolePrompt` / `composeRunPrompt` | `src/core/roles.ts:89-119` | Reaplicar o contrato da role no prompt do próximo tier exatamente como faz `src/cli/commands/run.ts:98` |
| `SessionRuntime` / `FileTailer` | `src/drivers/session-runtime.ts:49-451`, `src/drivers/tailer.ts:11-160` | Spawn desanexado, reattach e cursor por byte; rotacionar o arquivo anterior e prefixar `sourceKey` por geração |
| `reviveStoreBusyFailures` | `src/daemon/daemon.ts:657-683` | Modelo de reconciliador idempotente chamado no início de `recover()` (`src/daemon/daemon.ts:502`) |
| `EventStore` | `src/store/events.ts:15-73` | Persistir `session.fallback` com `sequence` monotônico e consultar por tipo |
| `Database.migrate` / `addMissingColumns` | `src/store/database.ts:36-188` | Criar tabela `harness_cooldowns` com `CREATE TABLE IF NOT EXISTS` |
| `buildSetupPlan` | `src/config/setup.ts:333-362` | Preservar `fallbacks` quando o caller não altera a chave |
| `withLiveStatus` | `src/daemon/daemon.ts:65-69` | Modelo de enriquecimento na borda de leitura em `session.list` (aplicado para `originAgent`) |
| `daemon-seam.ts` / `pty-gate.sh` | `tests/helpers/daemon-seam.ts`, `scripts/pty-gate.sh` | Testes unitários do daemon sem socket e teste ponta a ponta com harness falso em `PATH` |

### Integration Points

| System | Integration Method |
| ------ | ------------------ |
| Drivers e parsers | `codex`, `claude` (reusado por `grok`), `antigravity`, `opencode`, `omp` e `terminal.ts` garantem `failure` preenchido via `classifyFailure` com timestamp do evento |
| Daemon IPC (`docs/protocol.md`) | `session.create` recebe `rawPrompt?` e devolve `skippedTiers?`; `session.get` devolve `fallbacks?`; `session.list` enriquece `originAgent?`; `doctor` inclui `cooldowns` |
| SQLite (`~/.codedeck/codedeck.db`) | Nova tabela `harness_cooldowns`; nenhuma coluna nova em `sessions` ou `events` |
| CLI | `run.ts` envia `rawPrompt` e imprime `skippedTiers` em `stderr`; `show.ts` e `logs.ts` exibem `session.fallback`; `doctor.ts` exibe tiers, avisos de harness ausente e cooldowns ativos |
| Web Console | `sessions-routes.ts` e `runs-page.ts` exibem origem -> atual e `USAGE_LIMIT` com `resetsAt`; `setup-routes.ts` e `setup-page.ts` editam e validam `fallbacks` |

---

## Components

### 1. Taxonomia de falha (`USAGE_LIMIT`)

- **Purpose**: Classificar falhas de limite de conta com código estruturado, blame de infra e horário de reset opcional, sem falso positivo na saída de trabalho do agente.
- **Location**: `src/core/errors.ts` (tipos e `classifyFailure`), parsers de harness (`src/drivers/*/parser.ts`, `src/drivers/omp/driver.ts`, `src/drivers/terminal.ts`) e fixtures (`tests/fixtures/antigravity/usage-limit.jsonl`, `tests/fixtures/opencode/usage-limit.jsonl`, além do existente `tests/fixtures/codex/error-turn-failed.jsonl`).
- **Interfaces**:
  - `FailureCode`: adicionar `"USAGE_LIMIT"`.
  - `FailureInfo`: adicionar `resetsAt?: string` (ISO 8601).
  - `classifyFailure(text: string, exitCode?: number | null, signal?: string | null, options?: { now?: Date }): FailureInfo`
  - `parseResetDurationMs(text: string): number | undefined` (helper interno em `src/core/errors.ts`).
- **Ordem de checagem em `classifyFailure`**:
  1. `STORE_BUSY_PATTERN` (`src/core/errors.ts:83,101`) tem prioridade máxima (TIER-01 AC 4).
  2. `USAGE_LIMIT_PATTERNS` (somente padrões com amostra real capturada).
  3. `HARNESS_CRASH_PATTERNS` (`src/core/errors.ts:61-68`).
  4. `FATAL_SIGNALS` / `SIGNAL_EXIT_CODES` (`src/core/errors.ts:70-77`).
  5. `exitCode !== 0` -> `TASK_ERROR` (`src/core/errors.ts:115-119`).
  6. Default -> `UNKNOWN` (`src/core/errors.ts:122`).
- **Padrões com amostra real** (TIER-01):
  - `codex`: `/you've hit your usage limit/i` e `/usage limit reached/i`. Amostras reais: `"You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit ..."` e `tests/fixtures/codex/error-turn-failed.jsonl:2-3` (`"Usage limit reached"`).
  - `antigravity`: `/individual quota reached/i`. Amostras reais: `"Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m10s."` e variante `"Resets in 36m17s."`.
  - `opencode`: `/weekly usage limit reached/i`. Amostra real: `"OpenCode Go weekly usage limit reached. Switch to a free model, or turn on Extra Usage on the Go page in OpenCode Console to keep ..."`.
  - **Lacuna conhecida**: não há amostra real para `claude`, `grok` ou `omp`. Nenhum padrão é criado para esses três harnesses até que amostras reais sejam capturadas em `tests/fixtures/<harness>/`.
- **Cálculo de `resetsAt`** (TIER-02):
  - Regex: `/resets\s+in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i`. Exige ao menos um grupo capturado e soma total `> 0` ms para evitar casar `"Resets in "` vazio.
  - Soma os milissegundos a `(options?.now ?? new Date()).getTime()` e serializa com `toISOString()`.
  - Se o texto não informar duração de reset, `resetsAt` é omitido do objeto retornado (sem chave `resetsAt: undefined`).
- **Exit code** (TIER-03):
  - `exitCodeForOutcome` (`src/core/errors.ts:127-143`) já retorna `3` para `status === "failed"` quando `failure?.blame === "infra"` (linha 139). Nenhuma mudança lógica necessária lá; apenas adicionar caso de teste em `tests/failure.test.ts`.
- **Pontos onde `session.failed` é criado sem `classifyFailure` (auditoria completa)**:
  - `src/drivers/codex/parser.ts:147-153` (`turn.completed` com `obj.error`): adicionar `failure: classifyFailure(errorMsg, undefined, undefined, { now: new Date(ts) })`.
  - `src/drivers/codex/parser.ts:155-161` (`turn.completed` com `obj.status === "failed"`): idem.
  - `src/drivers/codex/parser.ts:186-192` (`turn.failed` / `thread.failed`): idem.
  - `src/drivers/claude/parser.ts:99-106` (`result` com `isError`): adicionar `failure: classifyFailure(errorMsg, obj.exit_code, undefined, { now: new Date(ts) })`. Como `src/drivers/grok/parser.ts:20-25` delega a `parseClaudeLine`, Grok passa a receber `failure` automaticamente.
  - `src/daemon/daemon.ts:1106-1112` (`session.release` com `status === "failed"`): usado apenas para `origin === "open"`, fora do escopo do fallback; não alterar aqui.
  - `src/daemon/daemon.ts:1942-1944`: quando `last.type === "session.failed"` sem `last.failure`, preencher `last.failure ?? classifyFailure(last.error ?? "")`.
  - Pontos que já chamam `classifyFailure` e passam a repassar `{ now: new Date(ts) }`: `src/drivers/antigravity/parser.ts:77,189,236`, `src/drivers/opencode/parser.ts:30`, `src/drivers/omp/driver.ts:26,198` e `src/drivers/terminal.ts:50,77` (este último gera `ts = new Date().toISOString()` na linha 22). Em `antigravity/parser.ts` e `opencode/parser.ts`, se `obj.timestamp` existir, usar `new Date(obj.timestamp)` como base de `ts` (caindo em `new Date()` se inválido), mantendo compatibilidade com `tests/opencode-parser.test.ts` e `tests/antigravity-driver.test.ts`.
- **Proteção contra falso positivo**: `classifyFailure` nunca é chamado sobre `text.delta`, `message` ou `tool.completed`. Apenas sobre texto de `session.failed` e `stderr` em `terminal.ts`.
- **Dependencies**: nenhuma.
- **Reuses**: `STORE_BUSY_PATTERN`, `HARNESS_CRASH_PATTERNS`, `exitCodeForOutcome`.

### 2. Config de tiers por role

- **Purpose**: Declarar a lista ordenada de fallbacks por role e a duração padrão do cooldown, com validação tolerante a JSON editado à mão.
- **Location**: `src/config/config.ts`, `src/config/setup.ts`, `src/cli/commands/setup.ts`.
- **Interfaces**:
  - `export interface RoleTier { harness: AgentId; model: string; effort?: ReasoningEffort; }`
  - `RoleBinding` (`src/config/config.ts:35-39`): adicionar `fallbacks?: RoleTier[];`.
  - `CodedeckConfig` (`src/config/config.ts:41-65`): adicionar `tiers?: { cooldownMinutes?: number };`.
  - `export const DEFAULT_COOLDOWN_MINUTES = 60;`
  - `export function resolveRoleTiers(role: Role | undefined, config: CodedeckConfig = {}): RoleTier[]`
    - Obtém o primário via `resolveRoleBinding(role, config)`. Se `undefined`, retorna `[]`.
    - Se `config.agents?.[role]?.fallbacks` não for array, retorna `[primary]`.
    - Valida cada item com `isAgentId(entry.harness)` e `typeof entry.model === "string" && entry.model.trim() !== ""`; `effort` inválido é descartado via `parseEffort` (mesmo padrão de `src/config/config.ts:88-93`).
    - Remove duplicatas pela chave `${harness}\0${model}` contra os tiers já aceitos (incluindo o primário).
  - `export function resolveCooldownMinutes(config: CodedeckConfig = {}): number`
    - Retorna `config.tiers.cooldownMinutes` se for número finito `> 0`; senão `DEFAULT_COOLDOWN_MINUTES`.
- **Preservação de `fallbacks` ao salvar bindings (TIER-20)**:
  - `src/config/setup.ts:333-343` (`buildSetupPlan`): ao mesclar `selections.agents[role]` sobre `currentAgents[role]`, se `!Object.hasOwn(nextBinding, "fallbacks")` e `Array.isArray(currentAgents[role]?.fallbacks)`, copiar `fallbacks: currentAgents[role].fallbacks` para o objeto salvo. Quando `nextBinding` traz `fallbacks: []` explicitamente (vindo da UI de Setup ao remover o último item), a chave `fallbacks` é omitida do JSON final (limpando a lista).
  - `src/cli/commands/setup.ts:609-613` (`collectSelections`): quando `result.kind === "picked"`, preservar `existing?.[role]?.fallbacks` se existir.
  - `src/cli/commands/setup.ts:1088-1090` (`runSetupBatch`): `parseBind` não define `fallbacks`, logo `buildSetupPlan` preserva os `fallbacks` do arquivo automaticamente.
- **Dependencies**: `isAgentId`, `parseEffort`.
- **Reuses**: `resolveRoleBinding` (`src/config/config.ts:77-95`).

### 3. Evento `session.fallback`

- **Purpose**: Registrar cada troca de tier (por limite ou por cooldown) no stream durável da sessão.
- **Location**: `src/core/events.ts`.
- **Interfaces**:
  - Adicionar `"session.fallback"` em `AgentEventType` (`src/core/events.ts:4-19`).
  - Nova interface:
    ```ts
    export interface SessionFallbackEvent extends BaseAgentEvent {
      type: "session.fallback";
      from: { harness: AgentId; model: string };
      to: { harness: AgentId; model: string };
      reason: "USAGE_LIMIT" | "COOLDOWN";
      tier: number;
    }
    ```
  - Incluir `SessionFallbackEvent` na união `AgentEvent` (`src/core/events.ts:148-163`).
  - `isTerminalEvent` (`src/core/events.ts:174-176`) permanece inalterado (`false` para `session.fallback`).
- **Dependencies**: `AgentId`.
- **Reuses**: `BaseAgentEvent`.

### 4. Módulo puro de decisão de fallback (`src/daemon/fallback.ts`)

- **Purpose**: Concentrar regras puras de elegibilidade, derivação de estado a partir de eventos, seleção de tier inicial por cooldown e construção do prompt de continuação.
- **Location**: `src/daemon/fallback.ts` (novo).
- **Interfaces**:
  - `export const FALLBACK_NOTICE`: `"The previous tier hit its account usage limit before finishing. Inspect \`git status\` and \`git diff\` first because the directory may contain partial work, then continue the task below."`
  - `export function buildFallbackPrompt(originalPrompt: string): string`: retorna `${FALLBACK_NOTICE}\n\n${originalPrompt}`.
  - `export interface TierProgress { currentTierIndex: number; triedTiers: Array<{ harness: AgentId; model: string }>; usageLimitFallbacks: number; }`
  - `export function deriveTierProgress(events: readonly AgentEvent[], primary?: RoleTier): TierProgress`:
    - Percorre `session.fallback` em ordem crescente de `sequence`.
    - `currentTierIndex` é o `tier` do último `session.fallback` (ou `0` se não houver).
    - `triedTiers` acumula cada `{ harness, model }` distinto que já rodou (`from` do primeiro evento + cada `to`).
    - `usageLimitFallbacks` conta quantos `session.fallback` têm `reason === "USAGE_LIMIT"` (usado como `logGeneration` para rotação e `sourceKey`).
  - `export function resolveFallbackEffort(tier: RoleTier, sessionEffort: ReasoningEffort | undefined): ReasoningEffort | undefined`:
    - Se `tier.harness === "opencode"`, retorna `undefined`.
    - Senão retorna `tier.effort ?? sessionEffort`.
  - `export function nextFallbackTier(input: { session: Session; failure: FailureInfo | undefined; tiers: readonly RoleTier[]; events: readonly AgentEvent[]; shuttingDown: boolean; stopRequested: boolean }): { index: number; from: RoleTier; to: RoleTier; logGeneration: number } | null`:
    - Rejeita se `shuttingDown || stopRequested`, `session.origin === "open"`, `!session.role`, `tiers.length === 0`, `failure?.code !== "USAGE_LIMIT"`.
    - Calcula `progress = deriveTierProgress(events, tiers[0])`.
    - `nextIndex = progress.currentTierIndex + 1`.
    - Se `nextIndex >= tiers.length`, retorna `null`.
    - Retorna `{ index: nextIndex, from: { harness: session.agent, model: session.model ?? tiers[progress.currentTierIndex].model }, to: tiers[nextIndex], logGeneration: progress.usageLimitFallbacks + 1 }`.
  - `export function pickStartingTier(tiers: readonly RoleTier[], cooldowns: readonly { harness: AgentId; until: string }[], now: Date): { index: number; tier: RoleTier; skipped: Array<{ harness: AgentId; model: string; until: string }> }`:
    - Se `tiers.length === 0`, erro do caller (não chamar com lista vazia).
    - Encontra o primeiro índice cujo `harness` não tem cooldown com `Date.parse(until) > now.getTime()`.
    - Se todos estiverem em cooldown, retorna índice `0` e `skipped: []` (TIER-15 AC 4).
    - Senão retorna o índice encontrado e a lista `skipped` dos tiers anteriores com seu `until`.
  - `export function extractOriginalPrompt(events: readonly AgentEvent[]): string | undefined`:
    - Lê o primeiro `turn.started` em ordem de `sequence`.
    - Se `raw` for objeto com string não vazia `rawPrompt`, retorna `raw.rawPrompt`.
    - Caso contrário, retorna `event.prompt` (sessão legada antes desta feature).
  - `export function findPendingBootFallback(session: Session, events: readonly AgentEvent[], tiers: readonly RoleTier[]): { mode: "emit_and_start" | "start_only"; index: number; from?: RoleTier; to: RoleTier; logGeneration: number } | null`:
    - Usado no `recover()` do daemon para TIER-13.
    - Caso A (`emit_and_start`): sessão está `failed` com `failure.code === "USAGE_LIMIT"`, `origin !== "open"`, `tiers.length > 0`, e `deriveTierProgress(events, tiers[0]).currentTierIndex + 1 < tiers.length`. Não existe `turn.started` após o último `session.failed`.
    - Caso B (`start_only`): daemon caiu entre gravar `session.fallback` e criar o processo do novo tier. Sessão está `starting` ou `working`, sem PID vivo correspondente, e o último evento (ignorando `usage.updated`) é `session.fallback` com `reason === "USAGE_LIMIT"`. Inicia `last.to` no `tier = last.tier` sem emitir novo `session.fallback`.
- **Dependencies**: `AgentEvent`, `FailureInfo`, `Session`, `RoleTier`, `AgentId`, `ReasoningEffort`.
- **Reuses**: padrão funcional de `src/daemon/auto-resume.ts`.

### 5. Rotação de logs e `sourceKey` por geração (`src/drivers/session-runtime.ts`)

- **Purpose**: Impedir que dois harnesses diferentes misturem formatos no mesmo `.ndjson` ou colidam na constraint única `idx_events_source_key` (`src/store/database.ts:185`), mantendo reattach e replay do Antigravity intactos.
- **Location**: `src/drivers/session-runtime.ts`, `src/drivers/session-driver.ts`, `src/core/driver.ts`.
- **Mecanismo escolhido (Opção A: ativo sempre em `<sessionId>.ndjson`, anterior arquivado)**:
  - Adicionar helper `export function rotateSessionLogs(sessionId: string, archiveIndex: number): void` em `src/drivers/session-runtime.ts`:
    - Renomeia atomicamente (ignorando `ENOENT`) cada um de `stdoutPath`, `stderrPath` e `metadataPath` de `<sessionId>.<ext>` para `<sessionId>.tier-<archiveIndex>.<ext>`.
  - Adicionar `logGeneration?: number` opcional em `StartOptions` (`src/core/driver.ts`), `ReattachRequest` (`src/core/driver.ts`) e `SessionRuntime.spawn` / `SessionRuntime.reattach` (`src/drivers/session-runtime.ts:125-203`).
  - Em `SessionRuntime.handleLine` (`src/drivers/session-runtime.ts:276`):
    - Se `logGeneration > 0`: `event.sourceKey = \`t${logGeneration}:${stream}:${offset}:${index - before}\``.
    - Se `logGeneration === 0` ou omitido: mantém `${stream}:${offset}:${index - before}` (100% compatível com sessões existentes em andamento).
  - **Por que funciona**:
    - O log ativo continua em `<sessionId>.ndjson`, então `recover()` (`src/daemon/daemon.ts:601-602`), `readSessionProcessMetadata` (`src/drivers/session-runtime.ts:58`), `reviveStoreBusyFailures` (`src/daemon/daemon.ts:660`) e `AntigravityDriver.attach` (`src/drivers/antigravity/driver.ts:191`) funcionam sem mudar seus caminhos.
    - Os offsets `log_offset` / `stderr_offset` são zerados para `0` junto com a transição no SQLite.
    - Num restart do daemon após fallback, `recover()` calcula `logGeneration = deriveTierProgress(this.events.listAll(s.id)).usageLimitFallbacks` e passa para `driver.attach`, garantindo replay idempotente sem colisão e sem coluna nova no SQLite.
    - `AntigravityDriver.attach` lê apenas linhas do próprio antigravity, pois o log do tier anterior foi arquivado em `.tier-<n>.ndjson`.
    - Os logs antigos permanecem em disco para auditoria.
- **Dependencies**: `node:fs`, `sessionLogPaths`.
- **Reuses**: `SessionRuntime`, `FileTailer`.

### 6. Engine de fallback no daemon (`src/daemon/daemon.ts`)

- **Purpose**: Interceptar `session.failed` com `USAGE_LIMIT` em sessões elegíveis, impedir transição terminal prematura, persistir `session.fallback`, rotacionar logs e subir o próximo tier na mesma sessão.
- **Location**: `src/daemon/daemon.ts`, `src/store/sessions.ts`, `src/store/events.ts`.
- **Mudanças em `src/store/sessions.ts`**:
  - Em `SessionUpdate` (`src/store/sessions.ts:120-129`), permitir `nativeSessionId?: string | null` e `effort?: ReasoningEffort | null` (a linha 281 já converte `null` para `NULL` no SQL; falta apenas o tipo e garantir `effort: patch.effort === undefined ? undefined : patch.effort ?? null` na linha 300).
- **Mudanças em `src/store/events.ts`**:
  - Adicionar `listAll(sessionId: string): AgentEvent[]` (sem limite de 200, necessário para derivar `deriveTierProgress` e achar o primeiro `turn.started`).
  - Adicionar `listByType(sessionId: string, type: AgentEvent["type"]): AgentEvent[]`.
  - Adicionar `listFirstFallbackBySession(sessionIds: readonly string[]): Map<string, { from: { harness: string; model: string } }>` para `session.list` sem N+1 queries.
- **Fluxo de transição em `persistDriverEvent` / `attachDriverEvents`**:
  1. Em `persistDriverEvent` (`src/daemon/daemon.ts:1866-1897`), quando `ev.type === "session.failed"` e `ev.failure?.code === "USAGE_LIMIT"`:
     - Dentro da transação `BEGIN IMMEDIATE`, persiste o `session.failed` e atualiza os offsets.
     - Se `this.cooldowns` existir (Fase 4), marca cooldown do harness atual (`until = ev.failure.resetsAt ?? now + cooldownMinutes`).
     - Avalia `nextFallbackTier(...)` com `this.events.listAll(sessionId)`, `resolveRoleTiers(parseRole(sess.role), loadConfig())`, `this.shuttingDown` e `this.cancellingFallback.has(sessionId)`.
     - Se houver próximo tier elegível:
       - **Não** chama `this.sessions.setStatus(sessionId, "failed")` dentro de `updateSessionFromEvent`.
       - Devolve um indicador `{ inserted, fallbackPlan }` para `attachDriverEvents`.
     - Se **não** houver próximo tier elegível:
       - Se `deriveTierProgress(events).triedTiers.length > 1` e `ev.failure?.code === "USAGE_LIMIT"`, acrescenta os tiers tentados em `ev.failure.detail` (ex.: `tried: claude/opus -> opencode/deepseek-r1`, TIER-11).
       - Chama `setStatus("failed", ...)` normalmente.
  2. Em `attachDriverEvents` (`src/daemon/daemon.ts:1899-1966`):
     - Se `fallbackPlan` foi retornado:
       - **Não** chama `this.broadcast(sessionId, ev)` para o `session.failed` intermediário (evita disparar `{ type: "done" }` em `src/daemon/daemon.ts:1618` e encerrar `run.ts:275` / `wait.ts:46`!).
       - Chama `return void this.executeFallback(sessionId, fallbackPlan)` (saindo do loop do driver antigo).
     - Caso contrário, se `inserted !== 0`, faz `broadcast` normal.
  3. **`executeFallback(sessionId, plan)`**:
     - Registra `this.fallbackInFlight.add(sessionId)` (em vez de `sessionLocks`, para que `session.stop` consiga cancelar a troca em andamento e marcar `stopped` em TIER-13!).
     - Checa `this.shuttingDown || this.cancellingFallback.has(sessionId)`. Se verdadeiro, limpa flag e sai (`runShutdown` ou `session.stop` é dono do desfecho).
     - Se `plan.mode === "emit_and_start"`: cria e persiste `session.fallback` (`reason: "USAGE_LIMIT"`, `tier: plan.index`, `from`, `to`) e faz `broadcast` dele (como não é terminal, não envia `done`).
     - Rotaciona os logs do tier anterior com `rotateSessionLogs(sessionId, plan.logGeneration - 1)`.
     - Atualiza a linha `sessions` em uma única chamada: `{ agent: plan.to.harness, model: plan.to.model, effort: nextEffort ?? null, sandbox: nextSandbox, dangerouslyBypassApprovalsAndSandbox: nextBypass, fast: nextFast, nativeSessionId: null, pid: null, pidStartTime: null, logOffset: 0, stderrOffset: 0, status: "starting", failure: null, lastEvent: "fallback: ..." }`.
     - Monta `nextPrompt`: recupera `originalPrompt = extractOriginalPrompt(allEvents)`; se `originalPrompt` existir e vier de `rawPrompt`, aplica `resolveRolePrompt(resolvePluginDir(), session.role, buildFallbackPrompt(originalPrompt))`. Se for sessão legada sem `rawPrompt`, envia `buildFallbackPrompt(originalPrompt)` sem re-compor o contrato (ver seção Risks & Concerns).
     - Checa novamente `this.shuttingDown || this.cancellingFallback.has(sessionId)`.
     - Chama `startDriverForSession(sessionId, nextPrompt, plan.to.model, { logGeneration: plan.logGeneration, isFallbackStart: true })`.
     - Em caso de `SPAWN_FAILED` (ou qualquer erro síncrono no `driver.start`), o fluxo cai no tratamento normal de falha sem tentar outro tier (`SPAWN_FAILED !== USAGE_LIMIT`, TIER-11).
     - `finally`: remove `sessionId` de `fallbackInFlight` e `cancellingFallback`.
- **Stop durante a troca (TIER-13)**:
  - Em `case "session.stop"` (`src/daemon/daemon.ts:1264`): se `this.fallbackInFlight.has(s.id)`, adiciona `s.id` em `this.cancellingFallback`, chama `this.sessions.setStatus(s.id, "stopped")`, para o handle atual se já existir, emite `session.completed` (`reason: "stopped"`) e responde `{ ok: true }`. O `executeFallback` aborta antes de `driver.start` (ou para o processo caso `driver.start` já tenha resolvido) e não grava mais eventos.
- **SIGTERM durante a troca (TIER-13)**:
  - Como `status` nunca vira terminal (`starting`/`working`), `runShutdown` -> `safeListActive()` inclui a sessão e `markInterrupted` grava `interrupted` + `SHUTDOWN`.
- **Duplicata do Codex (TIER-11)**:
  - Em `src/drivers/codex/parser.ts:174-183`, `{ type: "error" }` vira evento `error` (não terminal). Apenas `turn.failed` (`src/drivers/codex/parser.ts:185-194`) vira `session.failed`. Como o fallback só reage a `session.failed`, exatamente uma descida ocorre. Um segundo `session.failed` do mesmo runtime após `executeFallback` começar é ignorado porque o loop do runtime antigo saiu após disparar `executeFallback`.
- **Reconciliação no boot (`revivePendingFallbacks`)**:
  - Chamado em `recover()` (`src/daemon/daemon.ts:502`) logo após `this.reviveStoreBusyFailures(paths.logsDir)`.
  - Percorre sessões `failed` com `failure.code === "USAGE_LIMIT"` e sessões ativas sem PID vivo cujo último evento não-usage é `session.fallback`.
  - Consulta `findPendingBootFallback(s, allEvents, tiers)`. Se elegível, chama `void this.executeFallback(s.id, plan)` (ou agenda após o servidor IPC subir, para não atrasar o boot com spawn lento). Se `executeFallback` for chamado antes do `listen`, o servidor ainda garante `fallbackInFlight` e `status: "starting"` antes da primeira requisição. Decisão: preparar `status: "starting"` e `fallbackInFlight` de forma síncrona dentro de `recover()`, e disparar o `startDriverForSession` de forma assíncrona.
- **Follow-up `send` após fallback (TIER-09)**:
  - Como `sessions.agent`, `sessions.model` e `sessions.nativeSessionId` já refletem o harness final (após o reset e a captura do novo `session.started`), `session.send` (`src/daemon/daemon.ts:1173`) roda naturalmente no harness onde a sessão terminou.

### 7. Cooldown persistente (`src/store/cooldowns.ts` + `session.create`)

- **Purpose**: Evitar iniciar runs novos em um harness cujo limite de conta está ativo, preservando o estado em SQLite entre restarts.
- **Location**: `src/store/database.ts`, `src/store/cooldowns.ts` (novo), `src/daemon/daemon.ts`, `src/cli/commands/run.ts`.
- **Schema SQLite (`src/store/database.ts:37-149`)**:
  ```sql
  CREATE TABLE IF NOT EXISTS harness_cooldowns (
    harness TEXT PRIMARY KEY,
    until TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT NOT NULL
  );
  ```
- **Interfaces (`src/store/cooldowns.ts`)**:
  - `export interface HarnessCooldown { harness: AgentId; until: string; reason?: string; updatedAt: string; }`
  - `set(harness: AgentId, until: Date, reason?: string): void`: upsert atômico onde **o `until` mais tardio vence**:
    ```sql
    INSERT INTO harness_cooldowns (harness, until, reason, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(harness) DO UPDATE SET
      until = CASE WHEN excluded.until > harness_cooldowns.until THEN excluded.until ELSE harness_cooldowns.until END,
      reason = CASE WHEN excluded.until >= harness_cooldowns.until THEN excluded.reason ELSE harness_cooldowns.reason END,
      updated_at = excluded.updated_at
    ```
  - `listActive(now = new Date()): HarnessCooldown[]`: `WHERE until > ? ORDER BY harness ASC`.
  - `clear(harness: AgentId): void`: `DELETE FROM harness_cooldowns WHERE harness = ?`.
- **Decisão: onde o run escolhe o tier inicial (daemon vs CLI)**:
  - O **daemon** resolve em `session.create` (`src/daemon/daemon.ts:819-933`), porque ele já é dono do `CooldownStore` e evita uma ida extra de IPC antes de criar a sessão.
  - Se `session.create` receber `role` com `resolveRoleTiers` não vazio:
    - Chama `pickStartingTier(tiers, this.cooldowns.listActive(now), now)`.
    - Se `chosen.index > 0`, substitui `agent`, `model`, `effort` (respeitando `opencode` sem effort), `sandbox` e `fast` para o tier escolhido; grava o evento `session.fallback` com `reason: "COOLDOWN"` e `tier: chosen.index` (e `from` = primário, `to` = escolhido); devolve `skippedTiers: chosen.skipped` na resposta de `session.create`.
    - Se todos estiverem em cooldown, `pickStartingTier` devolve índice `0` (principal) e `skipped: []`.
  - `src/cli/commands/run.ts:219-236` lê `result.skippedTiers`: para cada item, imprime em `stderr` qual harness foi pulado e até quando (ISO ou horário local legível).
- **Limpeza do cooldown**:
  - Em `updateSessionFromEvent` (`src/daemon/daemon.ts:2007-2008`), quando `ev.type === "session.completed"` e a sessão está indo para `"completed"` (exceto `stopped`), chamar `this.cooldowns.clear(current.agent)`.
- **Exposição em `doctor`**:
  - O handler IPC `doctor` (`src/daemon/daemon.ts:1444-1457`) passa a incluir `cooldowns: this.cooldowns.listActive()`.

### 8. Visibilidade CLI e Web

- **`codedeck show` (`src/cli/commands/show.ts`)**:
  - `session.get` (`src/daemon/daemon.ts:1135-1147`) inclui `fallbacks: this.events.listByType(s.id, "session.fallback")`.
  - Na saída humana, quando `result.fallbacks?.length > 0`, imprime bloco `Tiers` em ordem listando cada troca com o motivo (`USAGE_LIMIT` ou `COOLDOWN`).
- **`codedeck logs` (`src/cli/commands/logs.ts:4-40`)**:
  - Adicionar `case "session.fallback":` em `formatEvent`.
- **`codedeck doctor` (`src/cli/commands/doctor.ts`)**:
  - **Na Fase 2 (P1, TIER-06)**: `resolveRoleReadiness` adiciona `tiers?: RoleTier[]` apenas quando `tiers.length > 1` (preservando o contrato atual de `tests/doctor-roles.test.ts:37-42` para roles sem fallback). `renderRolesSection` mostra a cadeia de tiers em ordem e recebe `installedAgents?: ReadonlySet<string>` para emitir aviso explícito com role e harness quando qualquer tier de fallback não estiver detectado.
  - **Na Fase 5 (P2, TIER-14/16)**: adiciona seção `Cooldowns` quando `result.cooldowns?.length > 0`.
- **Página Runs (`src/web/sessions-routes.ts`, `src/web/runs-page.ts`, `src/web/console-client.ts`)**:
  - `session.list` (`src/daemon/daemon.ts:1126-1133`) anexa `originAgent` (primeiro `from.harness` de `session.fallback`) em uma única query via `listFirstFallbackBySession`.
  - `SessionNode` (`src/web/sessions-routes.ts:13-36`) ganha `originAgent?: string | null` e `failure?: { code: string; blame: string; retryable: boolean; resetsAt?: string; detail?: string } | null`.
  - `describeEvent` (`src/web/sessions-routes.ts:151-167`) ganha `case "session.fallback":`.
  - `describeActivity` (`src/web/sessions-routes.ts:105-110`) rotula `USAGE_LIMIT` como `"Account limit reached"` (incluindo `resetsAt` se existir).
  - `runs-page.ts:153`: quando `node.originAgent && node.originAgent !== node.agent`, mostra `${node.originAgent} → ${node.agent}` na linha do worker.
  - `runs-page.ts:172-180`: quando `node.failure?.code === "USAGE_LIMIT"`, mostra rótulo `"Account limit"` e `resetsAt` quando presente.
  - `console-client.ts:86-93`: `eventIcon("fallback")` retorna ícone existente (`"flow"` ou `"retry"`).

### 9. Edição de tiers na página Setup (`src/web/setup-routes.ts` + `src/web/setup-page.ts`)

- **Purpose**: Permitir adicionar, remover e reordenar fallbacks por role no Setup, recusando duplicatas.
- **Location**: `src/web/setup-routes.ts`, `src/web/setup-page.ts`.
- **Mudanças em `src/web/setup-routes.ts`**:
  - `isRoleBinding` (`src/web/setup-routes.ts:227-238`): permitir `"fallbacks"` e validar que é array de `{ harness, model, effort? }` com `isAgentId`, `MODEL_PATTERN` e `REASONING_EFFORTS`.
  - Nova checagem em `isSetupSelection` (`src/web/setup-routes.ts:240-269`) ou na validação de `mutationRoute`: recusar (HTTP 422) qualquer role com par `(harness, model)` duplicado entre primário e fallbacks, retornando a mensagem apontando o índice repetido.
  - `changedBindings` (`src/web/setup-routes.ts:296-308`): incluir fallbacks alterados na validação do catálogo.
- **Mudanças em `src/web/setup-page.ts`**:
  - Estender `SetupDraftBinding`, `SetupRoleFormValue`, `savedDraft`, `roleChanged`, `buildSetupSelection` com `fallbacks`.
  - Na linha de cada role (`renderRoleRow`, `src/web/setup-page.ts:1577-1586`), adicionar área compacta de fallbacks abaixo do binding principal seguindo as classes existentes (`r-row`, `model-trigger`, `tag`, `icon-btn`, `link-btn`).
  - Reutilizar o mesmo picker (`ui.pickerTarget = { role, fallbackIndex }`) para escolher `harness:model` do fallback.
  - Controles por item: subir (`move-fallback-up`), descer (`move-fallback-down`), remover (`remove-fallback`) e botão `Add fallback` (`add-fallback`).
  - Validação no cliente: função pura `findDuplicateTierRows(primary, fallbacks)` marca a linha duplicada com classe de erro + texto, e bloqueia `setup-review`/`setup-apply` enquanto houver duplicata (TIER-19 AC 2).
  - Ao remover todos os fallbacks de uma role que tinha fallbacks salvos, enviar `fallbacks: []` para que `buildSetupPlan` remova a chave do `config.json`.

---

## Data Models

### Config (`src/config/config.ts`)

```typescript
export interface RoleTier {
  harness: AgentId;
  model: string;
  effort?: ReasoningEffort;
}

export interface RoleBinding {
  harness: AgentId;
  model: string;
  effort?: ReasoningEffort;
  fallbacks?: RoleTier[];
}

export interface TiersConfig {
  cooldownMinutes?: number; // default 60
}
```

### Falha (`src/core/errors.ts`)

```typescript
export type FailureCode =
  | "HARNESS_CRASH"
  | "TASK_ERROR"
  | "SPAWN_FAILED"
  | "TIMEOUT"
  | "SHUTDOWN"
  | "STORE_BUSY"
  | "USAGE_LIMIT"
  | "UNKNOWN";

export interface FailureInfo {
  code: FailureCode;
  blame: FailureBlame;
  retryable: boolean;
  reason?: string;
  detail?: string;
  where?: string;
  signal?: string;
  resetsAt?: string; // ISO 8601, omitted when harness does not report reset
}
```

### Evento (`src/core/events.ts`)

```typescript
export interface SessionFallbackEvent extends BaseAgentEvent {
  type: "session.fallback";
  from: { harness: AgentId; model: string };
  to: { harness: AgentId; model: string };
  reason: "USAGE_LIMIT" | "COOLDOWN";
  tier: number;
}
```

### SQLite Cooldowns (`src/store/database.ts`)

```sql
CREATE TABLE IF NOT EXISTS harness_cooldowns (
  harness TEXT PRIMARY KEY,
  until TEXT NOT NULL,
  reason TEXT,
  updated_at TEXT NOT NULL
);
```

### IPC (`src/daemon/protocol.ts`)

- `RunOptions`: adicionar `rawPrompt?: string`.
- Resposta de `session.create`: `{ session: Session; skippedTiers?: Array<{ harness: AgentId; model: string; until: string }> }`.
- Resposta de `session.get`: `{ session: Session; events: AgentEvent[]; eventCount: number; fallbacks?: SessionFallbackEvent[] }`.
- `Session` (apenas na resposta de leitura de `session.list`, sem coluna): `originAgent?: AgentId`.
- Resposta de `doctor`: adicionar `cooldowns?: HarnessCooldown[]`.

---

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| -------------- | -------- | ----------- |
| `USAGE_LIMIT` com próximo tier disponível | `session.failed` persistido sem broadcast/status terminal; `session.fallback` gravado; logs rotacionados; próximo tier inicia | `run` e `wait` continuam vivos no mesmo id; `show`/`logs`/Runs mostram a troca |
| `USAGE_LIMIT` no último tier (ou sem fallback) | `failure.detail` lista os tiers tentados; status `failed`; cooldown marcado | `run` e `wait` saem com código 3; `show` exibe `[infra, retryable] USAGE_LIMIT` |
| Falha não-`USAGE_LIMIT` em tier de fallback (ex.: `TASK_ERROR`, `HARNESS_CRASH`, `SPAWN_FAILED`) | Nenhum fallback adicional; sessão termina com essa falha | Erro real preservado; exit code correspondente (1, 2 ou 3) |
| `STORE_BUSY` + texto de limite no mesmo erro | `classifyFailure` checa `STORE_BUSY` antes | Tratado como lock do store (recuperável), nunca como limite de conta |
| Duplicata `error` + `turn.failed` do Codex | Fallback só reage a `session.failed` | Exatamente um tier é descido |
| `stop` durante a transição assíncrona | `cancellingFallback` cancela antes de `driver.start` (ou para se já subiu); status `stopped` | Nenhum tier seguinte roda; sessão fecha `stopped` |
| `SIGTERM` durante a transição assíncrona | Sessão segue não terminal até `runShutdown` marcar `interrupted` (`SHUTDOWN`) | Exit 3; comportamento idêntico a sessão ativa |
| Daemon reinicia entre `session.failed` e início do próximo tier | `revivePendingFallbacks` no `recover()` lê eventos e inicia `nextTier` (ou `last.to` no caso `start_only`) | Nenhum tier perdido e nenhum tier repetido |
| Diretório de trabalho contém alterações parciais | Sem `git reset` nem `git stash`; prompt inclui `FALLBACK_NOTICE` | Próximo tier inspeciona `git status` / `git diff` e continua |
| `fallbacks` inválido ou duplicado no `config.json` | `resolveRoleTiers` ignora só a entrada inválida ou repetida | Binding principal e demais tiers seguem válidos |
| Duplicata editada no Setup web | Validação no cliente e no servidor (HTTP 422) | Botão de salvar bloqueado com a linha repetida destacada |

---

## Riscos e desvios

### Desvio 1: `claude` no caminho `run` não usa `--agent`

O enunciado sugeria que "`claude` takes the role as `--agent`; other harnesses get the composed prompt". O código real contradiz isso:

- `src/cli/commands/run.ts:96-98` chama `resolveRolePrompt(resolvePluginDir(), opts.role, prompt)` para **todos** os harnesses, inclusive `claude`.
- `src/drivers/claude/driver.ts:14-36` (`buildClaudeArgs`) **não** suporta nem emite `--agent`; essa flag é exclusiva do caminho `codedeck open` (`CLAUDE.md:52`, `src/core/roles.ts:49-50`).

**Decisão**: o motor de fallback usa `resolveRolePrompt` para todos os harnesses, mantendo paridade exata com `codedeck run --role` (TIER-08). Se `ClaudeDriver` ganhar `--agent` no futuro, a mudança ficará centralizada em `resolveRolePrompt` / `buildClaudeArgs`, fora do escopo desta feature.

### Desvio 2: `source_key` colidiria após rotação de logs no mesmo `session_id`

`SessionRuntime.handleLine` (`src/drivers/session-runtime.ts:276`) grava `sourceKey = "${stream}:${offset}:${idx}"` e `src/store/database.ts:185` impõe `UNIQUE(session_id, source_key)`. Resetar o arquivo de log para o offset 0 na mesma sessão sem prefixar a geração faria o `EventStore.append` (`src/store/events.ts:19-24`) descartar silenciosamente os eventos do tier 2.

**Mitigação**: adicionar `logGeneration` opcional em `SessionRuntime` e prefixar `t${logGeneration}:` quando `logGeneration > 0` (mantendo o formato legado quando `0`/omitido). O daemon deriva `logGeneration` da contagem de `session.fallback` com `reason === "USAGE_LIMIT"`, sem coluna nova no SQLite.

---

## Risks & Concerns

| Concern | Location (file:line) | Impact | Mitigation |
| ------- | -------------------- | ------ | ---------- |
| `claude`, `grok` e `omp` sem amostra real de limite | `src/core/errors.ts:61-68` | Falhas de limite desses três seguirão caindo em `UNKNOWN`/`TASK_ERROR` | Lacuna documentada; nenhum padrão especulativo adicionado. Quando houver amostra real, basta incluir em `USAGE_LIMIT_PATTERNS` + fixture |
| `workerSourceKey` colide no fallback `antigravity -> omp` | `src/core/usage-source.ts:14-16` | Ambos usam `session:${id}`, podendo sobrescrever métricas de uso na tabela `usage_sources` | Fora do escopo alterar `usage-source.ts` (invalidaria chaves históricas). Registrado como follow-up caso esse par seja usado com frequência |
| `prompt` composto já gravado em `turn.started` para sessões legadas | `src/cli/commands/run.ts:200`, `src/daemon/daemon.ts:1662` | Sem `rawPrompt`, reaplicar `resolveRolePrompt` duplicaria `ultra.md` + role | Novos runs enviam `rawPrompt` (guardado em `raw` do primeiro `turn.started`). Sessões legadas sem `rawPrompt` recebem `buildFallbackPrompt` sem re-compor |
| `broadcast` envia `done` em todo `session.failed` | `src/daemon/daemon.ts:1618-1624` | `run.ts:275` e `wait.ts:46` sairiam no meio do fallback | Suprimir `broadcast` do `session.failed` intermediário quando houver fallback elegível |
| `startDriverForSession` no catch de `session.create` não grava `session.failed` no `EventStore` | `src/daemon/daemon.ts:916-930` | Falha síncrona de spawn inicial não fica em `events` | Não alterar fora do escopo; o fallback depende do `session.failed` emitido pelo `SessionRuntime` (linha 171) |
| `tests/doctor-roles.test.ts` faz `toEqual` estrito na linha de `RoleReadiness` | `tests/doctor-roles.test.ts:37-42` | Adicionar `tiers: []` sempre quebraria o teste existente | Omitir a chave `tiers` quando a role não tem fallbacks válidos |
| `setup-routes.ts` tem `hasOnlyKeys` rígido em `isRoleBinding` | `src/web/setup-routes.ts:230` | Rejeitaria `fallbacks` com HTTP 400 | Atualizar `isRoleBinding` e `changedBindings` na Fase 6 |
| `daemon.ts` já tem 2245 linhas | `src/daemon/daemon.ts` | Crescer mais aumenta acoplamento e risco de regressão | Lógica pura isolada em `src/daemon/fallback.ts` e SQL em `src/store/cooldowns.ts`; mudanças mínimas e sequenciais em `daemon.ts` |

---

## Tech Decisions (only non-obvious ones)

| Decision | Choice | Rationale |
| -------- | ------ | --------- |
| Índice do tier tentado | Derivado de eventos `session.fallback` persistidos | Evita migração de coluna em `sessions`, mantém uma única fonte de verdade e suporta os dois pontos de crash no boot (`emit_and_start` e `start_only`) |
| Rotação de logs na troca | Ativo sempre em `<sessionId>.ndjson`; anterior arquivado como `.tier-<n>.ndjson` | Preserva todos os caminhos de `recover()`, `readSessionProcessMetadata`, `reviveStoreBusyFailures` e `AntigravityDriver.attach` sem alterações de path |
| Prefixo de `sourceKey` | `t${logGeneration}:` quando `logGeneration > 0` | Evita colisão com `UNIQUE(session_id, source_key)` após reset de offset, sem alterar sessões legadas (`generation === 0`) |
| Recuperação do prompt original | `rawPrompt` opcional em `RunOptions`, salvo em `raw` do primeiro `turn.started` | Zero migração de schema e evita duplicar `ultra.md` + corpo da role ao trocar de tier |
| Onde escolher o tier inicial em cooldown | No daemon, dentro de `session.create` | O daemon é dono do `CooldownStore`, evita round-trip extra de IPC e protege também chamadores IPC fora da CLI |
| Cooldown `until` concorrente | Upsert SQL mantendo o maior `until` | Garante atomicidade quando dois workers batem no limite ao mesmo tempo (TIER-14) |
| TIER-06 na Fase 2 (P1) | Implementado junto de config tiers, antes da Fase 4 | `spec.md` classifica TIER-06 como P1; assim P1 (TIER-01..TIER-13) fecha completo antes de qualquer tarefa P2 |
| `send` após fallback | Sem código novo; usa `sessions.agent` e `sessions.nativeSessionId` atualizados | Resetar `nativeSessionId` na troca e atualizar `agent`/`model` faz `session.send` cair naturalmente no harness final (TIER-09) |

---

## Test Mapping by Requirement ID

| Requirement ID | Test File(s) |
| -------------- | ------------ |
| TIER-01 | `tests/failure.test.ts`, `tests/codex-parser-errors.test.ts`, `tests/antigravity-driver.test.ts`, `tests/opencode-parser.test.ts`, `tests/terminal-synth.test.ts` |
| TIER-02 | `tests/failure.test.ts`, `tests/antigravity-driver.test.ts`, `tests/opencode-parser.test.ts` |
| TIER-03 | `tests/failure.test.ts` |
| TIER-04 | `tests/config-tiers.test.ts` |
| TIER-05 | `tests/config-tiers.test.ts` |
| TIER-06 | `tests/doctor-roles.test.ts` |
| TIER-07 | `tests/daemon-fallback.test.ts`, `scripts/tier-fallback-gate.sh` (opcional / manual) |
| TIER-08 | `tests/daemon-fallback.test.ts` |
| TIER-09 | `tests/daemon-fallback.test.ts`, `tests/session-runtime.test.ts` |
| TIER-10 | `tests/daemon-fallback.test.ts`, `tests/events.test.ts` |
| TIER-11 | `tests/daemon-fallback.test.ts`, `tests/codex-parser-errors.test.ts` |
| TIER-12 | `tests/daemon-fallback.test.ts` |
| TIER-13 | `tests/daemon-fallback.test.ts` |
| TIER-14 | `tests/cooldown-store.test.ts`, `tests/daemon-cooldown.test.ts` |
| TIER-15 | `tests/daemon-cooldown.test.ts`, `tests/run-role.test.ts` |
| TIER-16 | `tests/cooldown-store.test.ts`, `tests/daemon-cooldown.test.ts` |
| TIER-17 | `tests/show-tiers.test.ts`, `tests/logs-format.test.ts` |
| TIER-18 | `tests/web-sessions-routes.test.ts`, `tests/web-runs-page.test.ts` |
| TIER-19 | `tests/setup-web.test.ts`, `tests/setup-page.test.ts` |
| TIER-20 | `tests/setup-plan.test.ts`, `tests/setup-wizard.test.ts`, `tests/setup-cli-contract.test.ts` |
