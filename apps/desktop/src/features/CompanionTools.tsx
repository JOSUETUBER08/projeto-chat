import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";

export type CompanionPage = "replay" | "coach" | "bridge";

export type BridgePayload = {
  kind: "projeto-chat-bridge";
  version: 1;
  serverId: string;
  channelId: string;
  serverName: string;
  channelName: string;
  createdAt: number;
  expiresAt: number;
};

type ServerContext = {
  id: string;
  name: string;
  channelId: string;
  channels: Array<{ id: string; name: string; type: "text" | "voice" }>;
} | null;

type CompanionToolsProps = {
  page: CompanionPage;
  onBack: () => void;
  userId: string;
  currentServer: ServerContext;
  onOpenBridge: (payload: BridgePayload) => void;
};

type ReplayMarker = { id: string; seconds: number; title: string; note: string; createdAt: number };
type ReplayAsset = { id: string; name: string; mimeType: string; size: number; addedAt: number; blob: Blob; markers: ReplayMarker[] };
type ReplayAssetSummary = Omit<ReplayAsset, "blob">;
type CoachSession = { id: string; game: string; focus: string; startedAt: number; endedAt?: number; durationSeconds?: number; notes: string; takeaway: string };

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatTime(seconds: number) {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = safe % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

function encodeBase64Url(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeBridgePayload(payload: BridgePayload) {
  return encodeBase64Url(JSON.stringify(payload));
}

export function decodeBridgePayload(raw: string): BridgePayload | null {
  try {
    const value = raw.trim();
    let encoded = value;
    if (/^https?:\/\//i.test(value) || /^projetochat:\/\//i.test(value)) {
      const url = new URL(value);
      encoded = url.searchParams.get("bridge") || url.searchParams.get("data") || "";
    }
    if (!encoded || encoded.length > 4096) return null;
    const parsed = JSON.parse(decodeBase64Url(encoded)) as Partial<BridgePayload>;
    const now = Date.now();
    if (parsed.kind !== "projeto-chat-bridge" || parsed.version !== 1) return null;
    if (typeof parsed.serverId !== "string" || !parsed.serverId || parsed.serverId.length > 160) return null;
    if (typeof parsed.channelId !== "string" || !parsed.channelId || parsed.channelId.length > 160) return null;
    if (typeof parsed.serverName !== "string" || parsed.serverName.length > 100) return null;
    if (typeof parsed.channelName !== "string" || parsed.channelName.length > 100) return null;
    if (typeof parsed.createdAt !== "number" || typeof parsed.expiresAt !== "number") return null;
    if (parsed.expiresAt <= now || parsed.createdAt > now + 60_000 || parsed.expiresAt - parsed.createdAt > 24 * 60 * 60 * 1000) return null;
    return parsed as BridgePayload;
  } catch {
    return null;
  }
}

let replayDatabasePromise: Promise<IDBDatabase> | null = null;
function openReplayDatabase(): Promise<IDBDatabase> {
  if (replayDatabasePromise) return replayDatabasePromise;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("Este ambiente não oferece armazenamento local de gravações."));
      return;
    }
    const request = indexedDB.open("projeto-chat-replay-library", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("assets")) database.createObjectStore("assets", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível abrir a biblioteca do Replay."));
  });
  replayDatabasePromise = pending.catch((error) => {
    replayDatabasePromise = null;
    throw error;
  });
  return replayDatabasePromise;
}

async function saveReplayAsset(asset: ReplayAsset) {
  const database = await openReplayDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("assets", "readwrite");
    transaction.objectStore("assets").put(asset);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Não foi possível salvar a gravação."));
    transaction.onabort = () => reject(transaction.error ?? new Error("O salvamento da gravação foi cancelado."));
  });
}

async function loadReplayAssets(): Promise<ReplayAssetSummary[]> {
  const database = await openReplayDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("assets", "readonly").objectStore("assets").openCursor();
    const items: ReplayAssetSummary[] = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(items.sort((a, b) => b.addedAt - a.addedAt));
        return;
      }
      const asset = cursor.value as ReplayAsset;
      items.push({ id: asset.id, name: asset.name, mimeType: asset.mimeType, size: asset.size, addedAt: asset.addedAt, markers: asset.markers ?? [] });
      cursor.continue();
    };
    request.onerror = () => reject(request.error ?? new Error("Não foi possível carregar a biblioteca."));
  });
}

