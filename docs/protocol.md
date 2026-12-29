# Protocolo IPC

`Unix Domain Socket` em `~/.codedeck/daemon.sock`, framing `JSON + \n`.

Request:
```json
{ "id": "a1b2", "method": "session.create", "params": { "prompt": "...", "agent": "claude" } }
```

Response:
```json
{ "id": "a1b2", "result": { "session": {...} } }
{ "id": "a1b2", "error": { "code": "SESSION_NOT_FOUND", "message": "..." } }
```

Session lookups accept either an exact session ID or a unique prefix. An exact
ID takes precedence over longer IDs that share its prefix. If a prefix matches
multiple sessions, the daemon returns `SESSION_AMBIGUOUS` and lists every
matching full ID in the error message.

Streaming (`session.subscribe`, `session.logs --follow`):
```json
{ "type": "event", "event": { "type": "message", "sessionId": "...", "content": "...", "raw": {...} }, "id": "sess" }
{ "type": "done", "id": "sess" }
```

`session.subscribe` também encerra imediatamente quando a sessão já está em
estado terminal; quando existe, reenvia o último evento `session.completed` ou
`session.failed` antes de `done`. O comando `codedeck wait <id>` usa esse
stream para aguardar sem polling no consumidor.

`session.failed` pode incluir `failure` com `code`, `blame` (`harness`, `task`
ou `infra`) e `retryable`; agentes não precisam interpretar texto de erro.
Para limite de conta, `failure.code` é `USAGE_LIMIT` (`blame: "infra"`,
`retryable: true`, exit code `3` quando não há fallback restante nem espera pelo
reset) e pode trazer `resetsAt` em ISO 8601 quando o harness informa o tempo de
reset. A detecção de `USAGE_LIMIT` cobre `claude`, `codex`, `antigravity` e
`opencode`.

Os eventos seguem o schema v1 ([events.md](events.md)): todo evento persistido
ou enviado pelo socket traz `schemaVersion: 1`, inclusive os gravados antes do
campo existir. O v1 está congelado: tipos de evento, códigos de falha e campos
opcionais novos mantêm o v1, e o consumidor deve ignorar o que não conhece;
remover, renomear ou mudar o sentido de algo exige o v2.

## Tiers de fallback e cooldown

Cada role aceita `agents.<role>.fallbacks` no `config.json`, com teto de 3 tiers
por role (principal + até 2 fallbacks), e `tiers.cooldownMinutes` (padrão `60`)
para o cooldown quando a falha não informa `resetsAt`.

- `session.create`: aceita `rawPrompt` (opcional), o prompt original do usuário
  sem o prefixo da role, para que um fallback reaplique o contrato no harness
  seguinte sem duplicar o texto. Quando um ou mais tiers iniciais são pulados
  por cooldown ativo, a resposta inclui `skippedTiers` (lista de
  `{ harness, model, until }`).
- `session.fallback`: evento não terminal gravado em cada troca de tier com
  `from` (`{ harness, model }`), `to` (`{ harness, model }`),
  `reason` (`"USAGE_LIMIT"` ou `"COOLDOWN"`) e `tier` (índice baseado em zero).
- `session.get`: inclui `fallbacks` (eventos `session.fallback` em ordem) quando
  a sessão trocou de tier.
- `session.list`: inclui `originAgent` (harness do primeiro `from`) nas sessões
  que tiveram `session.fallback`. Aceita `limit` (inteiro de 1 a 1000, padrão
  100): quantas sessões devolver, das mais recentes para as mais antigas.
- `doctor`: inclui `cooldowns` (lista de
  `{ harness, provider?, until, reason?, updatedAt }`) com os cooldowns ativos no
  SQLite (`provider_cooldowns`). `provider` só aparece no opencode, onde o limite
  vale para o provider do modelo e não para o harness inteiro.

## Espera do limite de uso

