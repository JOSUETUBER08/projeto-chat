# Projeto Chat — Ferramenta segura de prévia e migração para Supabase

Esta ferramenta foi criada para a base 0.22.0 e para o esquema SQL `001_projeto_chat_schema.sql` já aplicado no Supabase.

## O que ela faz

- Lê uma cópia de `database.json` escolhida por você.
- Valida campos, UUIDs, referências e datas antes de gravar.
- Faz a correspondência entre as estruturas JSON e as 17 tabelas `pc_*`.
- A opção `--preview` é somente leitura: não grava nada no Supabase.
- A opção `--apply` importa dentro de uma única transação PostgreSQL.
- A opção `--apply` recusa-se a prosseguir se alguma das 17 tabelas já tiver linhas.
- Confere as contagens dentro da transação antes de confirmar.
- Em caso de erro, executa ROLLBACK.
- Nunca altera nem apaga o `database.json` original.

## Limites importantes desta etapa

- Esta ferramenta importa metadados e registros JSON. Não migra os binários que possam existir em `storage/uploads` para Supabase Storage.
- Os convites legados permanentes são representados em `pc_server_invites` sem expiração e sem limite. A API ainda precisa ser adaptada para ler e consumir essas linhas.
- O servidor Express continua usando `database.json` depois da importação. A troca da fonte principal de leitura/escrita será uma alteração separada, com testes e plano de rollback.
- Não execute `--apply` em um banco que já contenha dados. A ferramenta bloqueia essa situação intencionalmente.
- Não compartilhe `apps/server/.env`, URI do banco, senha ou arquivo de backup.

## Pré-requisitos

- Projeto Supabase com as 17 tabelas `pc_*` criadas por `001_projeto_chat_schema.sql`.
- `apps/server/.env` configurado com `SUPABASE_DB_URL`.
- Dependências `pg` e `dotenv` instaladas no workspace do servidor.
- Backup JSON validado localmente.

## Como instalar

Extraia o conteúdo deste pacote na raiz do repositório, mantendo o caminho:

`apps/server/scripts/migrate-json-to-supabase.mjs`

## Como localizar automaticamente o backup na Área de Trabalho

No PowerShell, na raiz do projeto:

```powershell
$desktop = [Environment]::GetFolderPath('Desktop')
$backup = Get-ChildItem $desktop -Filter 'ProjetoChat-database-backup-*.json' |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1

if (!$backup) { throw 'Backup não encontrado na Área de Trabalho.' }
Write-Host "Backup selecionado: $($backup.Name)"
```

Confira se o nome corresponde ao arquivo cujo JSON você validou.

## Etapa 1 — Prévia (não grava dados)

```powershell
node .\apps\server\scripts\migrate-json-to-supabase.mjs --preview "$($backup.FullName)"
```

Confira as contagens. Deve mostrar 3 usuários, 2 amizades, 1 servidor e 13 mensagens, além das demais tabelas correspondentes ao seu backup. As tabelas de destino devem estar vazias.

## Etapa 2 — Importação

Só depois de revisar a prévia e confirmar que o Supabase está vazio:

```powershell
node .\apps\server\scripts\migrate-json-to-supabase.mjs --apply "$($backup.FullName)"
```

A importação é transacional. Se qualquer validação ou contagem falhar, a transação é revertida.

## Após a importação

Não altere o Docker nem apague o JSON. Em seguida, será necessário adaptar o servidor para usar o PostgreSQL como fonte principal, testar leitura/escrita com uma cópia, migrar upload blobs para object storage quando aplicável e só então planejar a troca de produção.