async function getReplayAsset(id: string): Promise<ReplayAsset | null> {
  const database = await openReplayDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("assets", "readonly").objectStore("assets").get(id);
    request.onsuccess = () => resolve((request.result as ReplayAsset | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível abrir a gravação."));
  });
}

async function deleteReplayAsset(id: string) {
  const database = await openReplayDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("assets", "readwrite");
    transaction.objectStore("assets").delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Não foi possível remover a gravação."));
  });
}

function downloadJson(value: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function ChatReplay({ onBack }: { onBack: () => void }) {
  const [assets, setAssets] = useState<ReplayAssetSummary[]>([]);
  const [activeAsset, setActiveAsset] = useState<ReplayAsset | null>(null);
  const [mediaUrl, setMediaUrl] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [markerTitle, setMarkerTitle] = useState("");
  const [markerNote, setMarkerNote] = useState("");
  const [feedback, setFeedback] = useState("Importe uma gravação do Chat Studio ou um arquivo de áudio/vídeo para começar.");
  const [busy, setBusy] = useState(false);
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void loadReplayAssets().then((items) => { if (active) setAssets(items); })
      .catch((error) => { if (active) setFeedback(error instanceof Error ? error.message : "Falha ao carregar a biblioteca local."); });
    return () => { active = false; };
  }, []);

  useEffect(() => () => { if (mediaUrl) URL.revokeObjectURL(mediaUrl); }, [mediaUrl]);

  async function openAsset(id: string) {
    try {
      const asset = await getReplayAsset(id);
      if (!asset) throw new Error("Esta gravação não está mais disponível.");
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(asset.blob));
      setActiveAsset(asset);
      setCurrentTime(0);
      setFeedback(`Reprodução aberta: ${asset.name}. Os marcadores ficam salvos somente neste dispositivo.`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível abrir a gravação.");
    }
  }

  async function importFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;
    setBusy(true);
    try {
      const accepted = files.filter((file) => file.type.startsWith("audio/") || file.type.startsWith("video/"));
      if (accepted.length !== files.length) setFeedback("Alguns arquivos foram ignorados: o Chat Replay aceita somente áudio e vídeo.");
      const next: ReplayAssetSummary[] = [];
      for (const file of accepted) {
        if (file.size > 1024 * 1024 * 1024) {
          setFeedback(`${file.name} ultrapassa o limite de 1 GB e foi ignorado.`);
          continue;
        }
        const record: ReplayAsset = { id: makeId(), name: file.name, mimeType: file.type || "application/octet-stream", size: file.size, addedAt: Date.now(), blob: file, markers: [] };
        await saveReplayAsset(record);
        next.push({ id: record.id, name: record.name, mimeType: record.mimeType, size: record.size, addedAt: record.addedAt, markers: record.markers });
      }
      if (next.length) {
        setAssets((current) => [...next, ...current]);
        await openAsset(next[0].id);
        setFeedback(`${next.length} arquivo(s) adicionado(s) à biblioteca local.`);
      } else if (accepted.length === 0) {
        setFeedback("Nenhum arquivo de áudio ou vídeo válido foi selecionado.");
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível importar os arquivos.");
    } finally {
      setBusy(false);
    }
  }

  async function addMarker() {
    if (!activeAsset) return;
    const nextMarker: ReplayMarker = {
      id: makeId(),
      seconds: mediaRef.current?.currentTime ?? currentTime,
      title: markerTitle.trim() || `Marcador ${activeAsset.markers.length + 1}`,
      note: markerNote.trim(),
      createdAt: Date.now()
    };
    const updated = { ...activeAsset, markers: [...activeAsset.markers, nextMarker].sort((a, b) => a.seconds - b.seconds) };
    try {
      await saveReplayAsset(updated);
      setActiveAsset(updated);
      setAssets((items) => items.map((asset) => asset.id === updated.id ? updated : asset));
      setMarkerTitle("");
      setMarkerNote("");
      setFeedback(`Marcador salvo em ${formatTime(nextMarker.seconds)}.`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível salvar o marcador.");
    }
  }

  async function removeMarker(markerId: string) {
    if (!activeAsset) return;
    const updated = { ...activeAsset, markers: activeAsset.markers.filter((marker) => marker.id !== markerId) };
    try {
      await saveReplayAsset(updated);
      setActiveAsset(updated);
      setAssets((items) => items.map((asset) => asset.id === updated.id ? updated : asset));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível remover o marcador.");
    }
  }

  async function removeAsset(asset: ReplayAssetSummary) {
    if (!window.confirm(`Remover “${asset.name}” da biblioteca local? O arquivo armazenado neste dispositivo será apagado.`)) return;
    try {
      await deleteReplayAsset(asset.id);
      setAssets((items) => items.filter((item) => item.id !== asset.id));
      if (activeAsset?.id === asset.id) {
        if (mediaUrl) URL.revokeObjectURL(mediaUrl);
        setMediaUrl("");
        setActiveAsset(null);
      }
      setFeedback("Gravação removida da biblioteca local.");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível remover a gravação.");
    }
  }

  return (
    <section className="companion-page" aria-label="Chat Replay">
      <div className="companion-hero">
        <button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button>
        <div className="companion-hero-heading"><span className="companion-hero-icon">📍</span><div><span className="creator-tool-eyebrow">CRIATIVIDADE · ORGANIZAÇÃO DE GRAVAÇÕES</span><h1>Chat Replay</h1><p>Revise gravações, marque momentos importantes e mantenha uma linha do tempo local.</p></div></div>
      </div>
      <div className="companion-layout replay-layout">
        <aside className="companion-card replay-library">
          <div className="companion-card-title"><div><h2>Minha biblioteca</h2><p>{assets.length} gravação(ões) neste dispositivo</p></div><button type="button" className="creator-secondary-button" onClick={() => fileInputRef.current?.click()} disabled={busy}>{busy ? "Importando..." : "＋ Importar"}</button></div>
          <input ref={fileInputRef} type="file" accept="audio/*,video/*" multiple hidden onChange={(event) => void importFiles(event)} />
          {assets.length === 0 ? <div className="companion-empty"><span>▶</span><strong>Nenhuma gravação ainda</strong><small>Importe arquivos WebM, MP4, MP3, WAV ou outros formatos suportados pelo navegador.</small></div> : <div className="replay-asset-list">{assets.map((asset) => <div className={`replay-asset-row ${activeAsset?.id === asset.id ? "selected" : ""}`} key={asset.id}><button type="button" className="replay-asset-open" onClick={() => void openAsset(asset.id)}><span className="replay-asset-type">{asset.mimeType.startsWith("video/") ? "▣" : "♫"}</span><span><strong>{asset.name}</strong><small>{(asset.size / 1024 / 1024).toFixed(1)} MB · {asset.markers.length} marcador(es)</small></span></button><button type="button" className="replay-asset-delete" title="Remover da biblioteca" onClick={() => void removeAsset(asset)}>×</button></div>)}</div>}
          <p className="companion-footnote">Os arquivos e marcadores ficam no IndexedDB deste computador. Não são enviados ao Supabase nem compartilhados automaticamente.</p>
        </aside>
        <section className="companion-card replay-editor">
          <div className="companion-card-title"><div><h2>{activeAsset?.name ?? "Linha do tempo"}</h2><p>{activeAsset ? "Reprodução e marcação de momentos" : "Selecione uma gravação para revisar"}</p></div>{activeAsset && <button type="button" className="creator-secondary-button" onClick={() => downloadJson({ fileName: activeAsset.name, markers: activeAsset.markers }, `${activeAsset.name}.markers.json`)}>Exportar marcadores</button>}</div>
          {activeAsset && mediaUrl ? <>{activeAsset.mimeType.startsWith("video/") ? <video ref={mediaRef} className="replay-media-player" src={mediaUrl} controls onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)} /> : <audio ref={mediaRef} className="replay-audio-player" src={mediaUrl} controls onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)} />}<div className="replay-current-time"><span>Posição atual</span><strong>{formatTime(currentTime)}</strong></div><div className="replay-marker-form"><label>Título do momento<input value={markerTitle} onChange={(event) => setMarkerTitle(event.currentTarget.value)} maxLength={70} placeholder="Ex.: melhor jogada, decisão importante..." /></label><label>Anotação<textarea value={markerNote} onChange={(event) => setMarkerNote(event.currentTarget.value)} maxLength={500} rows={2} placeholder="O que aconteceu neste momento? (opcional)" /></label><button type="button" className="creator-primary-button" onClick={() => void addMarker()}>＋ Marcar momento atual</button></div><div className="replay-marker-list"><div className="companion-card-title"><div><h3>Marcadores</h3><p>Selecione um momento para ir diretamente a ele.</p></div><strong>{activeAsset.markers.length}</strong></div>{activeAsset.markers.length === 0 ? <div className="companion-empty compact"><small>Esta gravação ainda não tem marcadores.</small></div> : activeAsset.markers.map((marker) => <div className="replay-marker-row" key={marker.id}><button type="button" className="replay-marker-jump" onClick={() => { if (mediaRef.current) { mediaRef.current.currentTime = marker.seconds; void mediaRef.current.play().catch(() => undefined); setCurrentTime(marker.seconds); } }}><time>{formatTime(marker.seconds)}</time><span><strong>{marker.title}</strong>{marker.note && <small>{marker.note}</small>}</span></button><button type="button" className="replay-marker-remove" title="Remover marcador" onClick={() => void removeMarker(marker.id)}>×</button></div>)}</div></> : <div className="companion-empty replay-placeholder"><span>◷</span><strong>Seu replay começa aqui</strong><small>Adicione uma gravação para criar marcadores, anotações e uma linha do tempo de revisão.</small></div>}
          <p className="companion-feedback" role="status">{feedback}</p>
        </section>
      </div>
    </section>
  );
}

