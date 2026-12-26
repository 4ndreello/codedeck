# Usage Limit Retry Validation

**Veredito**:

PASS

**Date**: 2026-12-26 (rodada 4)
**Spec**: `.specs/features/usage-limit-retry/spec.md`
**Diff range**: `07623df..c51db7f` (branch `feat/usage-limit-retry`, 23 commits); nesta rodada, só o que mudou em `e7d7454..c51db7f`
**Verifier**: sub-agent independente (não é o autor)

As linhas citadas são as de `c51db7f`. Mutantes, testes extras e execuções no `dist/` rodaram em worktrees separados. O que ficou da rodada 3 sem repetição está marcado.

## Resumo

| Item | Resultado |
| ---- | --------- |
| ACs com evidência | 39 de 39 (P1: 34 de 34; P2: 5 de 5) |
| Edge cases cobertos | 15 de 17 (2 em parte) |
| Mutantes mortos | 138 de 151 (dos 10 novos, 9) |
| Gaps fechados nesta rodada | G31 (o que bloqueava) e G33 |
| Gate | Build e tsc limpos; 3127 testes passam, 3 falham (IPv6, sem relação com a feature), 1 pulado |

O teste que faltava para o G31 existe e mata o mutante T10. Com isso, todo AC de P1 tem evidência, e nenhum mutante que quebra um AC de P1 sobrevive.

O código novo de `stop` e `send` durante a troca de tier se comporta como descrito, também com processos reais que ignoram SIGTERM. Os testes notam nove das dez falhas que injetei nele. A que escapa é o G38.

Nada bloqueia. Ficam abertos um texto impreciso na spec (G32), um atraso pequeno (G34), dois casos raros (G35, G36) e testes que faltam (G37, G38).

> Nota do autor, depois da verificação: o texto da spec (G32) e os testes que faltavam para G32 e G38 entraram no commit deste relatório, sem mudança em `src/`. G34 a G37 seguem abertos como limites conhecidos.

## Gaps abertos, do mais grave ao menos grave

**G32. O edge case do limite velho diz "tem role", mas não é isso que o código olha.** `spec.md:172`, `src/daemon/daemon.ts:2376`, `:2786`.
O que faz a sessão terminar `failed` é haver outro tier livre, porque a espera por um tier livre conta da hora do limite. Uma role sem fallback, ou com os outros tiers também no limite, se comporta como uma sessão sem role.

| Limite no log morto, com teto de 12 h | Sem role | Role com um tier só | Role com o tier 2 no limite | Role com o tier 2 livre |
| ------------------------------------- | -------- | ------------------- | --------------------------- | ----------------------- |
| Há 13 h, "Resets in 11h" | retoma | retoma | retoma | `failed` |
| Há 12,5 h, sem horário | retoma | retoma | retoma | `failed` |
| Há 72 h, sem horário | `failed` | `failed` | `failed` | `failed` |

Em todos esses casos o tier 2 nunca começa, que é o que protege contra trabalho velho.
A parte "sem role" é uma regra justa: segue o edge case do atraso, que conta a partir do reset. A parte "com role" descreve o efeito do código, e de forma errada. O erro vem da minha tabela da rodada 3, que chamou de "com role" o único caso que medi, com o tier 2 livre.
Texto que o código cumpre: "THEN ela SHALL NOT passar para outro tier; se havia outro tier livre, SHALL terminar `failed`; senão vale só o atraso em relação ao reset". Falta também um teste entre 12 h e 24 h: os de 2 h e 72 h passam com qualquer das duas regras.

**G38. Nenhum teste nota se o `stop` numa troca de tier deixar a sessão recusando `send` (mutante U2). O código está certo.** `src/daemon/daemon.ts:2219`.
O `send` agora responde `SESSION_BUSY` enquanto a troca cancelada não termina. Sem a linha que limpa a marca, ele responde isso para sempre: a sessão parada só volta a aceitar mensagem depois de reiniciar o daemon.
Não bloqueia porque o AC2.5 continua cumprido (a sessão fica `stopped` e nada retoma) e nenhum AC fala do `send` depois do `stop`. Medido com processos reais: no HEAD o `send` seguinte é aceito e a sessão completa.

