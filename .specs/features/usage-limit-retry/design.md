# Usage Limit Retry Design

**Spec**: `.specs/features/usage-limit-retry/spec.md`
**Status**: Approved

---

## Architecture Overview

O banco é a fonte da verdade da espera. Uma sessão esperando é uma linha `idle` com `retry_at`; não existe estado por sessão em memória. Um único timer no daemon olha a menor `retry_at` e, quando ela vence, acorda as linhas vencidas. `stop`, restart e shutdown só precisam mexer (ou não mexer) na linha.

```mermaid
stateDiagram-v2
    [*] --> working
    working --> tierSwitch: USAGE_LIMIT, há tier não tentado
    tierSwitch --> working
    working --> idle: USAGE_LIMIT, sem tier (session.waiting)
    idle --> working: retry_at venceu, tier atual aberto (mesma conversa)
    idle --> tierSwitch: retry_at venceu, só outro tier aberto
    idle --> idle: retry_at venceu, nenhum tier aberto
    idle --> failed: passou do teto
    idle --> stopped: stop
    working --> failed: USAGE_LIMIT além do teto ou retry desligado
```

## Code Reuse Analysis

| Component | Location | How to Use |
| --------- | -------- | ---------- |
| `nextFallbackTier`, `deriveTierProgress`, `exhaustedTierFailure` | `src/daemon/fallback.ts` | Continuam decidindo primeiro; a espera só entra quando eles dizem que não há tier |
| `executeFallback` | `src/daemon/daemon.ts` | Troca de tier na retomada e recomeço sem id nativo (`mode: "restart"`), com o cancelamento por `stop` que já existe |
| `runResumeTurn` | `src/daemon/daemon.ts` | Retomada da mesma conversa |
| `CooldownStore` | `src/store/cooldowns.ts` | Diz quando cada tier abre |
| `readCodexQuota` | `src/core/quota.ts` | Horário do reset do codex |
| Estado por sessão no parser | `src/drivers/antigravity/driver.ts` | Modelo para o parser do claude lembrar do `rate_limit_event` |

## Components

### `src/daemon/limit-retry.ts` (novo, puro)

- `readLimitStreak(events)`: conta as `session.waiting` seguidas, de trás para a frente, até a primeira `tool.started`, `session.completed` ou mensagem do usuário. Devolve `{ waits, since }`. Só conta como mensagem o `turn.started` com `prompt` e sem `raw.continuation`: o codex imprime um `turn.started` próprio em toda rodada.
- `tierOpensAt(cooldowns, tier)`: fim do cooldown que bloqueia o tier. No tier atual vale o reset que a própria falha anunciou (`announcedReset`), porque a tabela guarda o mais tardio de todas as sessões do harness.
- `planLimitWait({ now, tiers, cooldowns, streak, maxWaitMs })`: `{ retryAt, attempt, since }` ou `undefined` quando passa do teto. `retryAt = max(primeiro tier a abrir, agora + piso) + 1s`; piso 0 na primeira, depois `min(60min, 1min * 2^(attempt-2))`.
- `planLimitWake({ now, current, tiers, cooldowns, ... })`: `resume`, `switch`, `wait` ou `give_up`.
- `buildLimitRetryPrompt(events)`: aviso de continuação se a última rodada teve atividade; senão, o prompt dela.
- `LimitRetryScheduler`: um `setTimeout` em passos de até 30s contra o relógio de parede, relógio injetável, `arm()` e `stop()`.

### `src/daemon/daemon.ts`

- `persistDriverEvent`: no `USAGE_LIMIT` sem tier, grava `session.failed`, `session.waiting`, o cooldown e a linha `idle` em uma transação.
- `attachDriverEvents`: depois de agendar, segue drenando o fluxo, ignora frames terminais e sai sem sintetizar falha nem disparar a fila.
- `retryAfterLimit(id)`: segura `sessionLocks`, encerra harness antigo vivo, replaneja e age.
- `writeWhenFree`: gravações sobre um processo que já iniciou insistem até o banco liberar; desistir deixaria o harness rodando sem leitor.
- `deadLogEnds`: última escrita do log de cada harness que morreu sem daemon; a espera achada no boot conta daí.
- `extractTaskPrompt` (`fallback.ts`): prompt original mais as mensagens posteriores do usuário, para um tier que não tem a conversa. Vale também para o fallback imediato.
- `recover`: pula linhas em espera e as que têm `retry_at` sem PID; o timer é armado depois.
- Shutdown: linhas em espera ficam como estão.
- `session.send`: linha em espera conta como ocupada. `tryDispatch`: não despacha com `retry_at`.

### Cooldown

`cooldownProvider(harness, model)` devolve o provider do opencode ou `""`. A tabela `provider_cooldowns (harness, provider, until, reason, updated_at)` substitui `harness_cooldowns`: a chave antiga é só `harness`, e um daemon velho ainda vivo faz `ON CONFLICT(harness)` nela, então ela não muda de forma. As linhas antigas são movidas com provider `""`.

### Reset por harness

| Harness | Fonte |
| ------- | ----- |
| antigravity | texto "Resets in 1h57m10s" (já existe) |
| opencode | `error.data.responseHeaders["retry-after"]` do frame de erro |
| claude | `rate_limit_event.rate_limit_info.resetsAt`, lembrado até o `result` |
| codex | janela com 100% de uso no rollout mais novo, lida antes da transação |
| grok, omp | sem detecção (sem amostra) |

## Data Models

```typescript
interface Session {
  // ...
  retryAt?: string; // ISO; com status idle, a sessão espera um limite de uso
}

interface SessionWaitingEvent extends BaseAgentEvent {
  type: "session.waiting";
  reason: "USAGE_LIMIT";
  until: string;   // ISO, igual a session.retryAt
  attempt: number; // 1 na primeira espera sem progresso
  since: string;   // ISO, começo da sequência; base do teto
}

interface CodedeckConfig {
  limitRetry?: { enabled?: boolean; maxWaitHours?: number };
}
```

`retry_at` é apagado em todo status terminal, dentro de `SessionStore.setStatus`. Na retomada ele só some quando o PID novo é gravado; assim, um crash no meio volta para a espera.

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| -------------- | -------- | ----------- |
| Banco ocupado ao acordar | A linha continua vencida em qualquer status ativo; o timer tenta de novo em 1s | Atraso de segundos |
| Binário ou diretório sumiu | `session.failed` com `SPAWN_FAILED` | Aparece como falha de infra |
| Harness antigo ainda vivo | `driver.stop` antes de retomar | Nenhum |
| PID vivo sem dono provado (Windows, macOS) | Segura a retomada, com teto em `maxWaitHours`; o registro do processo é apagado quando o daemon vê o fim dele, então o caso só aparece se o daemon caiu antes | Espera mais longa |
| Rollout do codex ilegível | Sem `resetsAt`; cooldown padrão | Sondagem de hora em hora |

## Tech Decisions

| Decision | Choice | Rationale |
| -------- | ------ | --------- |
| Onde fica a espera | Linha no SQLite e um timer | Um mapa de timers por sessão teria de ser refeito no boot e cancelado em cada caminho |
| Status | `idle` + `retryAt` | Já é ativo em `ps`, `wait`, board e web; nenhum código o produz |
| Marca de rodada automática | `raw.continuation: true` no `turn.started` | Separa a retomada do daemon de um `send` do usuário sem campo novo no contrato |
| Claude nativo (`CLAUDE_CODE_RETRY_WATCHDOG`) | Não usar | Só serve para um harness e esconde a espera do daemon |
