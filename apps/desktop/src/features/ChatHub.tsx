import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";

type ModuleCategory = "Criatividade" | "Jogos" | "Produtividade" | "Plataforma";
type ModuleStatus = "Disponível" | "Em desenvolvimento";

type HubModule = {
  id: string;
  name: string;
  category: ModuleCategory;
  icon: string;
  shortDescription: string;
  description: string;
  status: ModuleStatus;
  highlight?: boolean;
};

const modules: HubModule[] = [
  {
    id: "studio",
    name: "Chat Studio",
    category: "Criatividade",
    icon: "🎙️",
    shortDescription: "Grave chamadas com faixas de áudio separadas.",
    description:
      "Grave o microfone local e o áudio recebido de cada participante em arquivos WebM separados. A gravação é local e exige que todos os participantes sejam informados e autorizem a captura antes de começar.",
    status: "Disponível",
    highlight: true
  },
  {
    id: "director",
    name: "Chat Director",
    category: "Criatividade",
    icon: "🎬",
    shortDescription: "Controle sua produção e integre o OBS Studio.",
    description:
      "Conecte ao OBS Studio por WebSocket para consultar e trocar cenas, iniciar gravações e acompanhar o estado da produção. A senha de conexão não é armazenada pelo Projeto Chat.",
    status: "Disponível"
  },
  {
    id: "instant-replay",
    name: "Chat Instant Replay",
    category: "Criatividade",
    icon: "⏪",
    shortDescription: "Salve os últimos momentos de uma sessão.",
    description:
      "Mantenha um buffer circular local de 30 ou 60 segundos da tela ou janela selecionada e exporte o replay em WebM. O microfone é opcional; áudio do sistema e do jogo ainda não é capturado.",
    status: "Disponível"
  },
  {
    id: "replay",
    name: "Chat Replay",
    category: "Criatividade",
    icon: "📍",
    shortDescription: "Organize gravações com marcadores e anotações.",
    description:
      "Importe gravações de áudio e vídeo, organize uma biblioteca local, marque momentos importantes e exporte a linha do tempo em JSON. Os arquivos e marcadores ficam neste dispositivo.",
    status: "Disponível"
  },
  {
    id: "squad",
    name: "Chat Squad",
    category: "Jogos",
    icon: "🎮",
    shortDescription: "Monte equipes e encontre pessoas para jogar.",
    description:
      "Crie uma sessão indicando o jogo, modo, quantidade de vagas e preferências da equipe. Amigos poderão entrar e o grupo poderá iniciar uma chamada quando estiver pronto.",
    status: "Em desenvolvimento",
    highlight: true
  },
  {
    id: "coach",
    name: "Chat Coach",
    category: "Jogos",
    icon: "🏆",
    shortDescription: "Organize treinos e acompanhe sua evolução.",
    description:
      "Registre sessões de treino por jogo e objetivo, acompanhe o tempo, anote ajustes durante a prática e guarde aprendizados. O diário fica local neste dispositivo e pode ser exportado.",
    status: "Disponível"
  },
  {
    id: "atmosphere",
    name: "Chat Atmosphere",
    category: "Plataforma",
    icon: "✨",
    shortDescription: "Dê uma identidade visual própria a cada servidor.",
    description:
      "Personalize cores, temas, tela de boas-vindas, sons e elementos visuais de um servidor. Os recursos terão limites e permissões para evitar conteúdo abusivo ou arquivos inseguros.",
    status: "Em desenvolvimento"
  },
  {
    id: "bridge",
    name: "Chat Bridge",
    category: "Plataforma",
    icon: "🔄",
    shortDescription: "Leve o contexto de um servidor para outro dispositivo.",
    description:
      "Gere um link temporário para abrir o mesmo servidor e canal em outro dispositivo. O link não transfere credenciais nem uma chamada ao vivo; o acesso é validado pela sua conta.",
    status: "Disponível"
  },
  {
    id: "workspace",
    name: "Chat Workspace",
    category: "Produtividade",
    icon: "🧩",
    shortDescription: "Organize tarefas, documentos e ideias em equipe.",
    description:
      "Um espaço de trabalho por servidor com quadro branco colaborativo, tarefas, documentos compartilhados e histórico de alterações, respeitando os cargos e as permissões do servidor.",
    status: "Em desenvolvimento"
  },
  {
    id: "memory",
    name: "Chat Memory",
    category: "Produtividade",
    icon: "🧠",
    shortDescription: "Encontre decisões e informações antigas nas conversas.",
    description:
      "Uma busca inteligente em mensagens e arquivos que o usuário tem permissão para consultar. A indexação será opcional, terá controles de privacidade e sempre apontará para as mensagens originais.",
    status: "Em desenvolvimento"
  },
  {
    id: "backup",
    name: "Chat Backup",
    category: "Plataforma",
    icon: "🛡️",
    shortDescription: "Proteja servidores com cópias e restauração.",
    description:
      "Crie cópias de segurança da estrutura do servidor, incluindo categorias, canais, cargos e permissões. A restauração deverá mostrar uma prévia e exigir confirmação de um administrador autorizado.",
    status: "Em desenvolvimento",
    highlight: true
  },
  {
    id: "marketplace",
    name: "Chat Marketplace",
    category: "Plataforma",
    icon: "🛍️",
    shortDescription: "Descubra extensões, temas e integrações da comunidade.",
    description:
      "Uma futura biblioteca de complementos criados pela comunidade. Extensões precisarão de permissões explícitas, revisão de segurança, assinatura e opção simples de desinstalação.",
    status: "Em desenvolvimento"
  }
];

