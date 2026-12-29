# Night Permissions Specification

## Problem Statement

O `codedeck night` roda com todos os harnesses sem confirmação. O que ele não pode fazer (merge, push na branch padrão, release) está só no prompt, e um modelo que se confunde passa por cima. E o contrário também acontece: o que ele pode fazer às vezes não funciona, porque o daemon não tem a chave do ssh, o `gh` não está logado ou o codex está no sandbox. O usuário só descobre de manhã, com branches locais no lugar dos PRs.

## Goals

- [x] O que a noite não pode fazer é recusado por um comando, e não só pedido no prompt
- [x] Quem vai dormir sabe antes se push e PR vão funcionar
- [x] Nada disso vale fora da noite

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Liberar algo além do padrão (dependência nova, merge) | Escolha do usuário: "Nada além do padrão" |
| Sandbox de verdade | A trava é um `git`, um `gh` e um `npm` na frente do PATH. Ela para um engano, não um agente decidido a contorná-la. A garantia no servidor é a proteção da branch no GitHub |
| Travar dependência nova | Se desfaz com `git revert`; continua proibida pelo contrato |
| Travar CLIs de deploy, `terraform`, bancos | A lista não teria fim; continuam proibidos pelo contrato |
| Windows | A trava é em `sh`, e o PowerShell acharia nela um `git` que ele não consegue rodar. Lá a noite só tem o contrato, e o comando avisa. O caso do PowerShell vem da leitura do código dele, sem medida |
| Alias e hook do usuário que fazem push, arquivo de script no `git bisect run`, e script do yarn que publica com o próprio yarn | O git e o yarn chamam a si mesmos pela pasta deles, sem passar pelo PATH |
| Codex com zsh | O codex roda tudo em shell de login; no bash a trava volta para a frente depois do profile (`BASH_ENV`), no zsh não há equivalente sem mexer na configuração do usuário |
| Afrouxar o sandbox do codex sozinho | É uma escolha do `codedeck setup`; a noite só avisa |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --------------------- | -------------- | --------- | ---------- |
| O que a noite pode | Push da própria branch, PR em rascunho, instalar o que está no lockfile | Escolha do usuário ("Nada além do padrão") | y |
| Entrega desta feature | Merge e release com revisão, verificação e CI verdes | Escolha do usuário | y |
| Quais branches | Só `feat/`, `fix/`, `refactor/`, `perf/`, `test/`, `docs/` e `chore/` | São os nomes que o contrato já manda usar, e dispensa descobrir qual é a branch padrão ou a de deploy | n |
| `gh` | Lista do que pode, não do que não pode | Um comando novo do `gh` nasce travado | n |
| Checagem que falha | Avisa e começa a noite mesmo assim | Trabalho em branch local ainda vale mais que noite nenhuma | n |
| Quem checa | O daemon, com o ambiente que os workers vão ter | A chave do ssh pode existir no terminal e faltar no daemon | n |

**Open questions:** none - all resolved or logged above. As linhas com `n` são padrões que escolhi na execução, os mais fáceis de desfazer.

---

## User Stories

### P1: O que não pode é recusado ⭐ MVP

**User Story**: Como quem vai dormir, quero que um engano do agente não vire merge, release ou push na main.

**Acceptance Criteria**:

1. WHILE a noite está em andamento, fora do Windows, the daemon SHALL pôr a trava na frente do PATH do orquestrador, desde a primeira rodada, e de toda sessão que descende dele, em qualquer harness, também ao retomar, trocar de tier e receber `codedeck send` (PERM-01)
2. WHEN a sessão não é de uma noite em andamento THEN o PATH dela SHALL ser o de sempre, inclusive se quem subiu o daemon foi um worker da noite (PERM-02)
3. WHEN um `git push` leva só branches `feat/`, `fix/`, `refactor/`, `perf/`, `test/`, `docs/` ou `chore/`, sem reescrever, THEN ele SHALL acontecer como sem a trava, com o hook `pre-push` do repositório (PERM-03)
4. IF um `git push` leva outra branch, uma tag, uma remoção ou uma reescrita de histórico THEN ele SHALL ser recusado inteiro, também com `--force`, `--no-verify`, `--all`, `--mirror` ou o destino implícito (PERM-03)
5. WHEN o `gh` lê por um dos comandos da lista (`list`, `view`, `status`, `diff`, `checks`, `search`, `api` de leitura e parecidos), ou abre um PR em rascunho, ou edita um PR, sem chamar revisor nem responsável, THEN ele SHALL funcionar (PERM-04)
6. IF o `gh` faria qualquer outra escrita (merge, `ready`, PR sem rascunho, comentário, release, `workflow run`, `api` que não seja leitura) THEN ele SHALL ser recusado (PERM-04)
7. IF `npm`, `pnpm`, `yarn` ou `bun` publicaria, despublicaria ou mudaria a tag de um pacote, THEN SHALL ser recusado, menos `publish` e `unpublish` com `--dry-run`, que no yarn também são recusados porque o yarn 1 publica assim mesmo; o resto SHALL passar igual (PERM-05)
8. WHEN algo é recusado THEN a mensagem SHALL começar com `CodeDeck night:`, dizer o que foi recusado e o que é permitido, e a saída SHALL ser diferente de 0 (PERM-06)

