# Night Mode Specification

## Problem Statement

Quem quer deixar o CodeDeck trabalhando de madrugada hoje abre uma sessão, digita `/autonomous` e vai dormir. O orquestrador despacha os workers, a rodada dele acaba e ninguém o chama de novo: às 3h os workers já terminaram e nada mais acontece. O retry no limite (`usage-limit-retry`) resolve a cota, mas só para uma sessão que ainda tem o que fazer.

`codedeck night` deixa um orquestrador sem terminal rodando até a hora marcada. O daemon o acorda sempre que ele para, ele acha a próxima tarefa e delega. O usuário chamou isto de modo "torra token".

## Goals

- [x] Um comando antes de dormir mantém trabalho em andamento até a hora marcada, sem ninguém responder nada
- [x] De manhã há um relatório no board, mesmo que o orquestrador tenha sido cortado
- [ ] O que ficou pronto e revisado chega como PR em rascunho; o resto fica como card, sem virar uma pilha de PRs (está no contrato; falta ver uma noite com um modelo real)
- [x] A noite sobrevive a limite de uso, restart do daemon e queda do harness

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Merge, release, deploy, dependência nova | Decisão do usuário; o contrato da noite proíbe |
| Freio por cota ou por número de tarefas | O usuário escolheu só o horário |
| Agendar a noite para começar sozinha | Um cron com `codedeck night` resolve |
| Página própria no `codedeck ui` | O card da noite e a árvore de sessões já aparecem no Board e no Sessions |
| Impedir por processo que o agente quebre o contrato | Os workers rodam com bypass de permissão; a política de permissões é a próxima etapa |
| Acordar a máquina ou impedir a suspensão | Decisão do usuário; o comando avisa |
| Derrubar uma rodada que trava sem terminar | Não dá para distinguir de um harness dormindo por cota (opencode) ou de um comando longo; a noite termina no horário do mesmo jeito |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --------------------- | -------------- | --------- | ---------- |
| De onde vêm as tarefas | O objetivo, se houver; depois os cards do board; depois vasculha o repositório e cria um card para cada achado | Escolha do usuário ("Board, depois vasculha") | y |
| Freio | Só o horário | Escolha do usuário | y |
| Entrega | PR em rascunho só do que ficou pronto, testado e revisado; miudezas juntas num PR da noite; otimização só com ganho medido; o resto fica no board | Proposta aceita pelo usuário ("gostei!") | y |
| Horário padrão | `--until 07:00`, hora local, próxima ocorrência | O exemplo usado na conversa | n |
| Quem é o orquestrador | O papel `orchestrator` configurado no `setup`, com os fallbacks dele; sem binding o comando recusa | Uma noite inteira num modelo que ninguém escolheu é caro | n |
| Quando acordar | Quando um worker termina, ou quando não há worker rodando; com worker rodando e nada novo, uma vez a cada 30 minutos | Esperar dentro da rodada gasta cota e prende o contexto | n |
| Rodada que não rende (falhou; ou terminaram workers e nenhum completou; ou nenhum terminou nem ficou rodando) | A primeira ganha outra na hora; as seguidas esperam 1, 2, 4... até 30 minutos | Sem tarefa, acordar a cada poucos segundos só queima cota | n |
| Falhas seguidas do orquestrador | Mesmo recuo, até o horário; da terceira rodada seguida que não rende em diante, uma que falhou recomeça numa conversa nova | Uma queda de rede de uma hora não pode custar a noite, e uma conversa quebrada não se conserta repetindo | n |
| Onde os workers escrevem | Cada um no próprio worktree, partindo da branch padrão remota, ou da branch que já tem o começo do trabalho | Três workers no checkout do usuário trocariam de branch um por cima do outro e levariam trabalho não commitado dele | n |
| Fim | No horário, uma rodada de fechamento; 30 minutos depois, corte do que ainda rodar | "até a hora que você marcar", com tempo de escrever o relatório | n |
| Uma noite por projeto | A segunda é recusada | Dois orquestradores disputariam os mesmos cards | n |
| Onde fica o relatório | Nas notas do card da noite | O orquestrador não escreve arquivo, e o board já é o registro | n |

**Open questions:** none - all resolved or logged above. As linhas com `n` são padrões que escolhi na execução autônoma, os mais fáceis de desfazer.

---

## User Stories

### P1: Deixar trabalhando até a hora marcada ⭐ MVP

