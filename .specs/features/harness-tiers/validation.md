FAIL

# Validação independente de harness-tiers

**Result**: FAIL

Data: 2026-12-20. Segunda rodada, autor diferente do Verificador.

Faixa examinada: `origin/main...HEAD` (`77e2e667..7e4a8a0`), limitada aos arquivos da feature. A rodada 1 terminou FAIL em 74db8b3. Desde então entraram duas rodadas de correções, o merge de main e a extração do scaffolding de testes para tier-daemon.ts.

## Gate de execução

- `npx tsc --noEmit -p .`: sem saída de diagnóstico.
- `npx vitest run tests/failure.test.ts tests/config-tiers.test.ts tests/fallback.test.ts tests/daemon-fallback.test.ts tests/daemon-cooldown.test.ts tests/cooldown-store.test.ts tests/session-runtime.test.ts tests/show-tiers.test.ts tests/web-runs-page.test.ts tests/setup-web.test.ts tests/setup-page.test.ts tests/doctor-roles.test.ts tests/run-fallback.test.ts tests/logs-follow.test.ts tests/session-driver.test.ts tests/terminal-synth.test.ts tests/web-sessions-routes.test.ts`: `Test Files 17 passed (17)`, `Tests 260 passed (260)`.
- `npx vitest run tests/codex-parser-errors.test.ts tests/antigravity-driver.test.ts tests/opencode-parser.test.ts tests/wait.test.ts tests/run-role.test.ts tests/setup-plan.test.ts tests/setup-wizard.test.ts tests/setup-cli-contract.test.ts`: `Test Files 8 passed (8)`, `Tests 232 passed (232)`.

Total: 492 testes passaram em 25 arquivos. UAT interativo não executado. Os testes usam seams e processos falsos; o daemon real não foi acionado.

## Critérios de aceitação e casos de borda

Cada linha corresponde a um critério numerado ou caso de borda da spec, na ordem original. PASS exige asserção do resultado definido. GAP indica evidência insuficiente ou resultado divergente.

