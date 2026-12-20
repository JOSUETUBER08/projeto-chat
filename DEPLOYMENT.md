# Publicar o servidor central do Projeto Chat 0.22.0

Este guia publica uma única instância central. Todas as contas, amigos, servidores, mensagens, convites e sessões ficam no mesmo banco dessa instância. Os usuários não criam um servidor separado em cada computador: todos configuram o mesmo endereço HTTPS.

> **O pacote não cria uma hospedagem por conta própria.** Você precisa de um VPS Linux com IP público, um domínio e acesso ao DNS/firewall. Enquanto isso não estiver configurado, o app continua funcionando no endereço local configurado e o uso remoto ainda pode depender da VPN/Radmin atual.

## 1. Requisitos

- VPS Linux com Docker Engine e Docker Compose plugin.
- IP público estável e domínio sob seu controle.
- DNS A `chat.seudominio.com` apontando para o IP do VPS.
- DNS A `turn.seudominio.com` apontando para o mesmo IP do VPS.
- Portas liberadas no firewall do provedor e do Linux: TCP 80 e 443; TCP/UDP 3478; TCP/UDP 49160–49200. UDP 443 é opcional para HTTP/3 do Caddy.
- Espaço de disco para `storage/database.json` e `storage/uploads`.
- No VPS, crie `storage` e `storage/uploads` e ajuste a propriedade para UID 1000 (`node` no container) antes de iniciar o compose.

O coturn usa `network_mode: host` para anunciar o IP público do VPS diretamente. Esta configuração foi pensada para VPS Linux; Docker Desktop no Windows não é o ambiente recomendado para hospedar o TURN público.

## 2. Migrar seus dados atuais

Antes de iniciar o servidor novo, faça backup da pasta `storage` do computador que atualmente hospeda o Projeto Chat. Copie o conteúdo dessa pasta para a pasta `storage` ao lado de `docker-compose.yml` no VPS. Ela deve conter o `database.json` e, se houver anexos, a pasta `uploads`.

Não substitua uma pasta `storage` já em uso sem backup. O JSON antigo é lido pelo servidor 0.22.0; as contas e os servidores são mantidos. Sessões antigas que não foram gravadas como hashes persistentes pedirão login novamente.

## 3. Configurar segredos e domínios

No diretório do projeto, copie `.env.production.example` para `.env` e edite os valores reais:

```bash
cp .env.production.example .env
openssl rand -hex 32
```

Cole o resultado do `openssl rand -hex 32` em `TURN_SHARED_SECRET`. Configure `CHAT_DOMAIN`, `TURN_REALM`, `TURN_EXTERNAL_IP` e confirme que `TURN_URLS` usa o hostname DNS `turn` correto. Se o provedor atribuir o IP público por NAT 1:1 e a interface do VPS tiver apenas IP privado, informe `TURN_EXTERNAL_IP=IP_PUBLICO/IP_PRIVADO` (formato aceito pelo coturn), em vez de apenas o IP público. Não compartilhe nem faça commit do arquivo `.env`.

## 4. Iniciar os serviços

Na pasta que contém `docker-compose.yml`, crie a pasta persistente e dê a ela permissão para o usuário `node` do container (UID 1000):

```bash
mkdir -p storage/uploads
sudo chown -R 1000:1000 storage
```

Depois inicie os serviços:

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f server caddy turn
```

Depois da emissão do certificado TLS pelo Caddy, abra no navegador `https://chat.seudominio.com/api/health`. A resposta deve indicar `version: 0.22.0` e `rtc.turn: true`. Se `rtc.turn` for `false`, confira `TURN_URLS` e `TURN_SHARED_SECRET` no `.env` e reinicie o serviço `server`.

## 5. Apontar os aplicativos Windows ao servidor público

Há duas formas:

1. **Configuração pela tela de login:** abra “Endereço do servidor central”, informe `https://chat.seudominio.com`, clique em “Testar e conectar” e entre/crie a conta.
2. **Instalador pré-configurado:** copie `apps/desktop/.env.production.example` para `apps/desktop/.env.production`, coloque o mesmo endereço em `VITE_SERVER_URL` e então compile o instalador:

```powershell
npm.cmd install
npm.cmd run build:win
```

O instalador ficará em `apps/desktop/release`. Todos os clientes precisam usar a mesma URL central. Após publicar a API HTTPS, as conversas e a sinalização não dependem mais do Radmin.

## 6. Convites por link

