# Usage Limit Retry Specification

## Problem Statement

Deixar o CodeDeck trabalhando de madrugada falha no mesmo ponto: a conta bate no limite de uso, os tiers de fallback acabam (ou o run não tem role) e a sessão vira `failed` às 2h, embora o próprio harness tenha dito "Resets in 1h57m10s". A cota volta às 4h e ninguém está acordado para mandar `send`. A `harness-tiers` deixou "esperar o reset e retomar no mesmo harness" fora de escopo de propósito; esta spec fecha esse buraco.

Quem usa isto roda sobretudo antigravity e opencode, então a solução fica no daemon e vale para qualquer harness, em vez de depender do retry nativo de um deles. No opencode há um agravante: o cooldown é por harness, então o limite do plano `opencode-go` derruba também os modelos de outros providers que ainda têm cota.

## Goals

- [x] Uma sessão que bate no limite, sem próximo tier, espera o reset e continua sozinha a mesma conversa 1 segundo depois
- [x] A espera sobrevive a restart do daemon e a suspensão da máquina, e tem teto de tempo
- [x] O limite de um provider do opencode não bloqueia os outros providers
- [x] O horário do reset vem do dado estruturado que cada harness expõe, não de estimativa, sempre que ele existir
- [x] Quem olha `ps`, `show`, `logs`, `run` ou a página Runs vê que a sessão está esperando e até quando

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Modo noturno (`codedeck night`), orquestrador headless, relatório da manhã | Próxima etapa; depende desta. Requisito já pedido: um modo "torra token", em que o daemon acorda o orquestrador sempre que ele para, para achar a próxima tarefa e delegar. Falta decidir de onde vêm as tarefas e o que freia o gasto |
| Política de permissões antes de dormir | Etapa própria |
| Sessões `codedeck open` | O harness roda no pty do usuário; o daemon não é dono do processo |
| Detectar limite em grok e omp | Não há amostra real; padrão inventado gera falso positivo (regra da `harness-tiers`) |
| Retry de `HARNESS_CRASH`, `TASK_ERROR`, `STORE_BUSY` | Repetir às cegas esconde bug e gasta cota |
| Acordar a máquina suspensa ou impedir a suspensão | O daemon retoma quando ela voltar; segurar o sono é decisão do usuário |
| Opencode que espera calado por dentro (HTTP 429 com `retry-after`) | O próprio harness dorme até o reset e continua sem emitir nada no stdout; para o CodeDeck a sessão segue `working` |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --------------------- | -------------- | --------- | ---------- |
| Momento da retomada | Reset + 1 segundo | Pedido do usuário ("ele ja coloca TEMPO + 1seg") | y |
| Onde a solução mora | No daemon, igual para todo harness | Pedido do usuário ("hoje em dia uso mt agy e opencode") | y |
| Ligado por padrão | `limitRetry.enabled` ausente vale `true` | A proposta aceita foi "retry em qualquer `run`"; desligar é uma linha no config | y |
| Efeito em `run` e `wait` | Seguem bloqueados enquanto a sessão espera, em vez de sair com 3 na hora | A sessão não terminou; sair com 3 faria o chamador refazer trabalho que vai continuar sozinho | n |
| Teto da espera | 12 horas desde a primeira espera sem progresso, em `limitRetry.maxWaitHours` | Cobre uma noite e a janela de 5h; um reset semanal a dias de distância falha na hora, como hoje | n |
| O que conta como progresso | Uma `tool.started` depois da espera | Texto sozinho pode ser a própria mensagem de limite do harness | n |
| Limite sem horário de reset | Usa `tiers.cooldownMinutes` (60) e tenta de novo a cada hora até o teto | Mesmo valor que o cooldown já usa | n |
| Reset informado que não se confirma | Piso crescente entre tentativas sem progresso: 1, 2, 4... até 60 minutos | Um relógio errado não pode virar laço de um segundo | n |
| Tier que retoma | O tier atual, se já abriu; senão o primeiro tier aberto na ordem do config | Manter a conversa vale mais do que voltar ao principal | n |
| Status durante a espera | `idle` com `retryAt` | `idle` já existe, é ativo e ninguém o produz hoje; um status novo quebraria quem lê a lista fechada | n |
| `send` durante a espera | Vai para a fila e sai quando a rodada retomada terminar | Mesma semântica de `send` em sessão ocupada; para forçar agora, `stop` e depois `send` | n |
| Escopo do cooldown | Provider (parte antes da primeira `/` do modelo) só no opencode; harness inteiro nos demais | Só o opencode junta contas de providers diferentes | n |
| Máquina desligada por dias | Retomada atrasada mais que `maxWaitHours` vira `failed` em vez de rodar | Trabalho velho não deve ressuscitar sozinho num repositório que já andou; `send` continua valendo | n |
| Várias sessões esperando o mesmo reset | Todas retomam no mesmo instante | É o que foi pedido; se a cota não der para todas, cada uma volta a esperar | n |