| ID | Critério | Evidência (arquivo:linha, resultado) | Veredito |
| --- | --- | --- | --- |
| TIER-01 | Classificar limite como infra retryable | tests/failure.test.ts:46-50, código USAGE_LIMIT, infra, true | PASS |
| TIER-02 | Reset ISO a partir da hora do evento | tests/failure.test.ts:63-72, instantes 11:57:10 e 10:36:17; tests/terminal-synth.test.ts:48-79 | PASS |
| TIER-02 | Omitir reset ausente | tests/failure.test.ts:74-84, propriedade ausente | PASS |
| TIER-01 | STORE_BUSY precede limite | tests/failure.test.ts:87-95, STORE_BUSY e sem reset | PASS |
| TIER-03 | Run e wait sem fallback saem 3 | tests/run-fallback.test.ts:206-220, saída final 3; tests/failure.test.ts:112-120, mapeamento; tests/wait.test.ts:140-150 só retorna sessão TASK_ERROR; falta asserção do exit de wait | GAP |
| TIER-01 | Fixtures reais dos três harnesses | tests/codex-parser-errors.test.ts:82-98, uma falha USAGE_LIMIT; tests/antigravity-driver.test.ts:482-500; tests/opencode-parser.test.ts:193-208 | PASS |
| TIER-04 | Principal e fallbacks em ordem | tests/config-tiers.test.ts:28-33, lista exata | PASS |
| TIER-05 | Ignorar só harness/modelo inválido | tests/config-tiers.test.ts:80-105, restante preservado | PASS |
| TIER-05 | Ausente ou não-lista dá um tier | tests/config-tiers.test.ts:76-77, principal único | PASS |
| TIER-05 | Ignorar duplicata de par | tests/config-tiers.test.ts:124-132, lista e descartados | PASS |
| TIER-06 | Doctor avisa role e harness não detectado | tests/doctor-roles.test.ts:199-201,234-235, nome e role | PASS |
| TIER-21 | Limite 3, primeiros válidos distintos | tests/config-tiers.test.ts:150-185, lista exata e descartados | PASS |
| TIER-21 | Doctor avisa cada descartado | tests/doctor-roles.test.ts:281-296, role e dois pares ignorados | PASS |
| TIER-07 | Próximo tier no mesmo cwd/worktree | tests/daemon-fallback.test.ts:164-166,564-567, cwd exato e worktree | PASS |
| TIER-08 | Prompt original seguido de aviso e contrato da role | tests/daemon-fallback.test.ts:269-277, contrato e prompt uma vez; tests/fallback.test.ts:68-71 exige aviso antes do prompt, ordem inversa da spec | GAP |
| TIER-09 | Preservar identidade, atualizar harness/modelo | tests/daemon-fallback.test.ts:156-163,327-333, todos os campos e nativeSessionId limpo | PASS |
| TIER-09 | Estado ativo durante troca, wait/run não retornam | tests/daemon-fallback.test.ts:209-217, sem failed/done; tests/run-fallback.test.ts:165-186, sem exit intermediário; tests/wait.test.ts:106-137, promessa pendente até terminal | PASS |
| TIER-10 | Evento from/to, motivo e índice | tests/daemon-fallback.test.ts:232-240, payload e quantidade | PASS |
| TIER-11 | Último limite termina failed com tiers tentados | tests/daemon-fallback.test.ts:397-403, failed e ambos os pares; tests/daemon-cooldown.test.ts:313-315, exclui principal pulado | PASS |
| TIER-11 | Falha diferente termina sem novo tier | tests/daemon-fallback.test.ts:417-422, falha exata e zero starts; tests/fallback.test.ts:210-211 | PASS |
| TIER-12 | Open, sem role, role sem binding | tests/daemon-fallback.test.ts:592-596, falha preservada e zero fallbacks | PASS |
| TIER-11 | Cada tier no máximo uma vez | tests/daemon-fallback.test.ts:380-383,985-988; índice avança, mas a lista é relida e pode mudar, sem teste para um par já tentado que reaparece | GAP |
| TIER-09 | Send usa harness final | tests/daemon-fallback.test.ts:1105-1109, mensagem e native id no tier 2, 1135-1136 geração 1 | PASS |
| TIER-13 | SIGTERM durante troca interrompe com SHUTDOWN | tests/daemon-fallback.test.ts:653-658,714-719; shutdown simulado libera start antes do drain terminar, não prova o caso pendente até process.exit | GAP |
| TIER-13 | Reinício retoma próximo tier devido | tests/daemon-fallback.test.ts:981-988,1022-1031, starts por sessão e eventos únicos; falta a janela após turn.started e antes do spawn | GAP |
| TIER-14 | Cooldown por reset ou minutos, padrão 60 | tests/daemon-cooldown.test.ts:115-120,165-170, timestamp; tests/config-tiers.test.ts:207-215 | PASS |
| TIER-15 | Novo run começa primeiro disponível | tests/daemon-cooldown.test.ts:240-254, tier efetivo; tests/fallback.test.ts:239-256 | PASS |
| TIER-15 | Stderr harness/hora e evento COOLDOWN | tests/run-role.test.ts:284-287, dois harnesses e horários; tests/daemon-cooldown.test.ts:247-261, payload | PASS |
| TIER-15 | Todos em cooldown começa principal | tests/daemon-cooldown.test.ts:413-423, agente e zero starts alternativos | PASS |
| TIER-14 | Expirado volta ao principal | tests/daemon-cooldown.test.ts:381-385, principal, sem skip/evento | PASS |
| TIER-16 | Cooldown ativo sobrevive restart | tests/daemon-cooldown.test.ts:229-241, persistido e próximo run pula | PASS |
| TIER-14 | Completed limpa cooldown | tests/daemon-cooldown.test.ts:451, lista vazia | PASS |
| TIER-17 | Show lista caminho e motivo | tests/show-tiers.test.ts:80-98, ordem e JSON; tests/daemon-fallback.test.ts:1181-1183, lista completa | PASS |
| TIER-18 | Runs origem/atual e eventos fallback no detalhe | tests/web-runs-page.test.ts:518-540, ícone e origem/atual; tests/web-sessions-routes.test.ts:295-304, fallback anterior à janela; tests/daemon-fallback.test.ts:1183, dois eventos ordenados | PASS |
| TIER-18 | Runs rotula limite e reset | tests/web-runs-page.test.ts:552-564, rótulo e data, ausência quando sem reset | PASS |
| TIER-19 | Setup adiciona/remove/reordena e salva ordem | tests/setup-page.test.ts:834-870, payload; tests/setup-web.test.ts:546-572,748-780,701-727, config salvo | PASS |
| TIER-19 | Repetição bloqueia salvar e aponta linha | tests/setup-page.test.ts:898-918, sem posts e linha duplicada; tests/setup-web.test.ts:574-617,422 | PASS |
| TIER-21 | Setup oculta adicionar e rota recusa excedente | tests/setup-page.test.ts:878-889, controle ausente e 2 fallbacks; tests/setup-web.test.ts:619-699,422 | PASS |
| TIER-20 | Setup CLI preserva lista | tests/setup-cli-contract.test.ts:436-465, binding gravado com fallbacks; tests/setup-wizard.test.ts:1168-1190 | PASS |
| TIER-07 | Borda: preservar edições no worktree | tests/daemon-fallback.test.ts:563-567, conteúdo editado, arquivo novo e repo original | PASS |
| TIER-11 | Borda: duplicata codex desce só um | tests/daemon-fallback.test.ts:380-383, único fallback, terceiro não iniciou; tests/codex-parser-errors.test.ts:82-98 | PASS |
| TIER-13 | Borda: stop na troca, stopped e próximo tier não inicia | tests/daemon-fallback.test.ts:621-622,806-811, spy síncrono; 684-687 aceita um start já iniciado; falta teste da janela real de cancelamento anterior ao spawn | GAP |
| TIER-11 | Borda: falha ao iniciar termina SPAWN_FAILED | tests/daemon-fallback.test.ts:444-446,480-483, inclusive rejeição ENOENT | PASS |
| TIER-14 | Borda: simultâneos descem independentemente e reset tardio vence | tests/daemon-cooldown.test.ts:339-351, dois starts e sessão/evento por id, reset maior | PASS |
| TIER-01 | Borda: texto do trabalho sem falha não desce | tests/daemon-fallback.test.ts:508-512, mensagem e completed; tests/codex-parser-errors.test.ts:103-116, saída simples; tests/terminal-synth.test.ts:94-106, exit 0; stderr de tarefa no fim com exit não zero ainda pode disparar limite indevido | GAP |

