import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";

type CreatorToolPage = "studio" | "director" | "instant-replay";
type RemoteTrackSource = { id: string; userId: string; displayName: string; stream: MediaStream };
type DisplaySource = { id: string; name: string; kind: "screen" | "window"; thumbnail: string; displayId: string };

type CreatorToolsProps = {
  page: CreatorToolPage;
  onBack: () => void;
  callActive: boolean;
  localStream: MediaStream | null;
  remotePeers: RemoteTrackSource[];
};

type StudioRecorder = { label: string; recorder: MediaRecorder; chunks: Blob[]; cleanup: () => void };
type ReplayCluster = { bytes: Uint8Array; timecode: number };

function safeFilePart(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "participante";
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function preferredMimeType(kind: "audio" | "video") {
  const candidates = kind === "audio"
    ? ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"]
    : ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=vp9", "video/webm"];
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
}

/**
 * Prepara uma faixa isolada para o Studio. O microfone local é convertido
 * para mono e duplicado igualmente nos canais esquerdo/direito, evitando
 * gravações em que a voz aparece apenas de um lado. As faixas remotas
 * permanecem inalteradas.
 */
async function prepareStudioRecordingStream(
  sourceId: string,
  audioTracks: MediaStreamTrack[]
): Promise<{ stream: MediaStream; cleanup: () => void }> {
  const inputStream = new MediaStream(audioTracks.map((track) => track.clone()));
  let cleaned = false;
  let context: AudioContext | null = null;
  let outputStream: MediaStream = inputStream;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const tracks = new Set<MediaStreamTrack>([
      ...inputStream.getTracks(),
      ...outputStream.getTracks()
    ]);
    tracks.forEach((track) => track.stop());
    if (context && context.state !== "closed") {
      void context.close().catch(() => undefined);
    }
  };

  if (sourceId !== "local") return { stream: inputStream, cleanup };

  try {
    context = new AudioContext({ latencyHint: "playback" });
    await context.resume();

    const source = context.createMediaStreamSource(inputStream);
    const mono = context.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = "explicit";
    mono.channelInterpretation = "speakers";

    const stereoMerger = context.createChannelMerger(2);
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 2;
    destination.channelCountMode = "explicit";

    source.connect(mono);
    mono.connect(stereoMerger, 0, 0);
    mono.connect(stereoMerger, 0, 1);
    stereoMerger.connect(destination);

    outputStream = destination.stream;
    return { stream: outputStream, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function vintLength(firstByte: number) {
  for (let length = 1, mask = 0x80; length <= 8; length += 1, mask >>= 1) {
    if ((firstByte & mask) !== 0) return length;
  }
  return 0;
}

function readEbmlSize(bytes: Uint8Array, offset: number) {
  if (offset >= bytes.length) return null;
  const length = vintLength(bytes[offset]);
  if (!length || offset + length > bytes.length) return null;
  const marker = 1 << (8 - length);
  let value = bytes[offset] & (marker - 1);
  for (let index = 1; index < length; index += 1) value = value * 256 + bytes[offset + index];
  const unknownValue = (2 ** (7 * length)) - 1;
  return { length, value, unknown: value === unknownValue };
}

function findClusterId(bytes: Uint8Array, from: number) {
  for (let index = Math.max(0, from); index + 4 <= bytes.length; index += 1) {
    if (bytes[index] === 0x1f && bytes[index + 1] === 0x43 && bytes[index + 2] === 0xb6 && bytes[index + 3] === 0x75) return index;
  }
  return -1;
}

function getClusterTimecode(cluster: Uint8Array) {
  const clusterSize = readEbmlSize(cluster, 4);
  if (!clusterSize) return null;
  let offset = 4 + clusterSize.length;
  while (offset < cluster.length) {
    const idLength = vintLength(cluster[offset]);
    if (!idLength || offset + idLength >= cluster.length) return null;
    const isTimecode = idLength === 1 && cluster[offset] === 0xe7;
    const size = readEbmlSize(cluster, offset + idLength);
    if (!size || size.unknown) return null;
    const valueStart = offset + idLength + size.length;
    const valueEnd = valueStart + size.value;
    if (valueEnd > cluster.length) return null;
    if (isTimecode) {
      let timecode = 0;
      for (let index = valueStart; index < valueEnd; index += 1) timecode = timecode * 256 + cluster[index];
      return { value: timecode, valueStart, valueLength: size.value };
    }
    offset = valueEnd;
  }
  return null;
}

function splitWebmChunk(bytes: Uint8Array) {
  const result: ReplayCluster[] = [];
  let position = findClusterId(bytes, 0);
  const header = position >= 0 ? bytes.slice(0, position) : null;
  while (position >= 0 && position + 5 <= bytes.length) {
    const size = readEbmlSize(bytes, position + 4);
    if (!size) break;
    const dataStart = position + 4 + size.length;
    let end = size.unknown ? bytes.length : Math.min(bytes.length, dataStart + size.value);
    if (end <= dataStart) break;
    const nextCluster = findClusterId(bytes, size.unknown ? dataStart : end);
    if (size.unknown && nextCluster > position) end = nextCluster;
    const cluster = bytes.slice(position, end);
    const timecode = getClusterTimecode(cluster);
    if (timecode) result.push({ bytes: cluster, timecode: timecode.value });
    position = end;
    if (position >= bytes.length) break;
    if (bytes[position] !== 0x1f || bytes[position + 1] !== 0x43 || bytes[position + 2] !== 0xb6 || bytes[position + 3] !== 0x75) {
      position = findClusterId(bytes, position);
    }
  }
  return { header, clusters: result };
}

function readEbmlId(bytes: Uint8Array, offset: number) {
  if (offset >= bytes.length) return null;
  const length = vintLength(bytes[offset]);
  if (!length || offset + length > bytes.length) return null;
  let value = 0;
  for (let index = 0; index < length; index += 1) value = value * 256 + bytes[offset + index];
  return { length, value };
}

function prepareReplayHeader(source: Uint8Array, durationMs: number) {
  const header = source.slice();
  let timecodeScale = 1_000_000;
  const segmentId = [0x18, 0x53, 0x80, 0x67];
  let segmentOffset = -1;
  for (let index = 0; index + segmentId.length <= header.length; index += 1) {
    if (segmentId.every((byte, offset) => header[index + offset] === byte)) { segmentOffset = index; break; }
  }
  if (segmentOffset < 0) return header;
  const segmentSize = readEbmlSize(header, segmentOffset + 4);
  if (!segmentSize) return header;
  const firstMarker = 0x80 >> (segmentSize.length - 1);
  header[segmentOffset + 4] = (firstMarker * 2) - 1;
  for (let index = 1; index < segmentSize.length; index += 1) header[segmentOffset + 4 + index] = 0xff;

  let elementOffset = segmentOffset + 4 + segmentSize.length;
  while (elementOffset < header.length) {
    const id = readEbmlId(header, elementOffset);
    if (!id) break;
    const size = readEbmlSize(header, elementOffset + id.length);
    if (!size || size.unknown) break;
    const valueStart = elementOffset + id.length + size.length;
    const valueEnd = valueStart + size.value;
    if (valueEnd > header.length) break;
    if (id.value === 0x1549a966) {
      let infoOffset = valueStart;
      while (infoOffset < valueEnd) {
        const infoId = readEbmlId(header, infoOffset);
        if (!infoId) break;
        const infoSize = readEbmlSize(header, infoOffset + infoId.length);
        if (!infoSize || infoSize.unknown) break;
        const infoValueStart = infoOffset + infoId.length + infoSize.length;
        const infoValueEnd = infoValueStart + infoSize.value;
        if (infoValueEnd > valueEnd) break;
        if (infoId.value === 0x2ad7b1) {
          let scale = 0;
          for (let index = infoValueStart; index < infoValueEnd; index += 1) scale = scale * 256 + header[index];
          if (scale > 0) timecodeScale = scale;
        }
        if (infoId.value === 0x4489 && infoSize.value === 8) {
          const durationUnits = durationMs * 1_000_000 / timecodeScale;
          new DataView(header.buffer, header.byteOffset + infoValueStart, 8).setFloat64(0, durationUnits, false);
        }
        infoOffset = infoValueEnd;
      }
      break;
    }
    elementOffset = valueEnd;
  }
  return header;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function rebaseCluster(clusterBytes: Uint8Array, baseTimecode: number) {
  const bytes = clusterBytes.slice();
  const info = getClusterTimecode(bytes);
  if (!info) return bytes;
  const rebased = Math.max(0, info.value - baseTimecode);
  let value = rebased;
  for (let index = info.valueStart + info.valueLength - 1; index >= info.valueStart; index -= 1) {
    bytes[index] = value & 0xff;
    value = Math.floor(value / 256);
  }
  return bytes;
}

function ChatStudio({ callActive, localStream, remotePeers, onBack }: Pick<CreatorToolsProps, "callActive" | "localStream" | "remotePeers" | "onBack">) {
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [feedback, setFeedback] = useState("Entre em uma chamada para gravar cada participante em uma faixa separada.");
  const [lastExportCount, setLastExportCount] = useState(0);
  const recordersRef = useRef<StudioRecorder[]>([]);
  const startedAtRef = useRef<number | null>(null);
  const participantSignature = useMemo(() => remotePeers.map((peer) => peer.id).sort().join("|"), [remotePeers]);
  const recordedParticipantSignatureRef = useRef("");

  const stopRecording = useCallback((reason?: string) => {
    const recorders = recordersRef.current;
    recordersRef.current = [];
    recorders.forEach(({ recorder, cleanup }) => {
      if (recorder.state !== "inactive") recorder.stop();
      else cleanup();
    });
    setRecording(false);
    setConsentConfirmed(false);
    if (reason) setFeedback(reason);
  }, []);

  useEffect(() => {
    if (recording && !callActive) stopRecording("A chamada terminou. A gravação foi encerrada.");
  }, [callActive, recording, stopRecording]);

  useEffect(() => {
    if (recording && recordedParticipantSignatureRef.current !== participantSignature) {
      stopRecording("A lista de participantes mudou. A gravação foi encerrada para evitar faixas incompletas; solicite novamente a autorização antes de continuar.");
    }
  }, [participantSignature, recording, stopRecording]);

  useEffect(() => () => {
    const recorders = recordersRef.current;
    recordersRef.current = [];
    recorders.forEach(({ recorder, cleanup }) => {
      if (recorder.state !== "inactive") recorder.stop();
      else cleanup();
    });
  }, []);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      if (startedAtRef.current !== null) setRecordingSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [recording]);

  async function startRecording() {
    if (starting || recording) return;
    if (!callActive) {
      setFeedback("Entre em uma chamada antes de iniciar o Chat Studio.");
      return;
    }
    if (!consentConfirmed) {
      setFeedback("Confirme que todos os participantes foram informados e autorizaram a gravação.");
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setFeedback("Este ambiente não oferece suporte à gravação de mídia.");
      return;
    }
    const mimeType = preferredMimeType("audio");
    if (!mimeType) {
      setFeedback("Não foi encontrado um formato de áudio compatível para gravar as faixas.");
      return;
    }

    setStarting(true);
    const sources = [
      ...(localStream ? [{ id: "local", label: "Meu microfone", stream: localStream }] : []),
      ...remotePeers.map((peer) => ({ id: peer.id, label: peer.displayName, stream: peer.stream }))
    ];
    const created: StudioRecorder[] = [];
    try {
      for (const source of sources) {
        const audioTracks = source.stream.getAudioTracks().filter((track) => track.readyState === "live");
        if (audioTracks.length === 0) continue;

        const prepared = await prepareStudioRecordingStream(source.id, audioTracks);
        try {
          const recorder = new MediaRecorder(prepared.stream, { mimeType });
          const item: StudioRecorder = { label: source.label, recorder, chunks: [], cleanup: prepared.cleanup };
          recorder.ondataavailable = (event) => { if (event.data.size > 0) item.chunks.push(event.data); };
          recorder.onstop = () => {
            if (item.chunks.length > 0) {
              const blob = new Blob(item.chunks, { type: mimeType });
              const suffix = new Date().toISOString().replace(/[:.]/g, "-");
              downloadBlob(blob, `chat-studio-${safeFilePart(item.label)}-${suffix}.webm`);
            }
            item.cleanup();
          };
          recorder.onerror = () => setFeedback(`Ocorreu um erro ao gravar a faixa de ${item.label}.`);
          recorder.start(1000);
          created.push(item);
        } catch (error) {
          prepared.cleanup();
          throw error;
        }
      }

      if (created.length === 0) {
        setFeedback("Nenhuma faixa de áudio ativa foi encontrada na chamada.");
        return;
      }
      recordersRef.current = created;
      recordedParticipantSignatureRef.current = participantSignature;
      startedAtRef.current = Date.now();
      setRecordingSeconds(0);
      setLastExportCount(created.length);
      setRecording(true);
      setFeedback(`${created.length} faixa(s) gravando localmente. O microfone local será exportado centralizado em estéreo; os arquivos serão baixados separadamente ao parar.`);
    } catch (error) {
      created.forEach(({ recorder, cleanup }) => {
        if (recorder.state !== "inactive") recorder.stop();
        else cleanup();
      });
      setFeedback(error instanceof Error ? `Não foi possível iniciar todas as faixas: ${error.message}` : "Não foi possível iniciar a gravação.");
    } finally {
      setStarting(false);
    }
  }

  const participants = [
    { id: "local", label: "Você · microfone local", hasAudio: Boolean(localStream?.getAudioTracks().length) },
    ...remotePeers.map((peer) => ({ id: peer.id, label: peer.displayName, hasAudio: peer.stream.getAudioTracks().length > 0 }))
  ];

  return (
    <section className="creator-tool-page" aria-label="Chat Studio">
      <div className="creator-tool-hero creator-studio-hero">
        <button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button>
        <div className="creator-tool-hero-icon">🎙️</div>
        <div><span className="creator-tool-eyebrow">CRIATIVIDADE · GRAVAÇÃO MULTIFAIXA</span><h1>Chat Studio</h1><p>Grave o áudio da chamada em arquivos separados para editar depois no seu editor favorito.</p></div>
      </div>
      <div className="creator-tool-grid">
        <section className="creator-tool-card creator-tool-main-card">
          <div className="creator-tool-card-heading"><div><h2>{recording ? "Gravação em andamento" : "Sessão de gravação"}</h2><p>{callActive ? "A chamada está ativa. Cada participante terá sua própria faixa." : "A gravação só fica disponível durante uma chamada."}</p></div><span className={`creator-tool-live-pill ${recording ? "is-live" : ""}`}><i />{recording ? "GRAVANDO" : callActive ? "PRONTO" : "OFFLINE"}</span></div>
          <div className="creator-studio-timer">{String(Math.floor(recordingSeconds / 60)).padStart(2, "0")}:{String(recordingSeconds % 60).padStart(2, "0")}</div>
          <div className="creator-track-list">
            {participants.map((participant) => <div className="creator-track-row" key={participant.id}><span className="creator-track-wave">▥</span><span className="creator-track-name">{participant.label}</span><span className={`creator-track-state ${recording ? "recording" : ""}`}>{recording ? "Capturando" : participant.hasAudio ? "Faixa disponível" : "Sem áudio ativo"}</span></div>)}
            {participants.length === 0 && <p className="creator-empty-note">Aguardando participantes.</p>}
          </div>
          <div className="creator-tool-actions">
            {!recording ? <button type="button" className="creator-primary-button" onClick={() => void startRecording()} disabled={!callActive || starting}>{starting ? "Preparando faixas..." : "● Iniciar gravação"}</button> : <button type="button" className="creator-danger-button" onClick={() => stopRecording("Gravação finalizada. As faixas separadas foram enviadas para download.")}>■ Parar e exportar faixas</button>}
            {recording && <span className="creator-muted-label">{lastExportCount} faixa(s) · somente neste computador</span>}
          </div>
          <p className="creator-tool-feedback" role="status">{feedback}</p>
        </section>
        <aside className="creator-tool-card creator-tool-side-card">
          <h2>Antes de gravar</h2>
          <p>Informe todos na chamada e obtenha a autorização de cada participante antes de iniciar. A gravação não é enviada ao servidor.</p>
          <label className="creator-consent-check"><input type="checkbox" checked={consentConfirmed} onChange={(event: ChangeEvent<HTMLInputElement>) => setConsentConfirmed(event.currentTarget.checked)} disabled={recording} /><span>Confirmo que todos os participantes foram informados e autorizaram a gravação.</span></label>
          <div className="creator-info-note"><strong>Como funciona</strong><span>O microfone local e o áudio recebido de cada participante são gravados em arquivos WebM separados. A faixa de áudio do sistema/jogo não é incluída.</span></div>
          <div className="creator-info-note"><strong>Privacidade</strong><span>Os arquivos são gerados localmente e baixados no seu computador. Nenhuma faixa é enviada automaticamente ao Projeto Chat.</span></div>
        </aside>
      </div>
    </section>
  );
}

function base64Digest(bytes: ArrayBuffer) {
  const array = new Uint8Array(bytes);
  let binary = "";
  for (const byte of array) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function obsAuthentication(password: string, salt: string, challenge: string) {
  const encoder = new TextEncoder();
  const secretDigest = await crypto.subtle.digest("SHA-256", encoder.encode(password + salt));
  const secret = base64Digest(secretDigest);
  const authDigest = await crypto.subtle.digest("SHA-256", encoder.encode(secret + challenge));
  return base64Digest(authDigest);
}

type ObsScene = { sceneName: string; sceneIndex: number };

type ObsRequest = { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timeout: number };

function ChatDirector({ onBack }: Pick<CreatorToolsProps, "onBack">) {
  const [url, setUrl] = useState("ws://127.0.0.1:4455");
  const [password, setPassword] = useState("");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [feedback, setFeedback] = useState("Ative o servidor WebSocket do OBS Studio para conectar.");
  const [scenes, setScenes] = useState<ObsScene[]>([]);
  const [currentScene, setCurrentScene] = useState("");
  const [recording, setRecording] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const pendingRef = useRef<Map<string, ObsRequest>>(new Map());
  const connectedRef = useRef(false);
  const requestIdRef = useRef(0);

  const rejectPending = useCallback((message: string) => {
    for (const [id, item] of pendingRef.current) {
      window.clearTimeout(item.timeout);
      item.reject(new Error(message));
      pendingRef.current.delete(id);
    }
  }, []);

  const disconnect = useCallback((message = "Conexão com o OBS encerrada.") => {
    const socket = socketRef.current;
    socketRef.current = null;
    connectedRef.current = false;
    setConnected(false);
    setConnecting(false);
    setScenes([]);
    setCurrentScene("");
    setRecording(false);
    rejectPending(message);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  }, [rejectPending]);

  useEffect(() => () => disconnect("Página do Director fechada."), [disconnect]);

  const sendRequest = useCallback((requestType: string, requestData: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || !connectedRef.current) {
      reject(new Error("Conecte ao OBS antes de enviar comandos."));
      return;
    }
    const requestId = `pc-${Date.now()}-${++requestIdRef.current}`;
    const timeout = window.setTimeout(() => {
      pendingRef.current.delete(requestId);
      reject(new Error(`O OBS não respondeu ao comando ${requestType}.`));
    }, 8_000);
    pendingRef.current.set(requestId, { resolve, reject, timeout });
    socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
  }), []);

  const refreshObsState = useCallback(async () => {
    try {
      const sceneResult = await sendRequest("GetSceneList");
      const sceneList = Array.isArray(sceneResult.scenes) ? sceneResult.scenes as ObsScene[] : [];
      setScenes(sceneList);
      setCurrentScene(typeof sceneResult.currentProgramSceneName === "string" ? sceneResult.currentProgramSceneName : "");
      const recordResult = await sendRequest("GetRecordStatus");
      setRecording(recordResult.outputActive === true);
      setFeedback("Conectado ao OBS. Cenas e estado da gravação atualizados.");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível consultar o OBS.");
    }
  }, [sendRequest]);

  async function connect() {
    if (connecting || connected) return;
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") throw new Error("Use um endereço ws:// ou wss://.");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Endereço WebSocket inválido.");
      return;
    }
    setConnecting(true);
    setFeedback("Conectando ao OBS Studio...");
    const socket = new WebSocket(parsed.toString());
    socketRef.current = socket;

    socket.onopen = () => setFeedback("WebSocket aberto. Aguardando identificação do OBS...");
    socket.onmessage = (event) => {
      let message: { op?: number; d?: Record<string, unknown> };
      try { message = JSON.parse(String(event.data)) as { op?: number; d?: Record<string, unknown> }; }
      catch { setFeedback("O OBS enviou uma mensagem inválida."); return; }
      if (message.op === 0 && message.d) {
        const authentication = message.d.authentication as { salt?: string; challenge?: string } | undefined;
        const finishIdentify = async () => {
          const identifyData: Record<string, unknown> = { rpcVersion: Math.min(1, Number(message.d?.rpcVersion ?? 1)), eventSubscriptions: 4 | 64 };
          if (authentication?.salt && authentication.challenge) {
            if (!password) throw new Error("O OBS exige uma senha WebSocket. Informe a senha configurada no OBS.");
            identifyData.authentication = await obsAuthentication(password, authentication.salt, authentication.challenge);
          }
          if (socket.readyState !== WebSocket.OPEN) return;
          socket.send(JSON.stringify({ op: 1, d: identifyData }));
        };
        void finishIdentify().catch((error) => { setFeedback(error instanceof Error ? error.message : "Falha na autenticação do OBS."); disconnect("Falha na autenticação do OBS."); });
        return;
      }
      if (message.op === 2) {
        connectedRef.current = true;
        setConnected(true);
        setConnecting(false);
        setFeedback("Autenticado no OBS Studio.");
        void refreshObsState();
        return;
      }
      if (message.op === 7 && message.d && typeof message.d.requestId === "string") {
        const pending = pendingRef.current.get(message.d.requestId);
        if (!pending) return;
        pendingRef.current.delete(message.d.requestId);
        window.clearTimeout(pending.timeout);
        const status = message.d.requestStatus as { result?: boolean; comment?: string } | undefined;
        if (status?.result === false) pending.reject(new Error(status.comment || "O OBS recusou o comando."));
        else pending.resolve((message.d.responseData ?? {}) as Record<string, unknown>);
      }
      if (message.op === 5 && message.d?.eventType === "RecordStateChanged") {
        const state = message.d.eventData as { outputActive?: boolean } | undefined;
        setRecording(state?.outputActive === true);
      }
      if (message.op === 5 && message.d?.eventType === "CurrentProgramSceneChanged") {
        const state = message.d.eventData as { currentProgramSceneName?: string } | undefined;
        if (typeof state?.currentProgramSceneName === "string") setCurrentScene(state.currentProgramSceneName);
      }
    };
    socket.onerror = () => setFeedback("Não foi possível alcançar o OBS. Confira se o WebSocket está ativado e se a porta está correta.");
    socket.onclose = () => {
      if (socketRef.current === socket) {
        socketRef.current = null;
        connectedRef.current = false;
        setConnected(false);
        setConnecting(false);
        setScenes([]);
        setCurrentScene("");
        setRecording(false);
        rejectPending("Conexão com o OBS encerrada.");
      }
    };
  }

  async function chooseScene(sceneName: string) {
    try {
      await sendRequest("SetCurrentProgramScene", { sceneName });
      setCurrentScene(sceneName);
      setFeedback(`Cena alterada para ${sceneName}.`);
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Não foi possível trocar a cena."); }
  }

  async function toggleRecording() {
    try {
      if (recording) {
        await sendRequest("StopRecord");
        setRecording(false);
        setFeedback("Gravação do OBS encerrada.");
      } else {
        await sendRequest("StartRecord");
        setRecording(true);
        setFeedback("Gravação do OBS iniciada.");
      }
      await refreshObsState();
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Não foi possível alterar a gravação do OBS."); }
  }

  return (
    <section className="creator-tool-page" aria-label="Chat Director">
      <div className="creator-tool-hero creator-director-hero"><button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button><div className="creator-tool-hero-icon">🎬</div><div><span className="creator-tool-eyebrow">CRIATIVIDADE · PRODUÇÃO</span><h1>Chat Director</h1><p>Controle cenas e gravações do OBS Studio diretamente pelo Projeto Chat.</p></div></div>
      <div className="creator-tool-grid">
        <section className="creator-tool-card creator-tool-main-card">
          <div className="creator-tool-card-heading"><div><h2>Conexão com OBS Studio</h2><p>Integração local via OBS WebSocket 5.x. A senha não é salva pelo Projeto Chat.</p></div><span className={`creator-tool-live-pill ${connected ? "is-live" : ""}`}><i />{connected ? "CONECTADO" : connecting ? "CONECTANDO" : "DESCONECTADO"}</span></div>
          <label className="creator-field-label">Endereço WebSocket<input value={url} onChange={(event: ChangeEvent<HTMLInputElement>) => setUrl(event.currentTarget.value)} disabled={connected || connecting} spellCheck={false} placeholder="ws://127.0.0.1:4455" /></label>
          <label className="creator-field-label">Senha WebSocket do OBS <span>(deixe vazio se a autenticação estiver desativada)</span><input type="password" value={password} onChange={(event: ChangeEvent<HTMLInputElement>) => setPassword(event.currentTarget.value)} disabled={connected || connecting} autoComplete="off" placeholder="Senha configurada no OBS" /></label>
          <div className="creator-tool-actions">{connected ? <button className="creator-danger-button" type="button" onClick={() => disconnect()}>Desconectar OBS</button> : <button className="creator-primary-button" type="button" onClick={() => void connect()} disabled={connecting}>Conectar ao OBS</button>}{connected && <button className="creator-secondary-button" type="button" onClick={() => void refreshObsState()}>↻ Atualizar cenas</button>}</div>
          <p className="creator-tool-feedback" role="status">{feedback}</p>
        </section>
        <aside className="creator-tool-card creator-tool-side-card">
          <h2>Controles de produção</h2>
          <div className="creator-info-note"><strong>Cena atual</strong><span>{connected ? currentScene || "Nenhuma cena ativa informada" : "Conecte ao OBS para consultar a cena."}</span></div>
          <label className="creator-field-label">Trocar cena<select value={currentScene} onChange={(event: ChangeEvent<HTMLSelectElement>) => void chooseScene(event.currentTarget.value)} disabled={!connected || scenes.length === 0}><option value="">Selecione uma cena</option>{scenes.map((scene) => <option key={scene.sceneName} value={scene.sceneName}>{scene.sceneName}</option>)}</select></label>
          <div className="creator-info-note"><strong>{recording ? "Gravação ativa no OBS" : "Gravação do OBS parada"}</strong><span>Este controle inicia ou encerra a gravação configurada dentro do OBS. O arquivo é salvo pelo próprio OBS no destino definido nas configurações dele.</span></div>
          <button className={recording ? "creator-danger-button" : "creator-primary-button"} type="button" onClick={() => void toggleRecording()} disabled={!connected}>{recording ? "■ Parar gravação do OBS" : "● Iniciar gravação no OBS"}</button>
          <p className="creator-small-hint">No OBS, habilite Ferramentas → Configurações do servidor WebSocket e mantenha a porta 4455 (padrão).</p>
        </aside>
      </div>
    </section>
  );
}

function ChatInstantReplay({ onBack }: Pick<CreatorToolsProps, "onBack">) {
  const [sources, setSources] = useState<DisplaySource[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [loadingSources, setLoadingSources] = useState(false);
  const [bufferSeconds, setBufferSeconds] = useState<30 | 60>(30);
  const [includeMicrophone, setIncludeMicrophone] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [bufferedSeconds, setBufferedSeconds] = useState(0);
  const [feedback, setFeedback] = useState("Selecione uma tela ou janela para ativar o buffer local.");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const microphoneStreamRef = useRef<MediaStream | null>(null);
  const headerRef = useRef<Uint8Array | null>(null);
  const clustersRef = useRef<ReplayCluster[]>([]);
  const processingRef = useRef<Promise<void>>(Promise.resolve());
  const pendingBytesRef = useRef<Uint8Array | null>(null);
  const timerRef = useRef<number | null>(null);
  const saveOnStopRef = useRef(false);
  const maxDurationRef = useRef(30_000);
  maxDurationRef.current = bufferSeconds * 1000;

  const loadSources = useCallback(async () => {
    if (!window.desktop?.getDisplaySources) {
      setFeedback("O Chat Instant Replay está disponível na versão Windows do Projeto Chat.");
      return;
    }
    setLoadingSources(true);
    try {
      const list = await window.desktop.getDisplaySources();
      setSources(list);
      setSourceId((current) => list.some((source) => source.id === current) ? current : list[0]?.id ?? "");
      setFeedback(list.length ? `${list.length} tela(s) ou janela(s) encontrada(s).` : "Nenhuma tela ou janela disponível.");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível listar as telas.");
    } finally { setLoadingSources(false); }
  }, []);

  useEffect(() => { void loadSources(); }, [loadSources]);

  const cleanCapture = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    screenStreamRef.current?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    microphoneStreamRef.current = null;
    recorderRef.current = null;
    setCapturing(false);
    setBufferedSeconds(0);
  }, []);

  const finalizeReplay = useCallback(async () => {
    await processingRef.current.catch(() => undefined);
    const clusters = clustersRef.current;
    const header = headerRef.current;
    if (!header || clusters.length === 0) {
      setFeedback("O buffer ainda não contém um trecho WebM completo. Tente novamente após alguns segundos.");
      cleanCapture();
      return;
    }
    const firstTimecode = clusters[0].timecode;
    const lastTimecode = clusters[clusters.length - 1].timecode;
    const durationMs = Math.max(1_000, lastTimecode - firstTimecode + 1_000);
    const replayHeader = prepareReplayHeader(header, durationMs);
    const rebased = clusters.map((cluster) => rebaseCluster(cluster.bytes, firstTimecode));
    const blob = new Blob([toArrayBuffer(replayHeader), ...rebased.map(toArrayBuffer)], { type: "video/webm" });
    if (blob.size === 0) {
      setFeedback("Não foi possível gerar o arquivo do replay.");
      cleanCapture();
      return;
    }
    const date = new Date().toISOString().replace(/[:.]/g, "-");
    downloadBlob(blob, `chat-instant-replay-${bufferSeconds}s-${date}.webm`);
    setFeedback(`Replay exportado (${Math.min(bufferSeconds, Math.max(1, Math.round(durationMs / 1000)))}s aproximados). Arquivo WebM baixado no computador.`);
    cleanCapture();
  }, [bufferSeconds, bufferedSeconds, cleanCapture]);

  const stopCapture = useCallback((save: boolean) => {
    saveOnStopRef.current = save;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else if (save) {
      void finalizeReplay();
    } else {
      cleanCapture();
      setFeedback("Buffer desativado.");
    }
  }, [cleanCapture, finalizeReplay]);

  useEffect(() => () => {
    const recorder = recorderRef.current;
    saveOnStopRef.current = false;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    cleanCapture();
  }, [cleanCapture]);

  async function startCapture() {
    if (capturing) return;
    if (!window.desktop?.selectDisplaySource || !window.desktop?.getDisplaySources) {
      setFeedback("A captura de tela do Instant Replay requer o aplicativo Windows do Projeto Chat.");
      return;
    }
    if (!sourceId) {
      setFeedback("Selecione uma tela ou janela primeiro.");
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setFeedback("Este ambiente não oferece suporte à gravação de mídia.");
      return;
    }
    const mimeType = preferredMimeType("video");
    if (!mimeType) {
      setFeedback("Este ambiente não oferece suporte ao formato WebM necessário para o replay.");
      return;
    }
    try {
      setFeedback("Preparando captura da tela...");
      const selected = await window.desktop.selectDisplaySource(sourceId);
      if (!selected) throw new Error("A tela selecionada mudou. Atualize a lista e escolha novamente.");
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 60 } }, audio: false });
      screenStreamRef.current = screen;
      let microphone: MediaStream | null = null;
      if (includeMicrophone) {
        microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        microphoneStreamRef.current = microphone;
      }
      const combined = new MediaStream([...screen.getVideoTracks(), ...(microphone?.getAudioTracks() ?? [])]);
      const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 5_000_000 });
      headerRef.current = null;
      clustersRef.current = [];
      pendingBytesRef.current = null;
      processingRef.current = Promise.resolve();
      saveOnStopRef.current = false;
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size <= 0) return;
        processingRef.current = processingRef.current.then(async () => {
          const fresh = new Uint8Array(await event.data.arrayBuffer());
          const pending = pendingBytesRef.current;
          const bytes = pending ? new Uint8Array([...pending, ...fresh]) : fresh;
          const parsed = splitWebmChunk(bytes);
          if (parsed.header && !headerRef.current) headerRef.current = parsed.header;
          if (parsed.clusters.length) {
            clustersRef.current.push(...parsed.clusters);
            const newest = clustersRef.current[clustersRef.current.length - 1].timecode;
            const cutoff = newest - maxDurationRef.current;
            clustersRef.current = clustersRef.current.filter((cluster) => cluster.timecode >= cutoff);
            pendingBytesRef.current = null;
          } else {
            pendingBytesRef.current = bytes;
          }
          if (clustersRef.current.length > 0) {
            const first = clustersRef.current[0].timecode;
            const last = clustersRef.current[clustersRef.current.length - 1].timecode;
            setBufferedSeconds(Math.min(bufferSeconds, Math.max(1, Math.ceil((last - first + 1000) / 1000))));
          }
        }).catch((error) => setFeedback(error instanceof Error ? error.message : "Falha ao processar o buffer de vídeo."));
      };
      recorder.onerror = () => {
        setFeedback("A captura encontrou um erro. O buffer foi encerrado.");
        stopCapture(false);
      };
      recorder.onstop = () => {
        void processingRef.current.then(() => {
          if (saveOnStopRef.current) return finalizeReplay();
          cleanCapture();
          setFeedback("Buffer desativado.");
          return undefined;
        });
      };
      screen.getVideoTracks()[0].onended = () => stopCapture(false);
      recorder.start(1000);
      setCapturing(true);
      setBufferedSeconds(0);
      setFeedback(`Buffer local ativo: mantendo os últimos ${bufferSeconds} segundos da captura. O áudio do sistema/jogo não é capturado${includeMicrophone ? "; seu microfone está incluído" : ""}.`);
      timerRef.current = window.setInterval(() => {
        const clusters = clustersRef.current;
        if (clusters.length > 0) {
          const duration = clusters[clusters.length - 1].timecode - clusters[0].timecode + 1000;
          setBufferedSeconds(Math.min(bufferSeconds, Math.max(1, Math.ceil(duration / 1000))));
        }
      }, 500);
    } catch (error) {
      cleanCapture();
      setFeedback(error instanceof Error ? `Não foi possível ativar o Instant Replay: ${error.message}` : "Não foi possível ativar a captura.");
    }
  }

  const selectedSource = sources.find((source) => source.id === sourceId);

  return (
    <section className="creator-tool-page" aria-label="Chat Instant Replay">
      <div className="creator-tool-hero creator-replay-hero"><button type="button" className="creator-back-button" onClick={onBack}>← Voltar ao Hub</button><div className="creator-tool-hero-icon">⏪</div><div><span className="creator-tool-eyebrow">CRIATIVIDADE · CLIPES RÁPIDOS</span><h1>Chat Instant Replay</h1><p>Ative um buffer circular local e salve os últimos momentos da tela em um arquivo WebM.</p></div></div>
      <div className="creator-tool-grid">
        <section className="creator-tool-card creator-tool-main-card">
          <div className="creator-tool-card-heading"><div><h2>Buffer de captura</h2><p>O buffer fica na memória deste computador e não é transmitido aos seus amigos.</p></div><span className={`creator-tool-live-pill ${capturing ? "is-live" : ""}`}><i />{capturing ? "BUFFER ATIVO" : "DESATIVADO"}</span></div>
          <label className="creator-field-label">Tela ou janela<select value={sourceId} onChange={(event: ChangeEvent<HTMLSelectElement>) => setSourceId(event.currentTarget.value)} disabled={capturing}><option value="">Selecione uma fonte</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.kind === "screen" ? "Tela" : "Janela"} · {source.name}</option>)}</select></label>
          <div className="creator-source-summary"><span className="creator-source-preview">{selectedSource?.kind === "screen" ? "▣" : "▤"}</span><span>{selectedSource?.name ?? "Nenhuma fonte selecionada"}</span><button type="button" className="creator-text-button" onClick={() => void loadSources()} disabled={loadingSources || capturing}>{loadingSources ? "Atualizando..." : "↻ Atualizar"}</button></div>
          <div className="creator-option-row"><div><strong>Duração do buffer</strong><small>Quanto tempo recente ficará disponível para salvar.</small></div><div className="creator-segmented"><button type="button" className={bufferSeconds === 30 ? "active" : ""} onClick={() => setBufferSeconds(30)} disabled={capturing}>30 s</button><button type="button" className={bufferSeconds === 60 ? "active" : ""} onClick={() => setBufferSeconds(60)} disabled={capturing}>60 s</button></div></div>
          <label className="creator-consent-check"><input type="checkbox" checked={includeMicrophone} onChange={(event: ChangeEvent<HTMLInputElement>) => setIncludeMicrophone(event.currentTarget.checked)} disabled={capturing} /><span>Incluir meu microfone (o Windows pedirá permissão).</span></label>
          <div className="creator-buffer-meter"><div><span>Buffer disponível</span><strong>{bufferedSeconds}s / {bufferSeconds}s</strong></div><div className="creator-buffer-track"><i style={{ width: `${Math.min(100, bufferedSeconds / bufferSeconds * 100)}%` }} /></div></div>
          <div className="creator-tool-actions">{!capturing ? <button type="button" className="creator-primary-button" onClick={() => void startCapture()} disabled={!sourceId || loadingSources}>● Ativar Instant Replay</button> : <><button type="button" className="creator-primary-button" onClick={() => stopCapture(true)} disabled={bufferedSeconds < 3}>↧ Salvar replay</button><button type="button" className="creator-danger-button" onClick={() => stopCapture(false)}>■ Desativar buffer</button></>}</div>
          <p className="creator-tool-feedback" role="status">{feedback}</p>
        </section>
        <aside className="creator-tool-card creator-tool-side-card">
          <h2>O que será capturado?</h2>
          <div className="creator-info-note"><strong>Imagem da tela ou janela</strong><span>O vídeo é capturado localmente a até 30 FPS e exportado em WebM.</span></div>
          <div className="creator-info-note"><strong>Microfone opcional</strong><span>Você pode incluir sua própria voz, se autorizar o acesso ao microfone.</span></div>
          <div className="creator-info-note"><strong>Áudio do jogo/sistema</strong><span>Não é capturado nesta versão. O Electron está configurado para não capturar a mistura geral do Windows e evitar vazamento de áudio de outros aplicativos.</span></div>
          <p className="creator-small-hint">Use somente para capturar conteúdo que você tem direito de gravar. O buffer é apagado da memória ao salvar ou desativar.</p>
        </aside>
      </div>
    </section>
  );
}

export default function CreatorTools(props: CreatorToolsProps) {
  if (props.page === "studio") return <ChatStudio callActive={props.callActive} localStream={props.localStream} remotePeers={props.remotePeers} onBack={props.onBack} />;
  if (props.page === "director") return <ChatDirector onBack={props.onBack} />;
  return <ChatInstantReplay onBack={props.onBack} />;
}