**G34. Limite sem horário em log morto volta a contar do boot na hora de acordar.** `src/daemon/limit-retry.ts:75-76`.
`ownReset` conta a partir do `session.waiting`, que leva a hora do boot. A primeira espera sai certa. Se nessa hora o harness ainda tem cooldown guardado, a sessão espera outra vez.
Cenário da rodada 3, com o mesmo código: log escrito há 40 min, `cooldownMinutes` 60 e outra sessão com cooldown mais longo no mesmo harness. Deveria retomar em 20 min, e retoma em 60. Não prende: atrasa no máximo um cooldown.
O mutante N15 (cooldown do log contado do boot) causa o mesmo atraso sem precisar de outra sessão, e nenhum teste o pega.

### Raros

O código dos dois não mudou nesta rodada; os cenários são os da rodada 3.

**G35. O daemon cai enquanto encerra um harness travado, na troca imediata.** `src/daemon/daemon.ts:902`, `:2917`.
A troca agora espera até 3 s pelo fim do harness antigo. Se o daemon morre com SIGKILL nesse intervalo e o harness ignora SIGTERM, o próximo boot reanexa o harness travado: a sessão fica `working` e o tier 2 não começa. Reproduzido no `dist/`. Um `stop` resolve.

**G36. Troca de tier no boot com PID sem dono provado (Windows, macOS).** `src/daemon/daemon.ts:938`, `:2448`.
Na espera, o AC2.8 segura a retomada. Na troca feita pelo boot, o tier novo começa com o processo antigo talvez vivo, no mesmo diretório e sem aviso no `daemon.log`. Reproduzido no Linux com `pidIdentity` simulado; não rodei em Windows nem macOS.

**G37. Endurecimentos sem teste, fora dos ACs.**

- T11, `daemon.ts:2339`: se o tier novo não inicia e o banco está ocupado na mesma hora, sem a insistência a troca imediata deixa a sessão `working` sem processo. Nos caminhos da espera ela se recupera sozinha.
- T2, `daemon.ts:938`: sem encerrar o harness na troca do boot, dois rodam juntos. Só acontece com uma linha `failed`, um tier ainda não tentado e o harness vivo.

## Situação dos gaps anteriores

G31 e G33 foram verificados nesta rodada; G21 a G30, na rodada 3.

| Gap | Situação | Evidência |
| --- | -------- | --------- |
| G21 limite sem horário herda cooldown longo | Fechado | Repro: 60 min com cooldown de 5 dias e com um de 6 h; DLR:397 |
| G22 `stop` ok com harness vivo de dono desconhecido | Fechado | Repro: `STOP_UNSAFE` com o PID, sessão `stopped`; DLR:788, T24 morto |
| G23 "Resets in 3h" sem data em log morto | Fechado | Repro: há 2 h, espera 60 min; há 10 h, retoma já; há 72 h, `failed`; DLR:599, T22 morto |
| G24 banco ocupado ao gravar o PID do recomeço | Fechado | Repro com processo real: `completed`; N37 morto por DLR:651 |
| G25 timer depois de um `stop` que falhou | Fechado | Repro: `STOP_FAILED` e depois `completed`; N38 morto por DLR:767 |
| G26 conclusão durante a retomada ou o `stop` | Fechado | Repro: uma retomada só, e `stopped` depois do `stop`; N43 e N36 mortos por DLR:802 e DLR:831 |
| G27 banco ocupado na troca imediata | Fechado | Repro: agora insiste e completa no tier 2; N12 morto por DLR:856 |
| G28 `send` recusado enquanto o harness antigo é encerrado | Fechado | Repro: `queued: true`; DLR:1116, T25 morto |
| G29 desistência em uma só gravação | Fechado | Repro: detalhe sem repetição; N42 morto por DLR:874 |
| G30 `run` ainda se acha em espera | Fechado | N40 morto por `tests/run-fallback.test.ts:301` |
| G31 `stop` enquanto a troca espera o banco | Fechado | DLR:685 mata o T10. Repro: trava real de 7 s no SQLite, `stopped` e nenhum start novo, também no boot seguinte |
| G33 boot seguinte roda trabalho velho | Fechado | Quinta linha de DLR:552 (72 h, frame sem data, dois boots) mata o T14 |

## Mudanças na spec