## Rechecagem das observações do reviewer

| Achado | Evidência e conclusão |
| --- | --- |
| R1 | tests/run-fallback.test.ts:165-202 e tests/logs-follow.test.ts:90-112 verificam ausência de exit intermediário e código final. Mutações R1 e R1logs discriminam. |
| R2 | tests/daemon-fallback.test.ts:995-1031 cobre a falha gravada em linha ativa, sem evento fallback. R2 discriminou. Persiste outra janela de recuperação descrita abaixo. |
| R3 | tests/daemon-fallback.test.ts:1135-1136 asserta geração do send; tests/session-driver.test.ts:88-108 asserta chaves distintas nos mesmos offsets do mesmo id após rotação; R3 discriminou. |
| R4 | tests/daemon-fallback.test.ts:1058-1074 verifica pending send, uma única partida e despacho ao tier efetivo; R4 discriminou. |
| R5 | tests/setup-web.test.ts:643-699 testa dry-run e apply sobre lista preservada e novo principal; R5 discriminou. |
| R6 | tests/web-sessions-routes.test.ts:274-304 inclui fallback fora da janela de 12 eventos; R6 discriminou. |
| R7 | tests/setup-page.test.ts:484-528 comprova confirmação e payload; R7 discriminou. A resposta de apply é simulada; falta teste da rota salvando fallback confirmado. |
| R8 | tests/setup-page.test.ts:798-819 usa buildSetupState real com null, string e incompleto; R8 discriminou. A leitura está coberta; o save ainda usa a lista crua. |
| R9 | tests/daemon-cooldown.test.ts:313-315 exige opencode e codex tentados, exclui claude pulado; R9 discriminou. |
| R10 | tests/daemon-fallback.test.ts:480-483 exige SPAWN_FAILED/infra após ENOENT e terceiro sem iniciar; R10 discriminou. |
| R11 | tests/fallback.test.ts:118-147 e tests/daemon-fallback.test.ts:1310-1351 verificam clamp, remoção de effort e variante opencode contra resolução direta; R11 discriminou. |

## Integridade da refatoração de testes

O diff de 092ba83^..fa314ee em daemon-fallback.test.ts e daemon-cooldown.test.ts mantém os casos `it` e as asserções explícitas de resultado. As 17 substituições de `await vi.waitFor(() => expect(...status).toBe(...))` são chamadas aguardadas a `waitForStatus`, que tem a mesma asserção e timeout de 5000 ms em tests/helpers/tier-daemon.ts:189-191. As chamadas aparecem nos testes, por exemplo tests/daemon-fallback.test.ts:153,397,477,1022,1310. As esperas de daemon-cooldown.test.ts:161-164,331-337 continuam sendo predicados obrigatórios com timeout e exceção em tests/helpers/tier-daemon.ts:139-146. O helper de start bloqueado cria as promises reais e é chamado em tests/daemon-fallback.test.ts:668,696; as asserções de stop permanecem no corpo dos testes. O gate executou 31 testes de fallback e 9 de cooldown. As mutações abaixo foram executadas nessa versão refatorada.

