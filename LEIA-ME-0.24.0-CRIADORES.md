PROJETO CHAT 0.24.0 — FERRAMENTAS PARA CRIADORES
================================================

Esta atualização adiciona as primeiras versões funcionais de três módulos do Chat Hub:
- Chat Studio
- Chat Director
- Chat Instant Replay

Os demais módulos continuam identificados como “Em desenvolvimento”. Esta atualização NÃO altera as preferências de sons personalizados; essa parte ficará para uma atualização posterior.

IMPORTANTE: os três módulos são telas do aplicativo Windows (Electron). A página web hospedada em apps/web não passa a oferecer captura de tela ou controle local do OBS nesta atualização.

INSTALAÇÃO
----------
1. Feche o aplicativo desktop do Projeto Chat.
2. Faça uma cópia de segurança da pasta do projeto.
3. Extraia o conteúdo deste ZIP na raiz do projeto, preservando a estrutura de pastas e permitindo substituir os arquivos indicados.
4. Abra o terminal do VS Code na raiz do projeto:
   C:\Users\josue\Downloads\projeto-chat-inicial\projeto-chat
5. Execute:
   npm.cmd install
6. Compile o desktop:
   npm.cmd run build --workspace @projeto-chat/desktop
7. Para testar em desenvolvimento:
   npm.cmd run dev:desktop
8. Para gerar o instalador Windows:
   npm.cmd run build:win

CONEXÃO AO SERVIDOR DE TESTE
----------------------------
O aplicativo usa a URL definida em Configurações > Servidor, se houver uma URL salva.
Para testar com o servidor PostgreSQL da porta 3002, ajuste esse campo para:
   http://localhost:3002

Se ainda não houver uma URL salva, também é possível criar apps/desktop/.env.local com:
   VITE_SERVER_URL=http://localhost:3002

Não sobrescreva apps/server/.env. Não compartilhe a URL PostgreSQL, senhas, chaves ou outros segredos. Mantenha o servidor da porta 3002 ativo enquanto testa. O servidor antigo da porta 3001 não precisa ser alterado.

CHAT STUDIO
-----------
- Requer uma chamada ativa no Projeto Chat.
- Grava o áudio do microfone local e o áudio recebido de cada participante em arquivos WebM separados.
- Os arquivos são baixados localmente quando a gravação é encerrada; não são enviados automaticamente ao servidor.
- Antes de gravar, informe todos os participantes e obtenha a autorização de cada um. A caixa de confirmação é uma declaração manual do organizador; o aplicativo não valida individualmente o consentimento dos participantes.
- Áudio do jogo/sistema não é incluído nesta versão.

CHAT DIRECTOR
-------------
- Controle o OBS Studio através do OBS WebSocket 5.x.
- No OBS, abra Ferramentas > Configurações do servidor WebSocket e habilite o servidor.
- Endereço padrão: ws://127.0.0.1:4455. Ajuste a porta/endereço na tela caso tenha configurado outro valor.
- Informe a senha do WebSocket somente no campo do aplicativo. Ela não é armazenada pelo Projeto Chat.
- Permite consultar e trocar cenas, iniciar/parar gravação e acompanhar mudanças de cena e gravação em tempo real.
- O arquivo de gravação continua sendo salvo pelo próprio OBS, no destino configurado no OBS.

CHAT INSTANT REPLAY
-------------------
- Requer o aplicativo Windows (Electron), permissão de captura e uma tela ou janela selecionada.
- Mantém um buffer circular local de 30 ou 60 segundos e exporta o trecho recente em WebM.
- O microfone é opcional e requer permissão do Windows.
- Áudio do sistema/jogo não é capturado nesta versão. A captura de áudio do sistema permanece desativada no Electron para evitar capturar sons de outros aplicativos.
- O buffer permanece na memória local e é liberado ao salvar ou desativar.

VALIDAÇÃO
---------
Os arquivos TypeScript/TSX foram verificados com compilação de tipos isolada para os novos módulos. O build completo deve ser executado no Windows do usuário usando os comandos acima. Teste chamadas, permissões do microfone, OBS e captura de tela no seu próprio ambiente antes de distribuir o instalador.