| Trecho | Avaliação |
| ------ | --------- |
| AC1.4 | Justa: ganhou a mesma ressalva do AC1.3, e foi o código que mudou |
| AC2.5 | Justa. Abre uma exceção para quando não há prova do dono, mas troca um ok falso por um erro com o PID |
| AC2.6 | Mais exigente que antes |
| AC2.8 | Mais exigente e mais clara: um aviso no log e `failed` depois do teto |
| Log de harness morto | Mais exigente. O código cumpre, menos no caso do G34 |
| Limite mais velho que `maxWaitHours` (`c51db7f`) | Justa para sessão sem role. Para sessão com role, imprecisa: o que conta é haver outro tier livre (G32) |
| Harness anterior encerrado antes | Justa. Vale na hora e depois da espera; a troca feita pelo boot fica de fora (G36) |
| Conversa longa demais | Justa. Falta dizer que a última mensagem e o pedido original também podem ser cortados, com aviso, se sozinhos não couberem |

Nenhuma mudança esconde um defeito. O texto novo do G32 cede ao código, mas o comportamento que ele deixa passar é o mesmo que o edge case do atraso já aceitava.

## Spec-Anchored Acceptance Criteria

Abreviações: DLR = `tests/daemon-limit-retry.test.ts`, LR = `tests/limit-retry.test.ts`, `daemon.ts` = `src/daemon/daemon.ts`, `limit-retry.ts` = `src/daemon/limit-retry.ts`.

### P1: Esperar o reset e continuar sozinho

| AC | Evidência (teste) | Implementação | Resultado |
| -- | ----------------- | ------------- | --------- |
| 1.1 `idle`, `retryAt`, sem `failure` nem PID, mesma transação | DLR:102, DLR:938 (`pid` indefinido), DLR:921 (tudo ou nada) | `daemon.ts:2390`, `:2827` | PASS |
| 1.2 `session.failed` e `session.waiting`; só o segundo é transmitido | DLR:102, DLR:127 | `daemon.ts:2406` | PASS |
| 1.3 reset + 1 s, mesmo com cooldown maior | DLR:102, DLR:377, LR:38, LR:83 | `limit-retry.ts:69`, `:116` | PASS |
| 1.4 sem horário: `cooldownMinutes` + 1 s, mesmo com cooldown maior | DLR:143, DLR:397, LR:200, LR:206 | `daemon.ts:2368`, `limit-retry.ts:76` | PASS |
| 1.5 retoma a mesma conversa nativa | DLR:102 (`nativeSessionId`, 1 start, 1 send) | `daemon.ts:2511` | PASS |
| 1.6 sem id nativo ou sem `resume`: recomeça com tudo | DLR:211, DLR:980 (os dois casos), DLR:893 (instruções de run), `tests/fallback.test.ts:356` (mensagens) | `daemon.ts:2257`, `:2514`, `src/daemon/fallback.ts:228` | PASS |
| 1.7 aviso ou prompt repetido | DLR:102, DLR:200, LR:166, LR:173, LR:180 | `limit-retry.ts:173` | PASS |
| 1.8 passou do teto: `failed` | DLR:175, DLR:282, LR:75 | `limit-retry.ts:127`, `daemon.ts:2536` | PASS |
| 1.9 piso de 1, 2, 4... 60 min | DLR:229, DLR:980, LR:61, LR:108 | `limit-retry.ts:83`, `:134` | PASS |
| 1.10 `tool.started` ou mensagem nova zera | DLR:229, LR:114 | `limit-retry.ts:60`, `:83` | PASS |
| 1.11 `enabled: false` falha na hora | DLR:175, LR:91 | `src/config/config.ts:213` | PASS |
| 1.12 outro tier abriu: um `session.fallback`, com as mensagens | DLR:257, DLR:530, DLR:665 | `daemon.ts:2255`, `:2501` | PASS |
| 1.13 nenhum tier abriu: nova espera sem processo | DLR:282, LR:140 | `daemon.ts:2497` | PASS |

### P1: A espera aguenta restart, stop e send