O botão “Copiar convite” gera `https://chat.seudominio.com/invite/CODIGO`. A página permite copiar o código ou abrir `projetochat://invite?code=CODIGO` no aplicativo. O app guarda o código enquanto o usuário entra ou cria conta e tenta entrar no servidor automaticamente.

O protocolo `projetochat://` é registrado pelo Electron quando o aplicativo empacotado é iniciado. Durante desenvolvimento, teste o fluxo abrindo a página de convite e usando também o código manual se o sistema não direcionar o link ao Electron.

## 7. Como as chamadas atravessam redes diferentes

- O servidor central e o Socket.IO fazem autenticação, presença, salas e sinalização WebRTC.
- STUN ajuda os clientes a descobrir caminhos de conexão direta.
- Se NAT/firewall impedir a ligação direta, o app recebe do servidor credenciais temporárias por conta e usa o coturn para retransmitir o tráfego de mídia.
- O segredo TURN fica somente no servidor. O cliente recebe um usuário/senha HMAC com prazo de validade; nunca configure `TURN_SHARED_SECRET` dentro do app Windows.

O áudio/vídeo atual continua em malha P2P quando possível. TURN é fallback de transporte, não um SFU. Chamadas em grupo podem consumir bastante upload/download em cada computador e não foram otimizadas para grandes salas. O pacote configura TURN por UDP/TCP na porta 3478; TURN sobre TLS na porta 5349 não está incluído nesta primeira publicação.

## 8. Verificação recomendada

Faça o primeiro teste com duas contas em computadores diferentes, usando redes diferentes (por exemplo, um computador em casa e outro por dados móveis/hotspot):

1. Crie uma conta no cliente A.
2. Crie uma conta distinta no cliente B usando exatamente a mesma URL HTTPS.
3. Crie um servidor, copie o link de convite e abra-o no cliente B.
4. Verifique mensagem, presença e lista de membros.
5. Teste áudio e vídeo nos dois sentidos.
6. Consulte `/api/health` e os logs do coturn para confirmar que TURN está configurado. Para comprovar o relay de verdade, verifique `RTCPeerConnection.getStats()` no cliente e confirme um par ICE selecionado do tipo `relay` durante um teste em rede restritiva.

**Não considere o modo sem Radmin validado apenas porque o cadastro/login funciona.** O teste em redes externas e a confirmação de um caminho ICE `relay` ainda são necessários.

## 9. Operação e segurança

- Faça backups regulares da pasta `storage` e dos volumes `caddy_data` / `caddy_config`.
- Mantenha `.env` privado e troque `TURN_SHARED_SECRET` se ele vazar; reinicie `turn` e `server` após a troca.
- Use HTTPS em produção. Não envie senha ou token por HTTP público.
- A limitação de tentativas de login/registro e ações de conta é aplicada por IP no processo do servidor; `TRUST_PROXY=1` permite ao Express ler o IP enviado pelo Caddy.
- A autenticação usa scrypt para hash de senha e armazena somente hashes SHA-256 dos tokens de sessão, confirmação e redefinição.
- O banco JSON é adequado para o atual estágio de testes com amigos, não para alta escala ou múltiplas instâncias concorrentes. Antes de crescer, migre para PostgreSQL e adicione backup/monitoramento centralizados.


## Contas por e-mail e recuperação de senha

A API envia confirmação de cadastro, novo link de confirmação e recuperação de senha pelo provedor definido em EMAIL_PROVIDER. Em produção, configure também WEB_APP_URL com o endereço HTTPS público do site e EMAIL_FROM com o endereço do remetente.

Para Gmail, defina EMAIL_PROVIDER=gmail, GMAIL_SMTP_USER com a conta remetente e GMAIL_APP_PASSWORD com uma senha de app criada nessa conta. O endereço em EMAIL_FROM precisa ser o mesmo da conta SMTP. Use somente a senha de app, nunca a senha normal do Google; mantenha-a nas variáveis protegidas do servidor e não no frontend. O Gmail exige verificação em duas etapas para criar senhas de app.

Como alternativa, defina EMAIL_PROVIDER=resend, RESEND_API_KEY e um EMAIL_FROM cujo domínio esteja verificado no Resend. Não coloque a chave no frontend.

Em ambiente local, se NODE_ENV for diferente de production e o envio de e-mail não estiver configurado, a API devolve um link de teste para confirmação ou redefinição. Esse comportamento de desenvolvimento não ocorre em produção.

Contas antigas sem e-mail continuam aceitando login pelo nome de usuário. Para atualizar contas antigas com e-mail, será necessário um fluxo separado de adicionar e confirmar e-mail após a autenticação.
