FAIL

# harness-tiers Validation

**Data**: 2026-12-19
**Spec**: `.specs/features/harness-tiers/spec.md`
**Diff range**: `5f58aed..74db8b3` (`feat/harness-tiers`, 68 arquivos)
**Verifier**: independente (autor != verificador)

---

## Gate Check

Comando executado na árvore real (`/home/mrt/dev/codedeck-harness-tiers`, sem alterações):

```bash
npx tsc --noEmit -p . && npx vitest run tests/failure.test.ts tests/config-tiers.test.ts tests/fallback.test.ts tests/daemon-fallback.test.ts tests/daemon-cooldown.test.ts tests/cooldown-store.test.ts tests/session-runtime.test.ts tests/show-tiers.test.ts tests/web-runs-page.test.ts tests/setup-web.test.ts tests/setup-page.test.ts tests/doctor-roles.test.ts
```

- Exit code: `0`
- `tsc --noEmit -p .`: sem erros
- Vitest: `12 passed (12)`, `187 passed (187)`, duração `11.55s`

---

## Spec-Anchored Acceptance Criteria e Edge Cases

Critérios de aceite: **36/39** comprovados, **3/39** com gap.
Edge cases: **2/6** comprovados, **4/6** com gap.
Total: **38/45** comprovados, **7/45** com gap.

### P1: Limite de conta reconhecido

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-01 | `classifyFailure` retorna `USAGE_LIMIT`, `blame: infra`, `retryable: true` para padrões conhecidos | `tests/failure.test.ts:37-52` `toMatchObject({ code: "USAGE_LIMIT", blame: "infra", retryable: true })` | PASS |
| TIER-02 | `resetsAt` ISO 8601 calculado a partir do horário do evento | `tests/failure.test.ts:54-72` (`resetsAt` exato); `tests/antigravity-driver.test.ts:482-500`; `tests/opencode-parser.test.ts:210-226`; `tests/terminal-synth.test.ts:35-79` | PASS |
| TIER-02 | Sem reset na mensagem omite `resetsAt` | `tests/failure.test.ts:74-84` (`"resetsAt" in noReset === false`); `tests/opencode-parser.test.ts:193-208` | PASS |
| TIER-01 | `STORE_BUSY` vence `USAGE_LIMIT` quando ambos casam | `tests/failure.test.ts:87-95` (`code: "STORE_BUSY"`, sem `resetsAt`) | PASS |
| TIER-03 | `run` e `wait` saem com código 3 quando sessão termina `failed` com `USAGE_LIMIT` | `tests/failure.test.ts:118` (`exitCodeForOutcome` retorna `3`); `src/cli/commands/wait.ts:63` e `src/cli/commands/run.ts:296,343` usam `exitCodeForOutcome` (nota: não há teste CLI fim-a-fim específico para exit 3 de `USAGE_LIMIT`) | PASS |
| TIER-01 | Classifica como `USAGE_LIMIT` cada amostra real de codex, antigravity e opencode em `tests/fixtures/` | `tests/codex-parser-errors.test.ts:82-98` (`error-turn-failed.jsonl`); `tests/antigravity-driver.test.ts:482-500` (`usage-limit.jsonl`); `tests/opencode-parser.test.ts:193-208` (`usage-limit.jsonl`) | PASS |

### P1: Tiers por role no config

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-04 | `agents.<role>.fallbacks` resolve principal seguido dos fallbacks na ordem | `tests/config-tiers.test.ts:13-33` | PASS |
| TIER-05 | Entrada inválida (harness desconhecido, modelo vazio) é ignorada sem derrubar as demais | `tests/config-tiers.test.ts:80-105` | PASS |
| TIER-05 | `fallbacks` ausente ou não-lista resolve único tier | `tests/config-tiers.test.ts:62-78` | PASS |
| TIER-05 | Repetição de harness e modelo de tier anterior é ignorada | `tests/config-tiers.test.ts:107-132` | PASS |
| TIER-06 | `codedeck doctor` avisa role e harness de fallback não detectado | `tests/doctor-roles.test.ts:171-195` e `197-242` | PASS |
| TIER-21 | Mais de 2 fallbacks válidos e distintos usa só os 2 primeiros (teto de 3 tiers) | `tests/config-tiers.test.ts:134-160` e `162-186` (`MAX_ROLE_TIERS === 3`) | PASS |
| TIER-21 | `codedeck doctor` avisa role e cada harness e modelo ignorado além do teto | `tests/doctor-roles.test.ts:244-316` | PASS |