function ChatCoach({ userId, onBack }: { userId: string; onBack: () => void }) {
  const storageKey = `projeto-chat-coach-sessions:${userId}`;
  const [sessions, setSessions] = useState<CoachSession[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string" && typeof item.game === "string" && typeof item.startedAt === "number") : [];
    } catch { return []; }
  });
  const [game, setGame] = useState("Fortnite");
  const [focus, setFocus] = useState("Mira e posicionamento");
  const [activeNotes, setActiveNotes] = useState("");
  const [takeaway, setTakeaway] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const activeSession = sessions.find((session) => !session.endedAt) ?? null;

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(sessions));
  }, [sessions, storageKey]);

  useEffect(() => {
    if (!activeSession) { setElapsed(0); setActiveNotes(""); return; }
    setActiveNotes(activeSession.notes || "");
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - activeSession.startedAt) / 1000)));
    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [activeSession?.id, activeSession?.startedAt]);

  function startSession(event: FormEvent) {
    event.preventDefault();
    if (activeSession) return;
    const next: CoachSession = { id: makeId(), game: game.trim().slice(0, 50) || "Treino livre", focus: focus.trim().slice(0, 100) || "Treino geral", startedAt: Date.now(), notes: "", takeaway: "" };
    setSessions((current) => [next, ...current]);
    setTakeaway("");
  }

  function updateActiveNotes(value: string) {
    setActiveNotes(value);
    if (!activeSession) return;
    setSessions((items) => items.map((item) => item.id === activeSession.id ? { ...item, notes: value } : item));
  }

  function finishSession() {
    if (!activeSession) return;
    const endedAt = Date.now();
    setSessions((items) => items.map((item) => item.id === activeSession.id ? { ...item, endedAt, durationSeconds: Math.max(1, Math.floor((endedAt - item.startedAt) / 1000)), notes: activeNotes, takeaway: takeaway.trim() } : item));
    setActiveNotes("");
    setTakeaway("");
  }

  function removeSession(sessionId: string) {
    if (!window.confirm("Remover este registro de treino?")) return;
    setSessions((items) => items.filter((item) => item.id !== sessionId));
  }

  return (
    <section className="companion-page" aria-label="Chat Coach">
      <div className="companion-hero"><button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button><div className="companion-hero-heading"><span className="companion-hero-icon">🏆</span><div><span className="creator-tool-eyebrow">JOGOS · TREINO E EVOLUÇÃO</span><h1>Chat Coach</h1><p>Organize treinos, acompanhe o tempo de prática e registre aprendizados de cada sessão.</p></div></div></div>
      <div className="companion-layout coach-layout">
        <section className="companion-card coach-main-card">
          <div className="companion-card-title"><div><h2>{activeSession ? "Treino em andamento" : "Iniciar sessão de treino"}</h2><p>{activeSession ? `${activeSession.game} · ${activeSession.focus}` : "Defina o jogo e o foco antes de começar."}</p></div><span className={`coach-state-pill ${activeSession ? "active" : ""}`}>{activeSession ? "EM TREINO" : "PRONTO"}</span></div>
          {!activeSession ? <form className="coach-start-form" onSubmit={startSession}><label>Jogo<input value={game} onChange={(event) => setGame(event.currentTarget.value)} maxLength={50} placeholder="Ex.: Fortnite" required /></label><label>Foco do treino<input value={focus} onChange={(event) => setFocus(event.currentTarget.value)} maxLength={100} placeholder="Ex.: mira, construção, comunicação" required /></label><button type="submit" className="creator-primary-button">▶ Iniciar treino</button></form> : <><div className="coach-timer">{formatTime(elapsed)}</div><label className="coach-notes-field">Anotações durante o treino<textarea value={activeNotes} onChange={(event) => updateActiveNotes(event.currentTarget.value)} rows={5} maxLength={4000} placeholder="Registre ajustes, erros recorrentes, estratégias e momentos para rever..." /></label><label className="coach-notes-field">Principal aprendizado<textarea value={takeaway} onChange={(event) => setTakeaway(event.currentTarget.value)} rows={2} maxLength={1000} placeholder="O que você quer levar para a próxima partida?" /></label><button type="button" className="creator-danger-button" onClick={finishSession}>■ Finalizar treino</button></>}
        </section>
        <aside className="companion-card coach-history-card"><div className="companion-card-title"><div><h2>Histórico de treinos</h2><p>{sessions.filter((session) => session.endedAt).length} sessão(ões) concluída(s)</p></div><button type="button" className="creator-secondary-button" onClick={() => downloadJson(sessions, "projeto-chat-coach-historico.json")} disabled={sessions.length === 0}>Exportar</button></div>{sessions.length === 0 ? <div className="companion-empty"><span>◎</span><strong>Seu histórico começa aqui</strong><small>Seus treinos ficam salvos localmente neste perfil do aplicativo.</small></div> : <div className="coach-session-list">{sessions.map((session) => <article className="coach-session-item" key={session.id}><div className="coach-session-top"><strong>{session.game}</strong><span>{session.endedAt ? formatTime(session.durationSeconds ?? 0) : "Em andamento"}</span></div><small>{session.focus}</small><time>{new Date(session.startedAt).toLocaleString("pt-BR")}</time>{session.notes && <p>{session.notes}</p>}{session.takeaway && <div className="coach-takeaway">Aprendizado: {session.takeaway}</div>}{session.endedAt && <button type="button" className="creator-text-button" onClick={() => removeSession(session.id)}>Remover registro</button>}</article>)}</div>}</aside>
      </div>
      <p className="companion-footnote">O Chat Coach desta versão é um diário de treino local. Ele não analisa partidas automaticamente, não captura a tela e não envia suas anotações ao servidor.</p>
    </section>
  );
}

