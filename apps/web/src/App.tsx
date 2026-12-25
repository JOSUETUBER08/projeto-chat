import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type View = "home" | "login" | "register" | "dashboard" | "download" | "invite" | "forgot" | "verify" | "reset" | "enroll-email";
type PublicUser = {
  id: string;
  username: string;
  displayName: string;
  friendCode: string;
  avatarData?: string;
  bio?: string;
  createdAt: string;
  online?: boolean;
};
type ServerSummary = { id: string; name: string; memberCount?: number; iconData?: string };
type ApiError = { error?: string; code?: string };

const SESSION_KEY = "projeto-chat-session";
const SERVER_KEY = "projeto-chat-server-url";
const DEFAULT_API_URL = "https://projeto-chat-api.onrender.com";
const LEGACY_API_URLS = new Set([
  "http://localhost:3001",
  "https://projeto-chat-2-8d63.onrender.com"
]);

function currentApiUrl() {
  const saved = (window.localStorage.getItem(SERVER_KEY) || "").trim().replace(/\/+$/, "");
  if (saved && LEGACY_API_URLS.has(saved.toLowerCase())) {
    window.localStorage.setItem(SERVER_KEY, DEFAULT_API_URL);
    return DEFAULT_API_URL;
  }
  return saved || DEFAULT_API_URL;
}

function getInviteCode() {
  const match = window.location.pathname.match(/^\/invite\/([a-z0-9_-]+)\/?$/i);
  return match?.[1]?.toUpperCase() ?? "";
}

function getAccountAction() {
  const pathname = window.location.pathname.replace(/\/+$/, "");
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token") || "";
  const action = params.get("action") || "";
  if (pathname === "/verify-email" || action === "verify-email") return { view: "verify" as const, token };
  if (pathname === "/reset-password" || action === "reset-password") return { view: "reset" as const, token };
  return { view: null, token: "" };
}