Sem próximo tier, uma sessão que bate em `USAGE_LIMIT` espera o reset em vez de
falhar. `limitRetry` no `config.json` controla isso: `enabled` (padrão `true`) e
`maxWaitHours` (padrão `12`, contado da primeira espera sem progresso).

- A linha fica `idle` com `retryAt` (ISO 8601), sem `pid` e sem `failure`.
  `idle` com `retryAt` quer dizer "volta sozinha", não "parada".
- `session.waiting`: evento não terminal com `reason` (`"USAGE_LIMIT"`), `until`
  (igual a `retryAt`), `attempt` e `since`. O `session.failed` do limite fica
  gravado logo antes dele, mas só o `session.waiting` vai para os assinantes.
- No horário, o daemon manda um novo turno para a mesma conversa nativa. O
  `turn.started` que ele abre sozinho traz `raw.continuation: true`. Se o tier
  atual segue sem cota e outro abriu, a sessão muda para ele com um
  `session.fallback`.
- `session.send` numa sessão em espera responde `queued: true` e sai depois do
  turno retomado. `session.stop` cancela a espera. Se o harness antigo ainda pode
  estar vivo e a plataforma não prova de quem é o PID (Windows, macOS), a sessão
  fica `stopped` do mesmo jeito e a resposta é o erro `STOP_UNSAFE` com o PID.
- A espera é só a linha no banco: sobrevive ao restart do daemon, e uma sessão
  que venceu com ele parado retoma no boot.

## Noite (`night.*`)

`codedeck night` é uma sessão `orchestrator` que o daemon acorda sempre que ela para,
até `until`. O contrato dela é `plugin/night.md`.

| Método | Params | Resposta |
|--------|--------|----------|
| `night.start` | `{ project, cwd, until, goal? }` (`until` em ISO 8601, nas próximas 24 horas) | `NightView` |
| `night.get` | `{ project }` | `NightView` da noite em andamento, ou da última |
| `night.stop` | `{ project }` | `NightView`; o horário passa a ser agora e a rodada de fechamento ainda acontece |

- `NightView`: `{ night, session, workers, cards, notes }`. `notes` são as notas do card
  da noite, ou seja, o relatório.
- `night.start` devolve também `warnings`, o que não vai funcionar nesta noite: push, `gh`
  ou um papel no codex com sandbox. A noite começa do mesmo jeito.
- As sessões da noite em andamento rodam com `plugin/night-guard` na frente do PATH,
  menos no Windows.
- Cada rodada aberta pelo daemon é um `turn.started` com `raw.continuation: true`.
- Com worker rodando, a próxima rodada vem quando um termina, ou em 30 minutos.
- Uma rodada que falha, que não deixa worker rodando ou cujos workers falharam todos não
  rendeu. A primeira ganha outra na hora; as seguidas esperam 1, 2, 4... até 30 minutos
  (`night.idleTurns` conta). Da terceira seguida em diante, um orquestrador que falhou
  recomeça do contrato numa conversa nova.
- Depois da rodada de fechamento, os workers têm até 30 minutos depois de `until`. Vale
  também sem ela, quando o orquestrador espera o limite de uso no fim da noite. Aí o
  daemon para o orquestrador e todas as sessões abaixo dele.
- `session.stop` no orquestrador encerra a noite também entre duas rodadas.
- `night.endedAt` e `night.outcome` (`deadline` ou `stopped`) marcam o fim.
- Erros: `ROLE_NOT_BOUND` (papel `orchestrator` sem harness), `NIGHT_ACTIVE` (uma noite
  por projeto), `NIGHT_NOT_FOUND`, `INVALID_REQUEST`.

Processos de harness são destacados e escrevem em `~/.codedeck/logs/`; se o
daemon reiniciar, ele reatacha pelo PID + identidade de início persistidos e
continua do offset salvo, sem iniciar um segundo processo.

Persistência: `sessions` + `events(seq)` monotônico, `raw_payload` preservado.

## Board (`board.*`)