const categories: Array<"Todos" | ModuleCategory> = [
  "Todos",
  "Criatividade",
  "Jogos",
  "Produtividade",
  "Plataforma"
];

type ChatHubProps = { onOpenModule: (moduleId: string) => void };

export default function ChatHub({ onOpenModule }: ChatHubProps) {
  const [activeCategory, setActiveCategory] = useState<(typeof categories)[number]>("Todos");
  const [selectedModule, setSelectedModule] = useState<HubModule | null>(null);

  const visibleModules = useMemo(
    () => activeCategory === "Todos"
      ? modules
      : modules.filter((module) => module.category === activeCategory),
    [activeCategory]
  );

  return (
    <section className="chat-hub" aria-label="Central do Projeto Chat">
      <header className="chat-hub-header">
        <div>
          <span className="chat-hub-eyebrow">PROJETO CHAT · CENTRAL</span>
          <h1>Mais que conversar. <span>Fazer acontecer.</span></h1>
          <p>Um espaço para jogar, criar conteúdo e construir projetos com outras pessoas.</p>
        </div>
        <div className="chat-hub-version">
          <span className="chat-hub-version-dot" />
          <div><strong>Projeto Chat Hub</strong><small>Central de recursos</small></div>
        </div>
      </header>

      <div className="chat-hub-featured">
        <div className="chat-hub-featured-copy">
          <span className="chat-hub-featured-label">NOSSA PRÓXIMA EVOLUÇÃO</span>
          <h2>Suas ideias merecem mais espaço.</h2>
          <p>Estamos preparando ferramentas que conectam chamadas, jogos, gravações e projetos em um só lugar.</p>
          <span className="chat-hub-featured-note">Chat Studio, Director, Instant Replay, Replay, Coach e Bridge já têm ferramentas disponíveis. Os demais módulos continuam em desenvolvimento.</span>
        </div>
        <div className="chat-hub-featured-art" aria-hidden="true">
          <span className="chat-hub-orbit chat-hub-orbit-one" />
          <span className="chat-hub-orbit chat-hub-orbit-two" />
          <span className="chat-hub-featured-symbol">PC</span>
          <span className="chat-hub-floating chat-hub-floating-one">🎮</span>
          <span className="chat-hub-floating chat-hub-floating-two">🎙️</span>
          <span className="chat-hub-floating chat-hub-floating-three">🧠</span>
        </div>
      </div>

      <div className="chat-hub-section-heading">
        <div><h2>Explore o ecossistema</h2><p>Abra os módulos disponíveis ou conheça o que ainda está em desenvolvimento.</p></div>
        <span className="chat-hub-module-count">{modules.length} módulos no planejamento</span>
      </div>

      <nav className="chat-hub-filters" aria-label="Filtrar módulos">
        {categories.map((category) => (
          <button
            key={category}
            type="button"
            className={activeCategory === category ? "active" : ""}
            onClick={() => setActiveCategory(category)}
          >
            {category}
          </button>
        ))}
      </nav>

      <div className="chat-hub-grid">
        {visibleModules.map((module) => (
          <button
            className={`chat-hub-module-card ${module.highlight ? "is-highlighted" : ""}`}
            key={module.id}
            type="button"
            onClick={() => module.status === "Disponível" ? onOpenModule(module.id) : setSelectedModule(module)}
            aria-label={`Ver detalhes de ${module.name}`}
          >
            <div className="chat-hub-card-topline">
              <span className="chat-hub-module-icon" aria-hidden="true">{module.icon}</span>
              <span className={`chat-hub-status ${module.status === "Disponível" ? "is-available" : ""}`}>{module.status}</span>
            </div>
            <span className="chat-hub-category">{module.category}</span>
            <strong>{module.name}</strong>
            <span className="chat-hub-description">{module.shortDescription}</span>
            <span className="chat-hub-card-action">{module.status === "Disponível" ? "Abrir módulo" : "Conhecer módulo"} <span aria-hidden="true">→</span></span>
          </button>
        ))}
      </div>

      {selectedModule && (
        <div className="chat-hub-modal-backdrop" role="presentation" onMouseDown={(event: ReactMouseEvent<HTMLDivElement>) => {
          if (event.target === event.currentTarget) setSelectedModule(null);
        }}>
          <section className="chat-hub-modal" role="dialog" aria-modal="true" aria-labelledby="chat-hub-modal-title">
            <button className="chat-hub-modal-close" type="button" onClick={() => setSelectedModule(null)} aria-label="Fechar">×</button>
            <span className="chat-hub-modal-icon" aria-hidden="true">{selectedModule.icon}</span>
            <span className="chat-hub-category">{selectedModule.category} · {selectedModule.status}</span>
            <h2 id="chat-hub-modal-title">{selectedModule.name}</h2>
            <p>{selectedModule.description}</p>
            <div className="chat-hub-modal-notice">
              <strong>Em desenvolvimento</strong>
              <span>Este módulo ainda está sendo desenvolvido. Ele será liberado depois de implementado e testado.</span>
            </div>
            <button className="chat-hub-modal-confirm" type="button" onClick={() => setSelectedModule(null)}>Entendi</button>
          </section>
        </div>
      )}
    </section>
  );
}
