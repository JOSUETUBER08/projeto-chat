# Site do Projeto Chat

Primeira versão do site público em React + Vite, separada do Electron e integrada à API central existente.

## Requisitos

- Node.js 22.12 ou superior
- npm 10 ou superior
- API do Projeto Chat em execução

## Desenvolvimento local

Na raiz do monorepo:

```powershell
npm.cmd install
npm.cmd run dev:server
```

Em outro terminal, na mesma raiz:

```powershell
npm.cmd run dev:web
```

Abra `http://localhost:5180`.

Por padrão, o site chama a API em `http://localhost:3001`. Para usar outra API, crie `apps/web/.env.local` com:

```dotenv
VITE_SERVER_URL=http://localhost:3001
```

Para gerar os arquivos estáticos:

```powershell
npm.cmd run build:web
```

A saída ficará em `apps/web/dist`.

## Integração atual

- Login e cadastro usam `POST /api/auth/login` e `POST /api/auth/register`.
- O site armazena o token na chave `projeto-chat-session`, usando o mesmo formato da API que o desktop. O armazenamento local do navegador e o do Electron são separados, então cada instalação/navegador faz seu próprio login.
- O endereço da API usa a mesma chave `projeto-chat-server-url` do desktop.
- A conta e os servidores são consultados com `/api/me` e `/api/servers`.
- A rota web `/invite/CODIGO` permite aceitar o convite autenticado usando `POST /api/servers/join`. Os convites criados pelo desktop ainda apontam para a página HTML de convite servida pela API; a troca desses links para o domínio do site será uma etapa de integração posterior.

## Limitações conhecidas desta primeira etapa

A API 0.21.0 ainda cadastra por nome de usuário e senha. Não existe autenticação por e-mail, confirmação de endereço, recuperação de senha ou OAuth Google/Microsoft. O site não exibe essas funções como disponíveis e não simula essas operações.

A página de download é informativa até existir um instalador público. Esta versão ainda não implementa mensagens, chamadas de voz/vídeo ou todos os recursos do aplicativo no navegador.

## Publicação

Antes de publicar, configure `VITE_SERVER_URL` com o endereço HTTPS público da API durante o build e restrinja `CORS_ALLOWED_ORIGINS` no servidor para incluir a origem oficial do site e do app web. Publique o conteúdo de `apps/web/dist` em um host estático com fallback de rotas para `index.html`, HTTPS e cache adequado. Não coloque segredos no arquivo `.env` do Vite: variáveis `VITE_*` são incorporadas ao JavaScript público.
