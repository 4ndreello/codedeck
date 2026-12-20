# Harness Tiers Specification

## Problem Statement

Quando a conta de um harness bate no limite de uso, o worker morre e o run fica `failed`: foi o caso do `saude-s5` (codex, "You've hit your usage limit"). O CodeDeck nem reconhece o motivo. No store local, as falhas de limite estão gravadas como `UNKNOWN` com `blame: harness` e `retryable: true` (antigravity "Individual quota reached... Resets in 1h57m10s", opencode "weekly usage limit reached"), ou seja, um convite a repetir no mesmo harness esgotado. E cada role aceita um único par harness + modelo (`RoleBinding`), então não há para onde descer.

O usuário quer declarar uma ordem por role (ex.: claude, depois deepseek via opencode) e ver o trabalho continuar sozinho no próximo tier quando o primeiro acaba.

## Goals

- [ ] Limite de conta vira um fato legível por máquina: `failure.code = USAGE_LIMIT`, `blame: infra`, com o horário de reset quando o harness informa
- [ ] Cada role aceita uma lista ordenada de fallbacks além do binding principal
- [ ] Um worker de `run --role` que falha por `USAGE_LIMIT` continua no próximo tier, no mesmo diretório de trabalho, sem ação do usuário e sem o chamador perder o id da sessão
- [ ] Um harness esgotado é pulado nos runs seguintes até o reset, em vez de falhar de novo a cada run
- [ ] O caminho percorrido (qual tier falhou, para qual desceu) aparece em `show`, `logs` e na página Runs

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Sessões `codedeck open` (interativas) | O harness roda sob pty do usuário; trocar de harness no meio da conversa é outro problema. Fica para uma spec própria |
| Fallback em `HARNESS_CRASH`, `TASK_ERROR`, `TIMEOUT`, `SPAWN_FAILED` | Descer de tier nesses casos esconde bug real e gasta a segunda conta à toa |
| Carregar a conversa do tier anterior (resumo ou transcrição) | O próximo tier parte do prompt original e do estado do diretório. Resumo entre harnesses é caro e fica para depois |
| Runs sem role, ou com role sem binding | Não há lista de tiers para consultar; `--agent`/`--model` seguem valendo como hoje |
| Voltar sozinho para o tier principal no meio de uma sessão | A sessão termina no harness em que caiu; só runs novos voltam ao principal depois do reset |
| Várias contas do mesmo harness | Tier é harness + modelo; troca de credencial é outro recurso |
| Esperar o reset e retomar no mesmo harness | Alternativa válida a descer de tier, mas é outra política; não entra aqui |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --------------------- | -------------- | --------- | ---------- |
| Gatilho do fallback | Só `USAGE_LIMIT` | Recomendado na conversa e aceito com "Escreve a spec" | y |
| Como o próximo tier continua | Prompt original + aviso de que o diretório pode ter trabalho parcial (`git status`/`git diff` antes de agir) | Mesmo padrão do `AUTO_RESUME_PROMPT`; aceito na conversa | y |
| `open` fora da primeira versão | Fora | Aceito na conversa | y |
| Identidade da sessão ao descer | O id original continua valendo: `wait`, `logs`, `show` e o `run` em primeiro plano seguem até o desfecho do último tier | Orquestradores guardam o id e decidem pelo exit code; um id novo faria todo chamador ver "falhou" e ter de descobrir o substituto | n |
| Escopo do cooldown | Por harness, não por modelo | O limite é da conta. Erra para o lado seguro quando o limite é só de um modelo (pula um harness que ainda teria outro modelo) | n |
| Duração do cooldown sem horário de reset na mensagem | 60 minutos, ajustável em `config.tiers.cooldownMinutes` | Antigravity informa ("Resets in 36m17s"); codex e opencode nas amostras do store, não. 60 min evita bater no limite a cada run sem travar o harness por um dia | n |
| Todos os tiers em cooldown no início de um run | Começa pelo principal mesmo assim | O cooldown é estimativa; o pior caso é o comportamento de hoje | n |
| Tier de fallback inválido no config (harness desconhecido, modelo vazio) | Ignorado, como já faz `resolveRoleBinding` para o binding principal | Um JSON editado à mão não pode derrubar um binding bom | n |
| `effort` do fallback | Usa o do próprio tier; sem ele, herda o da sessão | `run` exige effort; a sessão já tem um resolvido | n |
| Padrões de detecção por harness | Só entram padrões com amostra real capturada em `tests/fixtures/<harness>/`. Há amostra hoje de codex, antigravity e opencode; claude, grok e omp precisam de captura no Design | Não sei o texto exato que claude, grok e omp emitem ao bater no limite; inventar padrão gera falso positivo ou não detecta | n |
| Onde o limite é procurado | No texto de erro do harness (frame de falha e stderr), nunca na saída do trabalho do agente | Um teste que imprime "usage limit" não pode disparar fallback; mesma cautela dos `HARNESS_CRASH_PATTERNS` | n |
| Teto de tiers | No máximo 3 tiers por role, contando o principal (até 2 fallbacks); o excedente é ignorado na ordem do arquivo | Pedido do usuário durante a execução ("até 3"). Evita uma sessão que percorre harnesses demais | y |
| Edição dos tiers | P1 pelo `config.json`; edição na página Setup e no `codedeck setup` é P2 | O motor entrega valor sozinho; a UI de lista ordenada é trabalho separado | n |