O board guarda cards por projeto no mesmo `codedeck.db`: estágio, spec versionada,
sessões ligadas e um log append-only. O CLI resolve o projeto (o caminho real do
checkout principal, ver `resolveProject`) e o autor, e manda os dois como valores;
o daemon valida, escreve em uma transação e responde. Todo `card` no resultado é um
`CardView`: os campos do card mais `column` (`backlog`, `doing`, `review`, `done`
ou `attention`), `attention` e `sessions` (id, role, agent, status vivo e
`createdAt`).

`session.create` aceita `cardId` (opcional). O daemon valida o card antes de
qualquer worktree ou linha de sessão; um card inexistente ou arquivado recusa a
criação. Sem `cardId`, a sessão filha herda o card do pai. A ligação grava
`sessions.card_id`, um evento `session_linked` por `system` e move um card em
`backlog` para `doing`, também por `system`. `send` não liga nem move nada.

| Método | Params | Resultado |
| --- | --- | --- |
| `board.add` | `{ project, title, ref?, spec?, author }` | `{ card }` |
| `board.list` | `{ project, archived? }` | `{ cards }` (não arquivados; `archived: true` inclui os arquivados, marcados) |
| `board.projects` | `{}` | `{ projects: [{ project, cards, updatedAt }] }` |
| `board.get` | `{ cardId, revision?, revisions?, log? }` | `{ card, spec, revisions?, log? }` |
| `board.edit` | `{ cardId, title?, ref?, author }` | `{ card }` |
| `board.move` | `{ cardId, stage, author }` | `{ card }` |
| `board.spec` | `{ cardId, body, author }` | `{ card, revision, changed }` |
| `board.note` | `{ cardId, text, author }` | `{ event }` |
| `board.archive` | `{ cardId, archived, author }` | `{ card }` |
| `board.log` | `{ cardId }` | `{ log }` |

- `board.get` devolve o texto da revisão corrente, ou da revisão pedida em
  `revision`; um card sem spec devolve `spec: null` e revisão `0`. `revisions`
  lista as revisões sem o corpo e `log` o log do card.
- `board.spec` numera as revisões de 1 sem buracos. Um corpo byte-idêntico ao
  atual devolve `changed: false`, mantém o número e não loga nada.
- Um `edit` sem `title` nem `ref` responde `INVALID_EDIT`. Repetir um `move` para o
  estágio atual, ou um `archive` no estado em que o card já está, não loga nada.
- Autor: o primeiro de `--session`, `CODEDECK_SESSION_ID` e `human` que não estiver
  vazio depois de `trim`. Não é autenticado e pode nomear uma sessão inexistente.
- O log não expira: `card_events` e `card_revisions` são append-only (triggers no
  SQLite), e `card_events.author` não tem foreign key, então apagar uma sessão não
  apaga o histórico.

Erros (todos no envelope `{ "error": { "code", "message" } }`):

| `code` | Quando |
| --- | --- |
| `INVALID_TITLE` | título vazio depois do `trim` ou com mais de 200 caracteres |
| `INVALID_STAGE` | estágio fora de `backlog`, `doing`, `review`, `done` |
| `INVALID_EDIT` | `board.edit` sem `title` nem `ref` |
| `INVALID_NOTE` | nota vazia ou com mais de 16384 bytes UTF-8 |
| `INVALID_REF` | ref com mais de 500 caracteres |
| `SPEC_TOO_LARGE` | spec com mais de 262144 bytes UTF-8 |
| `CARD_NOT_FOUND` | id que não existe |
| `CARD_ARCHIVED` | `edit`, `move`, `spec` ou `note` num card arquivado |
| `CARD_HAS_ACTIVE_SESSIONS` | `archive` com sessão ligada ativa |
| `REVISION_NOT_FOUND` | `revision` que o card não tem |
| `INVALID_REQUEST` | `author` vazio em qualquer escrita, ou `project` vazio em `board.add`/`board.list` |

O board não tem página no console: ele é lido por `codedeck board` e pelos
métodos `board.*` deste protocolo.