### P1: Worker desce de tier sozinho

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-07 | `run --role` com `USAGE_LIMIT` inicia próximo tier no mesmo diretório (`cwd` ou worktree) | `tests/daemon-fallback.test.ts:232-296` (`tier2.starts[0]!.cwd === workDir`, `noWorktree: true`) | PASS |
| TIER-08 | Prompt enviado é original + aviso de trabalho parcial + contrato da role aplicado uma vez | `tests/daemon-fallback.test.ts:419-475` (tier 2 e tier 3 sem recompor); `tests/run-role.test.ts:118` | PASS |
| TIER-09 | Mantém id, `runId`, `parentId`, role e nome; atualiza harness e modelo e limpa `nativeSessionId` | `tests/daemon-fallback.test.ts:281-289` e `477-543` | PASS |
| TIER-09 | Mantém sessão não terminal durante a troca (sem `done` intermediário) | `tests/daemon-fallback.test.ts:298-370` | PASS |
| TIER-10 | Grava `session.fallback` com `from`, `to`, `reason: USAGE_LIMIT` e índice `tier` | `tests/daemon-fallback.test.ts:372-417` | PASS |
| TIER-11 | Último tier falhando com `USAGE_LIMIT` termina `failed` com tiers tentados em `failure.detail` | `tests/daemon-fallback.test.ts:604-644` | PASS |
| TIER-11 | Falha diferente de `USAGE_LIMIT` em tier de fallback para sem tentar próximo tier | `tests/daemon-fallback.test.ts:646-699` | PASS |
| TIER-12 | `origin: open`, sem role ou role sem binding não faz fallback | `tests/daemon-fallback.test.ts:761-796` | PASS |
| TIER-11 | Cada tier é tentado no máximo uma vez por sessão | `tests/fallback.test.ts:197-206`; `tests/daemon-fallback.test.ts:604-644,916-1014` | PASS |
| TIER-09 | `send` após fallback roda no harness em que a sessão terminou | `tests/daemon-fallback.test.ts:1016-1071` | PASS |
| TIER-13 | SIGTERM durante a troca termina `interrupted` com `SHUTDOWN` e não inicia próximo tier | `tests/daemon-fallback.test.ts:852-914` (spy síncrono em `roles.resolveRolePrompt`) | GAP |
| TIER-13 | Reinício com falha `USAGE_LIMIT` gravada e tier seguinte não iniciado inicia esse tier no boot | `tests/daemon-fallback.test.ts:916-1014` (`emit_and_start`, `start_only` e não repetir `sess-boot-done`) | PASS |

### P2: Cooldown do harness esgotado

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-14 | `USAGE_LIMIT` marca cooldown até `resetsAt`, ou `tiers.cooldownMinutes` (padrão 60) | `tests/daemon-cooldown.test.ts:147-198` (`resetsAt`), `200-248` (`cooldownMinutes: 25`); `tests/config-tiers.test.ts:206-211` (padrão 60) | PASS |
| TIER-15 | Runs novos de role começam no primeiro tier cujo harness não está em cooldown | `tests/daemon-cooldown.test.ts:311-412`; `tests/fallback.test.ts:222-239` | PASS |
| TIER-15 | Pular principal imprime em stderr harness e horário, e grava `session.fallback` com `COOLDOWN` | `tests/daemon-cooldown.test.ts:398-411`; `tests/run-role.test.ts:263-288` | PASS |
| TIER-15 | Todos os tiers em cooldown começa pelo principal | `tests/daemon-cooldown.test.ts:414-478`; `tests/fallback.test.ts:241-252` | PASS |
| TIER-14 | Quando cooldown expira, runs novos voltam a começar por ele | `tests/cooldown-store.test.ts:48-76` e `tests/fallback.test.ts:213-220` (sem teste em `Daemon.session.create` após expiração) | GAP |
| TIER-16 | Cooldowns ativos sobrevivem a reinício do daemon | `tests/cooldown-store.test.ts:78-99`; `tests/daemon-cooldown.test.ts:367-373` | PASS |
| TIER-14 | Sessão `completed` num harness em cooldown encerra o cooldown desse harness | `tests/daemon-cooldown.test.ts:480-516` e `473-477` | PASS |