async function apiRequest<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(`${currentApiUrl()}${path}`, { ...init, headers, cache: "no-store" });
  } catch {
    throw new Error(`Não foi possível conectar ao servidor (${currentApiUrl()}). Confira o endereço e a conexão.`);
  }

  const payload = await response.json().catch(() => ({})) as T & ApiError;
  if (!response.ok) {
    const error = new Error(payload.error || `A solicitação falhou (HTTP ${response.status}).`) as Error & { code?: string };
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function App() {
  const inviteCode = useMemo(getInviteCode, []);
  const accountAction = useMemo(getAccountAction, []);
  const [view, setView] = useState<View>(accountAction.view ?? (inviteCode ? "invite" : "home"));
  const [token, setToken] = useState(() => window.localStorage.getItem(SESSION_KEY) || "");
  const [user, setUser] = useState<PublicUser | null>(null);
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [actionLink, setActionLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [serverUrlDraft, setServerUrlDraft] = useState(currentApiUrl());
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [health, setHealth] = useState<"checking" | "online" | "offline">("checking");

  const openAuth = useCallback((mode: "login" | "register") => {
    setAuthMode(mode);
    setError("");
    setNotice("");
    setView(mode);
  }, []);

  const loadAccount = useCallback(async (sessionToken: string) => {
    const result = await apiRequest<{ user: PublicUser }>("/api/me", {}, sessionToken);
    setUser(result.user);
    const serverResult = await apiRequest<{ servers: ServerSummary[] }>("/api/servers", {}, sessionToken).catch(() => ({ servers: [] }));
    setServers(Array.isArray(serverResult.servers) ? serverResult.servers : []);
    return result.user;
  }, []);

  useEffect(() => {
    let active = true;
    void apiRequest<{ ok?: boolean }>("/api/health")
      .then(() => { if (active) setHealth("online"); })
      .catch(() => { if (active) setHealth("offline"); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    let active = true;
    void loadAccount(token)
      .then(() => {
        if (active && !accountAction.view) setView(inviteCode ? "invite" : "dashboard");
      })
      .catch(() => {
        if (!active) return;
        window.localStorage.removeItem(SESSION_KEY);
        setToken("");
        setUser(null);
      });
    return () => { active = false; };
  }, [token, inviteCode, loadAccount, accountAction.view]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setActionLink("");
    setBusy(true);
    try {
      const registering = authMode === "register";
      const endpoint = registering ? "/api/auth/register" : "/api/auth/login";
      const payload = await apiRequest<{ token?: string; user?: PublicUser; requiresEmailVerification?: boolean; message?: string; developmentVerificationUrl?: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          identifier: username.trim(),
          username: username.trim().toLowerCase(),
          ...(registering ? { email: email.trim().toLowerCase(), displayName: displayName.trim() || username.trim() } : {}),
          password
        })
      });
      if (payload.requiresEmailVerification) {
        setPassword("");
        setEmail(email.trim().toLowerCase());
        setActionLink(payload.developmentVerificationUrl || "");
        setNotice(payload.message || "Conta criada. Confira seu e-mail para confirmar o endereço.");
        setView("verify");
        return;
      }
      if (!payload.token || !payload.user) throw new Error("O servidor não retornou os dados da conta.");
      window.localStorage.setItem(SESSION_KEY, payload.token);
      setToken(payload.token);
      setUser(payload.user);
      setPassword("");
      setView(inviteCode ? "invite" : "dashboard");
      setNotice(registering ? "Conta criada. Boas-vindas ao Projeto Chat!" : "Login realizado com sucesso.");
    } catch (caught) {
      const authError = caught as Error & { code?: string };
      if (authError.code === "EMAIL_REQUIRED") {
        setNotice(authError.message || "Sua conta precisa adicionar um e-mail para continuar.");
        setView("enroll-email");
      } else if (authError.code === "EMAIL_NOT_VERIFIED") {
        const detectedEmail = username.includes("@") ? username.trim().toLowerCase() : "";
        if (detectedEmail) setEmail(detectedEmail);
        setNotice(authError.message);
        setView("verify");
      } else {
        setError(caught instanceof Error ? caught.message : "Não foi possível autenticar.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function requestLegacyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    setActionLink("");
    const targetEmail = email.trim().toLowerCase();
    try {
      const result = await apiRequest<{ requiresEmailVerification?: boolean; message?: string; developmentVerificationUrl?: string }>("/api/auth/legacy-email/request", {
        method: "POST",
        body: JSON.stringify({ username: username.trim().toLowerCase(), password, email: targetEmail })
      });
      if (!result.requiresEmailVerification) throw new Error("O servidor nao confirmou a solicitacao do e-mail.");
      setEmail(targetEmail);
      setPassword("");
      setActionLink(result.developmentVerificationUrl || "");
      setNotice(result.message || "E-mail adicionado! Confira sua caixa de entrada.");
      setView("verify");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Nao foi possivel adicionar o e-mail.");
    } finally {
      setBusy(false);
    }
  }

  async function requestPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice(""); setActionLink("");
    try {
      const result = await apiRequest<{ message?: string; developmentResetUrl?: string }>("/api/auth/password/forgot", {
        method: "POST", body: JSON.stringify({ email: email.trim().toLowerCase() })
      });
      setActionLink(result.developmentResetUrl || "");
      setNotice(result.message || "Se a conta existir, enviaremos instruções para redefinir a senha.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível solicitar a redefinição.");
    } finally { setBusy(false); }
  }

  async function resendVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice(""); setActionLink("");
    const targetEmail = email.trim().toLowerCase();
    try {
      const result = await apiRequest<{ message?: string; developmentVerificationUrl?: string }>("/api/auth/resend-verification", {
        method: "POST", body: JSON.stringify({ email: targetEmail })
      });
      setEmail(targetEmail);
      setActionLink(result.developmentVerificationUrl || "");
      setNotice(result.message || "Se a conta estiver pendente, enviaremos um novo link.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível reenviar a confirmação.");
    } finally { setBusy(false); }
  }

  async function verifyEmail() {
    if (!accountAction.token) { setError("Abra o link de confirmação enviado por e-mail."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<{ token: string; user: PublicUser; message?: string }>("/api/auth/verify-email", {
        method: "POST", body: JSON.stringify({ token: accountAction.token })
      });
      window.localStorage.setItem(SESSION_KEY, result.token);
      setToken(result.token); setUser(result.user);
      setNotice(result.message || "E-mail confirmado!");
      setView(inviteCode ? "invite" : "dashboard");
      window.history.replaceState({}, "", "/");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível confirmar o e-mail.");
    } finally { setBusy(false); }
  }

  async function submitPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountAction.token) { setError("O link de redefinição não contém um token válido."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<{ token: string; user: PublicUser; message?: string }>("/api/auth/password/reset", {
        method: "POST", body: JSON.stringify({ token: accountAction.token, password: resetPassword })
      });
      window.localStorage.setItem(SESSION_KEY, result.token);
      setToken(result.token); setUser(result.user); setResetPassword("");
      setNotice(result.message || "Senha alterada com sucesso.");
      setView("dashboard");
      window.history.replaceState({}, "", "/");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível redefinir a senha.");
    } finally { setBusy(false); }
  }

  async function joinInvite() {
    if (!token || !inviteCode) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest("/api/servers/join", {
        method: "POST",
        body: JSON.stringify({ inviteCode })
      }, token);
      const refreshed = await apiRequest<{ servers: ServerSummary[] }>("/api/servers", {}, token);
      setServers(Array.isArray(refreshed.servers) ? refreshed.servers : []);
      setNotice("Você entrou no servidor! Abra o aplicativo Projeto Chat para começar a conversar.");
      setView("dashboard");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível entrar no servidor.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (token) await apiRequest("/api/auth/logout", { method: "POST" }, token).catch(() => undefined);
    window.localStorage.removeItem(SESSION_KEY);
    setToken("");
    setUser(null);
    setServers([]);
    setNotice("Você saiu da sua conta.");
    setView("home");
  }

  async function testAndSaveServer() {
    setBusy(true);
    setError("");
    setNotice("");
    const candidate = serverUrlDraft.trim().replace(/\/+$/, "");
    try {
      const response = await fetch(`${candidate}/api/health`, { cache: "no-store", headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`O servidor respondeu com HTTP ${response.status}.`);
      const data = await response.json() as { service?: string };
      if (data.service !== "projeto-chat-central") throw new Error("O endereço respondeu, mas não parece ser o servidor central do Projeto Chat.");
      window.localStorage.setItem(SERVER_KEY, candidate);
      setServerUrlDraft(candidate);
      setHealth("online");
      setNotice("Servidor testado e salvo. A página será atualizada para usar esse endereço.");
      window.setTimeout(() => window.location.reload(), 900);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível validar esse servidor.");
      setHealth("offline");
    } finally {
      setBusy(false);
    }
  }

  function navigate(next: View) {
    setError("");
    setNotice("");
    setView(next);
    if (next !== "invite" && (window.location.pathname.startsWith("/invite/") || window.location.pathname === "/verify-email" || window.location.pathname === "/reset-password")) {
      window.history.pushState({}, "", "/");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="site-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <header className="topbar">
        <button className="brand" type="button" onClick={() => navigate(user ? "dashboard" : "home")} aria-label="Projeto Chat, início">
          <span className="brand-mark"><img src="/mascot.webp" alt="Mascote do Projeto Chat" /></span>
          <span>projeto<span className="brand-accent">chat</span></span>
        </button>
        <nav className="desktop-nav" aria-label="Navegação principal">
          <a href="#recursos" onClick={(event) => { event.preventDefault(); navigate("home"); document.getElementById("recursos")?.scrollIntoView({ behavior: "smooth" }); }}>Recursos</a>
          <a href="#plataforma" onClick={(event) => { event.preventDefault(); navigate("home"); document.getElementById("plataforma")?.scrollIntoView({ behavior: "smooth" }); }}>Plataforma</a>
          <button type="button" onClick={() => navigate("download")}>Download</button>
        </nav>
        <div className="topbar-actions">
          {user ? (
            <button className="user-pill" type="button" onClick={() => navigate("dashboard")}>
              <span className="avatar-mini">{(user.displayName || user.username).slice(0, 1).toUpperCase()}</span>
              <span>{user.displayName || user.username}</span>
            </button>
          ) : (
            <>
              <button className="text-button sign-in" type="button" onClick={() => openAuth("login")}>Entrar</button>
              <button className="button button-small button-primary" type="button" onClick={() => openAuth("register")}>Criar conta <span aria-hidden="true">↗</span></button>
            </>
          )}
        </div>
      </header>

      <main>
        {view === "home" && <HomePage onRegister={() => openAuth("register")} onLogin={() => openAuth("login")} onDownload={() => navigate("download")} />}
        {(view === "login" || view === "register") && (
          <AuthPage
            mode={authMode}
            username={username}
            email={email}
            displayName={displayName}
            password={password}
            busy={busy}
            error={error}
            notice={notice}
            onUsername={setUsername}
            onEmail={setEmail}
            onForgot={() => navigate("forgot")}
            onDisplayName={setDisplayName}
            onPassword={setPassword}
            onSubmit={submitAuth}
            onModeChange={openAuth}
            onHome={() => navigate("home")}
            onServerSettings={() => setShowServerSettings((value) => !value)}
            showServerSettings={showServerSettings}
            serverUrlDraft={serverUrlDraft}
            onServerUrl={setServerUrlDraft}
            onTestServer={testAndSaveServer}
          />
        )}
        {view === "enroll-email" && (
          <AccountActionPage mode="enroll" email={email} busy={busy} error={error} notice={notice} actionLink={actionLink} onEmail={setEmail} onSubmit={requestLegacyEmail} onBack={() => openAuth("login")} />
        )}
        {view === "forgot" && (
          <AccountActionPage mode="forgot" email={email} busy={busy} error={error} notice={notice} actionLink={actionLink} onEmail={setEmail} onSubmit={requestPasswordReset} onBack={() => openAuth("login")} />
        )}
        {view === "verify" && (
          <AccountActionPage mode="verify" email={email} busy={busy} error={error} notice={notice} actionLink={actionLink} onEmail={setEmail} onSubmit={resendVerification} onVerify={accountAction.token ? verifyEmail : undefined} onBack={() => openAuth("login")} />
        )}
        {view === "reset" && (
          <AccountActionPage mode="reset" email={email} password={resetPassword} busy={busy} error={error} notice={notice} actionLink="" onEmail={setEmail} onPassword={setResetPassword} onSubmit={submitPasswordReset} onBack={() => openAuth("login")} />
        )}
        {view === "dashboard" && (
          <DashboardPage user={user} servers={servers} notice={notice} error={error} onSignOut={signOut} onDownload={() => navigate("download")} onHome={() => navigate("home")} />
        )}
        {view === "download" && <DownloadPage onBack={() => navigate(user ? "dashboard" : "home")} />}
        {view === "invite" && (
          <InvitePage
            code={inviteCode}
            user={user}
            busy={busy}
            error={error}
            notice={notice}
            onJoin={joinInvite}
            onLogin={() => openAuth("login")}
            onRegister={() => openAuth("register")}
            onHome={() => navigate(user ? "dashboard" : "home")}
          />
        )}
      </main>

      <footer className="footer">
        <div className="footer-brand"><span className="brand-mark small"><img src="/mascot.webp" alt="" /></span> <strong>projeto<span className="brand-accent">chat</span></strong></div>
        <span>Comunicação, jogos e criação em um só lugar.</span>
        <div className="footer-status"><i className={health === "online" ? "status-dot online" : health === "offline" ? "status-dot offline" : "status-dot"} /> API {health === "online" ? "conectada" : health === "offline" ? "desconectada" : "verificando"}</div>
        <span className="copyright">© {new Date().getFullYear()} Projeto Chat</span>
      </footer>
    </div>
  );
}

function HomePage({ onRegister, onLogin, onDownload }: { onRegister: () => void; onLogin: () => void; onDownload: () => void }) {
  return (
    <>
      <section className="hero container">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-pulse" /> UMA NOVA FORMA DE ESTAR JUNTO</div>
          <h1>Sua comunidade.<br /><span className="gradient-text">Suas possibilidades.</span></h1>
          <p className="hero-description">Converse, forme equipes, crie conteúdo e construa projetos com as pessoas que importam. Tudo conectado em um só lugar.</p>
          <div className="hero-actions">
            <button className="button button-primary button-large" onClick={onRegister} type="button">Começar agora <span aria-hidden="true">↗</span></button>
            <button className="button button-ghost button-large" onClick={onDownload} type="button"><span className="download-icon">↓</span> Conhecer o aplicativo</button>
          </div>
          <div className="hero-proof"><span className="proof-avatars"><i>J</i><i>P</i><i>C</i></span><span>Feito para comunidades que querem ir além.</span></div>
          <button className="existing-account" type="button" onClick={onLogin}>Já tem uma conta? <strong>Entrar</strong></button>
        </div>
        <div className="hero-visual" aria-label="Prévia ilustrativa do Projeto Chat">
          <div className="orbit orbit-large" /><div className="orbit orbit-small" />
          <div className="visual-glow" />
          <div className="app-window">
            <div className="window-top"><div className="window-dots"><i /><i /><i /></div><span>PROJETO CHAT <b>PREVIEW</b></span><span className="window-menu">···</span></div>
            <div className="window-body">
              <aside className="mock-rail"><div className="mock-home active">P</div><div className="mock-server purple">G</div><div className="mock-server blue">V</div><div className="mock-server green">+</div></aside>
              <aside className="mock-sidebar"><div className="mock-server-name">Comunidade <span>⌄</span></div><div className="mock-channel-title">CANAIS DE TEXTO</div><div className="mock-channel active"># geral</div><div className="mock-channel"># novidades</div><div className="mock-channel-title second">SALAS DE VOZ</div><div className="mock-channel">◖ Sala principal</div><div className="mock-user"><div className="mock-user-avatar">J</div><div><b>jogador</b><small>Online</small></div><span>•••</span></div></aside>
              <div className="mock-chat"><div className="mock-chat-head"><b># geral</b><span>Um lugar para todo mundo.</span></div><div className="mock-messages"><div className="mock-message"><i className="mock-person one">M</i><div><b>marina <small>Hoje às 14:22</small></b><p>Alguém anima jogar hoje?</p></div></div><div className="mock-message"><i className="mock-person two">R</i><div><b>rafa <small>Hoje às 14:23</small></b><p>Bora! Vou abrir uma sessão no Squad 🎮</p><div className="mock-session"><span className="session-icon">✦</span><div><b>Fortnite · Duo</b><small>1 vaga disponível</small></div><span className="session-join">Entrar</span></div></div></div></div><div className="mock-input">Conversar em #geral <span>＋　➤</span></div></div>
            </div>
          </div>
          <div className="floating-card float-top"><span className="floating-icon purple-icon">✦</span><div><b>Uma comunidade</b><small>muitas possibilidades</small></div></div>
          <div className="floating-card float-bottom"><span className="floating-icon green-icon">✓</span><div><b>Conectado</b><small>pronto para começar</small></div></div>
        </div>
        <div className="hero-bottom-label"><span>01</span> COMUNICAÇÃO QUE VAI ALÉM <i /></div>
      </section>

      <section className="intro-strip container" id="plataforma">
        <div><span className="section-kicker">NÃO É SÓ MAIS UM CHAT</span><h2>Um espaço para <span className="gradient-text">fazer acontecer.</span></h2></div>
        <p>O Projeto Chat une comunicação, ferramentas para criadores e experiências para comunidades. Comece conversando. Descubra tudo o que dá para construir junto.</p>
      </section>

      <section className="features-section container" id="recursos">
        <div className="section-heading"><div><span className="section-kicker">UM ECOSSISTEMA EM EVOLUÇÃO</span><h2>Mais do que conversar.</h2></div><p>Ferramentas pensadas para transformar boas conversas em grandes ideias.</p></div>
        <div className="feature-grid">
          <FeatureCard number="01" title="Comunidade" description="Servidores, canais e salas para reunir sua galera em torno do que vocês gostam." icon="◈" tone="violet" tag="Base da plataforma" />
          <FeatureCard number="02" title="Squad" description="Monte equipes, abra sessões de jogo e encontre pessoas para completar o grupo." icon="⌘" tone="blue" tag="Em desenvolvimento" />
          <FeatureCard number="03" title="Studio & Replay" description="Grave chamadas em faixas separadas e transforme momentos em clipes." icon="▣" tone="pink" tag="Em desenvolvimento" />
          <FeatureCard number="04" title="Director" description="Conecte o OBS e organize sua produção de conteúdo sem perder o ritmo." icon="◉" tone="orange" tag="Em desenvolvimento" />
          <FeatureCard number="05" title="Workspace" description="Tarefas, documentos e quadros colaborativos para tirar projetos do papel." icon="▤" tone="green" tag="Planejado" />
          <FeatureCard number="06" title="Backup & Memory" description="Proteja o espaço da comunidade e encontre informações importantes." icon="⌂" tone="cyan" tag="Planejado" />
        </div>
      </section>

      <section className="platform-band container">
        <div className="platform-copy"><span className="section-kicker">SEU ESPAÇO, DO SEU JEITO</span><h2>Comece no PC.<br /><span className="gradient-text">Continue conectado.</span></h2><p>O aplicativo para Windows é o centro da experiência hoje. A versão web está sendo construída para levar sua comunidade também ao navegador.</p><div className="platform-actions"><button className="button button-primary" onClick={onDownload} type="button">Ver o aplicativo <span>↗</span></button><span className="platform-note"><i /> Site em desenvolvimento</span></div></div>
        <div className="platform-art"><div className="device-back"><div className="device-topline"/><div className="device-content"><div className="device-side"/><div className="device-main"><div/><div/><div/></div></div></div><div className="device-front"><div className="phone-speaker"/><div className="phone-message"><i>J</i><span><b>Projeto Chat</b><small>Uma comunidade mais perto.</small></span></div><div className="phone-message dim"><i>✦</i><span><b>Novidades</b><small>Novos recursos chegando</small></span></div></div><div className="art-spark spark-one">✦</div><div className="art-spark spark-two">✧</div></div>
      </section>

      <section className="cta-section container"><div className="cta-glow"/><span className="section-kicker">SUA PRÓXIMA COMUNIDADE COMEÇA AQUI</span><h2>Vamos construir<br /><span className="gradient-text">algo incrível juntos?</span></h2><p>Crie sua conta e faça parte do começo do Projeto Chat.</p><button className="button button-primary button-large" onClick={onRegister} type="button">Criar minha conta <span>↗</span></button></section>
    </>
  );
}

function FeatureCard({ number, title, description, icon, tone, tag }: { number: string; title: string; description: string; icon: string; tone: string; tag: string }) {
  return <article className="feature-card"><div className="feature-card-top"><span className={`feature-icon ${tone}`}>{icon}</span><span className="feature-number">{number}</span></div><h3>{title}</h3><p>{description}</p><div className="feature-card-bottom"><span>{tag}</span><i>↗</i></div></article>;
}

function AuthPage({ mode, username, email, displayName, password, busy, error, notice, onUsername, onEmail, onDisplayName, onPassword, onSubmit, onModeChange, onForgot, onHome, onServerSettings, showServerSettings, serverUrlDraft, onServerUrl, onTestServer }: {
  mode: "login" | "register"; username: string; email: string; displayName: string; password: string; busy: boolean; error: string; notice: string;
  onUsername: (value: string) => void; onEmail: (value: string) => void; onDisplayName: (value: string) => void; onPassword: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; onModeChange: (mode: "login" | "register") => void; onForgot: () => void; onHome: () => void;
  onServerSettings: () => void; showServerSettings: boolean; serverUrlDraft: string; onServerUrl: (value: string) => void; onTestServer: () => void;
}) {
  const registering = mode === "register";
  return <section className="auth-layout container"><div className="auth-aside"><button className="back-link" onClick={onHome} type="button">← Voltar ao início</button><div className="auth-aside-main"><span className="section-kicker">BEM-VINDO AO PROJETO CHAT</span><h1>{registering ? <>Sua próxima<br /><span className="gradient-text">história começa aqui.</span></> : <>Bom ter você<br /><span className="gradient-text">de volta.</span></>}</h1><p>{registering ? "Crie sua conta e prepare-se para conversar, jogar e construir junto." : "Entre para continuar de onde sua comunidade parou."}</p><div className="auth-aside-decoration"><div className="deco-ring"/><div className="deco-core">P<span>✦</span></div><i className="deco-star">✧</i><i className="deco-star second">✦</i></div></div></div><div className="auth-panel"><div className="auth-panel-heading"><span className="brand-mark"><img src="/mascot.webp" alt="Mascote do Projeto Chat" /></span><span className="section-kicker">SUA CONTA</span><h2>{registering ? "Criar conta" : "Entrar"}</h2><p>{registering ? "Confirme seu e-mail para proteger sua conta." : "Use seu nome de usuário ou endereço de e-mail."}</p></div><form onSubmit={onSubmit} className="auth-form">
    {registering && <label>Nome de exibição <input value={displayName} onChange={(event) => onDisplayName(event.currentTarget.value)} placeholder="Como as pessoas vão te chamar" maxLength={32} autoComplete="nickname" /></label>}
    {registering && <label>E-mail <input type="email" value={email} onChange={(event) => onEmail(event.currentTarget.value)} placeholder="voce@exemplo.com" maxLength={254} required autoComplete="email" /></label>}
    <label>{registering ? "Nome de usuário" : "Usuário ou e-mail"} <input value={username} onChange={(event) => onUsername(event.currentTarget.value)} placeholder={registering ? "seu_usuario" : "seu_usuario ou voce@exemplo.com"} minLength={registering ? 3 : 1} maxLength={registering ? 20 : 254} required autoComplete="username" spellCheck={false} /></label>
    <label>Senha <input type="password" value={password} onChange={(event) => onPassword(event.currentTarget.value)} placeholder={registering ? "Mínimo de 8 caracteres" : "Sua senha"} minLength={registering ? 8 : 1} maxLength={128} required autoComplete={registering ? "new-password" : "current-password"} /></label>
    {registering && <p className="form-hint">O e-mail será usado para confirmar a conta e recuperar sua senha. O endereço não aparece no seu perfil público.</p>}
    {error && <div className="form-alert error" role="alert">{error}</div>}{notice && <div className="form-alert success" role="status">{notice}</div>}
    <button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? "Conectando..." : registering ? "Criar minha conta" : "Entrar na minha conta"}<span>↗</span></button>
  </form>{!registering && <div className="auth-switch"><button onClick={onForgot} type="button">Esqueci minha senha</button></div>}<div className="auth-switch">{registering ? "Já tem uma conta?" : "Ainda não tem uma conta?"} <button onClick={() => onModeChange(registering ? "login" : "register")} type="button">{registering ? "Entrar" : "Criar conta"}</button></div>
    <div className="verification-help">
      <p>Caso tenha dado algum problema na verificação do e-mail, use esta opção:</p>
      <a className="button button-outline full-width" href="/?action=verify-email">Reenviar confirmação</a>
    </div>
    <div className="server-config"><button type="button" onClick={onServerSettings}>Configuração do servidor central <span>{showServerSettings ? "−" : "+"}</span></button>{showServerSettings && <div className="server-config-content"><label>Endereço da API<input value={serverUrlDraft} onChange={(event) => onServerUrl(event.currentTarget.value)} placeholder="https://projeto-chat-api.onrender.com" spellCheck={false}/></label><button className="button button-outline" type="button" onClick={onTestServer} disabled={busy}>Testar e salvar endereço</button><small>Use o mesmo servidor central configurado no aplicativo para compartilhar contas e comunidades.</small></div>}</div>
  </div></section>;
}

function AccountActionPage({ mode, email, password, busy, error, notice, actionLink, onEmail, onPassword, onSubmit, onVerify, onBack }: {
  mode: "forgot" | "verify" | "reset" | "enroll"; email: string; password?: string; busy: boolean; error: string; notice: string; actionLink: string;
  onEmail: (value: string) => void; onPassword?: (value: string) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onVerify?: () => void; onBack: () => void;
}) {
  const title = mode === "forgot" ? "Recuperar senha" : mode === "reset" ? "Criar nova senha" : mode === "enroll" ? "Complete sua conta" : "Confirme seu e-mail";
  const description = mode === "forgot" ? "Informe o e-mail da sua conta. Se ela existir, enviaremos um link de redefinição." : mode === "reset" ? "Escolha uma senha nova para sua conta do Projeto Chat." : mode === "enroll" ? "Adicione um endereço de e-mail à sua conta antiga. Vamos enviar um link para confirmar e liberar seu acesso." : "Confirme seu endereço para ativar a conta e proteger seu acesso.";
  return <section className="auth-layout container"><div className="auth-aside"><button className="back-link" onClick={onBack} type="button">← Voltar para entrar</button><div className="auth-aside-main"><span className="section-kicker">SEGURANÇA DA CONTA</span><h1>{title.split(" ").slice(0, -1).join(" ")}<br /><span className="gradient-text">{title.split(" ").slice(-1).join("")}.</span></h1><p>{description}</p><div className="auth-aside-decoration"><div className="deco-ring"/><div className="deco-core">P<span>✦</span></div></div></div></div><div className="auth-panel"><div className="auth-panel-heading"><span className="brand-mark"><img src="/mascot.webp" alt="Mascote do Projeto Chat" /></span><span className="section-kicker">PROJETO CHAT</span><h2>{title}</h2><p>{description}</p></div>{mode === "verify" && onVerify ? <div className="auth-form"><button className="button button-primary auth-submit" type="button" onClick={onVerify} disabled={busy}>{busy ? "Confirmando..." : "Confirmar meu e-mail"}</button>{error && <div className="form-alert error" role="alert">{error}</div>}{notice && <div className="form-alert success" role="status">{notice}</div>}</div> : <form className="auth-form" onSubmit={onSubmit}>
    {mode !== "reset" && <label>E-mail <input type="email" value={email} onChange={(event) => onEmail(event.currentTarget.value)} placeholder="voce@exemplo.com" maxLength={254} required autoComplete="email" /></label>}
    {mode === "reset" && <label>Nova senha <input type="password" value={password || ""} onChange={(event) => onPassword?.(event.currentTarget.value)} placeholder="Mínimo de 8 caracteres" minLength={8} maxLength={128} required autoComplete="new-password" /></label>}
    {error && <div className="form-alert error" role="alert">{error}</div>}{notice && <div className="form-alert success" role="status">{notice}</div>}
    <button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? "Enviando..." : mode === "forgot" ? "Enviar instruções" : mode === "reset" ? "Salvar nova senha" : mode === "enroll" ? "Adicionar e confirmar e-mail" : "Reenviar confirmação"}<span>↗</span></button>
  </form>}{actionLink && <a className="button button-outline full-width account-dev-link" href={actionLink} target="_blank" rel="noreferrer">Abrir link de teste</a>}<div className="auth-switch"><button type="button" onClick={onBack}>Voltar para entrar</button></div></div></section>;
}

function DashboardPage({ user, servers, notice, error, onSignOut, onDownload, onHome }: { user: PublicUser | null; servers: ServerSummary[]; notice: string; error: string; onSignOut: () => void; onDownload: () => void; onHome: () => void }) {
  return <section className="dashboard container"><div className="dashboard-top"><div><span className="section-kicker">ÁREA DA CONTA</span><h1>Olá, <span className="gradient-text">{user?.displayName || user?.username || "jogador"}.</span></h1><p>Bem-vindo ao seu espaço no Projeto Chat.</p></div><button className="button button-outline" onClick={onSignOut} type="button">Sair da conta</button></div>{notice && <div className="form-alert success">{notice}</div>}{error && <div className="form-alert error">{error}</div>}<div className="account-card"><div className="account-avatar">{user?.avatarData ? <img src={user.avatarData} alt="Foto de perfil"/> : (user?.displayName || user?.username || "P").slice(0, 1).toUpperCase()}</div><div><span className="section-kicker">SEU PERFIL</span><h2>{user?.displayName || user?.username}</h2><p>@{user?.username} · {user?.friendCode}</p></div><span className="connected-label"><i/> Conta conectada</span></div><div className="dashboard-grid"><article className="dashboard-tile"><span className="tile-icon">◈</span><span className="section-kicker">SEUS SERVIDORES</span><strong>{servers.length}</strong><p>{servers.length === 1 ? "servidor conectado" : "servidores conectados"}</p></article><article className="dashboard-tile"><span className="tile-icon">✦</span><span className="section-kicker">PRÓXIMO PASSO</span><h3>Abra o aplicativo</h3><p>Mensagens, chamadas e sua comunidade estão disponíveis no app para Windows.</p><button className="inline-link" onClick={onDownload} type="button">Ver opções de download ↗</button></article></div><div className="server-list-panel"><div className="panel-heading"><div><span className="section-kicker">COMUNIDADES</span><h2>Seus servidores</h2></div><button className="inline-link" onClick={onHome} type="button">Voltar ao site ↗</button></div>{servers.length ? <div className="server-list">{servers.map((server) => <div className="server-row" key={server.id}><span className="server-avatar">{server.iconData ? <img src={server.iconData} alt=""/> : server.name.slice(0, 1).toUpperCase()}</span><div><b>{server.name}</b><small>{server.memberCount ?? "—"} membros</small></div><span className="server-check">✓</span></div>)}</div> : <div className="empty-servers"><span>◈</span><b>Você ainda não participa de nenhum servidor.</b><p>Abra o aplicativo para criar sua comunidade ou entrar por um convite.</p></div>}</div></section>;
}

function DownloadPage({ onBack }: { onBack: () => void }) {
  const [download, setDownload] = useState({
    url: "https://github.com/JOSUETUBER08/projeto-chat/releases/download/0.30.0/Projeto.Chat.Setup.0.30.0.exe",
    version: "0.30.0"
  });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadLatestRelease() {
      try {
        const response = await fetch("https://api.github.com/repos/JOSUETUBER08/projeto-chat/releases/latest", {
          headers: { Accept: "application/vnd.github+json" },
          cache: "no-store",
          signal: controller.signal
        });
        if (!response.ok) throw new Error(`GitHub Releases respondeu com HTTP ${response.status}`);

        const release = await response.json() as {
          tag_name?: string;
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        };
        const installer = release.assets?.find((asset) =>
          /^Projeto\.Chat\.Setup\.\d+\.\d+\.\d+\.exe$/i.test(asset.name ?? "")
        );
        const version = release.tag_name?.replace(/^v/i, "") ?? "";

        if (!version || !installer?.browser_download_url) {
          throw new Error("O último release ainda não possui um instalador do Windows.");
        }

        if (active) {
          setDownload({ url: installer.browser_download_url, version });
        }
      } catch {
        // Mantém o último instalador conhecido caso a API do GitHub esteja indisponível.
      }
    }

    void loadLatestRelease();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  return (
    <section className="download-page container">
      <button className="back-link" onClick={onBack} type="button">← Voltar</button>
      <div className="download-hero-art">
        <div className="download-orb">P<span>✦</span></div>
      </div>
      <span className="section-kicker">PROJETO CHAT PARA WINDOWS</span>
      <h1>Seu espaço está<br /><span className="gradient-text">esperando por você.</span></h1>
      <p>Conecte-se aos seus amigos, participe de comunidades e aproveite o Projeto Chat no seu computador.</p>
      <div className="download-status">
        <i className="status-dot online" /> Download disponível
      </div>
      <a
        className="button button-primary button-large download-cta"
        href={download.url}
      >
        Baixar para Windows <span aria-hidden="true">↓</span>
      </a>
      <p className="download-version">Versão {download.version} disponível · Windows 10/11 · 64 bits</p>
      <div className="download-note">
        <b>Antes de instalar</b>
        <span>Feche o Projeto Chat antes de executar o instalador. O Windows pode exibir um aviso de editor desconhecido porque o aplicativo ainda não possui assinatura digital.</span>
      </div>
    </section>
  );
}

function InvitePage({ code, user, busy, error, notice, onJoin, onLogin, onRegister, onHome }: { code: string; user: PublicUser | null; busy: boolean; error: string; notice: string; onJoin: () => void; onLogin: () => void; onRegister: () => void; onHome: () => void }) {
  return <section className="invite-page container"><div className="invite-card"><button className="back-link" onClick={onHome} type="button">← Voltar</button><div className="invite-emblem">◈</div><span className="section-kicker">CONVITE DE SERVIDOR</span><h1>Você foi convidado<br />para uma <span className="gradient-text">comunidade.</span></h1><p>Entre com sua conta do Projeto Chat para aceitar o convite e fazer parte do servidor.</p><div className="invite-code"><small>CÓDIGO DO CONVITE</small><strong>{code || "NÃO INFORMADO"}</strong></div>{error && <div className="form-alert error">{error}</div>}{notice && <div className="form-alert success">{notice}</div>}{user ? <button className="button button-primary button-large full-width" onClick={onJoin} disabled={busy || !code} type="button">{busy ? "Entrando..." : "Entrar no servidor"} <span>↗</span></button> : <div className="invite-actions"><button className="button button-primary full-width" onClick={onLogin} type="button">Entrar na conta</button><button className="button button-outline full-width" onClick={onRegister} type="button">Criar uma conta</button></div>}<small className="invite-footnote">Nunca compartilhe sua senha. O convite não solicita dados além do login normal do Projeto Chat.</small></div></section>;
}

export default App;
