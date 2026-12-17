# Projeto Chat 0.24.1 — Correção de áudio do Studio e do fone

Este patch corrige dois problemas identificados nos testes da versão 0.24.0.

## O que foi corrigido

1. **Chat Studio — microfone centralizado em estéreo**
   - A faixa do microfone local passa por um grafo Web Audio.
   - O sinal de entrada é convertido para mono e duplicado igualmente nos canais esquerdo e direito.
   - As faixas dos participantes remotos não são alteradas.
   - O contexto de áudio e as faixas clonadas são encerrados após a exportação ou interrupção.

2. **Som do fone — reprodução confiável**
   - O efeito `Fone.mp3` (arquivo `headphone-toggle.mp3`) é chamado diretamente no clique, antes de qualquer espera pelo IndexedDB.
   - Isso evita que a leitura assíncrona da biblioteca de sons consuma a ativação transitória do navegador e bloqueie `audio.play()`.
   - A biblioteca de sons sobe para a versão 2 e remove somente um override antigo da chave `headphoneToggle`, para que o novo `Fone.mp3` seja usado como som oficial.
   - A prévia do som do fone também usa o arquivo oficial incluído no aplicativo.

## Instalação

1. Feche o aplicativo desktop e pare o terminal do desktop/Vite com `Ctrl + C`.
2. Faça uma cópia de segurança da pasta do projeto.
3. Extraia este ZIP na raiz do projeto, mantendo a estrutura de pastas e permitindo substituir os arquivos.
4. Abra o terminal do VS Code na raiz do projeto e execute:

```powershell
npm.cmd run build --workspace @projeto-chat/desktop
```

5. Se a compilação terminar sem erros, inicie o desktop:

```powershell
npm.cmd run dev:desktop
```

Não é necessário executar `npm install`: este patch não adiciona dependências.

## Como testar

### Som do fone

- Entre em uma chamada ativa.
- Confira em Configurações > Sons e notificações se os sons da interface estão ativados e se o volume é maior que zero.
- Clique no botão do fone para ensurdecer e depois para reativar.
- O som `Fone.mp3` deve tocar nos dois momentos.
- A prévia de “Fone mutado / reativado” nas configurações deve tocar o mesmo som.

Observação: o botão do fone só alterna durante uma chamada ativa e não funciona se um moderador tiver aplicado ensurdecimento obrigatório.

### Chat Studio

- Entre em uma chamada e obtenha autorização de todos os participantes.
- Abra o Chat Studio e inicie a gravação.
- Pare a gravação e abra o arquivo `chat-studio-Meu-microfone-*.webm` com fones ou em um editor de áudio.
- A voz local deve estar centralizada, igual nos canais esquerdo e direito.
- As faixas remotas continuam exportadas separadamente.

## Segurança e escopo

- O patch altera apenas o desktop: `App.tsx`, `CreatorTools.tsx`, o som do fone e metadados de versão.
- Não altera servidor, Supabase, `.env`, Docker, portas 3001/3002 nem dados armazenados.
- O override antigo de som da chave `headphoneToggle` é removido durante a atualização da biblioteca local de sons. Outros sons personalizados são preservados.

## Validação realizada

- TypeScript estrito do `CreatorTools.tsx`, incluindo `noUnusedLocals` e `noUnusedParameters`: aprovado.
- Sintaxe TypeScript/JSX de `App.tsx` e `CreatorTools.tsx`: aprovada.
- O arquivo de som incluído foi comparado ao `Fone.mp3` enviado: SHA-256 idêntico.
- O build completo e o teste físico de áudio devem ser executados no Windows do usuário.