### P2: Caminho dos tiers visível

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-17 | `codedeck show` lista tiers percorridos em ordem com o motivo de cada troca | `tests/show-tiers.test.ts:69-85,87-99`; `tests/daemon-fallback.test.ts:1073-1128` | PASS |
| TIER-18 | Página Runs exibe harness de origem e atual na linha, e detalhe mostra cada `session.fallback` na lista de eventos | Linha: `tests/web-runs-page.test.ts:522-541`, `tests/daemon-fallback.test.ts:1130-1165`, `tests/web-sessions-routes.test.ts:119-136`. Detalhe: `src/web/sessions-routes.ts:347-350` descarta `result.fallbacks` e limita a `RECENT_EVENTS = 12` | GAP |
| TIER-18 | Página Runs rotula `USAGE_LIMIT` como limite de conta e mostra `resetsAt` quando existir | `tests/web-runs-page.test.ts:543-565`; `tests/web-sessions-routes.test.ts:62-73` | PASS |

### P2: Editar tiers no Setup

| Req | Critério (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-19 | Adicionar, remover ou reordenar fallbacks na página Setup e salvar grava `agents.<role>.fallbacks` na ordem | `tests/setup-page.test.ts:689-739,791-822`; `tests/setup-web.test.ts:527-557,669-695,716-770` | PASS |
| TIER-19 | Harness e modelo repetido na página Setup recusa salvar e aponta a linha repetida | `tests/setup-page.test.ts:761-789,824-839`; `tests/setup-web.test.ts:559-593,595-630` | PASS |
| TIER-21 | Com 3 tiers no Setup oculta controle de adicionar fallback e rota recusa mais de 2 fallbacks | `tests/setup-page.test.ts:741-759`; `tests/setup-web.test.ts:632-667` | PASS |
| TIER-20 | `codedeck setup` preserva `fallbacks` existentes ao gravar bindings | `tests/setup-plan.test.ts:130-157`; `tests/setup-wizard.test.ts:1168-1190`; `tests/setup-cli-contract.test.ts:436-465` | PASS |

### Edge Cases

| Req | Edge Case (resumo) | Evidência (`file:line` + asserção) | Veredito |
| --- | --- | --- | --- |
| TIER-07 | Limite após edições de arquivos entrega diretório como está, sem reset nem stash | Nenhum teste cria arquivos editados/untracked nem usa worktree em fallback | GAP |
| TIER-11 | Mesma mensagem como `error` e `turn.failed` (codex) desce um único tier | `tests/daemon-fallback.test.ts:545-602` (`error-turn-failed.jsonl`) | PASS |
| TIER-13 | `stop` durante a troca termina `stopped` e próximo tier não inicia | `tests/daemon-fallback.test.ts:798-850` (spy síncrono em `roles.resolveRolePrompt`; mutante M15b sobreviveu) | GAP |
| TIER-11 | Tier seguinte falha ao iniciar (`SPAWN_FAILED`) termina com `SPAWN_FAILED` | `tests/daemon-fallback.test.ts:701-759` (evento `session.failed` com `SPAWN_FAILED`; nota: rejeição direta de `driver.start()` cai em `classifyFailure` em `daemon.ts:1969`, que não reconhece `ENOENT` como `SPAWN_FAILED`) | PASS |
| TIER-14 | Dois workers da mesma role batendo no limite ao mesmo tempo descem por conta própria e cooldown fica com `resetsAt` mais tardio | `tests/daemon-cooldown.test.ts:250-309` (role sem fallbacks; ordem determinística `later` depois `earlier`) | GAP |
| TIER-01 | Saída do trabalho do agente contendo padrão de limite, sem falha do harness, segue sem fallback | `tests/antigravity-driver.test.ts:533-541`; `tests/opencode-parser.test.ts:228-241` (faltam teste para codex, teste no daemon e teste em `terminal.ts` para `exitCode === 0, hasMessage === true` com stderr contendo o padrão) | GAP |

---

## Discrimination Sensor

Executado em worktree descartável `/tmp/codedeck-sensor-QoCS5M` (`HEAD 74db8b3`), com symlink para `node_modules`. Baseline `git status --porcelain` antes e depois: vazio (`[]`). Worktree removido com `git worktree remove --force`.

Mutantes injetados: **19** | Mortos: **15** | Sobreviventes: **4**.

| ID | Arquivo:linha | Falha injetada | Testes rodados | Resultado |
| --- | --- | --- | --- | --- |
| M1 | `src/core/errors.ts:128` | Checar `USAGE_LIMIT` antes de `STORE_BUSY` | `tests/failure.test.ts` | Killed (1 failed / 11 passed) |
| M2 | `src/core/errors.ts:133` | Trocar `blame: "infra"` por `"harness"` em `USAGE_LIMIT` | `tests/failure.test.ts` | Killed (1 failed / 11 passed) |
| M3 | `src/config/config.ts:41` | `MAX_ROLE_TIERS` de `3` para `4` | `config-tiers`, `doctor-roles`, `setup-web`, `setup-page` | Killed (4 failed / 72 passed) |
| M4 | `src/config/config.ts:137` | Remover checagem de tier duplicado | `tests/config-tiers.test.ts` | Killed (2 failed / 9 passed) |
| M5 | `src/daemon/fallback.ts:99` | Fazer fallback também em `TASK_ERROR` | `fallback`, `daemon-fallback` | Killed (1 failed / 34 passed) |
| M6 | `src/daemon/fallback.ts:103` | Trocar `nextIndex >= tiers.length` por `>` | `fallback`, `daemon-fallback` | Killed (2 failed / 33 passed) |
| M7 | `src/daemon/fallback.ts:159` | Todos em cooldown retorna último tier em vez do principal | `fallback`, `daemon-cooldown` | Killed (2 failed / 23 passed) |
| M8 | `src/daemon/daemon.ts:1939` | Não limpar `nativeSessionId` na troca de tier | `tests/daemon-fallback.test.ts` | Killed (1 failed / 15 passed) |
| M9 | `src/daemon/daemon.ts:2233` | Fazer broadcast do `session.failed` intermediário | `tests/daemon-fallback.test.ts` | Killed (1 failed / 15 passed) |
| M10 | `src/daemon/daemon.ts:639` | Forçar `logGeneration = 0` em `recover()` | `daemon-fallback`, `daemon-cooldown`, `session-runtime` | **Survived** (34 passed) |
| M11 | `src/daemon/daemon.ts:2338` | Não limpar cooldown em `session.completed` | `tests/daemon-cooldown.test.ts` | Killed (2 failed / 4 passed) |
| M12 | `src/store/cooldowns.ts:36` | `excluded.until < harness_cooldowns.until` (mais cedo vence) | `cooldown-store`, `daemon-cooldown` | Killed (2 failed / 8 passed) |
| M13 | `src/drivers/session-runtime.ts:293` | Remover prefixo `t<gen>:` de `sourceKey` | `tests/session-runtime.test.ts` | Killed (1 failed / 11 passed) |
| M14 | `src/daemon/daemon.ts:2160` | Remover guarda `if (!this.fallbackInFlight.has(sessionId))` | `tests/daemon-fallback.test.ts` | **Survived** (16 passed) |
| M15 | `src/daemon/daemon.ts:1956` | Remover checagem `cancellingFallback` em `executeFallback` | `tests/daemon-fallback.test.ts` | **Survived** (16 passed; mascarado pela linha 1818) |
| M15b | `src/daemon/daemon.ts:1818` | Remover checagem `cancellingFallback` em `startDriverForSession` | `tests/daemon-fallback.test.ts` | **Survived** (16 passed; mascarado pela linha 1956) |
| M16 | `src/drivers/session-runtime.ts:67` | Desabilitar `fs.renameSync` em `rotateSessionLogs` | `session-runtime`, `daemon-fallback` | Killed (2 failed / 26 passed) |
| M17 | `src/daemon/daemon.ts:2195` | Chamar `updateSessionFromEvent` mesmo com `fallbackPlan` | `tests/daemon-fallback.test.ts` | Killed (12 failed / 4 passed) |
| M18 | `src/daemon/daemon.ts:1818,1956` | Remover `cancellingFallback` nos dois pontos simultaneamente | `tests/daemon-fallback.test.ts` | Killed (1 failed / 15 passed) |

---

## Gaps ranqueados

1. **TIER-18 (defeito real): `ipcRecentEvents` descarta `result.fallbacks` na página Runs.**
   `src/web/sessions-routes.ts:347-350` chama `session.get` com `recent: RECENT_EVENTS` (`12`) e devolve apenas `result.events`. Quando um worker emite mais de 12 eventos após descer de tier, o evento `session.fallback` sai da janela e some do detalhe da página Runs, violando o requisito de mostrar cada `session.fallback` na lista de eventos.
   **Menor correção**: em `ipcRecentEvents` (ou na rota `/api/sessions/events`), mesclar `result.fallbacks` com `result.events` deduplicando por timestamp/tipo/tier (ordenado), e cobrir com teste em `tests/web-sessions-routes.test.ts` com mais de 12 eventos após um `session.fallback`.

2. **TIER-13 (lacuna de prova + estado inconsistente em cancelamento): testes de `stop` e `SIGTERM` usam spy síncrono em `roles.resolveRolePrompt`.**
   Em `tests/daemon-fallback.test.ts:798-914`, o cancelamento dispara dentro de `roles.resolveRolePrompt` (`src/daemon/daemon.ts:1953`), antes de `startDriverForSession` começar.
   - Os dois guardas (`daemon.ts:1956` e `daemon.ts:1818`) se mascaram (M15 e M15b sobrevivem isoladamente; só M18 morre).
   - Nenhuma das janelas reais é testada: microtask entre `COMMIT` em `persistDriverEvent` (`daemon.ts:2205`) e `executeFallback` (`daemon.ts:2233`), `await driver.start(...)` pendente (`daemon.ts:1837`) e polling de `nativeSessionId` (`daemon.ts:1859-1881`). No `SIGTERM` real, `runShutdown` (`daemon.ts:2445`) não mata um filho que ainda não gravou `pid` (`daemon.ts:1857`), e `onSignal` (`daemon.ts:2408`) chama `process.exit(0)` ao final do drain.
   - Antes do retorno em `daemon.ts:1956`, o código já emitiu `session.fallback` (`daemon.ts:1915`), rotacionou logs (`daemon.ts:1920`) e atualizou `sessions.agent`/`model` para o tier 2 (`daemon.ts:1932`), embora o tier 2 nunca tenha iniciado.
   **Menor correção**: testar `session.stop` e `handleShutdown("SIGTERM")` com `driver.start()` segurado por uma promise (garantindo que `driver.stop` é chamado no retorno e status termina `stopped`/`interrupted` com `SHUTDOWN`), e na janela de microtask pós-`COMMIT`. Idealmente verificar `cancellingFallback`/`shuttingDown` antes de gravar `session.fallback`, rotacionar logs e trocar `agent`.

3. **TIER-13 / dedupe (mutante M10 sobreviveu): `recover()` não tem teste para `logGeneration` ao reattachar sessões em tier 2 ou 3.**
   `src/daemon/daemon.ts:639-649` calcula `logGeneration = deriveTierProgress(this.events.listAll(s.id)).usageLimitFallbacks` e passa ao `driver.attach(...)`, mas nenhum teste exercita esse caminho (forçar `logGeneration = 0` passa 34/34 testes).
   **Menor correção**: em `tests/daemon-fallback.test.ts`, semear uma sessão `working` com PID vivo, log em disco e 1 (ou 2) eventos `session.fallback` de `USAGE_LIMIT`, chamar `seam(daemon).recover()` e asserir `driver.attach` chamado com `logGeneration: 1` (ou `2`).

4. **TIER-01 (Edge Case): cobertura parcial para saída de trabalho do agente contendo padrão de limite.**
   `tests/antigravity-driver.test.ts:533-541` e `tests/opencode-parser.test.ts:228-241` cobrem esses dois parsers. Faltam teste para `parseCodexLine` com `item.completed` (`agent_message`) contendo `"You've hit your usage limit"`, teste no daemon comprovando que `message`/`text.delta` com padrão de limite seguido de `session.completed` não dispara fallback, e teste em `tests/terminal-synth.test.ts` para `exitCode: 0, hasMessage: true` com stderr contendo `"Usage limit reached"`. Além disso, `src/drivers/terminal.ts:77` passa `input.stderr` cru a `classifyFailure` quando `exitCode !== 0` sem frame terminal; qualquer harness que ecoar stderr de subprocessos da tarefa em seu próprio stderr pode gerar falso `USAGE_LIMIT`.
   **Menor correção**: adicionar os três testes citados e documentar (ou filtrar) o limite de `stderr` em `terminal.ts`.

5. **TIER-14 (Edge Case): teste concorrente não exercita dois workers descendo de tier ao mesmo tempo.**
   `tests/daemon-cooldown.test.ts:250-309` roda dois workers da mesma role sem `fallbacks` e injeta `later` antes de `earlier` (`count === 1 ? later : earlier`). Não prova que ambos os workers descem independentemente para o tier 2 e também não cobre `earlier` seguido de `later` no nível do daemon (embora `tests/cooldown-store.test.ts:23-46` cubra o SQLite).
   **Menor correção**: adicionar `fallbacks` ao teste concorrente em `tests/daemon-cooldown.test.ts`, esperar os dois concluírem no tier 2 e asserir `cooldowns[0].until === later` invertendo a ordem (`earlier` primeiro, `later` depois).

6. **TIER-07 (Edge Case): preservação de arquivos editados e worktree no fallback não tem teste.**
   `tests/daemon-fallback.test.ts:232-296` usa `noWorktree: true` e verifica apenas `cwd === workDir`, sem criar arquivos modificados ou não rastreados para provar ausência de `git reset` ou `git stash`.
   **Menor correção**: em `tests/daemon-fallback.test.ts`, gravar um arquivo modificado/novo em um repositório git (ou `worktree`) antes da falha `USAGE_LIMIT` e asserir no `onStart` do tier 2 que o arquivo permanece intacto e `start.cwd` é o caminho do worktree.

7. **TIER-14 (AC 5): expiração de cooldown não tem teste em `Daemon.session.create`.**
   A expiração é testada apenas em unidade (`tests/cooldown-store.test.ts:48-76` e `tests/fallback.test.ts:213-220`), sem provar via `session.create` que, após `until`, um run novo volta ao tier principal sem `skippedTiers` nem `session.fallback`.
   **Menor correção**: adicionar caso em `tests/daemon-cooldown.test.ts` inserindo cooldown no passado e criando sessão de role para asserir `agent === principal`, `skippedTiers === undefined` e nenhum evento `session.fallback`.

8. **TIER-11 (mutante M14 sobreviveu): guarda `fallbackInFlight` em `persistDriverEvent` não tem teste.**
   `src/daemon/daemon.ts:2160` (`if (!this.fallbackInFlight.has(sessionId))`) sobreviveu quando trocada por `if (true)`, porque o teste de duplicata do codex retorna em `attachDriverEvents:2234` no primeiro `session.failed`.
   **Menor correção**: adicionar teste em `tests/daemon-fallback.test.ts` disparando um segundo `persistDriverEvent` com `USAGE_LIMIT` enquanto `fallbackInFlight` contém a sessão, garantindo que nenhum segundo `fallbackPlan` é retornado.

---

## Observações fora dos ACs (não contadas nos 45 itens)

- `src/web/setup-page.ts:624-629,1749-1762`: `offCatalogRoles` e `offCatalogConfirmed` checam apenas o binding principal. Como `src/web/setup-routes.ts:356-361` valida novos fallbacks no catálogo e retorna `422 unknown-model`, escolher um modelo de fallback fora do catálogo na UI não oferece checkbox de confirmação e bloqueia o salvamento.
- `src/daemon/daemon.ts:1969`: se `driver.start()` rejeitar diretamente com erro `ENOENT` (em vez de emitir `session.failed` via `SessionRuntime.spawn`), `classifyFailure(msg)` retorna `UNKNOWN`, não `SPAWN_FAILED`.