| AC | Evidência (teste) | Implementação | Resultado |
| -- | ----------------- | ------------- | --------- |
| 2.1 shutdown mantém `idle` com `retryAt` | DLR:1165, DLR:1192 | `daemon.ts:3238` | PASS |
| 2.2 boot reagenda e retoma as vencidas | DLR:1262, por `daemon.start()` | `daemon.ts:560` | PASS |
| 2.3 crash antes do PID volta para a espera | DLR:964 e DLR:980 (`retryAt` presente no spawn), DLR:1183 | `daemon.ts:827`, `:2162`, `:2660` | PASS |
| 2.4 até 30 s depois da suspensão | LR:252, com relógio falso | `limit-retry.ts:196` | PASS |
| 2.5 `stop` termina `stopped`, não retoma, encerra o harness antigo; sem prova, `STOP_UNSAFE` | DLR:1069, DLR:1080, DLR:1100, DLR:1252, DLR:788; na troca de tier, DLR:461 e DLR:685 | `daemon.ts:1635`, `:1655`, `:1719`, `:1750`, `:2303` | PASS |
| 2.6 `send` entra na fila, mesmo durante a retomada, e sai depois | DLR:1116, DLR:1138, DLR:1154; na troca de tier, DLR:485 | `daemon.ts:1549`, `:1567`, `:2685`, `:2688` | PASS |
| 2.7 encerra o harness antigo antes de retomar | DLR:315, DLR:1242 | `daemon.ts:2420`, `:2448` | PASS |
| 2.8 PID sem dono provado segura até o teto, avisa uma vez e termina `failed` | DLR:705, DLR:725, DLR:517, com identidade simulada | `daemon.ts:2436`, `:2470` | PASS |
| 2.9 banco ocupado em qualquer ponto: tenta de novo | DLR:631, DLR:640, DLR:651, DLR:665, DLR:874, DLR:908 | `daemon.ts:842`, `:2159`, `:2285`, `:2565`, `:2658` | PASS |
| 2.10 `stop` que falha volta para a espera | DLR:767 (linha e retomada) | `daemon.ts:1764-1765` | PASS |

Para o AC2.9, varredura da rodada 3: "database is locked" em cada gravação, uma por vez, em seis caminhos (troca imediata, retomar, recomeçar, trocar depois da espera, esperar de novo, desistir). Foram 44 pontos, e todos terminaram no estado certo, com um só spawn. Uma trava real de 9 s no SQLite deu o mesmo resultado ao retomar e ao trocar de tier.

### P1: Cooldown por provider no opencode

| AC | Evidência (teste) | Implementação | Resultado |
| -- | ----------------- | ------------- | --------- |
| 3.1 só o provider do modelo | `tests/daemon-cooldown.test.ts:172` | `src/store/cooldowns.ts:36`, `daemon.ts:2783` | PASS |
| 3.2 tier pulado só pelo provider ou harness inteiro | `tests/fallback.test.ts:271`, `tests/daemon-cooldown.test.ts:172` | `src/daemon/fallback.ts:196` | PASS |
| 3.3 demais harnesses: harness inteiro | `tests/cooldown-store.test.ts:190` testa codex e antigravity; claude, grok e omp seguem o mesmo ramo | `src/store/cooldowns.ts:36` | PASS |
| 3.4 completar limpa o provider e o harness inteiro, não os outros | `tests/cooldown-store.test.ts:118`, `tests/daemon-cooldown.test.ts:172` | `daemon.ts:3037`, `src/store/cooldowns.ts:100` | PASS |
| 3.5 banco antigo continua valendo | `tests/cooldown-store.test.ts:140`, `:166`, `tests/power-database.test.ts:38` | `src/store/database.ts:210` | PASS |
| 3.6 `doctor` mostra `opencode (opencode-go)` e `provider` | `tests/doctor-roles.test.ts:299` | `src/cli/commands/doctor.ts:119` | PASS |

### P1: Horário do reset a partir de dado estruturado

| AC | Evidência (teste) | Implementação | Resultado |
| -- | ----------------- | ------------- | --------- |
| 4.1 claude: `USAGE_LIMIT` com `resetsAt` do evento | `tests/claude-driver.test.ts:29`, `:39` (pelo driver) | `src/drivers/claude/parser.ts:28`, `src/drivers/claude/driver.ts:42` | PASS |
| 4.2 429 temporário não é limite | `tests/claude-driver.test.ts:58` | `src/drivers/claude/parser.ts:33` | PASS |
| 4.3 opencode: `retry-after`; a mensagem vence | `tests/opencode-parser.test.ts:240-266` | `src/drivers/opencode/parser.ts:7` | PASS |
| 4.4 codex: janela esgotada, a mais tardia | `tests/quota.test.ts:179`, DLR:154 | `src/core/quota.ts:186`, `daemon.ts:2875` | PASS |
| 4.5 sem leitura ou sem janela esgotada: sem `resetsAt` | `tests/quota.test.ts:185`, `:237`; `:242` (arquivo ilegível) é pulado como root, que foi o caso aqui | `src/core/quota.ts:186` | PASS |

### P2: Ver que a sessão está esperando