**User Story**: Como quem vai dormir, quero rodar um comando e saber que sempre haverá um orquestrador achando e delegando tarefa até de manhã.

**Acceptance Criteria**:

1. WHEN o usuário roda `codedeck night [objetivo] --until HH:MM` THEN o CodeDeck SHALL criar um card da noite no board do projeto, iniciar uma sessão `orchestrator` em segundo plano ligada a ele, sem worktree, com o contrato da noite, e devolver o terminal (NIGHT-01)
2. WHEN `--until` não vem THEN o fim SHALL ser a próxima 07:00 local; IF não é um horário `HH:MM` válido THEN o comando SHALL falhar sem criar nada (NIGHT-01)
3. IF o papel `orchestrator` não tem binding THEN o comando SHALL falhar com `ROLE_NOT_BOUND`, sem criar nada (NIGHT-02)
4. IF já há uma noite em andamento no projeto THEN o comando SHALL falhar com `NIGHT_ACTIVE` e dizer qual (NIGHT-02)
5. WHEN a rodada do orquestrador termina antes do horário e não há worker dele rodando THEN o daemon SHALL abrir outra rodada na mesma conversa, dizendo a hora, até quando vai e o que terminou (NIGHT-03)
6. WHILE há worker rodando e nenhum terminou depois da rodada the daemon SHALL esperar, no máximo 30 minutos (NIGHT-04)
7. WHEN um worker termina THEN o daemon SHALL acordar o orquestrador em até 10 segundos, a não ser que a rodada não tenha rendido, caso em que vale o recuo do item seguinte (NIGHT-04, NIGHT-05)
8. WHEN uma rodada não rende (falhou; ou terminaram workers e nenhum completou; ou nenhum terminou nem ficou rodando) THEN o daemon SHALL abrir a próxima na hora na primeira vez, e depois de 1, 2, 4... até 30 minutos nas seguidas; uma nota no board não conta como rendimento (NIGHT-05)
9. IF a rodada do orquestrador falha THEN o daemon SHALL tentar de novo com o mesmo recuo até o horário, recomeçando do contrato quando não há conversa nativa ou quando esta é a terceira rodada seguida, ou mais, que não rende (NIGHT-06)
10. WHILE o orquestrador espera o limite de uso the daemon SHALL NOT acordá-lo; a retomada é a do `limitRetry` (NIGHT-07)
11. WHEN o daemon reinicia no meio da noite THEN ela SHALL continuar, acordando o orquestrador que ficou `interrupted` (NIGHT-08)

**Independent Test**: harness falso que completa cada rodada; a noite abre várias, com `--until` a segundos de distância, e termina sozinha.

---

### P1: Acabar na hora e deixar relatório ⭐ MVP

**User Story**: Como quem acorda, quero que nada continue gastando e que eu leia num lugar só o que aconteceu.

**Acceptance Criteria**:

1. WHEN o horário chega THEN o daemon SHALL abrir uma única rodada de fechamento, que proíbe começar trabalho novo e pede a última nota do card da noite (NIGHT-09)
2. WHEN a rodada de fechamento terminou e não há worker rodando, ou 30 minutos depois do horário, THEN o daemon SHALL parar o orquestrador e todos os workers que descendem dele, inclusive um que comece enquanto os outros são parados (NIGHT-10)
3. IF o horário chega com o orquestrador esperando o limite de uso, ou sem conversa nativa para continuar, THEN a noite SHALL terminar sem rodada de fechamento, com o mesmo prazo para os workers que ainda rodam, e a espera SHALL acabar (NIGHT-10)
4. IF a máquina volta mais de 30 minutos depois do horário THEN a noite SHALL terminar sem abrir rodada (NIGHT-10)
5. WHEN a noite termina, por qualquer motivo, THEN o daemon SHALL gravar no card da noite uma nota com o motivo, as rodadas e os workers por resultado, e mover o card para `review` (NIGHT-11)
6. WHEN o usuário para a sessão do orquestrador com `codedeck stop`, durante ou entre rodadas, THEN a noite SHALL terminar e os workers dela SHALL ser parados (NIGHT-12)
7. WHEN o usuário roda `codedeck night stop` THEN o horário SHALL passar a ser agora, com a rodada de fechamento (NIGHT-12)
8. WHEN o usuário roda `codedeck night status` THEN o CLI SHALL mostrar a noite mais recente do projeto: estado, até quando, o orquestrador, os workers por resultado, os cards mexidos e as notas do card da noite (NIGHT-13)

