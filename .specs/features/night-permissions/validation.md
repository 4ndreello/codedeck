# Night Permissions Validation

**Result**: PASS

**Data**: 2026-12-26 (rodada 3)
**Spec**: `.specs/features/night-permissions/spec.md`
**Verificador e revisor**: dois subagentes independentes do autor, em worktrees próprias.

| Rodada | Commit | Verificador | Revisor | Falhas plantadas e pegas |
| ------ | ------ | ----------- | ------- | ------------------------ |
| 1 | `a01092a` | FAIL: PERM-05, e brechas em PERM-03 e PERM-04 | Não: loop com um `git` embrulhado, PowerShell | 44 de 64 |
| 2 | `5ab6cc6` | FAIL: `--dry-run` que publica no yarn 1 e no `dist-tag` | Não: o mesmo | 48 de 61 |
| 3 | `087d2c0` | PASS, nada bloqueia | Duas correções pequenas, sem precisar de outra rodada | 15 de 17 |

As correções pedidas na rodada 3 estão no commit deste relatório, com teste, e foram conferidas só pelo autor: as abreviações de `npm publish`, a lista de comandos já chamados (`CODEDECK_NIGHT_SEEN`, ideia que o revisor também testou) e o push com opção antes dele (`git -C . push`) dentro de `submodule` e `rebase`.

## Critérios

| Critério | Evidência | Resultado |
| -------- | --------- | --------- |
| PERM-01 | Noites com opencode, claude e codex reais: trava na primeira rodada, worker, worker de worker, rodada acordada, fechamento, `send`, e depois de `kill -9` no daemon. A troca de tier tem só teste de unidade | ✅ |
| PERM-02 | Sessão de fora, antes, durante e depois da noite, e num daemon que nasceu com a trava no ambiente | ✅ |
| PERM-03 | Git real com remotos locais: os sete prefixos passam com o hook do repositório; cerca de 20 formas de push recusadas | ✅ |
| PERM-04 | `gh` real contra um servidor local: nenhuma escrita saiu | ✅ |
| PERM-05 | npm, pnpm, yarn 1, yarn 4 e bun reais contra um registro local: nenhuma escrita, e os comandos normais seguem iguais | ✅ |
| PERM-06 | Prefixo, texto e saída 1 em todas as recusas | ✅ |
| PERM-07 | Remoto que não existe, sem remoto, `gh` com 401, HTTPS que falha, e os dois sem resposta (8,8 s) | ✅ |
| PERM-08 | Avisos do codex no terminal e em "Tonight". O do Windows só roda no CI | ✅ |
| PERM-09 | Texto preso por `tests/night-prompt.test.ts` | ✅ |

## Limites conhecidos

- Sem medida: agy, grok, omp, zsh, macOS e Windows.
- Passam pela trava: alias e hook do usuário que fazem push, arquivo de script no `git bisect run`, script do yarn que publica com o próprio yarn, e formas montadas de propósito, como `npm publish --dry-run --no-dry-run`.
- Recusas a mais: `npm dist-tag <pacote>` e `yarn publish --dry-run`.
- O opencode prende a conversa à pasta em que ela nasceu. Um worker de antes de `5ab6cc6`, que rodou na pasta errada, continua nela se receber `codedeck send`.