## Sensor de discriminação

Dois worktrees temporários sob /tmp, checkout destacado de 7e4a8a0 e symlink de node_modules para o caminho indicado. Cada mutação foi aplicada isoladamente, seguida de `npx vitest run` apenas nos arquivos da coluna de testes, com restauração do arquivo antes da próxima. Os 29 experimentos terminaram com resultados do Vitest; 27 mortos e 2 sobreviventes. Os dois worktrees foram removidos com `git worktree remove --force`, código de saída 0, e `git status --porcelain` vazio antes e depois. Nenhum stash.

| Mutante | Falha injetada | Arquivo | Testes rodados | Resultado do Vitest |
| --- | --- | --- | --- | --- |
| M1 | Trocar blame de STORE_BUSY para harness | src/core/errors.ts:129 | tests/failure.test.ts | Morto (1 failed / 11 passed (12)) |
| M3 | Aumentar teto de 3 para 4 | src/config/config.ts:41 | tests/config-tiers.test.ts, tests/doctor-roles.test.ts, tests/setup-web.test.ts, tests/setup-page.test.ts | Morto (5 failed / 79 passed (84)) |
| M4 | Aceitar pares duplicados | src/config/config.ts:137 | tests/config-tiers.test.ts | Morto (2 failed / 9 passed (11)) |
| M5 | Permitir fallback também em TASK_ERROR | src/daemon/fallback.ts:132 | tests/fallback.test.ts, tests/daemon-fallback.test.ts | Morto (1 failed / 54 passed (55)) |
| M8 | Preservar nativeSessionId anterior | src/daemon/daemon.ts:1980 | tests/daemon-fallback.test.ts | Morto (2 failed / 29 passed (31)) |
| M10 | Forçar geração 0 no recover | src/daemon/daemon.ts:658 | tests/daemon-fallback.test.ts | Morto (1 failed / 30 passed (31)) |
| M11 | Omitir limpeza de cooldown no completed | src/daemon/daemon.ts:2382 | tests/daemon-cooldown.test.ts | Morto (2 failed / 7 passed (9)) |
| M12 | Preferir reset mais cedo | src/store/cooldowns.ts:36 | tests/cooldown-store.test.ts, tests/daemon-cooldown.test.ts | Morto (3 failed / 10 passed (13)) |
| M13 | Remover prefixo de geração da chave | src/drivers/session-runtime.ts:293 | tests/session-runtime.test.ts | Morto (1 failed / 11 passed (12)) |
| M14 | Planejar fallback mesmo com troca em curso | src/daemon/daemon.ts:2195 | tests/daemon-fallback.test.ts | Morto (1 failed / 30 passed (31)) |
| M15 | Omitir guarda de cancelamento antes da emissão do fallback | src/daemon/daemon.ts:1951 | tests/daemon-fallback.test.ts | Morto (3 failed / 28 passed (31)) |
| M15b | Omitir primeiro guarda de cancelamento em startDriverForSession | src/daemon/daemon.ts:1845 | tests/daemon-fallback.test.ts | Sobreviveu (31 passed (31)) |
| M16 | Omitir rename na rotação | src/drivers/session-runtime.ts:67 | tests/session-runtime.test.ts, tests/daemon-fallback.test.ts | Morto (2 failed / 41 passed (43)) |
| R1 | Aceitar evento terminal replay mesmo com linha ativa | src/cli/commands/run.ts:357 | tests/run-fallback.test.ts | Morto (3 failed / 1 passed (4)) |
| R2 | Omitir recuperação da falha gravada na linha ativa | src/daemon/fallback.ts:287 | tests/daemon-fallback.test.ts, tests/fallback.test.ts | Morto (3 failed / 52 passed (55)) |
| R3 | Forçar geração 0 no send do driver | src/drivers/session-driver.ts:151 | tests/session-driver.test.ts | Morto (1 failed (1)) |
| R4 | Omitir flags de fallback e starting na decisão busy | src/daemon/daemon.ts:1350 | tests/daemon-fallback.test.ts | Morto (1 failed / 30 passed (31)) |
| R5 | Validar apenas agentes da requisição | src/web/setup-routes.ts:572 | tests/setup-web.test.ts | Morto (2 failed / 25 passed (27)) |
| R6 | Descartar fallbacks do get | src/web/sessions-routes.ts:361 | tests/web-sessions-routes.test.ts | Morto (1 failed / 23 passed (24)) |
| R9 | Incluir principal pulado na lista de tentados | src/daemon/daemon.ts:2218 | tests/daemon-cooldown.test.ts | Morto (1 failed / 8 passed (9)) |
| R10 | Classificar rejeição de start pelo classificador genérico | src/daemon/daemon.ts:2001 | tests/daemon-fallback.test.ts | Morto (1 failed / 30 passed (31)) |
| R11 | Retornar modelo e effort crus, sem ajuste de catálogo | src/daemon/fallback.ts:98 | tests/fallback.test.ts, tests/daemon-fallback.test.ts, tests/daemon-cooldown.test.ts | Morto (5 failed / 59 passed (64)) |
| TERR | Tratar stderr com saída exit 0 como falha apesar de mensagem | src/drivers/terminal.ts:53 | tests/terminal-synth.test.ts | Morto (2 failed / 9 passed (11)) |
| M2 | Trocar blame de USAGE_LIMIT para harness | src/core/errors.ts:133 | tests/failure.test.ts | Morto (1 failed / 11 passed (12)) |
| R1logs | Aceitar evento terminal live mesmo com linha ativa | src/cli/commands/logs.ts:124 | tests/logs-follow.test.ts | Morto (1 failed / 1 passed (2)) |
| R7 | Ignorar fallbacks na confirmação off-catalog | src/web/setup-page.ts:664 | tests/setup-page.test.ts | Morto (1 failed / 35 passed (36)) |
| R8 | Retirar guarda de objeto na sanitização | src/web/setup-routes.ts:154 | tests/setup-page.test.ts | Morto (1 failed / 35 passed (36)) |
| M9 | Enviar session.failed intermediário aos assinantes | src/daemon/daemon.ts:2274 | tests/daemon-fallback.test.ts | Morto (1 failed / 30 passed (31)) |
| M15c | Omitir guarda imediatamente após driver.start | src/daemon/daemon.ts:1877 | tests/daemon-fallback.test.ts | Sobreviveu (31 passed (31)) |

