# Projeto Chat — validação da conexão Supabase (sem migração de dados)

Este patch prepara o backend 0.22.0 para ler `SUPABASE_DB_URL` e executar um `SELECT` de diagnóstico na inicialização. Ele **não grava, importa, modifica nem remove dados** no Supabase. O `storage/database.json` continua sendo a fonte oficial do aplicativo.

## Aplicar

1. Feche os terminais de desenvolvimento e faça backup da pasta do projeto.
2. Extraia o ZIP na raiz do projeto, mantendo as pastas.
3. No PowerShell, entre na raiz do projeto:

```powershell
cd "C:\Users\josue\Downloads\projeto-chat-inicial\projeto-chat"
```

4. Copie `apps/server/.env.example` para `apps/server/.env`.
5. Abra `apps/server/.env` e substitua o valor de exemplo de `SUPABASE_DB_URL` pela URI completa **Session pooler / URI** copiada do Supabase. Mantenha tudo em uma linha. Não compartilhe esse arquivo, a URI ou a senha.
6. Na raiz do projeto, atualize as dependências e teste a compilação:

```powershell
npm.cmd install
npm.cmd run build --workspace @projeto-chat/server
```

7. Inicie somente o servidor local para testar a conexão:

```powershell
npm.cmd run dev:server
```

## Resultado esperado

Se conectou, o terminal mostrará uma linha semelhante a:

`[Supabase] Conexão PostgreSQL confirmada (postgres/public).`

E também informará que o teste foi somente de leitura e que o aplicativo continua usando `database.json`.

Se falhar, o servidor continuará usando o JSON. Copie somente a mensagem `[Supabase] Não foi possível validar a conexão` e o texto do erro, ocultando qualquer host, usuário ou dado que considere privado. Nunca envie a URI.

## Próxima fase

Depois da conexão confirmada, vamos preparar uma migração idempotente do JSON para as tabelas `pc_*`, validar contagens e IDs, fazer backup e só então trocar a persistência. Não altere o Docker/servidor de produção nesta etapa.