| AC | Evidência (teste) | Implementação | Resultado |
| -- | ----------------- | ------------- | --------- |
| 5.1 `ps` e `show` | `tests/ps.test.ts:49`, `tests/show-tiers.test.ts:120` | `src/cli/commands/ps.ts:306`, `src/cli/commands/show.ts:48` | PASS |
| 5.2 `run` e `logs` imprimem e não saem | `tests/run-fallback.test.ts:274`, `tests/logs-format.test.ts:32` | `src/cli/commands/run.ts:330`, `src/cli/commands/logs.ts:44` | PASS |
| 5.3 página Runs | `tests/web-sessions-routes.test.ts:45` | `src/web/sessions-routes.ts:138` | PASS |
| 5.4 documentação nos quatro arquivos | Leitura: o conjunto cobre os quatro temas | `docs/events.md`, `docs/protocol.md:86-88`, `README.md:169`, `skills/use-codedeck/SKILL.md:77` | PASS |
| 5.5 contrato sem subir a versão | `tests/event-contract-v1.test.ts:42`, `:107` | `src/core/events.ts:174` | PASS |

## Edge Cases

| Caso | Evidência | Resultado |
| ---- | --------- | --------- |
| Dois frames de falha do codex | DLR:154, DLR:753; D10 e N29 mortos | PASS |
| Fluxo termina depois da espera | DLR:102; D11 morto | PASS |
| Fila não dispara antes da retomada | DLR:1154; D12 morto | PASS |
| Reset já passou: 1 s | LR:57 | PASS |
| Retomada falha ao iniciar | DLR:303 (`SPAWN_FAILED`) | PASS |
| `maxWaitHours` inválido: 12 | `tests/config-tiers.test.ts:245` | PASS |
| Modelo sem `/` ou ausente | `tests/cooldown-store.test.ts:190` | PASS |
| Atraso maior que o teto: `failed` | DLR:282, DLR:705, LR:157; D32 e L4 mortos | PASS |
| Duas sessões no mesmo instante | DLR:349 | PASS |
| Limite no log de harness morto conta da última escrita | DLR:552, DLR:599; T22 morto | PARCIAL (G34) |
| Limite mais velho que o teto: `failed`, sem outro tier, também nos boots seguintes | DLR:552 (72 h, com e sem role, frame com e sem data, dois boots); T12, T13 e T14 mortos | PARCIAL (G32) |
| Outro tier assume: o harness anterior é encerrado antes e não muda mais a sessão | DLR:414, DLR:461, DLR:508; T1, T4, T5 e T7 mortos. Processo real que ignora SIGTERM: já morto quando o tier 2 começa | PASS (no boot: G36) |
| Conversa longa demais para um argumento | `tests/fallback.test.ts:372`, `:379`, `:387`; T15 a T18 mortos. Spawn real com 8 mensagens de 60 KB: 107.846 bytes, `completed` | PASS |
| Harness completa sozinho depois do limite | DLR:1016, DLR:802, DLR:831; N28 morto | PASS |
| `turn.started` do codex não é mensagem do usuário | LR:108, LR:180; N5 e N48 mortos | PASS |
| Desiste com mensagem na fila | DLR:1043; N31 morto | PASS |
| Daemon cai com `run` em primeiro plano | `tests/run-fallback.test.ts:247`, `:260`; R1 a R3 e N39 mortos | PASS |

## Discrimination Sensor

151 mutantes: os 141 das rodadas anteriores e 10 novos sobre o código destes dois commits (U1 a U10).
Nesta rodada rodei 39: os novos, os 15 que sobreviviam e 14 mortos que ficam perto do código alterado. Os outros 112 têm o resultado da rodada 3: o trecho mutado é o mesmo, e a suíte só ganhou testes.
Cada sobrevivente passou também pelos 56 arquivos de teste ligados a daemon, drivers e fallback.

### Falhas injetadas no código novo

