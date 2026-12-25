# Connect WhatsApp

Aplicativo web local, em React e Next.js, que se vincula à sua conta de WhatsApp como aparelho conectado. Ele mostra o estado da conexão, recebe mensagens ao vivo e envia mensagens de texto.

É um projeto independente, sem vínculo com o WhatsApp ou a Meta.

## Antes de usar

- **A API não é oficial.** O Baileys reproduz o protocolo do WhatsApp Web. O WhatsApp pode restringir ou banir a conta. Prefira um número que você possa perder.
- **As credenciais ficam sem criptografia** em `.data/whatsapp-session`. Quem copiar essa pasta acessa sua conta. Não a envie para backup, nuvem ou repositório. Em Linux e macOS a pasta é criada com permissão 0700; no Windows vale a permissão da pasta em que ela está.
- **O uso é local e para uma pessoa.** Não há login. O servidor escuta só em `127.0.0.1`; não o exponha por proxy, túnel ou rede.

## Requisitos

- Node.js 22 ou mais recente e npm
- Um celular com WhatsApp ativo
- Acesso à internet para `web.whatsapp.com`

## Como executar

```bash
npm ci
npm run build
npm start
```

Abra <http://127.0.0.1:3000>. Para desenvolver, use `npm run dev`.

Execute uma instância por pasta de sessão. Duas instâncias com a mesma sessão derrubam a conexão uma da outra.

| Comando | O que faz |
|---|---|
| `npm run lint` | ESLint |
| `npm run typecheck` | Tipos das rotas e TypeScript estrito |
| `npm test` | Testes com socket simulado, sem acessar o WhatsApp |

## Como vincular

1. No celular, abra o WhatsApp e entre em **Aparelhos conectados**.
2. Toque em **Conectar um aparelho**.
3. Escolha a forma na tela do aplicativo:
   - **QR code**: gere o QR e aponte a câmera.
   - **Código no celular**: informe seu número com código do país e digite no celular o código de 8 caracteres.

A tentativa para sozinha em 3 minutos. O aplicativo se identifica ao WhatsApp como Chrome em Mac OS, a identificação padrão do Baileys.

Depois do vínculo, o aplicativo reconecta sozinho ao iniciar. **Desconectar** remove o aparelho da conta e apaga a sessão deste computador. Sem conexão, a sessão local é apagada, mas você precisa remover o aparelho pelo celular; o aplicativo avisa quando isso acontece.

## Variáveis de ambiente

| Variável | Padrão | Uso |
|---|---|---|
| `WHATSAPP_DATA_DIR` | `.data` | Pasta de dados. A sessão fica na subpasta `whatsapp-session`, a única que "Desconectar" apaga. Não pode ficar dentro de `public` nem de `.next`: nesse caso, o aplicativo responde com erro 500 e o terminal mostra o motivo. |
| `LOG_LEVEL` | `info` | `silent`, `error`, `warn`, `info` ou `debug` |

Copie `.env.example` para `.env.local` se quiser alterá-las. Os logs do aplicativo trazem códigos e nomes de erro, sem credenciais, números ou texto de mensagens.

## Arquitetura

```text
Navegador ──POST──> rotas em src/app/api ──> WhatsAppSession ──> Baileys ──> WhatsApp
    ^                                              │
    └────────────── SSE ─── EventHub <── MessageStore
```

- `src/shared`: contrato entre servidor e interface.
- `src/server/runtime.ts`: instância única por processo, em `globalThis`.
- `src/server/whatsapp/session.ts`: ciclo de vida do socket, vínculo e envio.
- `src/server/whatsapp/auth-store.ts`: sessão em disco, com gravações e limpeza na mesma fila.
- `src/server/whatsapp/event-order.ts`: impede que o buffer do Baileys misture mensagens e edições de autores diferentes.
- `src/server/whatsapp/message-store.ts`: conversas em memória e união de LID com número de telefone.
- `src/server/http`: proteção das rotas, validação e SSE.
- `src/client` e `src/components`: estado e telas.

Quedas de conexão são tratadas conforme o código:

| Código | Reação |
|---|---|
| 515 (reinício pedido) | Reconecta na hora; se repetir sem conectar, passa a esperar |
| 401 (desvinculado) | Apaga a sessão e volta à tela de vínculo |
| 440 (sessão aberta em outro lugar) | Para e espera sua decisão |
| 403 e 411 (sessão recusada) | Para e mostra o erro |
| Outros | Reconecta com espera crescente, até 60 s, com variação aleatória |

Todas as rotas da API exigem `Host` local, contra DNS rebinding. As que alteram algo também exigem `Origin` da própria página e corpo JSON, contra CSRF. Pedidos que o navegador marca como vindos de outro site (`Sec-Fetch-Site`) são recusados, e no máximo 10 abas recebem atualizações ao mesmo tempo.

Edições só valem se vierem do autor da mensagem. Exclusões valem se vierem do autor, de você ou, em grupos, de um administrador conhecido; nos outros casos, o texto permanece.

## Limitações

- **Passkey:** o WhatsApp pode exigir chave de acesso para vincular algumas contas. O Baileys 7.3.0 não tem esse fluxo, então essas contas não conseguem se vincular aqui.
- **Mensagens só em memória:** reiniciar o servidor apaga as conversas carregadas. O limite é de 200 conversas, 300 mensagens por conversa e 64 KiB por texto ou legenda; o que passa disso é cortado com aviso.
- **Nomes:** quem não está salvo na agenda aparece como `~Nome · +55…`, porque o nome é escolhido pela própria pessoa. Se o WhatsApp não informa o número, aparece "número não visível".
- **Mídia:** aparece como rótulo, por exemplo `[Imagem]`, com a legenda. Não há download nem envio.
- **Grupos:** suas mensagens mostram no máximo "Enviada", porque as confirmações são por participante.
- **Leitura:** abrir uma conversa zera o contador local, sem enviar confirmação de leitura. Mensagens recebidas com o aplicativo desligado contam como não lidas, exceto as que o Baileys informa como lidas em outro aparelho.
- **Hospedagem:** precisa de um processo Node.js contínuo. Não funciona em ambientes serverless ou edge.

## Relação com Hermes Agent e OpenBot

Os dois projetos se conectam ao WhatsApp como aparelho conectado por meio do Baileys, a mesma tecnologia usada aqui.

| Projeto | Versão do Baileys |
|---|---|
| Hermes Agent | 7.0.0-rc13 |
| OpenBot (`openbot-hub/openbot`) | fork da 7.0.0-rc14 |
| Este aplicativo | 7.3.0, estável |

Como o Hermes, este aplicativo guarda a sessão em arquivos com `useMultiFileAuthState` e envia mensagens em série, com prazo. Como o OpenBot, oferece vínculo por QR ou código e classifica as quedas de conexão. O código foi escrito para este projeto, sem copiar o do OpenBot. Agente de IA, respostas automáticas e envio em massa não fazem parte dele.