**Independent Test**: noite que passa do horário com um worker preso; o worker é parado, o card vai para `review` com a nota.

---

### P1: O contrato da noite ⭐ MVP

**User Story**: Como dono do repositório, quero que ele só entregue o que está pronto e nunca faça o que não dá para desfazer.

**Acceptance Criteria**:

1. The contract SHALL proibir perguntar ao usuário; uma decisão dele vira nota no card e o trabalho segue em outro item (NIGHT-14)
2. The contract SHALL dar a ordem das tarefas: objetivo, board, vasculhar; e SHALL exigir um card antes de qualquer achado virar trabalho, sem repetir card ou PR que já existe (NIGHT-14)
3. The contract SHALL permitir push da branch do próprio trabalho e PR em rascunho só do que passou em teste e revisão, com branch `feat/`, `fix/`, `refactor/`...; miudezas num PR só; otimização só com medida antes e depois (NIGHT-15)
4. The contract SHALL proibir merge, push na branch padrão, force-push, apagar dado ou branch, release, deploy, migração em banco compartilhado e dependência nova (NIGHT-15)
5. The contract SHALL mandar despachar com `--bg` e encerrar a rodada, sem `wait` nem espera ativa, SHALL dar `--worktree` a todo worker que escreve, e SHALL mandar partir da branch que já existe quando o trabalho continua uma, sem `send` para sessão de antes desta noite (NIGHT-04, NIGHT-15)
6. WHEN o orquestrador muda de tier THEN o novo SHALL receber o contrato e o objetivo, sem as mensagens com que o daemon o acordou (NIGHT-07)

**Independent Test**: `npx vitest run tests/night-prompt.test.ts`.

---

## Edge Cases

- WHEN o worker fica `interrupted`, `failed`, `orphaned` ou `dead` THEN ele SHALL contar como terminado e aparecer com esse resultado na mensagem que acorda o orquestrador
- WHEN a sessão da noite recebe `codedeck send` THEN a mensagem SHALL ser entregue como em qualquer sessão, e a noite SHALL continuar depois
- IF o harness informa o fim da rodada e não sai em 10 segundos THEN o daemon SHALL encerrá-lo antes de abrir a próxima
- WHEN o objetivo tem uma palavra só (`codedeck night staus`) THEN o comando SHALL falhar sem criar nada
- WHEN `session.create` falha THEN o card da noite SHALL ser arquivado e nenhuma noite SHALL ficar registrada
- WHEN o banco está ocupado num passo da noite THEN o passo SHALL ser repetido na próxima verificação, sem derrubar o daemon

## Como funciona

- `src/store/nights.ts`: uma linha por noite (tabela `nights`). O estado inteiro mora no banco, então um restart não perde nada.
- `src/daemon/night.ts`: `planNight` decide, sem efeitos, entre esperar, acordar, fechar e terminar. `NightRunner` verifica a cada 5 segundos enquanto houver noite em andamento.
- `plugin/night.md`: o contrato, que vai como `rawPrompt`; assim um tier novo o recebe de novo.
- O id da conversa nativa passa a ser gravado quando o harness o informa, e não só nos 2 primeiros segundos; sem isso o opencode recomeçaria do zero a cada rodada.
- Cada rodada aberta pelo daemon leva `raw.continuation`, como a retomada do limite, para não contar como mensagem do usuário.

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| NIGHT-01 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-02 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-03 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-04 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-05 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-06 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-07 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-08 | P1: Trabalhar até a hora | Validate | Verified |
| NIGHT-09 | P1: Acabar na hora | Validate | Verified |
| NIGHT-10 | P1: Acabar na hora | Validate | Verified |
| NIGHT-11 | P1: Acabar na hora | Validate | Verified |
| NIGHT-12 | P1: Acabar na hora | Validate | Verified |
| NIGHT-13 | P1: Acabar na hora | Validate | Verified |
| NIGHT-14 | P1: Contrato | Validate | Verified |
| NIGHT-15 | P1: Contrato | Validate | Verified |

**Coverage:** 15 total, 15 mapped.

## Success Criteria

- [x] No binário construído, uma noite de menos de um minuto com o opencode real e um provedor falso abre mais de uma rodada, para na hora e deixa o card em `review`
- [x] Reiniciar o daemon no meio não muda o resultado
- [x] A suíte não ganha falha nova em relação à base