function ChatBridge({ currentServer, onBack, onOpenBridge }: { currentServer: ServerContext; onBack: () => void; onOpenBridge: (payload: BridgePayload) => void }) {
  const [channelId, setChannelId] = useState(currentServer?.channelId ?? "");
  const [shareLink, setShareLink] = useState("");
  const [importValue, setImportValue] = useState("");
  const [feedback, setFeedback] = useState("O Bridge transfere o contexto do servidor e canal. Não transfere sua senha, sessão ou uma chamada ao vivo.");
  const [copied, setCopied] = useState(false);
  const textChannel = currentServer?.channels.filter((channel) => channel.type === "text") ?? [];
  const selectedChannel = textChannel.find((channel) => channel.id === channelId) ?? textChannel.find((channel) => channel.id === currentServer?.channelId) ?? textChannel[0];
  const isLocalOrigin = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";

  useEffect(() => { setChannelId(currentServer?.channelId ?? ""); setShareLink(""); }, [currentServer?.id, currentServer?.channelId]);

  function createHandoff() {
    if (!currentServer || !selectedChannel) {
      setFeedback("Selecione um servidor com pelo menos um canal de texto para criar a transferência.");
      return;
    }
    const now = Date.now();
    const payload: BridgePayload = {
      kind: "projeto-chat-bridge",
      version: 1,
      serverId: currentServer.id,
      channelId: selectedChannel.id,
      serverName: currentServer.name,
      channelName: selectedChannel.name,
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000
    };
    const data = encodeBridgePayload(payload);
    const link = window.desktop
      ? `projetochat://bridge?data=${encodeURIComponent(data)}`
      : `${window.location.origin}${window.location.pathname}?bridge=${encodeURIComponent(data)}`;
    setShareLink(link);
    setCopied(false);
    setFeedback("Link criado. Ele expira em 24 horas e só abre o servidor se a conta tiver acesso a ele.");
  }

  async function copyLink() {
    if (!shareLink) return;
    try {
      if (window.desktop?.writeClipboardText) await window.desktop.writeClipboardText(shareLink);
      else await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      setFeedback("Link copiado. Abra-o no outro dispositivo para continuar no mesmo servidor e canal.");
    } catch {
      setFeedback("Não foi possível copiar automaticamente. Selecione e copie o link manualmente.");
    }
  }

  function importBridge() {
    const payload = decodeBridgePayload(importValue);
    if (!payload) {
      setFeedback("Link inválido ou expirado. Gere outro link no dispositivo de origem.");
      return;
    }
    onOpenBridge(payload);
  }

  return (
    <section className="companion-page" aria-label="Chat Bridge">
      <div className="companion-hero"><button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button><div className="companion-hero-heading"><span className="companion-hero-icon">🔄</span><div><span className="creator-tool-eyebrow">PLATAFORMA · CONTINUIDADE ENTRE DISPOSITIVOS</span><h1>Chat Bridge</h1><p>Leve o contexto de um servidor e canal para outro dispositivo com um link temporário.</p></div></div></div>
      <div className="companion-layout bridge-layout">
        <section className="companion-card bridge-card"><div className="companion-card-title"><div><h2>Enviar para outro dispositivo</h2><p>Crie um link de continuidade a partir do servidor atual.</p></div><span className="bridge-symbol">↗</span></div>{currentServer ? <><div className="bridge-context-preview"><span className="bridge-context-icon">⌂</span><div><strong>{currentServer.name}</strong><small>Servidor selecionado</small></div></div><label className="creator-field-label">Canal de texto<select value={selectedChannel?.id ?? ""} onChange={(event) => setChannelId(event.currentTarget.value)}>{textChannel.map((channel) => <option value={channel.id} key={channel.id}># {channel.name}</option>)}</select></label><button type="button" className="creator-primary-button" onClick={createHandoff} disabled={!selectedChannel}>Criar link de continuidade</button>{shareLink && <div className="bridge-link-box"><textarea readOnly rows={3} value={shareLink} onFocus={(event) => event.currentTarget.select()} /><button type="button" className="creator-secondary-button" onClick={() => void copyLink()}>{copied ? "✓ Copiado" : "Copiar link"}</button></div>}{isLocalOrigin && !window.desktop && <p className="companion-warning">Este site está em localhost. O link web só poderá ser aberto em outros dispositivos quando o site estiver publicado em um domínio acessível por eles. O contexto não inclui credenciais.</p>}</> : <div className="companion-empty"><span>⌂</span><strong>Nenhum servidor selecionado</strong><small>Entre em um servidor antes de criar um link de continuidade.</small></div>}</section>
        <section className="companion-card bridge-card"><div className="companion-card-title"><div><h2>Receber neste dispositivo</h2><p>Cole um link criado em outro computador.</p></div><span className="bridge-symbol">↙</span></div><label className="coach-notes-field">Link ou código de continuidade<textarea value={importValue} onChange={(event) => setImportValue(event.currentTarget.value)} rows={4} maxLength={5000} placeholder="Cole aqui o link projetochat://bridge... ou https://.../?bridge=..." /></label><button type="button" className="creator-primary-button" onClick={importBridge} disabled={!importValue.trim()}>Abrir contexto recebido</button><div className="creator-info-note"><strong>Privacidade e segurança</strong><span>O link contém apenas identificadores do servidor e do canal, nomes para exibição e validade de 24 horas. Ele não contém token de acesso, senha nem dados privados de mensagens. O servidor verifica seu acesso normalmente.</span></div></section>
      </div>
      <p className="companion-feedback" role="status">{feedback}</p>
    </section>
  );
}

export default function CompanionTools(props: CompanionToolsProps) {
  if (props.page === "replay") return <ChatReplay onBack={props.onBack} />;
  if (props.page === "coach") return <ChatCoach userId={props.userId} onBack={props.onBack} />;
  return <ChatBridge currentServer={props.currentServer} onBack={props.onBack} onOpenBridge={props.onOpenBridge} />;
}