**Open questions:** none - all resolved or logged above. As linhas com `n` são padrões que escolhi na execução autônoma.

---

## User Stories

### P1: Esperar o reset e continuar sozinho ⭐ MVP

**User Story**: Como quem deixa workers rodando de madrugada, quero que a sessão espere a cota voltar e continue de onde parou para acordar com o trabalho feito.

**Why P1**: É o motivo da feature.

**Acceptance Criteria**:

1. WHEN uma sessão que não é `open` falha com `USAGE_LIMIT` e não há próximo tier THEN o daemon SHALL deixar a linha `idle` com `retryAt`, sem `failure` e sem PID, na mesma transação que grava o evento (LIMIT-01)
2. WHEN a sessão entra em espera THEN o daemon SHALL gravar `session.failed` e depois `session.waiting` com `reason: USAGE_LIMIT`, `until`, `attempt` e `since`, e SHALL transmitir aos assinantes só o `session.waiting` (LIMIT-01)
3. WHEN o limite tem horário de reset conhecido THEN `retryAt` SHALL ser esse horário mais 1 segundo, mesmo que o cooldown guardado do harness seja mais longo por causa de outro modelo ou sessão (LIMIT-02)
4. WHEN o limite não tem horário de reset THEN `retryAt` SHALL ser agora mais `tiers.cooldownMinutes` mais 1 segundo, mesmo que o harness tenha um cooldown guardado mais longo (LIMIT-02)
5. WHEN `retryAt` chega e a sessão tem id nativo THEN o daemon SHALL retomar a mesma conversa nativa, com a mesma sessão CodeDeck (LIMIT-03)
6. IF a sessão não tem id nativo ou o harness não sabe retomar THEN o daemon SHALL recomeçar a rodada no mesmo tier com o prompt original, as mensagens que o usuário mandou depois dele e as mesmas instruções de run da primeira partida (LIMIT-03)
7. WHEN a rodada interrompida produziu mensagem, ferramenta ou arquivo THEN o prompt da retomada SHALL ser o aviso de continuação; WHEN ela não produziu nada THEN SHALL ser o prompt daquela rodada, repetido (LIMIT-04)
8. IF `retryAt` cai depois de `since` mais `limitRetry.maxWaitHours` THEN a sessão SHALL terminar `failed` com `USAGE_LIMIT`, como hoje (LIMIT-05)
9. WHILE a sessão volta a bater no limite sem nenhuma `tool.started` entre as esperas the daemon SHALL aplicar piso de 1, 2, 4... até 60 minutos entre tentativas, a partir da segunda (LIMIT-06)
10. WHEN há `tool.started` ou uma mensagem nova do usuário depois da última espera THEN a próxima espera SHALL começar uma contagem nova (`attempt: 1`) (LIMIT-06)
11. WHERE `limitRetry.enabled` é `false` the daemon SHALL terminar a sessão `failed` com `USAGE_LIMIT` na hora (LIMIT-07)
12. WHEN `retryAt` chega e o tier atual segue em cooldown mas outro tier do role está aberto THEN o daemon SHALL começar nesse tier, gravando `session.fallback` uma vez e levando as mensagens que o usuário mandou depois do prompt original (LIMIT-08)
13. WHEN `retryAt` chega e nenhum tier abriu THEN o daemon SHALL agendar uma nova espera sem iniciar processo (LIMIT-08)

**Independent Test**: harness falso que falha com "Resets in 3s" e depois completa; `codedeck run` fica preso, retoma sozinho e sai com 0.

---

### P1: A espera aguenta restart, stop e send ⭐ MVP

**User Story**: Como quem deixa a máquina sozinha, quero que a espera não se perca se o daemon reiniciar e que eu consiga cancelá-la.