**Open questions:** none - all resolved or logged above. As linhas com `n` são padrões que escolhi; mude qualquer uma antes de aprovar.

---

## User Stories

### P1: Limite de conta reconhecido ⭐ MVP

**User Story**: Como quem orquestra workers, quero que o limite de conta tenha código de falha próprio para decidir o próximo passo sem ler texto de erro.

**Why P1**: É a base de tudo; sem isso nem o fallback nem a tela sabem distinguir limite de bug.

**Acceptance Criteria**:

1. WHEN o texto de erro de um harness casa com um padrão de limite de conta THEN `classifyFailure` SHALL retornar `code: USAGE_LIMIT`, `blame: infra`, `retryable: true` (TIER-01)
2. WHEN a mensagem de limite informa o tempo até o reset (ex.: "Resets in 1h57m10s") THEN a falha SHALL carregar `resetsAt` como instante ISO 8601 calculado a partir do horário do evento (TIER-02)
3. IF a mensagem de limite não informa reset THEN a falha SHALL omitir `resetsAt` (TIER-02)
4. IF o texto casa ao mesmo tempo com `STORE_BUSY` e com limite de conta THEN `classifyFailure` SHALL retornar `STORE_BUSY` (TIER-01)
5. WHEN uma sessão termina `failed` com `USAGE_LIMIT` e sem fallback THEN `run` e `wait` SHALL sair com código 3 (TIER-03)
6. The system SHALL classificar como `USAGE_LIMIT` cada amostra de limite em `tests/fixtures/` de codex, antigravity e opencode (TIER-01)

**Independent Test**: `npx vitest run tests/failure.test.ts` com as três amostras reais; `codedeck show <id>` de uma sessão que bateu no limite mostra `[infra, retryable] USAGE_LIMIT`.

---

### P1: Tiers por role no config ⭐ MVP

**User Story**: Como usuário, quero declarar por role uma ordem de harness + modelo para que o CodeDeck saiba para onde descer.

**Why P1**: Sem a lista não há fallback.

**Acceptance Criteria**:

1. WHERE `agents.<role>.fallbacks` é uma lista de `{ harness, model, effort? }` the system SHALL resolver os tiers da role como o binding principal seguido dos fallbacks, na ordem do arquivo (TIER-04)
2. IF uma entrada de `fallbacks` tem harness desconhecido ou modelo vazio THEN the system SHALL ignorar só essa entrada e manter as demais (TIER-05)
3. IF `fallbacks` está ausente ou não é uma lista THEN the system SHALL resolver a role com um único tier, igual a hoje (TIER-05)
4. IF uma entrada repete o harness e o modelo de um tier anterior THEN the system SHALL ignorar a repetição (TIER-05)
5. WHEN `codedeck doctor` roda e um tier de fallback aponta para um harness não detectado THEN ele SHALL listar o aviso com a role e o harness (TIER-06)
6. IF `fallbacks` tem mais de 2 entradas válidas e distintas THEN the system SHALL usar só as 2 primeiras, de modo que uma role tenha no máximo 3 tiers contando o principal (TIER-21)
7. WHEN `codedeck doctor` roda e uma role tem entradas de fallback além do teto de 3 tiers THEN ele SHALL listar o aviso com a role e cada harness e modelo ignorado (TIER-21)

