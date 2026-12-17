# Projeto Chat 0.25.0 — Replay, Coach, Bridge e áudio do fone

Esta é uma atualização incremental para a base 0.24.1, incluindo a versão 0.24.0 (Studio, Director e Instant Replay), o patch de áudio 0.24.1 e as melhorias 0.23.0 já integradas nesta cópia de trabalho.

## O que foi incluído

### Chat Replay
- Biblioteca local para importar gravações de áudio e vídeo (inclui WebM exportado pelo Chat Studio).
- Reprodução de mídia, marcadores por posição, títulos e anotações.
- Marcadores persistidos junto ao arquivo no IndexedDB deste dispositivo.
- Exportação dos marcadores em JSON.
- Arquivos ficam locais; não são enviados ao servidor nem ao Supabase.

### Chat Coach
- Diário de sessões de treino por jogo e objetivo.
- Cronômetro, anotações durante a sessão e campo de aprendizado principal.
- Histórico separado por conta neste dispositivo, salvo em localStorage.
- Exportação do histórico em JSON.
- Não analisa partidas automaticamente nem captura a tela.

### Chat Bridge
- Gera um link temporário (validade de 24 horas) para abrir o mesmo servidor e canal em outro dispositivo.
- Recebe links web `?bridge=` e links desktop `projetochat://bridge?data=`.
- O destino é aberto somente depois do login e após o servidor confirmar que a conta tem acesso.
- O link contém apenas IDs de servidor/canal, nomes para exibição e validade. Não contém senha nem token.
- Esta primeira versão transfere o contexto de navegação, não uma chamada ao vivo nem a sessão autenticada.
- Um link web gerado em localhost só funciona neste computador. Para usar entre dispositivos, publique o site num domínio acessível. No desktop, o outro dispositivo precisa ter o aplicativo instalado e o protocolo `projetochat://` registrado.

### Som do fone
- O arquivo `apps/desktop/public/sounds/headphone-toggle.mp3` é substituído pelo `Fone.mp3` enviado pelo usuário (mesmo arquivo binário).
- Mutar e desmutar usam o mesmo áudio, com parâmetros de versão separados na URL para evitar reutilização de cache antigo.
- O atalho de reprodução ignora overrides antigos da chave `headphoneToggle`.
- `message-received.mp3` continua usando o áudio `Notification.mp3` enviado anteriormente.

## Instalação

1. Feche o Projeto Chat Desktop.
2. Faça uma cópia de segurança da pasta do projeto.
3. Extraia o ZIP na raiz `projeto-chat`, permitindo substituir os arquivos.
4. No terminal do VS Code, entre na raiz e compile:

```powershell
cd "C:\Users\josue\Downloads\projeto-chat-inicial\projeto-chat"
npm.cmd run build --workspace @projeto-chat/desktop
```

5. Para testar:

```powershell
npm.cmd run dev:desktop
```

6. Para criar o instalador Windows:

```powershell
npm.cmd run build:win
```

Não foram adicionadas dependências. O servidor e o banco PostgreSQL não são alterados por esta atualização.

## Testes sugeridos

- Chat Replay: importar uma gravação, adicionar dois marcadores, fechar e reabrir a página; os marcadores e o arquivo devem permanecer na biblioteca local.
- Chat Coach: iniciar um treino, escrever anotações, finalizar e reiniciar o aplicativo; a sessão concluída deve continuar no histórico.
- Chat Bridge: gerar um link, abrir em outro dispositivo/app com uma conta que tenha acesso ao mesmo servidor; o servidor/canal devem abrir. Testar também uma conta sem acesso: o acesso deve ser negado.
- Som: mutar e desmutar o fone em chamada; ambos devem reproduzir `Fone.mp3`.

## Observação de validação

Os arquivos TypeScript/TSX foram verificados quanto à sintaxe e a nova tela CompanionTools passou em checagem isolada com tipos DOM/React simulados. O build integrado completo e os testes de execução precisam ser confirmados no Windows do usuário, com as dependências locais do projeto.