**Why P1**: Uma espera de horas que some num restart não serve de madrugada.

**Acceptance Criteria**:

1. WHEN o daemon encerra (SIGTERM, SIGHUP) com sessões em espera THEN elas SHALL continuar `idle` com `retryAt`, e não virar `interrupted` (LIMIT-09)
2. WHEN o daemon sobe e há sessões em espera THEN ele SHALL reagendar cada uma, retomando de imediato as que já venceram (LIMIT-09)
3. IF o daemon morreu entre disparar a retomada e registrar o PID THEN o próximo boot SHALL voltar a sessão para a espera em vez de marcá-la `failed` (LIMIT-09)
4. WHEN a máquina fica suspensa além de `retryAt` THEN o daemon SHALL retomar em até 30 segundos depois de acordar (LIMIT-10)
5. WHEN o usuário roda `stop` numa sessão em espera, ou no meio da retomada, THEN ela SHALL terminar `stopped`, sem `retryAt`, SHALL NOT retomar, e o harness antigo que ainda esteja vivo SHALL ser encerrado, mesmo depois de um restart do daemon; IF a plataforma não sabe provar de quem é o processo THEN o `stop` SHALL acabar com a espera do mesmo jeito e responder `STOP_UNSAFE` com o PID (LIMIT-11)
6. WHEN o usuário roda `send` numa sessão em espera THEN a mensagem SHALL entrar na fila (`queued: true`), mesmo enquanto a retomada encerra o harness antigo, e sair depois da rodada retomada (LIMIT-12)
7. IF o processo do harness antigo ainda está vivo quando `retryAt` chega THEN o daemon SHALL encerrá-lo antes de retomar (LIMIT-03)
8. IF há um processo vivo com o PID do harness antigo e a plataforma não sabe provar de quem ele é (Windows, macOS) THEN o daemon SHALL segurar a retomada, até `limitRetry.maxWaitHours`, em vez de abrir um segundo harness na mesma conversa, registrar isso uma vez no `daemon.log` e terminar `failed` se o prazo passar (LIMIT-03)
9. IF o banco está ocupado em qualquer ponto da retomada THEN a sessão SHALL tentar de novo sozinha, e um harness que já iniciou SHALL continuar sendo lido (LIMIT-09)
10. IF o `stop` falha THEN a sessão SHALL voltar para a espera com o mesmo `retryAt` (LIMIT-11)

**Independent Test**: pôr uma sessão em espera, reiniciar o daemon e ver a retomada; repetir com `stop` e ver que nada retoma.

---

### P1: Cooldown por provider no opencode ⭐ MVP

**User Story**: Como quem usa opencode com vários providers, quero que o limite de um não bloqueie os outros.

**Why P1**: Sem isso o fallback de `opencode-go/x` para `openrouter/y` é pulado à toa e a espera fica longa sem motivo.

**Acceptance Criteria**:

1. WHEN uma sessão opencode bate no limite THEN o cooldown SHALL valer só para o provider do modelo dela (LIMIT-13)
2. WHEN o tier inicial é escolhido THEN um tier opencode SHALL ser pulado só se o provider dele, ou o harness inteiro, está em cooldown (LIMIT-13)
3. WHEN claude, codex, antigravity, grok ou omp batem no limite THEN o cooldown SHALL valer para o harness inteiro (LIMIT-13)
4. WHEN uma sessão completa THEN o cooldown do provider dela e o do harness inteiro, que ela acabou de desmentir, SHALL ser limpos, e os de outros providers SHALL continuar (LIMIT-13)
5. WHEN um banco já existente é aberto THEN os cooldowns gravados SHALL continuar valendo para o harness inteiro (LIMIT-14)
6. WHEN `doctor` lista cooldowns THEN cada linha com provider SHALL mostrar `opencode (opencode-go)` e o JSON SHALL trazer `provider` (LIMIT-15)

**Independent Test**: limite em `opencode-go/glm-5` e, em seguida, `run` com role cujo fallback é `openrouter/...` começa nele.

---

### P1: Horário do reset a partir de dado estruturado ⭐ MVP

**User Story**: Como quem espera o reset, quero que o horário venha do harness para não acordar cedo nem tarde.

**Why P1**: Sem horário, a espera vira sondagem de hora em hora.

**Acceptance Criteria**:

1. WHEN o claude termina com `api_error: "usage_limit_reached"`, ou, em versões sem o campo `api_error`, com erro num resultado `success` depois de `rate_limit_event` rejeitado com `resetsAt`, THEN a falha SHALL ser `USAGE_LIMIT`, com `resetsAt` vindo do evento (LIMIT-16)
2. IF o claude falha com 429 temporário (rejeitado sem `resetsAt`, sem `usage_limit_reached`) THEN a falha SHALL NOT ser `USAGE_LIMIT` (LIMIT-16)
3. WHEN o frame de erro do opencode é de limite e traz o header `retry-after` THEN `resetsAt` SHALL sair dele, em segundos ou data HTTP; um horário escrito na própria mensagem vence o header (LIMIT-17)
4. WHEN o codex falha por limite sem horário e o rollout mais novo tem uma janela esgotada com reset futuro THEN `resetsAt` SHALL ser o reset dessa janela; com mais de uma esgotada, o mais tardio (LIMIT-18)
5. IF a leitura do rollout falha ou nenhuma janela está esgotada THEN a falha SHALL seguir sem `resetsAt` (LIMIT-18)

**Independent Test**: `npx vitest run tests/claude-driver.test.ts tests/opencode-driver.test.ts` com fixtures capturadas dos binários reais.

---

### P2: Ver que a sessão está esperando

**User Story**: Como quem acorda e abre o terminal, quero ver que a sessão está esperando a cota e quando ela volta.

**Why P2**: O motor funciona sem isso, mas uma sessão muda por horas parece travada.

**Acceptance Criteria**:

1. WHEN uma sessão está em espera THEN `ps` SHALL mostrar o horário da retomada no status, e `show` SHALL mostrar a linha `Retry at` (LIMIT-19)
2. WHEN `session.waiting` chega em `run` em primeiro plano ou em `logs` THEN o CLI SHALL imprimir uma linha com o horário e o número da tentativa, e SHALL NOT sair (LIMIT-19)
3. WHEN a página Runs mostra uma sessão em espera THEN a atividade SHALL dizer que é limite de uso e o horário da retomada (LIMIT-20)
4. The system SHALL documentar `session.waiting`, `retryAt`, `limitRetry` e o cooldown por provider em `docs/events.md`, `docs/protocol.md`, `README.md` e `skills/use-codedeck/SKILL.md` (LIMIT-21)
5. The contract test SHALL fixar `session.waiting` com seus campos obrigatórios sem subir `EVENT_SCHEMA_VERSION` (LIMIT-21)

**Independent Test**: com a sessão em espera, `codedeck ps`, `codedeck show <id>` e a página Runs mostram o horário.

---

## Edge Cases

- WHEN o codex emite dois frames de falha para o mesmo limite THEN a sessão SHALL entrar em espera uma vez só, sem virar `failed` com o segundo
- WHEN o fluxo do harness termina depois da espera agendada THEN o daemon SHALL NOT sintetizar `HARNESS_CRASH`
- WHEN a mensagem na fila existe e a sessão entra em espera THEN a fila SHALL NOT disparar antes da retomada
- WHEN o reset informado já passou THEN a primeira espera SHALL durar 1 segundo
- WHEN a retomada falha ao iniciar (binário sumiu, diretório removido) THEN a sessão SHALL terminar `failed` com a falha classificada
- WHEN `limitRetry.maxWaitHours` é inválido (texto, negativo, zero, infinito) THEN o daemon SHALL usar 12
- WHEN o modelo do opencode não tem `/` ou a sessão não tem modelo THEN o cooldown SHALL valer para o harness inteiro
- IF a retomada está atrasada mais que `limitRetry.maxWaitHours` (máquina desligada por dias) THEN a sessão SHALL terminar `failed` com `USAGE_LIMIT`
- WHEN duas sessões vencem no mesmo instante THEN as duas SHALL retomar
- WHEN o boot encontra um limite no log de um harness que morreu sem daemon THEN a espera SHALL contar da última escrita do log, e não do boot, inclusive para um "Resets in 3h" num frame sem data
- IF esse limite é mais velho que `limitRetry.maxWaitHours` THEN a sessão SHALL NOT passar para outro tier; se havia um livre, ela SHALL terminar `failed`, neste boot e nos seguintes; senão vale só o atraso em relação ao reset, como no item da retomada atrasada
- WHEN outro tier assume, na hora ou depois da espera, THEN o harness do tier anterior SHALL ser encerrado antes, e nada que ele ainda diga SHALL mudar a sessão
- WHEN a conversa é longa demais para caber num argumento do harness THEN o prompt do novo tier SHALL manter a última mensagem e o pedido original, e dizer quantas do meio ficaram de fora
- WHEN o harness completa a rodada por conta própria depois de informar o limite THEN a sessão SHALL terminar `completed`, sem retomada
- WHEN o harness imprime o próprio `turn.started` (codex) THEN ele SHALL NOT contar como mensagem do usuário na contagem de tentativas nem na escolha do prompt
- WHEN a sessão desiste de esperar com uma mensagem na fila THEN a falha SHALL dizer qual mensagem não saiu
- WHEN o daemon cai durante a espera com um `run` em primeiro plano THEN o `run` SHALL retomar o acompanhamento quando o daemon voltar, e sair com 3 se ele não voltar em 10 segundos

