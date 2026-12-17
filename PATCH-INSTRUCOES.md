# Projeto Chat 0.22.0 — patch cumulativo

Este pacote reúne as alterações de autenticação por e-mail e preserva os patches anteriores do **Chat Hub** e do **site web**. Ele foi preparado sobre a base 0.21.0 enviada para análise.

## Antes de aplicar

1. Feche o Projeto Chat e interrompa os terminais de desenvolvimento.
2. Faça uma cópia de segurança da pasta inteira do projeto.
3. Se já existe uma pasta `storage` com dados locais, faça uma cópia separada dela. Este patch não inclui nem substitui `storage`.
4. Extraia o conteúdo deste ZIP na raiz do projeto, mantendo as pastas e permitindo substituir os arquivos incluídos.

O ZIP não contém `node_modules`, arquivos `.env`, senhas, chaves de API, banco de dados nem uploads.

## Instalar e compilar

Na raiz do projeto, abra o PowerShell e execute:

```powershell
npm.cmd install
npm.cmd run build --workspace @projeto-chat/server
npm.cmd run build --workspace @projeto-chat/desktop
npm.cmd run build:web
```

Se algum comando falhar, pare e guarde a mensagem completa do erro antes de tentar publicar.

## Testar localmente (sem tocar no servidor de produção)

Abra um PowerShell na raiz do projeto e inicie o servidor local:

```powershell
npm.cmd run dev:server
```

Em uma segunda janela do PowerShell, inicie o site:

```powershell
npm.cmd run dev:web
```

Abra `http://localhost:5180`. O site usa `http://localhost:3001` como API padrão. Para testar também o aplicativo Electron, use uma terceira janela:

```powershell
npm.cmd run dev:desktop
```

### Teste do cadastro

1. Crie uma conta de teste com nome de usuário exclusivo, e-mail válido e senha de pelo menos 8 caracteres.
2. Em desenvolvimento local, sem configuração de envio de e-mail, o servidor devolve um link de teste na própria interface.
3. Abra o link e pressione o botão para confirmar o endereço. O link expira em 24 horas e só pode ser usado uma vez.
4. Confirme que a conta entra no painel e saia.
5. Teste o login usando primeiro o nome de usuário e depois o endereço de e-mail.

### Teste da recuperação

1. Na tela de login, abra “Esqueci minha senha”.
2. Informe o e-mail da conta de teste confirmada.
3. Abra o link de desenvolvimento exibido na tela.
4. Defina uma nova senha e confirme que consegue entrar com ela.
5. A redefinição revoga as sessões anteriores da conta.

Os testes locais usam o banco da pasta `storage` do projeto local. Eles não alteram o banco do contêiner Docker que já está em produção/Radmin.

## Configurar envio real de e-mails para produção

**Não libere cadastro público antes de configurar o envio de e-mail.** Em `NODE_ENV=production`, o servidor bloqueia novos cadastros e solicitações de conta se o serviço de e-mail não estiver configurado.

O servidor usa o provedor Resend. Verifique o domínio do remetente no painel desse provedor e crie uma chave de API de envio. No arquivo `.env` privado do servidor, configure valores reais como estes:

```env
WEB_APP_URL=https://www.seudominio.com
RESEND_API_KEY=re_SUA_CHAVE_REAL
EMAIL_FROM=Projeto Chat <nao-responda@seudominio.com>
CORS_ALLOWED_ORIGINS=https://www.seudominio.com,https://chat.seudominio.com
```

Substitua os domínios e o remetente pelos endereços efetivamente publicados. `WEB_APP_URL` é o endereço do site que receberá os links de confirmação e recuperação. `RESEND_API_KEY` deve ficar somente no `.env` do servidor; nunca a coloque em `apps/web`, no Electron ou em repositório público.

Depois de configurar o `.env`, atualize/recrie o contêiner do servidor para carregar as variáveis e teste o envio para endereços Gmail, Outlook/Hotmail e outros provedores antes de abrir o cadastro ao público.

## Compatibilidade e limites desta entrega

- Novos cadastros exigem nome de usuário, e-mail e senha, e precisam confirmar o e-mail antes do primeiro login.
- Gmail, Outlook e Hotmail podem ser usados como endereços de e-mail. **Login com um clique via Google OAuth ou Microsoft OAuth não faz parte desta entrega.**
- O login aceita nome de usuário ou e-mail.
- Contas antigas sem e-mail continuam podendo entrar pelo nome de usuário. Ainda não existe nesta entrega um fluxo de adicionar e confirmar e-mail em contas antigas.
- Links de confirmação expiram em 24 horas; links de redefinição expiram em 1 hora. Ambos são de uso único.
- A alteração de senha revoga as sessões antigas da conta.
- O patch atualiza o código-fonte local, mas não altera automaticamente a pasta separada usada pelo Docker de produção. Faça backup do `storage` antes de qualquer migração e publique a nova versão no ambiente de hospedagem somente depois de validar os testes locais.
- Chat Hub e site estão incluídos; os módulos Studio, Squad, Replay, Backup e demais ferramentas continuam sendo planejados/implementações futuras, não são ativados por este patch.

Versão do projeto: **0.22.0**.
