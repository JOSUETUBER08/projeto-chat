# Projeto Chat — Backend PostgreSQL 0.23.0

Este patch faz o servidor Express passar a carregar e persistir o estado principal nas tabelas PostgreSQL `pc_*` do Supabase quando `DATABASE_PROVIDER=postgres` estiver definido.

## O que muda

- Lê usuários, sessões, amizades, bloqueios, servidores, membros, categorias, canais, cargos, grupos, mensagens, anexos em JSONB, mensagens fixadas e auditoria das tabelas Supabase.
- Persiste as alterações do estado principal em uma transação PostgreSQL.
- Mantém `storage/database.json` como espelho local de recuperação, atualizado somente depois do commit no PostgreSQL.
- Se o PostgreSQL estiver indisponível no modo `postgres`, o servidor não inicia em modo JSON silenciosamente.
- O endpoint `/api/health` informa `database.provider`.
- `pc_user_reports` não é integrado ao modelo atual do servidor; permanece preservado no banco. Os campos avançados de convite também ainda não fazem parte do modelo em memória.

## Instalação para teste local

1. Faça um backup do projeto e mantenha o backup `database.json` que já criou.
2. Pare somente a instância local de teste na porta 3002 com `Ctrl+C` no terminal onde `npm.cmd run dev:server` está rodando. Não pare o Docker nem o servidor 3001.
3. Extraia este ZIP na raiz do projeto, permitindo substituir os arquivos listados.
4. Abra `apps/server/.env` e mantenha a URI já testada e `PORT=3002`. Acrescente:

   ```env
   DATABASE_PROVIDER=postgres
   ```

5. Não altere o `.env` da pasta Docker/produção.
6. Na raiz do projeto, rode:

   ```powershell
   npm.cmd install
   npm.cmd run build --workspace @projeto-chat/server
   npm.cmd run dev:server
   ```

7. Em outro PowerShell, teste:

   ```powershell
   curl.exe -i http://localhost:3002/api/health
   ```

   A resposta deve incluir:

   ```json
   {"database":{"provider":"postgres","connected":true}}
   ```

## Importante: estágio de teste

Esta primeira adaptação preserva o modelo atual do backend, que mantém um estado em memória. Para compatibilidade, a gravação PostgreSQL atualiza atomicamente as tabelas usadas pelo modelo. É apropriada para validar uma única instância do servidor com a base pequena atual; não inicie várias instâncias apontando para o mesmo projeto Supabase. Antes de lançamento público/escala, devemos substituir as atualizações de snapshot por gravações por entidade/linha e testar concorrência e carga.

Os bytes dos arquivos enviados ainda ficam no diretório `storage/uploads` da hospedagem. As referências dos anexos são mantidas no PostgreSQL, mas a migração do conteúdo físico para Supabase Storage é uma etapa separada.

Não apague `database.json`, a cópia de segurança da Área de Trabalho, nem os dados persistentes do Docker. O servidor da porta 3001 continua como a instância antiga e não é alterado por este patch.