## Lacunas ranqueadas

1. **TIER-13, recuperação antes do spawn.** Em src/daemon/daemon.ts:1852-1876 a linha passa a working e grava turn.started antes de chamar driver.start. Se o processo cair após esse evento durável e antes do spawn, findPendingBootFallback em src/daemon/fallback.ts:245-289 considera a partida realizada e não devolve plano. O teste de tests/daemon-fallback.test.ts:995-1031 comprova apenas a janela anterior ao evento fallback. Menor correção: distinguir intenção durável de partida efetiva com identidade do processo ou metadados de geração; semear o estado após turn.started e antes do spawn e exigir recuperação do mesmo tier uma única vez. A janela é inferida do código, sem reprodução com SIGKILL.

2. **TIER-13, cancelamento e M15b.** Os spies de tests/daemon-fallback.test.ts:611-617,636-641,793-801 executam o handler dentro de composição síncrona. Um IPC ou sinal real não interrompe esse trecho de JS. O guarda de src/daemon/daemon.ts:1951 agora precede evento, rotação e atualização, de modo que a ordenação simulada preserva o tier anterior. Há outros guardas síncronos consecutivos em 1844-1850, razão pela qual retirar só o primeiro pode sobreviver. Após a partida, existe janela assíncrona no await de 1876 e no polling de 1886-1890. Os testes 664-719 seguram start e provam stopped/interrupted, mas liberam o start antes de concluir o shutdown. O teste não prova a drenagem de um start ainda pendente em src/daemon/daemon.ts:2448-2503; o shutdown usa a lista de PIDs capturada e onSignal encerra o processo ao final. Os drivers atuais iniciam o processo sincronamente em src/drivers/session-driver.ts:86-108 (Antigravity delega em src/drivers/antigravity/driver.ts:218-221), portanto não há evidência de que um SIGTERM real consiga intercalar entre spawn e resolução dessa promise atual. No polling já existe PID; o caminho ainda merece teste com identidade real simulada e stop durante o polling. Menor correção: definir explicitamente o limite entre troca cancelável antes do spawn e tier já iniciado, testar o cancelamento em fronteira assíncrona antes da partida e durante polling, exigir que o drain aguarde/aborte partida pendente; remover guarda redundante se demonstrada equivalência. M15c também sobreviveu ao remover a checagem imediatamente após driver.start, pois a checagem no polling ainda para o driver. Os dois sobreviventes precisam de prova de equivalência ou cobertura discriminante.