**Independent Test**: editar `config.json` com dois fallbacks e ver `codedeck doctor` listar os três tiers da role, na ordem.

---

### P1: Worker desce de tier sozinho ⭐ MVP

**User Story**: Como usuário, quero que um worker que bateu no limite continue no próximo tier para não perder o run.

**Why P1**: É o pedido.

**Acceptance Criteria**:

1. WHEN uma sessão de `run --role` falha com `USAGE_LIMIT` e a role tem um tier seguinte THEN o daemon SHALL iniciar esse tier no mesmo diretório de trabalho (worktree ou cwd) da sessão (TIER-07)
2. WHEN o daemon desce de tier THEN o prompt enviado SHALL ser o prompt original do usuário seguido do aviso de trabalho parcial, com o contrato da role aplicado como num run iniciado direto naquele harness (TIER-08)
3. WHEN o daemon desce de tier THEN a sessão SHALL manter o mesmo id, `runId`, `parentId`, role e nome, e passar a registrar o harness e o modelo do novo tier (TIER-09)
4. WHILE a sessão desce de tier the system SHALL mantê-la em estado não terminal, de modo que `wait` e o `run` em primeiro plano não retornem (TIER-09)
5. WHEN o daemon desce de tier THEN ele SHALL gravar um evento `session.fallback` com `from` e `to` (harness e modelo de cada lado), `reason: USAGE_LIMIT` e o índice do tier (TIER-10)
6. WHEN o último tier também falha com `USAGE_LIMIT` THEN a sessão SHALL terminar `failed` com `USAGE_LIMIT` e os tiers tentados em `failure.detail` (TIER-11)
7. IF um tier de fallback falha com qualquer código diferente de `USAGE_LIMIT` THEN a sessão SHALL terminar com essa falha, sem tentar o tier seguinte (TIER-11)
8. IF a sessão tem `origin: open`, não tem role ou a role não tem binding THEN o daemon SHALL deixar a falha como está, sem fallback (TIER-12)
9. The system SHALL tentar cada tier no máximo uma vez por sessão (TIER-11)
10. WHEN o usuário envia `send` a uma sessão que desceu de tier THEN o turno SHALL rodar no harness em que a sessão terminou (TIER-09)
11. IF o daemon recebe SIGTERM enquanto desce de tier THEN a sessão SHALL terminar `interrupted` com `SHUTDOWN`, como qualquer sessão ativa (TIER-13)
12. IF o daemon reinicia com uma sessão cuja falha `USAGE_LIMIT` foi gravada e cujo tier seguinte não chegou a iniciar THEN ele SHALL iniciar esse tier no boot (TIER-13)

**Independent Test**: com o harness falso do `pty-gate` como tier 1 emitindo a amostra de limite e como tier 2 completando, `codedeck run --role general "x"` sai com 0, `codedeck show <id>` mostra o tier 2 como harness atual e `codedeck logs <id>` mostra um `session.fallback`.

---

### P2: Cooldown do harness esgotado

**User Story**: Como usuário, quero que os runs seguintes pulem o harness esgotado para não pagar uma falha a cada worker.

**Why P2**: O fallback já salva o run; o cooldown só evita o desperdício de subir um harness que vai falhar.

**Acceptance Criteria**:

1. WHEN uma sessão falha com `USAGE_LIMIT` THEN o daemon SHALL marcar o harness em cooldown até `resetsAt`, ou por `tiers.cooldownMinutes` (padrão 60) quando não há `resetsAt` (TIER-14)
2. WHILE um harness está em cooldown the system SHALL iniciar runs novos de role no primeiro tier cujo harness não está em cooldown (TIER-15)
3. WHEN um run começa num tier que não é o principal por causa de cooldown THEN o `run` SHALL imprimir em stderr o harness pulado e o horário de fim do cooldown, e a sessão SHALL registrar um `session.fallback` com `reason: COOLDOWN` (TIER-15)
4. IF todos os tiers da role estão em cooldown THEN o run SHALL começar pelo tier principal (TIER-15)
5. WHEN o cooldown de um harness expira THEN runs novos SHALL voltar a começar por ele (TIER-14)
6. The system SHALL preservar os cooldowns ativos quando o daemon reinicia (TIER-16)
7. WHEN uma sessão termina `completed` num harness em cooldown THEN o daemon SHALL encerrar o cooldown desse harness (TIER-14)

**Independent Test**: depois de um run que caiu do tier 1 por limite, um segundo `codedeck run --role general` começa direto no tier 2 e avisa em stderr; `codedeck doctor` mostra o tier 1 em cooldown com o horário.

---

### P2: Caminho dos tiers visível

**User Story**: Como usuário, quero ver na tela que o worker desceu de tier para entender por que rodou em outro harness.

**Why P2**: Sem isso o fallback funciona, mas parece que o CodeDeck trocou de harness por conta própria.

**Acceptance Criteria**:

1. WHEN uma sessão tem eventos `session.fallback` THEN `codedeck show` SHALL listar os tiers percorridos em ordem, com o motivo de cada troca (TIER-17)
2. WHEN a página Runs mostra um worker que desceu de tier THEN a linha SHALL exibir o harness de origem e o atual, e o detalhe SHALL mostrar cada `session.fallback` na lista de eventos (TIER-18)
3. WHEN uma sessão falha com `USAGE_LIMIT` THEN a página Runs SHALL rotular a falha como limite de conta e mostrar `resetsAt` quando existir (TIER-18)

**Independent Test**: abrir `/runs` depois do cenário do P1 e ver "claude → opencode" na linha do worker.

---

### P2: Editar tiers no Setup

**User Story**: Como usuário, quero montar a ordem dos tiers no Setup, sem editar JSON.

**Why P2**: O `config.json` já resolve; a UI é conforto.

**Acceptance Criteria**:

1. WHEN o usuário adiciona, remove ou reordena fallbacks de uma role na página Setup e salva THEN `agents.<role>.fallbacks` SHALL refletir a lista na ordem exibida (TIER-19)
2. IF o usuário escolhe para um fallback o mesmo harness e modelo de outro tier da role THEN a página SHALL recusar salvar e apontar a linha repetida (TIER-19)
4. WHILE uma role já tem 3 tiers na página Setup the system SHALL ocultar o controle de adicionar fallback, e a rota de salvar SHALL recusar com erro uma lista com mais de 2 fallbacks (TIER-21)
3. WHEN `codedeck setup` grava bindings de uma role THEN ele SHALL preservar os `fallbacks` que já estavam no arquivo (TIER-20)

**Independent Test**: reordenar dois fallbacks no Setup, salvar e conferir a ordem em `config.json`.

---

## Edge Cases

- IF o limite chega depois de o harness já ter editado arquivos THEN o tier seguinte SHALL receber o diretório como está, sem reset nem stash (TIER-07)
- IF a mesma mensagem de limite chega como frame de erro e de novo como frame de falha (caso do codex) THEN o daemon SHALL descer um único tier (TIER-11)
- IF o usuário chama `stop` enquanto a sessão desce de tier THEN a sessão SHALL terminar `stopped` e o tier seguinte não SHALL iniciar (TIER-13)
- IF o tier seguinte não consegue iniciar (`SPAWN_FAILED`) THEN a sessão SHALL terminar com `SPAWN_FAILED` (TIER-11)
- IF dois workers da mesma role batem no limite ao mesmo tempo THEN cada sessão SHALL descer por conta própria e o cooldown do harness SHALL ficar com o `resetsAt` mais tardio (TIER-14)
- WHEN a saída do trabalho do agente contém o texto de um padrão de limite, sem falha do harness THEN a sessão SHALL seguir sem fallback (TIER-01)

