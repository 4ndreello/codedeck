# Run report: harness-tiers (autonomous)

Run de 2026-12-19 a 2026-12-20. Pedido: quando a conta de um harness bate no limite, o worker deve descer para o próximo tier configurado em vez de falhar.

## Done

- Branch: [feat/harness-tiers](https://github.com/4ndreello/codedeck/tree/feat/harness-tiers)
- Commit (último de código antes deste relatório): [6f55f890b79c751a6756beffe28668fe77045f1e](https://github.com/4ndreello/codedeck/commit/6f55f890b79c751a6756beffe28668fe77045f1e)
- Pull request: [4ndreello/codedeck#166](https://github.com/4ndreello/codedeck/pull/166), contra `main`. A branch foi cortada de `feat/sessions-page` e leva os 38 commits dela junto, a pedido.

O que a feature faz:

- **`USAGE_LIMIT`**: código de falha novo (`blame: infra`, exit 3, `resetsAt` quando a mensagem informa o reset). Detectado em codex, antigravity e opencode a partir de mensagens reais. Antes essas falhas eram gravadas como `UNKNOWN` com `blame: harness`.
- **Tiers por role**: `agents.<role>.fallbacks` é uma lista ordenada de `{ harness, model, effort? }`. No máximo 3 tiers por role contando o principal. Entradas inválidas, repetidas ou acima do teto são ignoradas e o `doctor` avisa.
- **Fallback automático**: um worker de `run --role` que falha com `USAGE_LIMIT` continua no próximo tier com o mesmo id de sessão, no mesmo diretório, recebendo o prompt original seguido de um aviso de trabalho parcial. `wait`, `logs --follow` e o `run` em primeiro plano seguem até o desfecho do último tier. Cada troca grava um evento `session.fallback`. Só limite de conta faz descer; cada tier roda no máximo uma vez por sessão.
- **Cooldown**: o harness esgotado fica em cooldown até o reset, ou por `tiers.cooldownMinutes` (padrão 60), persistido em SQLite. Runs novos começam no primeiro tier livre e o `run` avisa em stderr.
- **Visibilidade**: caminho dos tiers em `show`, `logs`, `doctor` e na página Runs; edição dos fallbacks na página Setup.
- **Docs**: README, `docs/protocol.md` e `skills/use-codedeck/SKILL.md`.

Como foi feito: spec (21 requisitos, TIER-01 a TIER-21), design e 36 tasks em `.specs/features/harness-tiers/`, um commit por task, por workers `general` do CodeDeck em sequência no mesmo worktree. Depois, um revisor e dois verificadores independentes, três rodadas de correção, dois merges da `main` e uma limpeza de duplicação nos testes.

Evidência no commit acima: `npx tsc --noEmit -p .` limpo, `npm run build` ok, `npx vitest run` com 165 arquivos e 2422 testes passando. A página Setup com 3 tiers foi vista num navegador contra um daemon isolado. SonarCloud aprovou o commit 7e4a8a0 (duplicação 1,6%, segurança A).

## Assumptions I made

1. **Worktree separado** (`/home/mrt/dev/codedeck-harness-tiers`, branch `feat/harness-tiers`), porque o checkout principal tinha 25 arquivos modificados de outro trabalho. `node_modules` é um symlink para o do checkout principal; nenhuma dependência foi instalada.
2. **Mesmo id de sessão ao descer de tier**, para o orquestrador não perder o worker. Custo: os logs do tier anterior são renomeados para `<id>.tier-<n>.*` e as chaves de evento ganham um prefixo de geração.
3. **Cooldown por harness**, não por modelo, com 60 minutos quando a mensagem não informa o reset.
4. **Todos os tiers em cooldown**: o run começa pelo principal mesmo assim.
5. **Teto de 3 tiers** interpretado como 3 no total (principal mais 2 fallbacks), a partir do "até 3".
6. **Role no claude**: o `run` não passa a role como `--agent`; o contrato vai sempre no prompt, e o fallback segue esse caminho.
7. **Ordem do prompt**: prompt original e depois o aviso, como a spec diz. A primeira implementação mandava o aviso antes.
8. **Effort do fallback**: resolvido pela mesma função que um run direto usa (a da PR 162 da `main`). Três testes que fixavam a regra antiga, em que um fallback de opencode perdia o effort, foram atualizados.
9. **Merges da `main`**: um teste da `main`, "is listed in the console navigation", foi removido porque contradiz o redirect de `/sessions` para `/runs` feito depois na branch. Em `usage-page.ts` ficou o comportamento da PR 167 sobre a estrutura da branch.
10. **SonarCloud**: a duplicação foi removida de verdade, com a montagem dos testes extraída para `tests/helpers/tier-daemon.ts`. O único alerta de segurança, `vm.runInNewContext` em `tests/helpers/page-script.ts`, foi marcado com `// NOSONAR` e a justificativa na linha de cima. A mesma chamada já existe na `main` em três arquivos de teste. Excluir `tests/` da análise foi descartado.
11. **Push por HTTPS** com o login do `gh`, porque a chave SSH não estava carregada. O remote do repositório não foi alterado.
12. **Sem terceira rodada de verificação**: o laço correção e verificação tem limite de três iterações, e o critério dado para o merge foi a CI verde.

## Deferred / waiting for you

1. **Detecção de limite em claude, grok e omp.** Não existe amostra real da mensagem que cada um emite ao bater no limite, então não há padrão para eles e o fallback não dispara nesses harnesses. Como o seu caso de uso é claude primeiro, este é o item mais importante: na próxima vez que o claude bater no limite, o texto do erro (`codedeck logs <id>`) vira uma fixture e uma linha em `USAGE_LIMIT_PATTERNS`.
2. **As 25 alterações não commitadas do checkout principal** não entraram na PR. Elas tocam `run.ts`, `doctor.ts`, `setup.ts` e `setup-page.ts`, que esta feature também mudou; vão conflitar quando você atualizar aquele checkout.
3. **O `// NOSONAR`** em `tests/helpers/page-script.ts`: se você prefere aceitar o alerta pela interface do SonarCloud, o comentário pode sair.
4. **Daemon em uso**: o seu daemon continua rodando o build antigo. A feature só vale depois de `npm run build` e de reiniciar o daemon no checkout que você usa.

## Blocked / failed

1. **A verificação independente terminou em FAIL nas duas rodadas** (`validation.md`). Rodada 1, no commit 74db8b3: 38 de 45 critérios provados, 15 de 19 falhas injetadas pegas pelos testes. Rodada 2, no commit 7e4a8a0: 38 de 45, 27 de 29. A terceira rodada de correção atacou 8 das 9 lacunas da rodada 2, mas não foi reverificada; ela está provada só pelos próprios testes e pela suíte completa. O gate de conclusão da skill (`validate_state.py`, que exige veredito PASS) não passa.
2. **Falso positivo no final do stderr** (lacuna 3 da rodada 2), não corrigido. Quando o harness morre com exit diferente de zero e sem frame terminal, os últimos 8192 caracteres do stderr são classificados. Se a própria task imprimir ali um texto como "usage limit reached", a falha pode ser lida como limite de conta, disparar um fallback e pôr o harness em cooldown. Falta saber o que cada harness escreve no stderr para separar as duas origens.
3. **Cancelamento durante a troca**: as guardas foram reescritas e a drenagem de um início pendente foi corrigida na rodada 3, mas as janelas reais de `stop` e SIGTERM continuam provadas só com drivers falsos.
4. O revisor achou 6 defeitos bloqueantes e 4 menores no commit 74db8b3, todos corrigidos nas rodadas 1 e 2. Os mais graves: `run` em primeiro plano saía com exit 0 enquanto o tier 2 ainda rodava; restart do daemon no meio da troca perdia o fallback; `send` depois ou durante a troca perdia eventos ou marcava a sessão como `failed`.

## Not covered

- **Sessões `codedeck open`**: fora do escopo desde a spec.
- **Fallback real ponta a ponta**: nenhum harness de verdade bateu no limite durante o run. A descida de tier está provada com drivers falsos na classe `Daemon` real. A página Runs com um fallback não foi vista num navegador.
- **Effort do fallback na página Setup**: o tier de fallback não mostra nem edita o effort; só pelo `config.json`.
- **Página de sessões da PR 164** (board, mapa e timeline): continua sem rota viva, porque `/sessions` redireciona para `/runs`. Isso vem da branch de sessions-page, não desta feature.
- **Carregar a conversa do tier anterior**, esperar o reset em vez de descer, várias contas do mesmo harness: fora do escopo desde a spec.
- **`claude plugin validate --strict plugin/`** falha localmente com o claude 2.1.353, em avisos de arquivos que esta branch não alterou; a CI usa a 2.1.270 e passou.
