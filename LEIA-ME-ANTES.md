# Projeto Chat — Preparação inicial do Supabase

Esta pasta contém a primeira migração SQL do banco de dados do Projeto Chat, baseada nos modelos encontrados no servidor 0.22.0.

## O que esta migração faz

- Cria tabelas para contas/perfis e sessões persistentes.
- Cria tabelas para amizades e bloqueios.
- Cria tabelas para servidores, membros, categorias, canais e cargos.
- Cria tabelas para grupos, mensagens, anexos/reações em JSONB e mensagens fixadas.
- Cria tabelas para auditoria de moderação, convites com validade/limite e denúncias.
- Ativa RLS e impede acesso direto por `anon`/`authenticated`; concede acesso ao `service_role` para uso exclusivo do servidor.

## O que NÃO faz

- Não importa dados de `storage/database.json`.
- Não altera o servidor Express.
- Não muda autenticação, login, sessões nem Socket.IO.
- Não configura Resend nem domínio de e-mail.
- Não torna o app conectado ao Supabase automaticamente.

Até concluirmos a integração e a migração, o servidor atual continua usando `storage/database.json`. Não desligue nem apague esse armazenamento.

## Como executar

1. Entre no painel do projeto Supabase que você criou.
2. Abra **SQL Editor**.
3. Clique em **New query**.
4. Abra `sql/001_projeto_chat_schema.sql`, copie todo o conteúdo e cole no editor.
5. Clique em **Run**.
6. Confirme que não houve erro e que aparecem tabelas com prefixo `pc_`.

Não coloque senha do banco, `service_role` ou qualquer chave secreta no SQL Editor como texto literal ou no chat.

## Segurança

A aplicação do browser/site nunca deve receber `SUPABASE_SERVICE_ROLE_KEY` nem a senha de conexão PostgreSQL. Essas credenciais devem ficar apenas no servidor Express, em variáveis de ambiente protegidas. O cliente web/desktop continuará chamando a API HTTPS do Projeto Chat.

## Próxima fase

Depois da criação do esquema, a próxima alteração de código será adicionar um adaptador PostgreSQL ao servidor, importar o JSON legado com uma ferramenta de migração idempotente e comparar contagens/IDs antes da troca definitiva. Será mantido um backup imutável de `database.json` e `storage/uploads` antes da migração. Não mudar o banco de produção até haver teste de restauração.
