# Night Mode Validation

**Result**: PASS

**Data**: 2026-12-26 (rodada 3)
**Spec**: `.specs/features/night-mode/spec.md`
**Commits**: tudo o que rodou, rodou em `b77e229`. O texto do contrato e o critério 5 dele são os de `88b33a5`, a ponta de `feat/night-mode`. `src/` é idêntico nos dois. Os `arquivo:linha` são de `b77e229`.
**Verificador**: subagente independente (autor diferente do verificador). As mutações rodaram em cópias descartáveis.

| Rodada | Commit | Veredito | Critérios completos | Mutantes mortos |
| ------ | ------ | -------- | ------------------- | --------------- |
| 1 | `39afcd0` | FAIL, 9 lacunas | 10 de 25 | 24 de 54 |
| 2 | `6f0c4dd` | FAIL, 6 lacunas | 18 de 25 | 42 de 53 |
| 3 | `b77e229` | PASS | 25 de 25 | 27 de 32 |

---

## Resumo

| O quê | Resultado |
| ----- | --------- |
| Critérios de aceitação | 25 de 25 |
| Casos de borda | 6 de 6 |
| Mutantes da rodada 3 | 27 de 32 mortos: 8 dos 10 sobreviventes da rodada 2, 5 de 5 repetidos no código alterado, 14 de 17 falhas novas |
| Gate em `b77e229` | `tsc` limpo; 93 testes da feature passam; suíte inteira com 3220 passando, 1 pulado e as 3 falhas de IPv6 do ambiente, que a base também tem |
| Testes da feature com o texto novo do contrato | passam, com os de `plugin-manifest`; rodaram em `e6bc162`, que só difere de `88b33a5` pelo bump de versão |
| Binário real em `b77e229` | uma noite com opencode e provedor falso: 6 rodadas, 5 workers, uma rodada de fechamento, card em `review` |

Nada bloqueia uma release. A observação 1 é a única que eu corrigiria antes, porque é a troca de uma chamada.

> Nota do autor, depois da verificação: as observações 1 e 2 foram corrigidas no commit deste relatório, com teste, e a frase do contrato que nenhum teste prendia (K17) ganhou o seu. As observações 3 e 4 ficam como limites conhecidos.

---

## Lacunas da rodada 2

| # | Lacuna | Agora |
| - | ------ | ----- |
| 1 | A primeira falha já pode jogar a conversa fora | Fechada por decisão: a regra ficou e `spec.md:41,67` e `docs/protocol.md` a descrevem. O custo é perder a conversa numa falha isolada depois de duas rodadas vazias; o board fica |
| 2 | `autoResume` abre uma rodada depois do fim | Fechada para a noite em andamento (`src/daemon/daemon.ts:613`; o mutante morre). Depois que ela termina, sobra a observação 1 |
| 3 | "it was stopped" quando foi o horário | Fechada: `src/daemon/night.ts:55`, `tests/daemon-night.test.ts:518-531` |
| 4 | O critério 8 não descrevia a regra | Fechada: `spec.md:40,66` dizem o que `night.ts:71-75` faz |
| 5 | Oito falhas que passavam | Fechada: os oito mutantes morrem |
| 6 | Dois encontros de critérios | Fechada: `spec.md:65,83`. Sem cota no fim, os workers rodando mantêm os 30 minutos, visto também pelo daemon |

---

## Critérios de aceitação