| ID | Local | Falha injetada | Resultado |
| -- | ----- | -------------- | --------- |
| U1 | `daemon.ts:2216` | A troca anterior solta o claim da seguinte | Morto por DLR:461 |
| U2 | `daemon.ts:2219` | Soltar o claim não limpa o cancelamento | **Sobrevive** (G38) |
| U3 | `daemon.ts:2313` | Claim preso até o fim da rodada do tier novo | Morto por DLR:257 |
| U4 | `daemon.ts:2685` | A fila sai durante a troca | Morto por DLR:485 |
| U5 | `daemon.ts:1549` | `send` entra na fila de uma troca cancelada | Morto por DLR:461 |
| U6 | `daemon.ts:1567` | `send` ignora a retomada em curso | Morto por DLR:1138 |
| U7 | `daemon.ts:911` | Idade da troca contada do limite | Morto por DLR:1201 |
| U8 | `daemon.ts:2320` | Claim preso quando a troca não inicia | Morto por `tests/daemon-fallback.test.ts` (parar a troca à espera do id nativo) |
| U9 | `daemon.ts:911` | Idade só olha a troca, nunca o limite | Morto por DLR:552 |
| U10 | `daemon.ts:1567` | `send` ignora a troca em curso | Morto por DLR:485 |

### Sobreviventes (13)

| ID | Local | Falha injetada | Dano |
| -- | ----- | -------------- | ---- |
| U2 | `daemon.ts:2219` | Soltar o claim não limpa o cancelamento | Sim, fora dos ACs: depois de um `stop` na troca, a sessão recusa `send` até reiniciar o daemon. G38 |
| N15 | `daemon.ts:2780` | Cooldown do log morto conta do boot | Sim, edge case: retoma até um cooldown mais tarde. G34 |
| T11 | `daemon.ts:2339` | Falha de início não insiste com o banco ocupado | Só na troca imediata: `working` sem processo. G37 |
| T2 | `daemon.ts:938` | Troca no boot não encerra o harness antigo | Só num estado raro. G37 |
| N13 | `daemon.ts:2317` | Banco ocupado na troca vira `failed` | Nenhum com uma trava real de 9 s: as gravações já insistem, e leitura em WAL não espera quem grava. Só com erro simulado na leitura |
| T3 | `daemon.ts:2232` | Erro ao encerrar o harness derruba a troca | Nenhum observado: no Linux `killTree` não lança |
| T28 | `daemon.ts:2926` | Erro no fluxo do tier antigo derruba o novo | Nenhum observado: o tailer engole os próprios erros |
| T19 | `src/daemon/fallback.ts:275` | Corte parte um caractere | Cosmético: um caractere inválido no ponto do corte. O teste corta em posição par e não pega |
| T23 | `daemon.ts:2870` | Reconta também um reset que não veio do texto | Nenhum hoje: nenhum parser junta as duas coisas num frame sem data |
| T29 | `daemon.ts:2871` | Limite redatado mantém a hora do boot | Só a hora do evento no log |
| N46 | `daemon.ts:1719` | `stop` consulta o registro do processo também fora da espera | Nenhum: só devolve processo provado como nosso |
| D24 | `daemon.ts:293` | Só a primeira sessão vencida é disparada | Nenhum: a segunda sai cerca de 1 s depois |
| D29 | `daemon.ts:3117` | Shutdown não para o timer | Nenhum: outras checagens de `shuttingDown` barram |

Os danos de N15 em diante foram medidos na rodada 3.

### Mortos (138)

| Alvo | IDs |
| ---- | --- |
| Troca imediata e fluxo do tier antigo | T1, T4, T5, T6, T7 |
| `stop` e `send` na troca de tier, claim da troca | T10, U1, U3, U4, U5, U6, U8, U10 |
| `writeWhenFree`, `keepLimitWait` | T8, T9, N10, N11, N12, N32, N37 |
| Idade do limite no boot | T12, T13, T14, U7, U9 |
| `extractTaskPrompt`, instruções de run | T15, T16, T17, T18, N7, N8, N9, N34 |
| `ownReset`, `tierOpensAt` | T20, T21, N1, N2, N3, N4 |
| `dateUsageLimit`, `deadLogEnds`, `limitedAt` | T22, N14, N16, N47 |
| `stop`, `send`, retomada segurada, id nativo | T24, T25, T26, T27, N17 a N25, N30, N33, N38, N44, N45 |
| Conclusão e frames ignorados depois do limite | N28, N29, N36, N43 |
| Transmissão e gravação da troca, mensagem da desistência | N26, N27, N31, N35, N42 |
| `isDaemonTurn`, `isUserTurn` | N5, N6, N41, N48 |
| `run` | N39, N40, R1, R2, R3 |
| Restante de `daemon.ts` | D1 a D23, D25 a D28, D30 a D35 |
| `limit-retry.ts` | L1 a L9 |
| Store | C1 a C3, S1 a S3, B1, B2 |
| Parsers, quota e config | P1 a P3, O1, O2, Q1, Q2, F1, F2 |