---

## Implicit-Requirement Dimensions

| Dimension | Resolution |
| --------- | ---------- |
| Input validation & bounds | TIER-05 (entradas inválidas e repetidas em `fallbacks`) |
| Failure / partial-failure states | TIER-07, TIER-11 (trabalho parcial no diretório, falha do tier seguinte) |
| Idempotency / retry / duplicate handling | TIER-11 (um tier por sessão no máximo uma vez, mensagem duplicada), TIER-13 (boot não repete tier já iniciado) |
| Auth boundaries & rate limits | N/A because o CodeDeck não autentica nada; o limite tratado é o do próprio harness (TIER-01) |
| Concurrency / ordering | TIER-14 (dois workers no limite ao mesmo tempo), TIER-13 (`stop` e SIGTERM durante a troca) |
| Data lifecycle / expiry | TIER-14, TIER-16 (cooldown expira e sobrevive a restart) |
| Observability | TIER-10, TIER-17, TIER-18 |
| External-dependency failure | TIER-07 a TIER-11: a feature inteira é o fallback de uma dependência externa |
| State-transition integrity | TIER-09 (não terminal durante a troca), TIER-13 |

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| TIER-01 | P1: Limite de conta reconhecido | Phase 1 (T1-T7) | Done |
| TIER-02 | P1: Limite de conta reconhecido | Phase 1 (T1-T3, T6-T7) | Done |
| TIER-03 | P1: Limite de conta reconhecido | Phase 1 (T1) | Done |
| TIER-04 | P1: Tiers por role no config | Phase 2 (T8, T11) | Done |
| TIER-05 | P1: Tiers por role no config | Phase 2 (T8) | Done |
| TIER-06 | P1: Tiers por role no config | Phase 2 (T11) | Done |
| TIER-07 | P1: Worker desce de tier sozinho | Phase 3 (T13, T21) | Done |
| TIER-08 | P1: Worker desce de tier sozinho | Phase 3 (T13, T19-T21) | Done |
| TIER-09 | P1: Worker desce de tier sozinho | Phase 3 (T14-T17, T21) | Done |
| TIER-10 | P1: Worker desce de tier sozinho | Phase 3 (T12-T13, T18, T21) | Done |
| TIER-11 | P1: Worker desce de tier sozinho | Phase 1 (T4), Phase 3 (T13, T18, T21) | Done |
| TIER-12 | P1: Worker desce de tier sozinho | Phase 3 (T13, T21) | Done |
| TIER-13 | P1: Worker desce de tier sozinho | Phase 3 (T13, T15-T16, T21) | Done |
| TIER-14 | P2: Cooldown do harness esgotado | Phase 4 (T22-T24), Phase 5 (T29) | Done |
| TIER-15 | P2: Cooldown do harness esgotado | Phase 3 (T13), Phase 4 (T24-T25) | Done |
| TIER-16 | P2: Cooldown do harness esgotado | Phase 4 (T22-T24), Phase 5 (T29) | Done |
| TIER-17 | P2: Caminho dos tiers visível | Phase 5 (T26-T28) | Done |
| TIER-18 | P2: Caminho dos tiers visível | Phase 5 (T26, T30-T32) | Done |
| TIER-19 | P2: Editar tiers no Setup | Phase 6 (T33-T34) | Done |
| TIER-20 | P2: Editar tiers no Setup | Phase 2 (T9-T10) | Done |
| TIER-21 | P1: Tiers por role no config | Phase 6 (T33-T34), Phase 7 (T36) | Done |

**Coverage:** 21 total, 21 mapped to tasks, 0 unmapped

---

## Success Criteria

- [ ] Um run de role cujo tier 1 bate no limite termina `completed` no tier 2 sem ação do usuário, e o chamador que esperava o id original recebe exit 0
- [ ] Nenhuma falha de limite das amostras reais de codex, antigravity e opencode é gravada como `UNKNOWN` ou `TASK_ERROR`
- [ ] Com o tier 1 em cooldown, nenhum run novo de role sobe o harness esgotado
- [ ] Uma falha que não é de limite nunca dispara troca de tier