## Console web (`web.ensure`)

O daemon não abre porta HTTP. Ele sobe, logo depois de iniciar, um processo filho
(`dist/web/child.js --web-child`) que serve o console inteiro: `/`, `/review`,
`/setup`, `/usage` e as rotas `/api/*`. `codedeck ui`, `review`, `setup` e
`usage --web` pedem esse filho ao daemon, abrem ou imprimem a URL e voltam para
o shell. Se o start junto com o daemon falhar, o `daemon.log` recebe
`web autostart failed: <message>` e o próximo `web.ensure` tenta de novo.

Request:
```json
{ "id": "w1", "method": "web.ensure", "params": { "host": "100.101.102.103", "preferredPort": 7777, "build": "1790000000000", "entry": "/abs/dist/web/child.js" } }
```

- `host` (opcional): endereço IP explícito, enviado por `codedeck ui --host
  <addr>`. Se diferir do filho atual, o supervisor encerra o filho e inicia
  outro nesse endereço.
- `preferredHost` (opcional): endereço resolvido de `web.host`, enviado quando
  não há `ui --host`. Ele move um filho iniciado para uma preferência ou sem
  pedido de host, mas não move um filho iniciado para um `host` explícito.
  Quando ambos os campos faltam, um filho atual é reaproveitado em qualquer
  endereço; se não houver filho, o supervisor inicia em `127.0.0.1`.
- `port` (opcional): porta explícita (`--port`). Só vale quando um filho
  precisa subir, e nunca cai para outra porta. Um filho já rodando é
  reaproveitado em qualquer porta.
- `preferredPort` (opcional): a porta preferida de quem chamou, `web.port` do
  `config.json` ou 7777. O filho escuta nela e cai numa porta efêmera com
  qualquer erro de listen. Um pedido com `preferredPort` e sem `port` reinicia
  o filho que não subiu para essa mesma porta preferida. Sem nenhum dos dois, o
  filho atual é reaproveitado.
- `build` (opcional): identidade do build do chamador, o maior `mtime` dos
  `.js` na árvore `dist/` dele.
- `entry` (opcional): caminho absoluto do `dist/web/child.js` do chamador. Sem
  ele, o daemon usa o próprio.

Resposta, em que `host` identifica o endereço de bind selecionado pelo supervisor para o processo filho em execução:
```json
{ "id": "w1", "result": { "baseUrl": "http://codedeck.localhost:7777", "host": "0.0.0.0", "port": 7777, "token": "..." } }
```

A página abre em `<baseUrl><path>?<query>&t=<token>`. O CLI usa `host` para
escolher o aviso de HTTP simples e os links alternativos, mesmo quando o daemon
reaproveita um filho iniciado com um bind explícito diferente de `web.host`. O
token vira cookie
(`303` sem `t`, `Max-Age` de 365 dias, renovado a cada página servida), e toda
rota `/api/*` exige esse cookie. Uma página aberta sem token nem cookie responde
`403 Run "codedeck ui" once in a terminal to open CodeDeck in this browser.`
Quando o bind é `127.0.0.1`, `0.0.0.0` ou `::`, a URL canônica de loopback é
`http://codedeck.localhost:<port>`. O navegador manda um cookie de `127.0.0.1`
ou `localhost` para qualquer porta desse host, ou seja, para qualquer outro
servidor local; um cookie de `codedeck.localhost` não vai para nenhum outro.
Navegadores resolvem `*.localhost` para loopback sozinhos (RFC 6761). Uma página
pedida em `127.0.0.1:<port>`, `[::1]:<port>` ou `localhost:<port>` responde `302` para o mesmo
caminho e query em `codedeck.localhost:<port>` (o `t` vai junto) e expira o
cookie antigo daquele host (`Max-Age=0`). O servidor não faz esse
redirecionamento para outros binds específicos.