**Independent Test**: noite com o opencode real e um provedor falso; o worker tenta push na `main` e `gh pr merge`, e o remoto só recebe a branch `feat/`.

---

### P1: Saber antes de dormir ⭐ MVP

**User Story**: Como quem vai dormir, quero saber na hora se de manhã vai ter PR ou só branch local.

**Acceptance Criteria**:

1. WHEN o usuário roda `codedeck night` THEN o daemon SHALL checar, no ambiente dele e em no máximo 10 segundos, se o push funciona (`git push --dry-run`, sem rodar o hook do usuário) e, num remoto do GitHub, se o `gh` alcança o repositório (PERM-07)
2. IF não há remoto, ou o push ou o `gh` falha THEN o comando SHALL dizer o que falha, com a mensagem do próprio programa e sem senha de URL, e SHALL começar a noite mesmo assim (PERM-07)
3. IF o `orchestrator` ou o `general` pode cair no codex com sandbox THEN o comando SHALL avisar que o primeiro não alcança o daemon, e por isso não despacha nada, e que o segundo não commita em worktree nem dá push (PERM-08)
4. WHEN o daemon roda no Windows THEN o comando SHALL avisar que lá não há trava (PERM-08)
5. WHEN há aviso THEN ele SHALL aparecer também em "Tonight" no contrato e em `warnings` no `--json` (PERM-07)

**Independent Test**: noite num projeto cujo remoto não existe; o aviso aparece e a noite começa.

---

### P1: O contrato ⭐ MVP

**Acceptance Criteria**:

1. The contract SHALL autorizar a instalação do que o lockfile já fixa e SHALL manter proibida a dependência nova (PERM-09)
2. The contract SHALL explicar a recusa: é um limite do usuário, não se contorna, vira nota no card e o trabalho segue (PERM-09)

---

## Edge Cases

- WHEN a noite termina THEN a próxima rodada de uma sessão dela, pedida pelo usuário, SHALL rodar sem a trava
- WHEN o `git` é chamado para qualquer coisa que não seja push THEN ele SHALL receber os mesmos argumentos, com opções globais como `-C` e `-c` antes do comando
- WHEN o daemon não acha um gerenciador de pacotes no PATH THEN procurá-lo (`command -v pnpm`) SHALL falhar como sem a trava
- WHEN um worker roda no opencode THEN ele SHALL trabalhar na worktree dele, mesmo que o daemon tenha nascido em outra pasta
- WHEN o projeto não é um repositório git THEN o comando SHALL avisar que não há para onde dar push

## Como funciona

- `plugin/night-guard/bin/`: `git`, `gh`, `npm`, `pnpm`, `yarn` e `bun` em `sh`, um por pasta. As do `git` e do `gh` entram sempre no PATH; as dos gerenciadores de pacotes, só se estão instalados. Cada um decide e passa a vez ao próximo do PATH depois dele.
- `plugin/night-guard/hooks/pre-push`: o `git` da trava só liga este hook no push. É o git que diz quais referências vão, então a decisão não depende de como o `git push` foi escrito. Push dentro de `subtree`, `submodule`, `rebase` e `bisect` é recusado antes.
- `plugin/night-guard/env.sh`: o `BASH_ENV` da sessão. Num shell de login, o profile do usuário pode ter posto outra pasta na frente da trava; este arquivo a põe de volta.
- `src/daemon/night-guard.ts`: o ambiente com e sem a trava, e as checagens antes da noite.

Medido com os binários reais e um provedor falso: a trava fica na frente no opencode, no claude e no codex, com um `.bashrc` e um `.bash_profile` que mexem no PATH. No codex isso depende do `env.sh`. Sem medida: agy, grok, omp e zsh.

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| PERM-01 | P1: O que não pode é recusado | Execute | Verified |
| PERM-02 | P1: O que não pode é recusado | Execute | Verified |
| PERM-03 | P1: O que não pode é recusado | Execute | Verified |
| PERM-04 | P1: O que não pode é recusado | Execute | Verified |
| PERM-05 | P1: O que não pode é recusado | Execute | Verified |
| PERM-06 | P1: O que não pode é recusado | Execute | Verified |
| PERM-07 | P1: Saber antes de dormir | Execute | Verified |
| PERM-08 | P1: Saber antes de dormir | Execute | Verified |
| PERM-09 | P1: O contrato | Execute | Verified |

**Coverage:** 9 total, 9 mapped.

## Success Criteria

- [x] No binário construído, com o opencode real, a `main` do remoto não muda e a branch `feat/` chega
- [x] A trava não muda o resultado de nenhum comando permitido
- [x] A suíte não ganha falha nova em relação à base