D11 morre por timeout do teste (DLR:102).

## Ponta a ponta no `dist/`

Rodada 3 (`e7d7454`), não repetida: daemon real, com `agy` e `opencode` falsos no `PATH`, no Linux.

| Cenário | Resultado |
| ------- | --------- |
| `run` em primeiro plano, reset em 3 s | Retoma e sai com 0 |
| SIGTERM e SIGKILL no meio da espera, daemon relançado | Retoma; `run` volta ao fluxo e sai com 0 |
| Daemon desligado além de `retryAt` | Retoma no boot |
| SIGKILL com a rodada retomada em andamento | Reanexa, sem segundo harness |
| Harness travado, SIGKILL no daemon, `stop` | `stopped`, nenhum processo vivo |
| Harness travado, SIGKILL no daemon, retomada | Encerra o antigo e completa |
| `send` na espera, daemon reiniciado | A mensagem sai depois da rodada retomada |
| Troca imediata, harness que ignora SIGTERM | O antigo já morreu quando o tier 2 começa; `completed` |
| `stop` durante essa troca | `stopped`, tier 2 nunca começa, nenhum processo vivo |
| SIGTERM no daemon durante essa troca | `interrupted` com `SHUTDOWN`, nenhum processo vivo |
| SIGKILL no daemon durante essa troca | `working` com o harness travado (G35) |

### Processos reais nesta rodada

Role com três tiers. Os dois primeiros harnesses informam o limite e ignoram SIGTERM. O pedido chega enquanto o segundo é encerrado.

| Pedido | Resultado |
| ------ | --------- |
| `stop` | `stopped`, o terceiro tier nunca começa, nenhum processo vivo |
| `send` depois desse `stop`, com a troca já encerrada | Aceito; a sessão completa |
| `send` | Na fila; sai uma vez, no terceiro tier, depois da rodada dele |
| `send` e depois `stop` | `stopped`, a mensagem não sai, nenhum processo vivo |

Se o tier novo não consegue iniciar, a sessão termina `failed` com a mensagem ainda na fila, e o erro não a cita. A fila durante a troca já funcionava assim antes da feature.

## Gate Check

- `npm run build` e `npx tsc --noEmit`: sem erro.
- Os 208 arquivos de teste, em quatro lotes, com `dist/` construído: 3127 passam, 3 falham, 1 pulado (`tests/quota.test.ts:242`, por rodar como root).
- As 3 falhas são de IPv6 (`EAFNOSUPPORT` nesta máquina): uma em `tests/web-security.test.ts` e duas em `tests/web-server.test.ts`.
- Nenhuma asserção foi afrouxada: o diff de testes só acrescenta casos (6 a mais).
- Não rodei: Windows, macOS, `scripts/pty-gate.sh` e harnesses reais.

## Task Completion

| Tasks | Status |
| ----- | ------ |
| T1 a T9, T13 a T15 | Feitas |
| T10 | Feita; resta G34 |
| T11 | Feita; restam G32, G35 e G37 |
| T12 | Feita; restam G36 e G38 |

As tasks T1 a T15 são as de `tasks.md`, não os mutantes.

## Code Quality

| Princípio | Status |
| --------- | ------ |
| Mudanças restritas à feature | OK; `startDriverForSession`, `recordStartFailure` e `extractTaskPrompt` também servem o fallback imediato |
| Segue os padrões do repositório | OK |
| Valores das asserções batem com a spec | OK |
| Cobertura por camada (1:1 com os ACs) | OK |
| Guidelines | `CLAUDE.md` seguido |

## Fix Plans

Nenhum é necessário para o PASS.

1. **G32**: trocar o texto de `spec.md:172` pelo sugerido no gap e acrescentar a DLR:552 um limite de 13 h com reset há 2 h, sem role e com role de um tier só (`idle`).
2. **G38**: no fim de DLR:461, repetir o `send` e esperar `{ ok: true, queued: false }`.
3. **G34**: contar da data do log também ao acordar, por exemplo gravando sempre o `session.failed` do log morto com essa data e somando o cooldown a ela. Conferir a segunda acordada no teste.
4. **G35, G36, G37**: podem virar cards.

## Requirement Traceability Update

| Requirement | Status |
| ----------- | ------ |
| LIMIT-01 a LIMIT-21 | Verified |