Em um bind específico fora do loopback padrão, o `Host` também aceita o IP do
bind, mesmo que ele não apareça nas interfaces do sistema. Para binds não
loopback, aceita ainda IPs atuais das interfaces, o `os.hostname()` exato e
nomes Tailscale no formato `<hostname>.<label>.ts.net`, com um ou mais labels.
Outros sufixos são recusados. O bind padrão aceita apenas `codedeck.localhost`,
`127.0.0.1` e `localhost`, e serve páginas só em `codedeck.localhost`.

O token fica em `~/.codedeck/console-token` (modo 0600; até o console ir para
`codedeck.localhost` era `~/.codedeck/web-token`, que deixou de ser lido para
aposentar o token que o cookie de `127.0.0.1` levava) e vale para todo servidor
do console, inclusive o fallback no próprio processo, então um bookmark
sobrevive a restarts do filho e do daemon. Para trocar o token, apague o arquivo:
o próximo filho que subir grava um novo. O review
recebe o repositório em `?repo=<cwd>`, porque o filho não roda no cwd de quem
chamou.

Erros:

| `code` | Quando | `details` |
| --- | --- | --- |
| `WEB_LISTEN_FAILED` | a porta pedida está ocupada (o CLI imprime `Failed to listen on <host>:<port>: ...`, com IPv6 entre colchetes, e sai com 1) | `{ "port": n }` |
| `WEB_START_FAILED` | o filho morreu antes do handshake, não respondeu em 5 s ou mandou um handshake inválido | |
| `WEB_BAD_ENTRY` | `entry` não é absoluto, não termina em `/web/child.js` (no Windows, também com `\`) ou não existe | |
| `WEB_BAD_HOST` | `host` ou `preferredHost` não é um endereço IP aceito por `net.isIP`; o supervisor retorna o erro antes de parar o filho atual | |

Ciclo de vida do filho:

- Existe no máximo um filho e no máximo um start por vez. Um pedido que chega
  durante um start espera ele terminar e decide pelos próprios parâmetros.
- Argumentos do filho: `--host <addr>` (ausente, usa `127.0.0.1`),
  `--port <n>` (explícita, sem fallback),
  `--preferred-port <n>` (fallback efêmero) ou nenhum (7777 com fallback).
- Handshake: a primeira linha do stdout do filho é `{ port, token, build }` ou
  `{ error: { message, port } }`. O stderr vai para `~/.codedeck/logs/web-child.log`.
- Se `build` ou `entry` do pedido diferem do filho atual, o daemon manda
  `SIGTERM`, espera até 3 s, manda `SIGKILL` se preciso e sobe um filho novo.
  Um pedido sem `build` reaproveita o filho atual. Sessões não são tocadas.
- Se o filho morre depois do handshake, o daemon registra
  `web child exited code=<code>` no `daemon.log` e sobe outro no próximo
  `web.ensure`. O token nunca vai para o log.
- O filho sai quando o stdin fecha (o daemon morreu) ou com `SIGTERM`. No
  shutdown, o daemon manda `SIGTERM` sem esperar.

Fallback: se `web.ensure` falhar com qualquer outro erro (por exemplo
`UNKNOWN_METHOD` de um daemon antigo ou `SERVICE_UNAVAILABLE` durante o
shutdown), ou se o daemon não subir, o comando serve as páginas no próprio
processo, como antes, e fica rodando até `SIGINT` ou `SIGTERM`.

## Dispensar uma pendência (`session.dismiss`)

```json
{ "id": "a1", "method": "session.dismiss", "params": { "id": "<session>" } }
{ "id": "a1", "result": { "ok": true } }
```

Grava `dismissedAt` (ISO) na sessão. O console web deixa de listar a sessão em
"Needs you". Chamar de novo é permitido e regrava o horário. O daemon limpa
`dismissedAt` quando um novo turno começa (`session.send` ou mensagem em fila),
então uma falha ou pergunta posterior volta a aparecer. Sessão desconhecida
responde `SESSION_NOT_FOUND`.