| Critério | Código | Asserção | Resultado |
| -------- | ------ | -------- | --------- |
| Trabalhar 1 (NIGHT-01) | `src/daemon/night-handlers.ts:79-98`, `src/daemon/daemon.ts:2569-2582` | `tests/daemon-night.test.ts:109-140` | ✅ |
| Trabalhar 2 (NIGHT-01) | `src/cli/commands/night.ts` (`parseUntil`), `night-handlers.ts:60` | `tests/night-cli.test.ts:36-65`, `tests/daemon-night.test.ts:160-165` | ✅ |
| Trabalhar 3 e 4 (NIGHT-02) | `night-handlers.ts:63-69` | `tests/daemon-night.test.ts:142-158` | ✅ ✅ |
| Trabalhar 5 (NIGHT-03) | `src/daemon/night.ts:70-78,95-102` | `tests/daemon-night.test.ts:185-208` | ✅ |
| Trabalhar 6 (NIGHT-04) | `night.ts:75-77` | `tests/night.test.ts:41-46` | ✅ |
| Trabalhar 7 (NIGHT-04) | `night.ts:72-77,166` | `tests/night.test.ts:52-62`, `tests/daemon-night.test.ts:210-222,643` | ✅ |
| Trabalhar 8 (NIGHT-05) | `night.ts:46-48,72-77` | `tests/night.test.ts:64-85`, `tests/daemon-night.test.ts:224-240` | ✅ |
| Trabalhar 9 (NIGHT-06) | `night.ts:78`, `daemon.ts:2505-2534` | `tests/night.test.ts:69-80`, `tests/daemon-night.test.ts:242-279` | ✅ |
| Trabalhar 10 (NIGHT-07) | `night.ts:66`, `daemon.ts:2598-2609` | `tests/daemon-night.test.ts:320-329,511-516` | ✅ |
| Trabalhar 11 (NIGHT-08) | `daemon.ts:585`, `night.ts:68` | `tests/daemon-night.test.ts:354-386` | ✅ |
| Acabar 1 (NIGHT-09) | `night.ts:63,104-112` | `tests/daemon-night.test.ts:419-444,476-495` | ✅ |
| Acabar 2 (NIGHT-10) | `night.ts:56,64,244-256` | `tests/daemon-night.test.ts:419-474,518-540`, `tests/night.test.ts:100-106,179-188` | ✅ |
| Acabar 3 (NIGHT-10) | `night.ts:60-64`, `daemon.ts:2609` | `tests/night.test.ts:108-118`, `tests/daemon-night.test.ts:560-570` | ✅ |
| Acabar 4 (NIGHT-10) | `night.ts:56`, `daemon.ts:613` | `tests/daemon-night.test.ts:542-558` | ✅ |
| Acabar 5 (NIGHT-11) | `night.ts:55,134-149`, `daemon.ts:2548-2559` | `tests/daemon-night.test.ts:437-442,476-495,518-531` | ✅ |
| Acabar 6 (NIGHT-12) | `daemon.ts:1727-1732`, `night.ts:55` | `tests/daemon-night.test.ts:572-595` | ✅ |
| Acabar 7 (NIGHT-12) | `night-handlers.ts:113-118` | `tests/daemon-night.test.ts:597-609` | ✅ |
| Acabar 8 (NIGHT-13) | `src/store/nights.ts:84-89`, `night-handlers.ts:36-54` | `tests/daemon-night.test.ts:610-613,624-641`, `tests/night-cli.test.ts:93-112` | ✅ |
| Contrato 1 a 4 (NIGHT-14, 15) | `plugin/night.md` | `tests/night-prompt.test.ts:18-43,55-60` | ✅ ✅ ✅ ✅ |
| Contrato 5 (NIGHT-04, 15) | `plugin/night.md` em `88b33a5`: partir da branch que já existe, `send` só para worker desta noite | `tests/night-prompt.test.ts:27-54` em `88b33a5` | ✅ |
| Contrato 6 (NIGHT-07) | `daemon.ts:2505-2534` | `tests/daemon-night.test.ts:331-352` | ✅ |

| Caso de borda | Asserção | Resultado |
| ------------- | -------- | --------- |
| Worker `interrupted`, `failed`, `orphaned`, `dead` | `tests/night.test.ts:52-56`, `tests/daemon-night.test.ts:281-287` | ✅ |
| `codedeck send` | `tests/daemon-night.test.ts:400-408` | ✅ |
| Harness que não sai em 10 segundos | `tests/daemon-night.test.ts:308-318` | ✅ |
| Objetivo de uma palavra | `tests/night-cli.test.ts:67-72` | ✅ |
| `session.create` falha | `tests/daemon-night.test.ts:167-174` | ✅ |
| Banco ocupado | `tests/daemon-night.test.ts:388-398,476-495`, `tests/night.test.ts:138-151` | ✅ |

---

## Observações, sem bloquear

### 1 (Medium, só com `autoResume` ligado): o boot seguinte retoma o orquestrador de uma noite que já acabou

- **Onde**: `src/daemon/daemon.ts:613`. A máquina cai no meio da noite e volta depois do fim: a noite termina, mas o orquestrador continua `interrupted`. No boot seguinte, em até 24 horas, `isRunning` é falso e o auto-resume abre uma rodada dele, sem horário e sem ninguém para parar os workers que ele despachar.
- **Reproduzido** com dois boots do daemon e driver falso. `autoResume` vem desligado.
- **Menor correção**: `this.nights.get(id)` no lugar de `this.nights.isRunning(id)`. Numa cópia, fecha o caso, e os testes da noite e de retomada passam. Teste: repetir `autoResumeInterruptedSessions` depois do fim em `tests/daemon-night.test.ts:542`.

### 2 (Low, só com `autoResume` ligado): os workers interrompidos também são retomados depois do fim

- **Onde**: `src/daemon/daemon.ts:613`. A noite para os que já voltaram quando ela termina, cerca de 5 segundos depois do boot; um retomado depois disso roda uma rodada até o fim.
- **Menor correção**: pular também quando `session.parentId` é de uma noite cujo `until` passou.

### 3 (Low): um orquestrador preso em outra operação pode sobreviver ao corte

- **Onde**: `src/daemon/night.ts:249-254`. As três passagens não esperam entre si. Se outra operação segura a sessão durante todas, a noite termina com ele ainda `working`; ninguém o acorda depois dessa rodada.

### 4 (Low): sem hora de início do processo (Windows, macOS)

- **Onde**: `src/daemon/daemon.ts:2510,2515`, só por leitura. Depois de um restart do daemon, um harness que terminou a rodada e nunca saiu conta como saído, e a próxima rodada abre ao lado dele. É a mesma escolha que `codedeck send` já faz, e melhor que a anterior, que podia segurar a noite inteira por um PID reaproveitado.

### Mutantes que sobrevivem

- I2 e F4: banco ocupado e desligamento no meio da escrita.
- K08: a ordem dentro da segunda passagem do corte.
- K13: `nights.get` no lugar de `isRunning`, que é a correção da observação 1.
- K17: apagar do contrato "When you cannot tell, first have a worker look at the checkout".
