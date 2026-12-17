# Projeto Chat 0.21.0

Esta versão prepara o Projeto Chat para funcionar com **um servidor central público**, em vez de cada usuário apontar para o computador de um amigo. O servidor central mantém uma única base de contas, servidores, mensagens, convites, anexos e sessões.

## Novidades 0.21.0

- **Contas centralizadas:** login e registro passam a usar a instância central configurada. Todos os clientes precisam usar exatamente a mesma URL.
- **Sessões persistentes:** o servidor salva hashes SHA-256 dos tokens e restaura sessões válidas após reiniciar. Os tokens em texto não são gravados no banco.
- **Proteção de autenticação:** limite de 20 tentativas de login/registro por IP a cada 15 minutos.
- **Convites por link:** o convite do servidor vira um link HTTPS e possui uma página que abre o protocolo `projetochat://` no app ou permite copiar o código.
- **Sinalização pública:** o Socket.IO já usa o mesmo endpoint HTTP(S) central, para presença e negociação WebRTC entre clientes externos.
- **STUN/TURN:** endpoint autenticado `/api/rtc/ice` fornece STUN e, quando coturn estiver configurado, credenciais TURN temporárias geradas com HMAC-SHA1. O segredo nunca é enviado ao cliente.
- **Implantação:** Dockerfile, Docker Compose, Caddy para HTTPS automático e coturn separado.
- **ICE antes da chamada:** o cliente busca credenciais ICE antes de conectar o Socket.IO e receber o roster, evitando criar peers antes de carregar TURN.
- Corrigida declaração duplicada de tipo no servidor e o JSX da tela de autenticação.

## Importante: ainda não há hospedagem incluída

O código está preparado para publicação, mas o ZIP não contém um domínio, VPS ou serviço público já ligado. Para que amigos usem sem Radmin, você precisa publicar a API central em um VPS com HTTPS e configurar o coturn com IP público, DNS e portas liberadas. Até fazer isso, a conexão continua limitada ao endereço local/rede/VPN que você configurar.

Siga o guia completo em [`DEPLOYMENT.md`](DEPLOYMENT.md). Ele explica DNS, firewall, migração de `storage`, Docker Compose, TURN e o teste em redes diferentes.

## Estrutura de rede

```text
Aplicativo Windows A ─┐
                      ├── HTTPS / Socket.IO ──> API central + banco JSON
Aplicativo Windows B ─┘                              │
                                                    └── credenciais TURN temporárias
Aplicativo A <──────── WebRTC direto ou TURN relay ────────> Aplicativo B
```

O servidor central autentica usuários e faz sinalização. STUN tenta permitir mídia P2P; se a rota direta falhar, o TURN retransmite mídia. Não é um SFU: em chamadas com vários participantes, cada cliente ainda participa da malha P2P. Esta versão configura TURN UDP/TCP na porta 3478, ainda sem TURN/TLS 5349.

## Desenvolvimento local no Windows

Requisitos: Node.js 22.12+ e npm 10+.

```powershell
npm.cmd install
npm.cmd run dev
```

O ambiente de desenvolvimento mantém `VITE_SERVER_URL=http://localhost:3001`. Os dados do servidor local são salvos na pasta `storage`.

## Usar uma instância pública já publicada

Na tela de login, abra **Endereço do servidor central**, digite a URL HTTPS do servidor e pressione **Testar e conectar**. O cliente salva a escolha e reinicia a interface. Todos os usuários precisam apontar para o mesmo endereço.

Para gerar um instalador que já venha apontando para o servidor público, copie `apps/desktop/.env.production.example` para `apps/desktop/.env.production`, edite `VITE_SERVER_URL` e rode:

```powershell
npm.cmd install
npm.cmd run build:win
```

O instalador será gerado em `apps/desktop/release`.

## Migração de dados da 0.20.3

Faça backup da pasta `storage` usada pelo servidor atual e copie o conteúdo para a pasta `storage` ao lado de `docker-compose.yml` na hospedagem nova. O banco JSON anterior mantém usuários, servidores, mensagens e demais dados conhecidos. Usuários podem precisar fazer login novamente após a migração. Não sobrescreva dados já existentes na hospedagem sem backup.

## Verificação e testes pendentes

Neste ambiente, os arquivos JS do Electron passaram por `node --check`, os arquivos TS/TSX não apresentaram erros de sintaxe no parser global do TypeScript, os JSON foram validados e o ZIP foi testado após ser gerado. **Não foi possível executar `npm ci` aqui porque a dependência `@sapphi-red/web-noise-suppressor` não estava no cache offline**, portanto o build completo Electron/React/Server ainda precisa ser feito em um Windows com internet/dependências.

Também ainda é necessário testar com duas contas em duas redes externas, verificar áudio/vídeo, validar o protocolo de convite após instalar o app, observar logs do coturn e confirmar por `getStats()` que uma chamada restrita realmente seleciona um candidato ICE `relay`. Veja a seção de teste no `DEPLOYMENT.md`.

## Preservado da versão anterior

Cargos e hierarquia, gerenciamento de membros, histórico de moderação, salas temporárias, menu de participante, perfis, reações/respostas/edição de mensagens, volume individual, indicador de voz e configurações de microfone/transmissão seguem na base 0.20.3. A pasta `storage` continua sendo a fonte de dados do servidor.

## Site do Projeto Chat (primeira etapa)

O site fica em `apps/web`, separado do Electron e conectado à mesma API central.

Para iniciar localmente, mantenha o servidor em um terminal (`npm.cmd run dev:server`) e inicie o site em outro (`npm.cmd run dev:web`). Acesse `http://localhost:5180`.

A configuração da API fica em `apps/web/.env.local`, usando `VITE_SERVER_URL`. Consulte `apps/web/README.md` para as instruções, limitações atuais de cadastro e preparação para publicação.

Para gerar o site estático, execute `npm.cmd run build:web`. Os arquivos finais serão criados em `apps/web/dist`. Esta primeira etapa contém a página institucional, autenticação compatível com a API atual, área básica da conta e fluxo inicial de convite; chamadas e mensagens completas no navegador serão etapas futuras.