---

## Implicit-Requirement Dimensions

| Dimension | Where it is covered |
| --------- | ------------------- |
| Input validation & bounds | `limitRetry` inválido cai no padrão (Edge Cases); `retry-after` e `resets_at` não numéricos são ignorados (LIMIT-17, LIMIT-18) |
| Failure / partial-failure states | LIMIT-09.3 (crash no meio da retomada); retomada que não inicia vira `failed` classificada (Edge Cases) |
| Idempotency / retry / duplicate handling | Frame duplicado do codex (Edge Cases); `sourceKey` já barra replay; uma retomada por sessão sob `sessionLocks` |
| Auth boundaries & rate limits | Nenhuma credencial é lida; piso crescente evita martelar a conta (LIMIT-06) |
| Concurrency / ordering | `stop` e `send` disputam com a retomada pelo lock da sessão (LIMIT-11, LIMIT-12) |
| Data lifecycle / expiry | Teto de espera (LIMIT-05); `retryAt` some em todo estado terminal (LIMIT-11) |
| Observability | `session.waiting`, `daemon.log` a cada espera, retomada e desistência (LIMIT-01, LIMIT-19) |
| External-dependency failure | Rollout ilegível não derruba a sessão (LIMIT-18) |
| State-transition integrity | Falha, espera e linha `idle` na mesma transação (LIMIT-01); `idle` com `retryAt` só sai para `working`, `starting`, `failed` ou `stopped` |

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| LIMIT-01 | P1: Esperar o reset | Validate | Verified |
| LIMIT-02 | P1: Esperar o reset | Validate | Verified |
| LIMIT-03 | P1: Esperar o reset | Validate | Verified |
| LIMIT-04 | P1: Esperar o reset | Validate | Verified |
| LIMIT-05 | P1: Esperar o reset | Validate | Verified |
| LIMIT-06 | P1: Esperar o reset | Validate | Verified |
| LIMIT-07 | P1: Esperar o reset | Validate | Verified |
| LIMIT-08 | P1: Esperar o reset | Validate | Verified |
| LIMIT-09 | P1: Restart, stop e send | Validate | Verified |
| LIMIT-10 | P1: Restart, stop e send | Validate | Verified |
| LIMIT-11 | P1: Restart, stop e send | Validate | Verified |
| LIMIT-12 | P1: Restart, stop e send | Validate | Verified |
| LIMIT-13 | P1: Cooldown por provider | Validate | Verified |
| LIMIT-14 | P1: Cooldown por provider | Validate | Verified |
| LIMIT-15 | P1: Cooldown por provider | Validate | Verified |
| LIMIT-16 | P1: Horário do reset | Validate | Verified |
| LIMIT-17 | P1: Horário do reset | Validate | Verified |
| LIMIT-18 | P1: Horário do reset | Validate | Verified |
| LIMIT-19 | P2: Ver a espera | Validate | Verified |
| LIMIT-20 | P2: Ver a espera | Validate | Verified |
| LIMIT-21 | P2: Ver a espera | Validate | Verified |

**Coverage:** 21 total, 21 mapped to tasks.

---

## Success Criteria

- [x] Um `codedeck run` que bate no limite com reset em segundos termina `completed` sem ação de ninguém, no binário construído (`dist/`)
- [x] Reiniciar o daemon no meio da espera não muda o resultado
- [x] Limite em `opencode-go/*` não atrasa um tier `openrouter/*`
- [x] A suíte não ganha falha nova em relação à base