3. **TIER-01, falso positivo em stderr.** src/drivers/terminal.ts:9-12,87 classifica os últimos 8192 caracteres de stderr de uma saída não zero. O texto emitido pela própria tarefa no final do stderr, seguido de uma falha de teste, pode satisfazer USAGE_LIMIT mesmo sem limite do harness. tests/terminal-synth.test.ts:124-145 prova que texto distante é ignorado e texto no final é aceito, sem distinguir origem. O daemon e parsers agora provam mensagem normal seguida de completed, mas não essa fronteira. Menor correção: usar evidência de origem do harness e testar saída da tarefa contendo o padrão com tarefa falhando sem falha de quota. A atribuição ao harness é inferida do código, não reproduzida em harness externo.

4. **TIER-11, lista mutável permite repetir tier.** src/daemon/daemon.ts:2189-2205 relê config; src/daemon/fallback.ts:135-145,232-257 escolhe pelo índice sem validar o par contra triedTiers. Se config for reordenado durante execução, o próximo índice pode identificar um tier já usado. A spec exige cada tier uma vez, e os testes atuais só exercitam lista estável. Menor correção: guardar a lista por sessão ou excluir pares já tentados ao planejar fallback e boot, com teste de reordenação entre falhas.

5. **R8, save de lista malformada.** src/web/setup-routes.ts:182-184 sanitiza state; 207-209 conserva current cru; 412-416 usa previousFallbacks.some acessando entry.harness sem validar null ou não-lista, chamado em 588 antes do try de validação. Um config com null mostrado corretamente na UI pode falhar ao salvar uma nova lista. Menor correção: reutilizar validFallbackTiers(previous) na comparação e testar dry-run/apply com null e não-lista no arquivo. Defeito inferido por leitura do caminho.

6. **TIER-08, ordem do aviso.** A spec diz prompt original seguido do aviso. src/daemon/fallback.ts:9-13 coloca aviso antes, e tests/fallback.test.ts:68-71 exige essa ordem. O daemon compara com o mesmo helper em tests/daemon-fallback.test.ts:269-277. Menor correção: alinhar a ordem com a spec ou registrar decisão explícita de mudar a spec, e usar expectativa independente do helper.

7. **TIER-03, exit de wait sem prova direta.** src/cli/commands/wait.ts:63 usa exitCodeForOutcome, coberto em unidade; tests/wait.test.ts:140-150 apenas verifica status de retorno TASK_ERROR. tests/run-fallback.test.ts:206-220 prova exit 3 de run. Menor teste: registrar comando wait com IPC simulado de terminal USAGE_LIMIT e exigir process.exitCode === 3. O teste deve falhar se o comando trocar o código por 0.

8. **R7, confirmação só simulada na interface.** tests/setup-page.test.ts:484-528 prova o payload com offCatalogConfirmed e bloqueio do botão; tests/setup-web.test.ts:748-798 prova rejeição de fallback novo desconhecido, mas não sua aceitação confirmada. A rota reutiliza confirmedOffCatalog em src/web/setup-routes.ts:448-457,493-496. Menor teste: enviar o mesmo fallback fora do catálogo com confirmação e exigir 200 e config persistido.

9. **Geração e dedupe.** A falha M10 agora é detectada por tests/daemon-fallback.test.ts:863-864. A reanexação no tier 3 com geração 2 é coberta no runtime (tests/session-runtime.test.ts:466), mas o teste de recover só passa 1. tests/session-driver.test.ts:88-108 cobre chaves distintas sem persistência SQLite; src/store/events.ts:20-23 deduplica por sessão e source_key. Menor teste adicional para a propriedade completa: passar eventos de dois tiers e reattach de tier 3 pelo store, exigir duas linhas distintas e rejeitar replay da mesma chave. A rotação física é provada por tests/daemon-fallback.test.ts:167-169 e tests/session-runtime.test.ts:384-405.

## Conclusão

38/45 critérios provados; 7 lacunas de critérios; 27/29 mutantes mortos. Os testes passaram no gate, mas o resultado da feature permanece FAIL. A validação e as propostas de correção ficam neste relatório; as alterações de spec, testes, código e lições persistidas estão fora do escopo desta rodada. A revisão por outro worker foi dispensada pela instrução explícita de não despachar workers; este é o relatório do Verificador independente.
