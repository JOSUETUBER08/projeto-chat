import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import { createPortal } from "react-dom";
import ChatHub from "./features/ChatHub";
import CreatorTools from "./features/CreatorTools";
import CompanionTools, { decodeBridgePayload, type BridgePayload, type CompanionPage } from "./features/CompanionTools";
import { io, type Socket } from "socket.io-client";
import { loadRnnoise, RnnoiseWorkletNode, NoiseGateWorkletNode } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorkletPath from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import noiseGateWorkletPath from "@sapphi-red/web-noise-suppressor/noiseGateWorklet.js?url";
import rnnoiseWasmPath from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseWasmSimdPath from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import {
  MAX_ATTACHMENTS,
  MAX_FILE_SIZE_BYTES,
  MAX_MESSAGE_LENGTH,
  type ChatAttachment,
  type ChatMessage,
  type DesktopDisplaySource
} from "@projeto-chat/shared";

const DEFAULT_SERVER_URL = import.meta.env.VITE_SERVER_URL || (import.meta.env.DEV ? "http://localhost:3001" : "https://projeto-chat-api.onrender.com");
function getServerUrl() {
  try {
    return (localStorage.getItem("projeto-chat-server-url") || DEFAULT_SERVER_URL).trim().replace(/\/+$/, "");
  } catch {
    return DEFAULT_SERVER_URL.replace(/\/+$/, "");
  }
}

function describeFetchFailure(error: unknown, serverUrl = getServerUrl()) {
  if (error instanceof TypeError || (error instanceof Error && /failed to fetch|networkerror|load failed/i.test(error.message))) {
    return `Não foi possível alcançar ${serverUrl}. Confirme o endereço público do Projeto Chat, a conexão com a internet e se o domínio está com HTTPS configurado.`;
  }
  return error instanceof Error ? error.message : "Falha de comunicação com o servidor.";
}
const DISPLAY_NAME = "Visitante";
const soundFiles: Record<SoundKey, string> = {
  messageReceived: "./sounds/message-received.mp3",
  downloadComplete: "./sounds/download-complete.mp3",
  incomingCall: "./sounds/incoming-call.mp3",
  joinedCall: "./sounds/joined-call.mp3",
  endedCall: "./sounds/ended-call.mp3",
  microphoneOn: "./sounds/microphone-on.mp3",
  microphoneOff: "./sounds/microphone-off.mp3",
  headphoneToggle: "./sounds/headphone-toggle.mp3?pc-audio=0.25.0-preview",
  screenShareStarted: "./sounds/screen-share-started.mp3",
  screenShareEnded: "./sounds/screen-share-ended.mp3"
};
const defaultSettings: AppSettings = {
  displayName: DISPLAY_NAME,
  theme: "dark",
  soundsEnabled: true,
  soundVolume: 0.65,
  microphoneOnEntry: true,
  microphoneDeviceId: "",
  cameraDeviceId: "",
  cameraResolution: "720p",
  noiseSuppressionLevel: 70,
  mouseClickReduction: true,
  echoCancellation: true,
  autoGainControl: true,
  pushToTalkEnabled: false,
  pushToTalkKey: "Space",
  screenShareQuality: "1080p",
  screenShareFrameRate: 30,
  shareSystemAudio: false,
  microphoneVolume: 100,
  headphoneVolume: 100,
  transmissionVolume: 100,
  transmissionMuted: false,
  speakingIndicatorColor: "#49d493"
};

function readSettings(): AppSettings {
  try {
    const stored = localStorage.getItem("projeto-chat-settings");
    if (!stored) return defaultSettings;
    const parsed = JSON.parse(stored) as Partial<AppSettings>;
    return {
      ...defaultSettings,
      ...parsed,
      soundsEnabled: typeof parsed.soundsEnabled === "boolean" ? parsed.soundsEnabled : defaultSettings.soundsEnabled,
      theme: parsed.theme === "light" || parsed.theme === "darker" ? parsed.theme : "dark",
      displayName: typeof parsed.displayName === "string" && parsed.displayName.trim() ? parsed.displayName.trim().slice(0, 32) : DISPLAY_NAME,
      soundVolume: typeof parsed.soundVolume === "number" ? Math.max(0, Math.min(1, parsed.soundVolume)) : defaultSettings.soundVolume,
      noiseSuppressionLevel: typeof parsed.noiseSuppressionLevel === "number" ? Math.max(0, Math.min(100, parsed.noiseSuppressionLevel)) : defaultSettings.noiseSuppressionLevel,
      cameraResolution: parsed.cameraResolution === "1080p" ? "1080p" : "720p",
      screenShareQuality: parsed.screenShareQuality === "720p" || parsed.screenShareQuality === "1440p" || parsed.screenShareQuality === "2160p" ? parsed.screenShareQuality : "1080p",
      screenShareFrameRate: [15, 30, 60, 90, 120, 144, 165, 200].includes(Number(parsed.screenShareFrameRate)) ? Number(parsed.screenShareFrameRate) as AppSettings["screenShareFrameRate"] : 30,
      shareSystemAudio: typeof parsed.shareSystemAudio === "boolean" ? parsed.shareSystemAudio : false,
      microphoneVolume: typeof parsed.microphoneVolume === "number" ? Math.max(0, Math.min(300, parsed.microphoneVolume)) : defaultSettings.microphoneVolume,
      headphoneVolume: typeof parsed.headphoneVolume === "number" ? Math.max(0, Math.min(300, parsed.headphoneVolume)) : defaultSettings.headphoneVolume,
      transmissionVolume: typeof parsed.transmissionVolume === "number" ? Math.max(0, Math.min(300, parsed.transmissionVolume)) : defaultSettings.transmissionVolume,
      transmissionMuted: typeof parsed.transmissionMuted === "boolean" ? parsed.transmissionMuted : defaultSettings.transmissionMuted,
      speakingIndicatorColor: typeof parsed.speakingIndicatorColor === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.speakingIndicatorColor) ? parsed.speakingIndicatorColor.toLowerCase() : defaultSettings.speakingIndicatorColor,
      mouseClickReduction: typeof parsed.mouseClickReduction === "boolean" ? parsed.mouseClickReduction : defaultSettings.mouseClickReduction,
      echoCancellation: typeof parsed.echoCancellation === "boolean" ? parsed.echoCancellation : defaultSettings.echoCancellation,
      autoGainControl: typeof parsed.autoGainControl === "boolean" ? parsed.autoGainControl : defaultSettings.autoGainControl,
      pushToTalkEnabled: typeof parsed.pushToTalkEnabled === "boolean" ? parsed.pushToTalkEnabled : defaultSettings.pushToTalkEnabled,
      pushToTalkKey: typeof parsed.pushToTalkKey === "string" && parsed.pushToTalkKey.length <= 40 ? parsed.pushToTalkKey : defaultSettings.pushToTalkKey
    };
  } catch {
    return defaultSettings;
  }
}

type CallMode = "audio" | "video";
type CallQuality = { level: "checking" | "excellent" | "good" | "poor"; label: string; detail: string };
type AppTheme = "light" | "dark" | "darker";
type Page = "chat" | "screen" | "settings" | "hub" | "studio" | "director" | "instantReplay" | "replay" | "coach" | "bridge";
type SoundKey = "messageReceived" | "downloadComplete" | "incomingCall" | "joinedCall" | "endedCall" | "microphoneOn" | "microphoneOff" | "headphoneToggle" | "screenShareStarted" | "screenShareEnded";
type AppSettings = {
  displayName: string;
  theme: AppTheme;
  soundsEnabled: boolean;
  soundVolume: number;
  microphoneOnEntry: boolean;
  microphoneDeviceId: string;
  cameraDeviceId: string;
  cameraResolution: "720p" | "1080p";
  noiseSuppressionLevel: number;
  mouseClickReduction: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  pushToTalkEnabled: boolean;
  pushToTalkKey: string;
  screenShareQuality: "720p" | "1080p" | "1440p" | "2160p";
  screenShareFrameRate: 15 | 30 | 60 | 90 | 120 | 144 | 165 | 200;
  shareSystemAudio: boolean;
  microphoneVolume: number;
  headphoneVolume: number;
  transmissionVolume: number;
  transmissionMuted: boolean;
  speakingIndicatorColor: string;
};
function hasReceivingVideo(stream: MediaStream | null | undefined) {
  return Boolean(stream?.getVideoTracks().some((track) =>
    track.readyState === "live" && track.enabled && !track.muted
  ));
}

function clampMixerVolume(value: number) {
  return Math.max(0, Math.min(300, Math.round(Number.isFinite(value) ? value : 100)));
}

const screenSharePresets: Array<{ id: string; label: string; description: string; quality: AppSettings["screenShareQuality"]; frameRate: AppSettings["screenShareFrameRate"] }> = [
  { id: "economy", label: "Econômico", description: "720p · 30 FPS", quality: "720p", frameRate: 30 },
  { id: "balanced", label: "Equilibrado", description: "1080p · 60 FPS", quality: "1080p", frameRate: 60 },
  { id: "smooth", label: "Fluido", description: "1080p · 144 FPS", quality: "1080p", frameRate: 144 },
  { id: "ultra", label: "Ultra HD", description: "4K · 60 FPS", quality: "2160p", frameRate: 60 },
  { id: "extreme", label: "Extremo (experimental)", description: "4K · até 200 FPS", quality: "2160p", frameRate: 200 }
];

type Account = { id: string; username: string; displayName: string; friendCode: string; status: "online" | "idle" | "dnd" | "invisible"; avatarData?: string; bio?: string; bannerData?: string; createdAt?: string; online: boolean };
type FriendRequest = { id: string; createdAt: string; user: Account | null };
type ServerCategory = { id: string; name: string; type: "text" | "voice"; createdAt: string };
type ServerChannel = { id: string; name: string; type: "text" | "voice"; categoryId?: string; topic?: string; status?: string; stageMode?: boolean; temporary?: boolean; createdAt: string };
type ServerPermission = "manage_server" | "manage_channels" | "manage_roles" | "manage_members" | "pin_messages" | "manage_messages" | "manage_voice_status" | "manage_voice_members";
type ServerRole = { id: string; name: string; color: string; permissions: ServerPermission[]; position: number; createdAt: string };
type ServerMember = Account & { isOwner: boolean; roleIds: string[]; roleNames: string[] };
type ServerSummary = { id: string; name: string; description?: string; iconData?: string; bannerData?: string; inviteCode: string; channelId: string; ownerId: string; roles: ServerRole[]; currentUserRoleIds: string[]; currentUserPermissions: ServerPermission[]; categories: ServerCategory[]; channels: ServerChannel[]; isOwner: boolean; memberCount: number; template?: "friends" | "community" };
type GroupSummary = { id: string; name: string; ownerId: string; channelId: string; voiceChannelId: string; createdAt: string; memberCount: number; members: Account[] };
type IncomingCall = { callId: string; fromUserId: string; fromDisplayName: string; mode: CallMode };
type OutgoingCall = { callId: string; toUserId: string; toDisplayName: string; mode: CallMode };
type PeerSummary = { peerId: string; userId: string; displayName: string; avatarData?: string; username?: string; friendCode?: string; microphoneMuted?: boolean; deafened?: boolean; serverMuted?: boolean; serverDeafened?: boolean; handRaised?: boolean; stageSpeaker?: boolean };
type RemotePeer = { userId: string; displayName: string; avatarData?: string; username?: string; friendCode?: string; microphoneMuted: boolean; deafened: boolean; serverMuted: boolean; serverDeafened: boolean; handRaised?: boolean; stageSpeaker?: boolean; stream: MediaStream; screenStream: MediaStream };
type CallParticipantMenuData = { userId: string; displayName: string; username?: string; friendCode?: string; avatarData?: string; x: number; y: number };
type ServerContextMenuData = { serverId: string; x: number; y: number };
type ServerMemberContextMenuData = { serverId: string; memberId: string; x: number; y: number };
type AuditLogEntry = { id: string; serverId: string; actorId: string; targetId?: string; action: string; details: string; createdAt: string; actorName: string; targetName?: string };
type SoundClipEditor = { key: SoundKey; file: File; duration: number; start: number; end: number; previewUrl: string; waveform: number[] };
type SavedChatAsset = { id: string; name: string; kind: "emoji" | "sticker"; category: string; mimeType: string; blob: Blob; createdAt: string; previewUrl?: string };
type ServerImageEditor = { target: "icon" | "banner" | "avatar"; file: File; previewUrl: string };
type PinnedMessageEntry = { channelId: string; messageId: string; pinnedBy: string; pinnedAt: string; message: ChatMessage };
type PendingPasteAttachment = { id: string; file: File; previewUrl: string };
type ProfilePreviewData = { user: Account; serverId?: string; serverName?: string; serverIsOwner?: boolean; serverRoles?: ServerRole[]; serverRoleIds?: string[]; canManageMemberRoles?: boolean };
type CallSwitchTarget =
  | { kind: "server"; serverId: string; channelId: string; channelName: string }
  | { kind: "group"; group: GroupSummary }
  | { kind: "friend"; friend: Account; mode: CallMode };
type NotificationMode = "all" | "mentions" | "none" | "mute";
type ChannelCreateDialog = { type: "text" | "voice"; categoryId: string };
type CategoryCreateDialog = { type: "text" | "voice"; name: string };
type ChannelSettingsDraft = { serverId: string; categories: ServerCategory[]; channel: ServerChannel; name: string; topic: string; categoryId: string; stageMode: boolean };
type SignalDescription = { type: RTCSdpType; sdp?: string };
type OfferSignal = { from: string; description: SignalDescription };
type IceSignal = { from: string; candidate: RTCIceCandidateInit };

function buildWaveformPeaks(buffer: AudioBuffer, bars = 112): number[] {
  const peaks: number[] = [];
  const samplesPerBar = Math.max(1, Math.floor(buffer.length / bars));
  const channelData = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  for (let bar = 0; bar < bars; bar += 1) {
    const from = bar * samplesPerBar;
    const to = Math.min(buffer.length, from + samplesPerBar);
    let peak = 0;
    for (let frame = from; frame < to; frame += 1) {
      for (const channel of channelData) peak = Math.max(peak, Math.abs(channel[frame] ?? 0));
    }
    peaks.push(Math.max(0.035, Math.min(1, Math.pow(peak, 0.72))));
  }
  return peaks;
}

const SOUND_DB_NAME = "projeto-chat-sound-library";
const SOUND_DB_VERSION = 2;
let soundDatabasePromise: Promise<IDBDatabase> | null = null;
let rnnoiseBinaryPromise: ReturnType<typeof loadRnnoise> | null = null;

// Every interface effect is limited to five seconds. The incoming-call sound
// may repeat, but each playback segment is capped independently.
const MAX_SOUND_DURATION_SECONDS = 5;
const MAX_SOUND_DURATION_MS = MAX_SOUND_DURATION_SECONDS * 1000;

type SoundLimitOptions = { loop?: boolean; onFinish?: () => void };

function attachSoundDurationLimit(audio: HTMLAudioElement, options: SoundLimitOptions = {}): () => void {
  let timer: number | null = null;
  let finished = false;

  const clearTimer = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  const detach = () => {
    clearTimer();
    audio.removeEventListener("playing", scheduleLimit);
    audio.removeEventListener("pause", clearTimer);
    audio.removeEventListener("ended", finish);
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    detach();
    audio.pause();
    try { audio.currentTime = 0; } catch { /* Metadata may not be ready yet. */ }
    options.onFinish?.();
  };

  const scheduleLimit = () => {
    clearTimer();
    timer = window.setTimeout(() => {
      timer = null;
      if (finished) return;
      if (options.loop && !audio.paused) {
        try { audio.currentTime = 0; } catch { /* Keep the timer fallback. */ }
        scheduleLimit();
      } else {
        finish();
      }
    }, MAX_SOUND_DURATION_MS);
  };

  audio.addEventListener("playing", scheduleLimit);
  audio.addEventListener("pause", clearTimer);
  audio.addEventListener("ended", finish);
  if (!audio.paused) scheduleLimit();

  return () => {
    if (finished) return;
    finished = true;
    detach();
  };
}

function encodeAudioBufferAsWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataLength = frames * blockAlign;
  const output = new ArrayBuffer(44 + dataLength);
  const view = new DataView(output);
  const writeText = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataLength, true);

  const channelData = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = Math.max(-1, Math.min(1, channelData[channel][frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += bytesPerSample;
    }
  }
  return new Blob([output], { type: "audio/wav" });
}

async function trimCustomSoundToFiveSeconds(file: File, startSeconds = 0, durationSeconds = MAX_SOUND_DURATION_SECONDS): Promise<{ file: File; trimmed: boolean }> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const safeStart = Math.max(0, Math.min(decoded.duration, startSeconds));
    const safeDuration = Math.max(0.05, Math.min(MAX_SOUND_DURATION_SECONDS, durationSeconds, decoded.duration - safeStart));
    const trimmed = safeStart > 0.001 || safeDuration < decoded.duration - 0.02;
    if (!trimmed) return { file, trimmed: false };

    const frameCount = Math.max(1, Math.floor(safeDuration * decoded.sampleRate));
    const offline = new OfflineAudioContext(decoded.numberOfChannels, frameCount, decoded.sampleRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0, safeStart, safeDuration);
    const clipped = await offline.startRendering();
    const wav = encodeAudioBufferAsWav(clipped);
    const baseName = file.name.replace(/\.[^.]+$/, "") || "som-personalizado";
    return {
      file: new File([wav], `${baseName}-trecho.wav`, { type: "audio/wav", lastModified: Date.now() }),
      trimmed: true
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

function getSoundDatabase(): Promise<IDBDatabase> {
  if (soundDatabasePromise) return soundDatabasePromise;
  soundDatabasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(SOUND_DB_NAME, SOUND_DB_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      const store = database.objectStoreNames.contains("overrides")
        ? request.transaction?.objectStore("overrides")
        : database.createObjectStore("overrides");
      // A versão 0.24.1 passa a usar o arquivo Fone.mp3 como efeito oficial.
      // Remove somente um override antigo dessa chave, que poderia continuar
      // substituindo o novo arquivo mesmo depois da atualização.
      if (event.oldVersion < 2) store?.delete("headphoneToggle");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível abrir a biblioteca de sons."));
  });
  return soundDatabasePromise;
}

async function saveSoundOverride(key: string, file: File): Promise<void> {
  const database = await getSoundDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("overrides", "readwrite");
    transaction.objectStore("overrides").put(file, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Não foi possível salvar o som."));
    transaction.onabort = () => reject(transaction.error ?? new Error("O salvamento do som foi cancelado."));
  });
}

async function loadSoundOverride(key: string): Promise<Blob | null> {
  const database = await getSoundDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("overrides", "readonly").objectStore("overrides").get(key);
    request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : null);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível carregar o som personalizado."));
  });
}

async function loadSoundOverrideForPlayback(key: SoundKey): Promise<Blob | null> {
  try {
    const override = await loadSoundOverride(key);
    console.info(`[sound:${key}] custom override lookup`, override
      ? { found: true, type: override.type, size: override.size }
      : { found: false });
    return override;
  } catch (error) {
    console.error(`[sound:${key}] custom override lookup failed; using bundled sound`, error);
    return null;
  }
}

function describeAudioState(audio: HTMLAudioElement) {
  return {
    source: audio.currentSrc || audio.src,
    readyState: audio.readyState,
    networkState: audio.networkState,
    currentTime: audio.currentTime,
    duration: audio.duration,
    volume: audio.volume,
    muted: audio.muted,
    paused: audio.paused,
    error: audio.error ? { code: audio.error.code, message: audio.error.message } : null
  };
}

function describeAudioFailure(error: unknown, audio?: HTMLAudioElement): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const mediaError = audio?.error;
  if (!mediaError) return message;
  const reasons: Record<number, string> = {
    1: "carregamento interrompido",
    2: "erro de rede",
    3: "erro de decodificação",
    4: "formato ou fonte não suportados"
  };
  const reason = reasons[mediaError.code] ?? "erro de mídia";
  return `${message} (MediaError ${mediaError.code}: ${reason}${mediaError.message ? ` — ${mediaError.message}` : ""})`;
}

function attachAudioDiagnostics(
  audio: HTMLAudioElement,
  label: string,
  onError?: (message: string) => void
): void {
  for (const eventName of ["loadstart", "loadedmetadata", "canplay", "play", "playing", "error", "stalled"] as const) {
    audio.addEventListener(eventName, () => {
      const state = describeAudioState(audio);
      if (eventName === "error") {
        const message = describeAudioFailure(audio.error ?? new Error("Falha ao carregar o áudio."), audio);
        console.error(`[${label}] ${eventName}`, { ...state, message });
        onError?.(message);
      } else {
        console.info(`[${label}] ${eventName}`, state);
      }
    });
  }
}

async function removeSoundOverride(key: string): Promise<void> {
  const database = await getSoundDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("overrides", "readwrite");
    transaction.objectStore("overrides").delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Não foi possível restaurar o som padrão."));
  });
}

async function listSoundOverrides(): Promise<string[]> {
  const database = await getSoundDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("overrides", "readonly").objectStore("overrides").getAllKeys();
    request.onsuccess = () => resolve(request.result.filter((key): key is string => typeof key === "string"));
    request.onerror = () => reject(request.error ?? new Error("Não foi possível listar os sons personalizados."));
  });
}

async function createProcessedMicrophoneTrack(
  rawAudioTrack: MediaStreamTrack,
  noiseSuppressionLevel: number,
  mouseClickReduction: boolean,
  microphoneVolume: number
): Promise<{ track: MediaStreamTrack; context: AudioContext; gain: GainNode }> {
  const level = Math.max(0, Math.min(100, noiseSuppressionLevel)) / 100;
  const outputGain = clampMixerVolume(microphoneVolume) / 100;
  const context = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
  try {
    if (level > 0) {
      await context.audioWorklet.addModule(rnnoiseWorkletPath);
      rnnoiseBinaryPromise ??= loadRnnoise({ url: rnnoiseWasmPath, simdUrl: rnnoiseWasmSimdPath });
    }
    if (mouseClickReduction) await context.audioWorklet.addModule(noiseGateWorkletPath);

    const source = context.createMediaStreamSource(new MediaStream([rawAudioTrack]));
    const mix = context.createGain();
    mix.gain.value = outputGain;
    const destination = context.createMediaStreamDestination();
    const nodesToDisconnect: AudioNode[] = [source, mix];

    if (level > 0) {
      const wasmBinary = await rnnoiseBinaryPromise!;
      const rnnoise = new RnnoiseWorkletNode(context, { wasmBinary, maxChannels: 1 });
      const dryDelay = context.createDelay(0.05);
      dryDelay.delayTime.value = 0.01;
      const dryGain = context.createGain();
      const wetGain = context.createGain();
      dryGain.gain.value = 1 - level;
      wetGain.gain.value = level;
      source.connect(dryDelay);
      dryDelay.connect(dryGain);
      dryGain.connect(mix);
      source.connect(rnnoise);
      rnnoise.connect(wetGain);
      wetGain.connect(mix);
      nodesToDisconnect.push(rnnoise, dryDelay, dryGain, wetGain);
    } else {
      source.connect(mix);
    }

    let outputNode: AudioNode = mix;
    if (mouseClickReduction) {
      const gate = new NoiseGateWorkletNode(context, {
        openThreshold: -48,
        closeThreshold: -58,
        holdMs: 160,
        maxChannels: 1
      });
      mix.connect(gate);
      outputNode = gate;
      nodesToDisconnect.push(gate);
    }

    // Compensação dinâmica depois do ganho: permite amplificar até 300% sem
    // transformar os picos da voz em clipping digital imediatamente.
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.22;
    outputNode.connect(compressor);
    compressor.connect(destination);
    nodesToDisconnect.push(compressor);

    await context.resume();
    const processedTrack = destination.stream.getAudioTracks()[0];
    if (!processedTrack) throw new Error("O filtro de áudio não criou uma saída de microfone.");
    // Keep references attached to the context so that the WebAudio graph remains alive.
    (context as AudioContext & { __chatNodes?: AudioNode[] }).__chatNodes = nodesToDisconnect;
    return { track: processedTrack, context, gain: mix };
  } catch (error) {
    if (level > 0) rnnoiseBinaryPromise = null;
    await context.close().catch(() => undefined);
    throw error;
  }
}


async function createFallbackMicrophoneGainTrack(
  rawAudioTrack: MediaStreamTrack,
  microphoneVolume: number
): Promise<{ track: MediaStreamTrack; context: AudioContext; gain: GainNode }> {
  const context = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
  try {
    const source = context.createMediaStreamSource(new MediaStream([rawAudioTrack]));
    const gain = context.createGain();
    gain.gain.value = clampMixerVolume(microphoneVolume) / 100;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.22;
    const destination = context.createMediaStreamDestination();
    source.connect(gain);
    gain.connect(compressor);
    compressor.connect(destination);
    await context.resume();
    const track = destination.stream.getAudioTracks()[0];
    if (!track) throw new Error("Não foi possível criar a saída amplificada do microfone.");
    (context as AudioContext & { __chatNodes?: AudioNode[] }).__chatNodes = [source, gain, compressor];
    return { track, context, gain };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getAttachmentUrl(attachment: ChatAttachment) {
  return new URL(attachment.url, getServerUrl()).toString();
}

type AttachmentPreviewKind = "image" | "audio" | "video" | null;

function getAttachmentPreviewKind(attachment: ChatAttachment): AttachmentPreviewKind {
  const mime = attachment.mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return null;
}

const CHAT_ASSET_DB_NAME = "projeto-chat-library";
const CHAT_ASSET_DB_VERSION = 1;

function openChatAssetDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CHAT_ASSET_DB_NAME, CHAT_ASSET_DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("assets")) database.createObjectStore("assets", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível abrir a biblioteca local."));
  });
}

async function listChatAssets(): Promise<SavedChatAsset[]> {
  const database = await openChatAssetDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("assets", "readonly").objectStore("assets").getAll();
    request.onsuccess = () => { resolve((request.result as SavedChatAsset[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt))); database.close(); };
    request.onerror = () => { reject(request.error ?? new Error("Não foi possível carregar a biblioteca.")); database.close(); };
  });
}

async function storeChatAsset(asset: SavedChatAsset): Promise<void> {
  const database = await openChatAssetDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("assets", "readwrite");
    transaction.objectStore("assets").put({ ...asset, previewUrl: undefined });
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error ?? new Error("Não foi possível salvar a figurinha.")); };
    transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error("O salvamento foi cancelado.")); };
  });
}

async function removeChatAssetFromDatabase(id: string): Promise<void> {
  const database = await openChatAssetDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("assets", "readwrite");
    transaction.objectStore("assets").delete(id);
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error ?? new Error("Não foi possível remover o item.")); };
  });
}

function getCustomAssetKind(name: string): "emoji" | "sticker" | null {
  if (name.startsWith("pc_emoji_")) return "emoji";
  if (name.startsWith("pc_sticker_")) return "sticker";
  return null;
}

function getImageExtension(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/gif") return "gif";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/avif") return "avif";
  return "png";
}

const COMMON_CHAT_EMOJIS = ["😀", "😃", "😄", "😁", "😆", "🥹", "😂", "🤣", "😊", "😍", "🥰", "😎", "🤔", "🙄", "😴", "😭", "😡", "🤯", "🥳", "🤝", "👏", "🙌", "👍", "👎", "❤️", "💜", "🔥", "✨", "🎉", "💀", "👀", "🚀", "🎮", "🐱", "🐶", "🍿", "💯", "🙏", "🤡", "🫡"];

function useVoiceActivity(stream: MediaStream | null | undefined, enabled = true) {
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    if (!stream || !enabled) {
      setSpeaking(false);
      return;
    }

    let frame = 0;
    let disposed = false;
    let context: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let activeTrack: MediaStreamTrack | null = null;

    const stopAnalysis = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      source?.disconnect();
      source = null;
      analyser = null;
      activeTrack = null;

      if (context) {
        void context.close().catch(() => undefined);
        context = null;
      }

      setSpeaking(false);
    };

    const attachTrack = () => {
      if (disposed) return;

      const track = stream.getAudioTracks().find(
        (item) => item.readyState === "live"
      );

      if (!track) {
        stopAnalysis();
        return;
      }

      if (track === activeTrack && analyser) return;

      stopAnalysis();
      activeTrack = track;

      try {
        const audioContext = new AudioContext({ latencyHint: "interactive" });
        const audioSource = audioContext.createMediaStreamSource(
          new MediaStream([track])
        );
        const audioAnalyser = audioContext.createAnalyser();

        audioAnalyser.fftSize = 512;
        audioSource.connect(audioAnalyser);

        context = audioContext;
        source = audioSource;
        analyser = audioAnalyser;

        const samples = new Uint8Array(audioAnalyser.fftSize);

        const checkLevel = () => {
          if (disposed || activeTrack !== track) return;

          if (audioContext.state === "suspended") {
            void audioContext.resume().catch(() => undefined);
          }

          audioAnalyser.getByteTimeDomainData(samples);

          let total = 0;
          for (const sample of samples) {
            const value = (sample - 128) / 128;
            total += value * value;
          }

          const rms = Math.sqrt(total / samples.length);

          setSpeaking(
            track.readyState === "live" &&
            track.enabled &&
            !track.muted &&
            rms > 0.022
          );

          frame = requestAnimationFrame(checkLevel);
        };

        void audioContext.resume().catch(() => undefined);
        frame = requestAnimationFrame(checkLevel);
      } catch (error) {
        console.warn("Analisador de voz indisponível:", error);
        stopAnalysis();
      }
    };

    stream.addEventListener("addtrack", attachTrack);
    stream.addEventListener("removetrack", attachTrack);

    attachTrack();

    return () => {
      disposed = true;
      stream.removeEventListener("addtrack", attachTrack);
      stream.removeEventListener("removetrack", attachTrack);
      stopAnalysis();
    };
  }, [stream, enabled]);

  return speaking;
}
function VoiceActivityAvatar({ stream, disabled = false, color, avatarUrl, label }: {
  stream: MediaStream | null | undefined;
  disabled?: boolean;
  color: string;
  avatarUrl?: string;
  label: string;
}) {
  const speaking = useVoiceActivity(stream, !disabled);
  return (
    <span className={`call-participant-avatar ${speaking ? "speaking" : ""}`} style={{ "--speaking-color": color } as CSSProperties}>
      {avatarUrl ? <img src={avatarUrl} alt="" /> : label.slice(0, 1).toUpperCase()}
    </span>
  );
}

function VideoTile({ stream, label, avatarUrl, muted = false, self = false, peerMuted = false, microphoneMuted = false, deafened = false, speakingColor = "#49d493", onToggleMute, canAddFriend = false, onAddFriend, onBlock, onOpenMenu }: {
  stream: MediaStream;
  label: string;
  avatarUrl?: string;
  muted?: boolean;
  self?: boolean;
  peerMuted?: boolean;
  microphoneMuted?: boolean;
  deafened?: boolean;
  speakingColor?: string;
  onToggleMute?: () => void;
  canAddFriend?: boolean;
  onAddFriend?: () => void;
  onBlock?: () => void;
  onOpenMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const speaking = useVoiceActivity(stream, !peerMuted && !microphoneMuted && !deafened);
  const [videoActive, setVideoActive] = useState(() => hasReceivingVideo(stream));

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    const trackListeners = new Map<MediaStreamTrack, () => void>();

    const tryPlay = () => {
      if (disposed || video.srcObject !== stream) return;
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        void video.play().catch((error) => {
          console.warn(`Não foi possível reproduzir o vídeo de ${label}:`, error);
        });
      }
    };
    const watchTrack = (track: MediaStreamTrack) => {
      if (trackListeners.has(track)) return;
      const handleTrackChange = () => {
        setVideoActive(hasReceivingVideo(stream));
        tryPlay();
      };
      track.addEventListener("unmute", handleTrackChange);
      track.addEventListener("mute", handleTrackChange);
      track.addEventListener("ended", handleTrackChange);
      trackListeners.set(track, () => {
        track.removeEventListener("unmute", handleTrackChange);
        track.removeEventListener("mute", handleTrackChange);
        track.removeEventListener("ended", handleTrackChange);
      });
    };
    const handleAddTrack = (event: MediaStreamTrackEvent) => {
      watchTrack(event.track);
      setVideoActive(hasReceivingVideo(stream));
      tryPlay();
    };

    video.srcObject = stream;
    video.muted = muted || peerMuted;
    video.playsInline = true;
    video.addEventListener("loadedmetadata", tryPlay);
    video.addEventListener("canplay", tryPlay);
    stream.addEventListener("addtrack", handleAddTrack);
    stream.getTracks().forEach(watchTrack);
    tryPlay();

    return () => {
      disposed = true;
      video.removeEventListener("loadedmetadata", tryPlay);
      video.removeEventListener("canplay", tryPlay);
      stream.removeEventListener("addtrack", handleAddTrack);
      trackListeners.forEach((cleanup) => cleanup());
      trackListeners.clear();
      video.pause();
      video.srcObject = null;
    };
  }, [stream, muted, peerMuted, label]);

  const hasVideo = videoActive;
  return (
    <div className={`video-tile ${self ? "self-video-tile" : ""} ${speaking ? "speaking" : ""}`} style={{ "--speaking-color": speakingColor } as CSSProperties} onClick={(event) => { if (!self) onOpenMenu?.(event); }} onContextMenu={(event) => { if (!self && onOpenMenu) { event.preventDefault(); onOpenMenu(event); } }}>
      <video ref={videoRef} autoPlay playsInline muted={muted || peerMuted} />
      {!hasVideo && <div className="audio-only-avatar" style={{ "--speaking-color": speakingColor } as CSSProperties}>{avatarUrl ? <img src={avatarUrl} alt={`Foto de ${label}`} /> : label.slice(0, 1).toUpperCase()}</div>}
      <div className="video-name">{label}{self ? " (você)" : ""}{speaking ? " · falando" : ""}{microphoneMuted && " · 🎙̸ microfone mutado"}{deafened && " · 🎧̸ ensurdecido"}{peerMuted && " · som mutado para você"}</div>
      {!self && <div className="video-tile-actions" onClick={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
        {onToggleMute && <button type="button" onClick={onToggleMute} title={peerMuted ? `Ativar áudio de ${label}` : `Mutar ${label} para você`}>{peerMuted ? "🔇 Ativar som" : "🔊 Mutar"}</button>}
        {canAddFriend && onAddFriend && <button type="button" onClick={onAddFriend} title={`Adicionar ${label} como amigo`}>＋ Amigo</button>}
        {onBlock && <button type="button" className="video-block-action" onClick={onBlock} title={`Bloquear ${label}`}>⊘ Bloquear</button>}
      </div>}
    </div>
  );
}

type CropTarget = "icon" | "banner" | "avatar";
type CropRect = { x: number; y: number; width: number; height: number };
type CropLayout = {
  stageWidth: number;
  stageHeight: number;
  imageX: number;
  imageY: number;
  imageWidth: number;
  imageHeight: number;
  scale: number;
};

function ImageCropModal({
  target,
  src,
  theme,
  onClose,
  onApply
}: {
  target: CropTarget;
  src: string;
  theme: AppTheme;
  onClose: () => void;
  onApply: (dataUrl: string) => Promise<void> | void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const interactionRef = useRef<{
    mode: "move" | "resize";
    pointerId: number;
    clientX: number;
    clientY: number;
    crop: CropRect;
  } | null>(null);
  const [layout, setLayout] = useState<CropLayout | null>(null);
  const [crop, setCrop] = useState<CropRect | null>(null);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const aspect = target === "banner" ? 3 : 1;
  const circle = target === "avatar";
  const targetLabel = target === "avatar" ? "foto de perfil" : target === "icon" ? "ícone do servidor" : "banner do servidor";

  function measureStage() {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image?.naturalWidth || !image.naturalHeight) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
    const imageWidth = image.naturalWidth * scale;
    const imageHeight = image.naturalHeight * scale;
    const next: CropLayout = {
      stageWidth: rect.width,
      stageHeight: rect.height,
      imageX: (rect.width - imageWidth) / 2,
      imageY: (rect.height - imageHeight) / 2,
      imageWidth,
      imageHeight,
      scale
    };
    setLayout(next);
    setCrop((current) => {
      if (current) {
        const width = Math.min(current.width, Math.min(imageWidth, imageHeight * aspect));
        const height = width / aspect;
        return {
          x: Math.max(next.imageX, Math.min(next.imageX + imageWidth - width, current.x)),
          y: Math.max(next.imageY, Math.min(next.imageY + imageHeight - height, current.y)),
          width,
          height
        };
      }
      const maxWidth = Math.min(imageWidth, imageHeight * aspect);
      const width = maxWidth * 0.76;
      const height = width / aspect;
      return {
        x: next.imageX + (imageWidth - width) / 2,
        y: next.imageY + (imageHeight - height) / 2,
        width,
        height
      };
    });
  }

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => measureStage());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [target, src]);

  function onCropPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!crop || !stageRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const mode = (event.target as HTMLElement).closest("[data-crop-resize]") ? "resize" : "move";
    stageRef.current.setPointerCapture(event.pointerId);
    interactionRef.current = {
      mode,
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      crop: { ...crop }
    };
  }

  function onStagePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId || !layout) return;
    const dx = event.clientX - interaction.clientX;
    const dy = event.clientY - interaction.clientY;
    const original = interaction.crop;
    if (interaction.mode === "move") {
      setCrop({
        ...original,
        x: Math.max(layout.imageX, Math.min(layout.imageX + layout.imageWidth - original.width, original.x + dx)),
        y: Math.max(layout.imageY, Math.min(layout.imageY + layout.imageHeight - original.height, original.y + dy))
      });
      return;
    }
    const maxWidth = Math.min(layout.imageX + layout.imageWidth - original.x, (layout.imageY + layout.imageHeight - original.y) * aspect);
    const width = Math.max(64, Math.min(maxWidth, Math.max(original.width + dx, (original.height + dy) * aspect)));
    const height = width / aspect;
    setCrop({ ...original, width, height });
    const baseWidth = Math.min(layout.imageWidth, layout.imageHeight * aspect) * 0.76;
    setZoom(Math.max(1, Math.min(4, baseWidth / width)));
  }

  function onStagePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (interactionRef.current?.pointerId === event.pointerId) interactionRef.current = null;
  }

  function changeZoom(nextZoom: number) {
    if (!layout || !crop) return;
    const bounded = Math.max(1, Math.min(4, nextZoom));
    const maxWidth = Math.min(layout.imageWidth, layout.imageHeight * aspect);
    const width = Math.min(maxWidth, Math.max(64, maxWidth * 0.76 / bounded));
    const height = width / aspect;
    const centerX = crop.x + crop.width / 2;
    const centerY = crop.y + crop.height / 2;
    setCrop({
      x: Math.max(layout.imageX, Math.min(layout.imageX + layout.imageWidth - width, centerX - width / 2)),
      y: Math.max(layout.imageY, Math.min(layout.imageY + layout.imageHeight - height, centerY - height / 2)),
      width,
      height
    });
    setZoom(bounded);
  }

  function resetCrop() {
    if (!layout) return;
    const maxWidth = Math.min(layout.imageWidth, layout.imageHeight * aspect);
    const width = maxWidth * 0.76;
    const height = width / aspect;
    setCrop({
      x: layout.imageX + (layout.imageWidth - width) / 2,
      y: layout.imageY + (layout.imageHeight - height) / 2,
      width,
      height
    });
    setZoom(1);
  }

  async function applyCrop() {
    const image = imageRef.current;
    if (!image || !crop || !layout) return;
    setBusy(true);
    setError("");
    try {
      const sx = Math.max(0, (crop.x - layout.imageX) / layout.scale);
      const sy = Math.max(0, (crop.y - layout.imageY) / layout.scale);
      const sw = Math.min(image.naturalWidth - sx, crop.width / layout.scale);
      const sh = Math.min(image.naturalHeight - sy, crop.height / layout.scale);
      const outputWidth = target === "banner" ? 1440 : 512;
      const outputHeight = target === "banner" ? 480 : 512;
      const canvas = document.createElement("canvas");
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Não foi possível preparar o recorte da imagem.");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, sx, sy, sw, sh, 0, 0, outputWidth, outputHeight);
      const maxDataUrlLength = target === "icon" ? 840_000 : 1_400_000;
      let quality = 0.9;
      let dataUrl = canvas.toDataURL("image/webp", quality);
      while (dataUrl.length > maxDataUrlLength && quality > 0.52) {
        quality = Math.max(0.52, quality - 0.08);
        dataUrl = canvas.toDataURL("image/webp", quality);
      }
      if (dataUrl.length > maxDataUrlLength) {
        throw new Error("Esta imagem ainda ficou grande demais após o recorte. Tente uma imagem mais simples.");
      }
      await onApply(dataUrl);
    } catch (cropError) {
      setError(cropError instanceof Error ? cropError.message : "Não foi possível recortar a imagem.");
      setBusy(false);
    }
  }

  const modal = (
    <div className="image-crop-overlay" data-theme={theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="image-crop-modal" role="dialog" aria-modal="true" aria-label={`Recortar ${targetLabel}`}>
        <header>
          <div>
            <span className="modal-eyebrow">RECORTE PERSONALIZADO</span>
            <h2>{target === "avatar" ? "Ajustar foto de perfil" : target === "icon" ? "Ajustar ícone do servidor" : "Ajustar banner do servidor"}</h2>
            <p>Arraste a área marcada para posicionar. Puxe o canto para mudar o tamanho.</p>
          </div>
          <button type="button" className="page-close-button" onClick={onClose} disabled={busy} aria-label="Fechar">×</button>
        </header>
        <div className={`image-crop-stage ${target === "banner" ? "crop-stage-banner" : "crop-stage-square"}`} ref={stageRef} onPointerMove={onStagePointerMove} onPointerUp={onStagePointerUp} onPointerCancel={onStagePointerUp}>
          <img ref={imageRef} src={src} alt="Imagem original para recorte" draggable={false} onLoad={measureStage} />
          {crop && <div
            className={`image-crop-selection ${circle ? "crop-selection-circle" : target === "icon" ? "crop-selection-rounded" : "crop-selection-rectangle"}`}
            style={{ left: crop.x, top: crop.y, width: crop.width, height: crop.height }}
            onPointerDown={onCropPointerDown}
            role="group"
            aria-label="Área selecionada para recorte"
          >
            <span className="image-crop-grid image-crop-grid-v" />
            <span className="image-crop-grid image-crop-grid-h" />
            <span className="image-crop-resize" data-crop-resize aria-label="Redimensionar seleção" />
          </div>}
        </div>
        <div className="image-crop-tools">
          <label className="clip-range-label">
            <span>Zoom <strong>{zoom.toFixed(2).replace(".", ",")}×</strong></span>
            <input type="range" min="1" max="4" step="0.05" value={zoom} onChange={(event) => changeZoom(Number(event.currentTarget.value))} disabled={!layout} />
          </label>
          <button type="button" className="secondary-button crop-reset-button" onClick={resetCrop} disabled={!layout}>Centralizar</button>
        </div>
        <div className="image-crop-preview-row">
          <div className={`image-crop-result-preview ${circle ? "is-circle" : target === "icon" ? "is-rounded" : "is-banner"}`}>
            {crop && layout && <img src={src} alt="Prévia do resultado" style={{
              width: `${layout.imageWidth * 100 / crop.width}%`,
              height: `${layout.imageHeight * 100 / crop.height}%`,
              left: `${-(crop.x - layout.imageX) * 100 / crop.width}%`,
              top: `${-(crop.y - layout.imageY) * 100 / crop.height}%`
            }} />}
          </div>
          <p>Prévia aproximada do resultado final. A imagem será salva com alta resolução e o formato correto.</p>
        </div>
        {error && <p className="settings-feedback" role="alert">{error}</p>}
        <footer>
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className="primary-button" onClick={() => void applyCrop()} disabled={!crop || !layout || busy}>{busy ? "Aplicando..." : "Aplicar recorte"}</button>
        </footer>
      </section>
    </div>
  );
  return createPortal(modal, document.body);
}

function RemoteAudioPlayer({ stream, muted, volume = 100 }: { stream: MediaStream; muted: boolean; volume?: number }) {
  const fallbackAudioRef = useRef<HTMLAudioElement>(null);
  const gainRef = useRef<GainNode | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(muted);
  const volumeRef = useRef(volume);

  useEffect(() => {
    mutedRef.current = muted;
    volumeRef.current = volume;
    const context = contextRef.current;
    const gain = gainRef.current;
    if (context && gain) {
      gain.gain.setTargetAtTime(
        muted ? 0 : clampMixerVolume(volume) / 100,
        context.currentTime,
        0.035
      );
    }
    const fallback = fallbackAudioRef.current;
    if (fallback) {
      fallback.muted = muted;
      fallback.volume = Math.min(1, clampMixerVolume(volume) / 100);
    }
  }, [muted, volume]);

  useEffect(() => {
    let context: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let gain: GainNode | null = null;
    let activeTrack: MediaStreamTrack | null = null;
    let removeActiveTrackListeners: (() => void) | null = null;
    let disposed = false;

    const disconnectSource = () => {
      removeActiveTrackListeners?.();
      removeActiveTrackListeners = null;
      if (source) {
        try { source.disconnect(); } catch { /* já desconectado */ }
      }
      if (gain) {
        try { gain.disconnect(); } catch { /* já desconectado */ }
      }
      source = null;
      gain = null;
      activeTrack = null;
      gainRef.current = null;
    };

    const activateFallbackAudio = () => {
      const fallback = fallbackAudioRef.current;
      if (!fallback || disposed) return;
      if (fallback.srcObject !== stream) fallback.srcObject = stream;
      fallback.muted = mutedRef.current;
      fallback.volume = Math.min(1, clampMixerVolume(volumeRef.current) / 100);
      if (fallback.paused) {
        void fallback.play().catch((error) => {
          console.warn("A saída de áudio nativa ainda aguarda uma interação do usuário:", error);
        });
      }
    };

    const deactivateFallbackAudio = () => {
      const fallback = fallbackAudioRef.current;
      if (!fallback || fallback.srcObject !== stream) return;
      fallback.pause();
      fallback.srcObject = null;
    };

    const resumeContext = () => {
      if (!context || disposed) return;
      if (context.state === "running") {
        deactivateFallbackAudio();
        return;
      }

      // O <audio> nativo fica como caminho de segurança enquanto Chromium/Electron
      // aguarda uma interação válida para liberar o AudioContext.
      activateFallbackAudio();
      void context.resume().then(() => {
        if (context?.state === "running") deactivateFallbackAudio();
      }).catch((error) => {
        console.warn("O áudio remoto continua no caminho nativo de segurança:", error);
        activateFallbackAudio();
      });
    };

    const unlockAudioOutput = () => {
      resumeContext();
      activateFallbackAudio();
    };
    window.addEventListener("pointerdown", unlockAudioOutput);
    window.addEventListener("keydown", unlockAudioOutput);

    const attachAudioTrack = () => {
      if (disposed) return;
      const track = stream.getAudioTracks().find((item) => item.readyState === "live");
      if (!track) return;

      if (activeTrack?.id === track.id && source && gain) {
        resumeContext();
        return;
      }

      disconnectSource();
      try {
        context ??= new AudioContext({ latencyHint: "interactive" });
        source = context.createMediaStreamSource(new MediaStream([track]));
        gain = context.createGain();
        gain.gain.value = mutedRef.current ? 0 : clampMixerVolume(volumeRef.current) / 100;
        source.connect(gain);

        // A saída do Web Audio vai direto aos alto-falantes. Não passa mais por
        // uma faixa virtual/MediaStreamDestination nem por um <audio> escondido.
        gain.connect(context.destination);
        activeTrack = track;
        contextRef.current = context;
        gainRef.current = gain;

        const handleTrackUnmute = () => resumeContext();
        const handleTrackEnded = () => {
          disconnectSource();
          attachAudioTrack();
        };
        track.addEventListener("unmute", handleTrackUnmute);
        track.addEventListener("ended", handleTrackEnded, { once: true });
        removeActiveTrackListeners = () => {
          track.removeEventListener("unmute", handleTrackUnmute);
          track.removeEventListener("ended", handleTrackEnded);
        };
        console.info("[audio:remote] Faixa conectada à saída de áudio.", {
          trackId: track.id,
          state: track.readyState,
          contextState: context.state
        });
        resumeContext();
      } catch (error) {
        console.error("Falha no áudio remoto via Web Audio; usando reprodução nativa:", error);
        disconnectSource();
        const fallback = fallbackAudioRef.current;
        if (fallback) {
          fallback.srcObject = stream;
          fallback.muted = mutedRef.current;
          fallback.volume = Math.min(1, clampMixerVolume(volumeRef.current) / 100);
          void fallback.play().catch((playError) => {
            console.error("A reprodução nativa do áudio remoto também falhou:", playError);
          });
        }
      }
    };

    const handleRemoveTrack = () => {
      if (activeTrack && !stream.getAudioTracks().some((track) => track.id === activeTrack?.id)) {
        disconnectSource();
      }
      attachAudioTrack();
    };

    stream.addEventListener("addtrack", attachAudioTrack);
    stream.addEventListener("removetrack", handleRemoveTrack);
    attachAudioTrack();

    return () => {
      disposed = true;
      window.removeEventListener("pointerdown", unlockAudioOutput);
      window.removeEventListener("keydown", unlockAudioOutput);
      stream.removeEventListener("addtrack", attachAudioTrack);
      stream.removeEventListener("removetrack", handleRemoveTrack);
      disconnectSource();
      contextRef.current = null;
      if (context) void context.close().catch(() => undefined);
      const fallback = fallbackAudioRef.current;
      if (fallback) {
        fallback.pause();
        fallback.srcObject = null;
      }
    };
  }, [stream]);

  return <audio ref={fallbackAudioRef} autoPlay playsInline muted={muted} className="remote-audio-sink" aria-hidden="true" />;
}
function SharedScreenViewer({ stream, label, onClose }: { stream: MediaStream; label: string; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    const tryPlay = () => {
      if (disposed || video.srcObject !== stream) return;
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        void video.play().catch((error) => console.warn("Não foi possível reproduzir a tela compartilhada:", error));
      }
    };
    const tracks = stream.getVideoTracks();
    const handleTrackReady = () => tryPlay();
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.addEventListener("loadedmetadata", tryPlay);
    video.addEventListener("canplay", tryPlay);
    stream.addEventListener("addtrack", tryPlay);
    tracks.forEach((track) => track.addEventListener("unmute", handleTrackReady));
    tryPlay();
    return () => {
      disposed = true;
      video.removeEventListener("loadedmetadata", tryPlay);
      video.removeEventListener("canplay", tryPlay);
      stream.removeEventListener("addtrack", tryPlay);
      tracks.forEach((track) => track.removeEventListener("unmute", handleTrackReady));
      video.pause();
      video.srcObject = null;
    };
  }, [stream]);

  useEffect(() => {
    const track = stream.getVideoTracks()[0];
    const handleEnded = () => onClose();
    track?.addEventListener("ended", handleEnded, { once: true });
    return () => track?.removeEventListener("ended", handleEnded);
  }, [stream, onClose]);

  return (
    <div className="shared-screen-viewer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="shared-screen-viewer" role="dialog" aria-modal="true" aria-label={label}>
        <header><strong>{label}</strong><button type="button" onClick={onClose} aria-label="Fechar visualização">×</button></header>
        <video ref={videoRef} autoPlay playsInline />
      </section>
    </div>
  );
}

function MediaVideoPlayer({ src, name, mimeType, onDownload }: { src: string; name: string; mimeType: string; onDownload: () => void }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setLoaded(false); setFailed(false); }, [src]);
  return (
    <div className="media-video-frame">
      <video key={src} src={src} controls playsInline preload="auto" aria-label={name}
        onLoadedMetadata={() => setLoaded(true)}
        onCanPlay={() => setLoaded(true)}
        onError={() => { setLoaded(false); setFailed(true); }} />
      {!loaded && !failed && <div className="media-video-loading"><span className="media-loading-spinner"/>Preparando vídeo…</div>}
      {failed && <div className="media-video-error"><strong>Não foi possível reproduzir este vídeo.</strong><span>O formato ou codec pode não ser compatível com o player. Baixe o arquivo para abrir em outro reprodutor.</span><button type="button" className="primary-button" onClick={onDownload}>Baixar vídeo</button><small>{mimeType}</small></div>}
    </div>
  );
}

function App() {
  const [authToken, setAuthToken] = useState(() => localStorage.getItem("projeto-chat-session") || "");
  const [authState, setAuthState] = useState<"checking" | "loggedOut" | "loggedIn">(() => localStorage.getItem("projeto-chat-session") ? "checking" : "loggedOut");
  const [account, setAccount] = useState<Account | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authDisplayName, setAuthDisplayName] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [authActionUrl, setAuthActionUrl] = useState("");
  const [authRecoveryOpen, setAuthRecoveryOpen] = useState(false);
  const [authResendOpen, setAuthResendOpen] = useState(false);
  const [pendingInviteCode, setPendingInviteCode] = useState(() => {
    const queryInvite = new URLSearchParams(window.location.search).get("invite");
    const storedInvite = localStorage.getItem("projeto-chat-pending-invite");
    const invite = (queryInvite || storedInvite || "").trim().toUpperCase();
    if (queryInvite && invite) localStorage.setItem("projeto-chat-pending-invite", invite);
    return invite;
  });
  const [pendingBridgeCode, setPendingBridgeCode] = useState(() => {
    const queryBridge = new URLSearchParams(window.location.search).get("bridge");
    const storedBridge = localStorage.getItem("projeto-chat-pending-bridge") || "";
    const bridge = queryBridge || storedBridge;
    if (bridge && decodeBridgePayload(bridge)) localStorage.setItem("projeto-chat-pending-bridge", bridge);
    if (queryBridge) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("bridge");
      window.history.replaceState({}, document.title, cleanUrl.toString());
    }
    return bridge && decodeBridgePayload(bridge) ? bridge : "";
  });
  const [friends, setFriends] = useState<Account[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<Account[]>([]);
  const [mutedUserIds, setMutedUserIds] = useState<string[]>(() => {
    try { const value = JSON.parse(localStorage.getItem("projeto-chat-muted-users") || "[]"); return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
  });
  const [incomingFriendRequests, setIncomingFriendRequests] = useState<FriendRequest[]>([]);
  const [outgoingFriendRequests, setOutgoingFriendRequests] = useState<FriendRequest[]>([]);
  const [friendCodeDraft, setFriendCodeDraft] = useState("");
  const [friendFeedback, setFriendFeedback] = useState("");
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [selectedServer, setSelectedServer] = useState<ServerSummary | null>(null);
  const [showCreateServerModal, setShowCreateServerModal] = useState(false);
  const [serverTemplate, setServerTemplate] = useState<"friends" | "community">("friends");
  const [serverNameDraft, setServerNameDraft] = useState("");
  const [creatingServer, setCreatingServer] = useState(false);
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [showRoleManager, setShowRoleManager] = useState(false);
  const [serverMembers, setServerMembers] = useState<ServerMember[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState("");
  const [roleNameDraft, setRoleNameDraft] = useState("");
  const [roleColorDraft, setRoleColorDraft] = useState("#aab2c0");
  const [rolePermissionsDraft, setRolePermissionsDraft] = useState<ServerPermission[]>([]);
  const [roleManagerFeedback, setRoleManagerFeedback] = useState("");
  const [roleSaving, setRoleSaving] = useState(false);
  const [newOwnerIdDraft, setNewOwnerIdDraft] = useState("");
  const [profilePreview, setProfilePreview] = useState<ProfilePreviewData | null>(null);
  const [callParticipantMenu, setCallParticipantMenu] = useState<CallParticipantMenuData | null>(null);
  const [serverContextMenu, setServerContextMenu] = useState<ServerContextMenuData | null>(null);
  const [serverMemberContextMenu, setServerMemberContextMenu] = useState<ServerMemberContextMenuData | null>(null);
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [auditLogEntries, setAuditLogEntries] = useState<AuditLogEntry[]>([]);
  const [auditLogError, setAuditLogError] = useState("");
  const [stageCallState, setStageCallState] = useState<{ active: boolean; speaker: boolean; handRaised: boolean }>({ active: false, speaker: true, handRaised: false });
  const [memberSoundKeys, setMemberSoundKeys] = useState<string[]>([]);
  const [serverUrlDraft, setServerUrlDraft] = useState(getServerUrl());
  const [serverUrlFeedback, setServerUrlFeedback] = useState("");
  const [serverUrlTesting, setServerUrlTesting] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [serverSettingsName, setServerSettingsName] = useState("");
  const [serverSettingsDescription, setServerSettingsDescription] = useState("");
  const [serverSettingsIcon, setServerSettingsIcon] = useState<string | undefined>(undefined);
  const [serverSettingsBanner, setServerSettingsBanner] = useState<string | undefined>(undefined);
  const [serverSettingsFeedback, setServerSettingsFeedback] = useState("");
  const [serverImageEditor, setServerImageEditor] = useState<ServerImageEditor | null>(null);
  const [serverSettingsSaving, setServerSettingsSaving] = useState(false);
  const [channelCreateDialog, setChannelCreateDialog] = useState<ChannelCreateDialog | null>(null);
  const [categoryCreateDialog, setCategoryCreateDialog] = useState<CategoryCreateDialog | null>(null);
  const [categoryCreateError, setCategoryCreateError] = useState("");
  const [categoryCreating, setCategoryCreating] = useState(false);
  const [showAddCategoryMenu, setShowAddCategoryMenu] = useState(false);
  const [channelNameDraft, setChannelNameDraft] = useState("");
  const [channelCreateError, setChannelCreateError] = useState("");
  const [channelCreating, setChannelCreating] = useState(false);
  const [channelSettingsDraft, setChannelSettingsDraft] = useState<ChannelSettingsDraft | null>(null);
  const [channelSettingsSaving, setChannelSettingsSaving] = useState(false);
  const [channelSettingsError, setChannelSettingsError] = useState("");
  const [collapsedServerCategories, setCollapsedServerCategories] = useState<string[]>([]);
  const [serverVoiceRosters, setServerVoiceRosters] = useState<Record<string, PeerSummary[]>>({});
  const [homeTab, setHomeTab] = useState<"add" | "all" | "online" | "pending" | "blocked">("add");
  const [dmSearchDraft, setDmSearchDraft] = useState("");
  const [mediaViewer, setMediaViewer] = useState<ChatAttachment | null>(null);
  const [pinnedMessages, setPinnedMessages] = useState<PinnedMessageEntry[]>([]);
  const [showPinsPanel, setShowPinsPanel] = useState(false);
  const [pinsError, setPinsError] = useState("");
  const [showNotificationMenu, setShowNotificationMenu] = useState(false);
  const [notificationPreferences, setNotificationPreferences] = useState<Record<string, NotificationMode>>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("projeto-chat-notification-preferences") || "{}") as Record<string, unknown>;
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, NotificationMode] => entry[1] === "all" || entry[1] === "mentions" || entry[1] === "none" || entry[1] === "mute"));
    } catch { return {}; }
  });
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [imageZoomPercent, setImageZoomPercent] = useState(100);
  const [imageFitMode, setImageFitMode] = useState<"fit" | "fill">("fit");
  const [selectedServerChannelId, setSelectedServerChannelId] = useState("");
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [activeGroup, setActiveGroup] = useState<GroupSummary | null>(null);
  const [activeDmUser, setActiveDmUser] = useState<Account | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCall | null>(null);
  const [outgoingCallStarting, setOutgoingCallStarting] = useState<string | null>(null);
  const [ringtoneSilenced, setRingtoneSilenced] = useState(false);
  const [callInviteFeedback, setCallInviteFeedback] = useState("");
  const [profileStatus, setProfileStatus] = useState<Account["status"]>("online");
  const [profileBioDraft, setProfileBioDraft] = useState("");
  const [profileBannerDraft, setProfileBannerDraft] = useState<string | null>(null);
  const [profileFeedback, setProfileFeedback] = useState("");
  const [callSwitchTarget, setCallSwitchTarget] = useState<CallSwitchTarget | null>(null);
  const [pttCapturing, setPttCapturing] = useState(false);
  const [pttPressed, setPttPressed] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingMessageDraft, setEditingMessageDraft] = useState("");
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("projeto-chat-peer-volumes") || "{}");
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
      return Object.fromEntries(Object.entries(stored).filter(([id, value]) => typeof id === "string" && typeof value === "number").map(([id, value]) => [id, clampMixerVolume(value as number)]));
    } catch { return {}; }
  });
  const [connection, setConnection] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [showMembers, setShowMembers] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingPasteAttachments, setPendingPasteAttachments] = useState<PendingPasteAttachment[]>([]);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [showAssetPicker, setShowAssetPicker] = useState(false);
  const [assetPickerTab, setAssetPickerTab] = useState<"emoji" | "stickers">("emoji");
  const [savedChatAssets, setSavedChatAssets] = useState<SavedChatAsset[]>([]);
  const [stickerCategories, setStickerCategories] = useState<string[]>(["Geral"]);
  const [selectedStickerCategory, setSelectedStickerCategory] = useState("Geral");
  const [assetUploadKind, setAssetUploadKind] = useState<"emoji" | "sticker">("sticker");
  const [assetDraftFile, setAssetDraftFile] = useState<File | null>(null);
  const [assetDraftPreviewUrl, setAssetDraftPreviewUrl] = useState("");
  const [assetDraftName, setAssetDraftName] = useState("");
  const [assetDraftCategory, setAssetDraftCategory] = useState("Geral");
  const [newStickerCategoryDraft, setNewStickerCategoryDraft] = useState("");
  const [assetFeedback, setAssetFeedback] = useState("");
  const [callActive, setCallActive] = useState(false);
  const [callConnecting, setCallConnecting] = useState(false);
  const [callMode, setCallMode] = useState<CallMode>("audio");
  const [callStatus, setCallStatus] = useState("");
  const [callQuality, setCallQuality] = useState<CallQuality>({ level: "checking", label: "Preparando áudio", detail: "Aguardando conexão" });
  const [callConnectionError, setCallConnectionError] = useState("");
  const [callPersonalStatus, setCallPersonalStatus] = useState("");
  const [voiceStatusEditor, setVoiceStatusEditor] = useState<{ serverId: string; channel: ServerChannel; value: string } | null>(null);
  const [voiceStatusSaving, setVoiceStatusSaving] = useState(false);
  const [voiceStatusError, setVoiceStatusError] = useState("");
  const [callDurationSeconds, setCallDurationSeconds] = useState(0);
  const [remotePeers, setRemotePeers] = useState<Record<string, RemotePeer>>({});
  const [localPreview, setLocalPreview] = useState<MediaStream | null>(null);
  const [localScreenPreview, setLocalScreenPreview] = useState<MediaStream | null>(null);
  const [viewingRemoteScreen, setViewingRemoteScreen] = useState<{ peerId: string; stream: MediaStream; label: string } | null>(null);
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [serverMutedSelf, setServerMutedSelf] = useState(false);
  const [serverDeafenedSelf, setServerDeafenedSelf] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [activePage, setActivePage] = useState<Page>("chat");
  const [settings, setSettings] = useState<AppSettings>(readSettings);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [deviceStatus, setDeviceStatus] = useState("Permita o acesso para ver os nomes dos microfones.");
  const [cameraStatus, setCameraStatus] = useState("Permita o acesso à câmera para testar a imagem.");
  const [microphoneTestActive, setMicrophoneTestActive] = useState(false);
  const [microphoneTestMonitoring, setMicrophoneTestMonitoring] = useState(false);
  const [microphoneLevel, setMicrophoneLevel] = useState(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [microphoneTestStatus, setMicrophoneTestStatus] = useState("O teste não transmite sua voz.");
  const [cameraPreviewStream, setCameraPreviewStream] = useState<MediaStream | null>(null);
  const [customSoundKeys, setCustomSoundKeys] = useState<SoundKey[]>([]);
  const [soundFeedback, setSoundFeedback] = useState("");
  const [soundClipEditor, setSoundClipEditor] = useState<SoundClipEditor | null>(null);
  const [soundClipPreviewing, setSoundClipPreviewing] = useState(false);
  const [screenSources, setScreenSources] = useState<DesktopDisplaySource[]>([]);
  const [screenSourceTab, setScreenSourceTab] = useState<"screens" | "apps">("screens");
  const [selectedScreenSourceId, setSelectedScreenSourceId] = useState("");
  const [screenSourceStatus, setScreenSourceStatus] = useState("");
  const [loadingScreenSources, setLoadingScreenSources] = useState(false);
  const [registeringScreenSource, setRegisteringScreenSource] = useState(false);
  const [screenShareError, setScreenShareError] = useState("");
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(null);
  const [updateNoticeDismissed, setUpdateNoticeDismissed] = useState(false);

  const settingsRef = useRef(settings);
  const friendsRef = useRef<Account[]>(friends);
  const callInviteBusyRef = useRef(false);
  const activeCallIdRef = useRef<string | null>(null);
  const authTokenRef = useRef(authToken);
  const selectedServerRef = useRef<ServerSummary | null>(selectedServer);
  const serversRef = useRef<ServerSummary[]>(servers);
  const activeGroupRef = useRef<GroupSummary | null>(activeGroup);
  const activeDmUserRef = useRef<Account | null>(activeDmUser);
  const selectedServerChannelIdRef = useRef(selectedServerChannelId);
  const activeConversationIdRef = useRef<string>(selectedServer?.channelId ?? "");
  const notificationPreferencesRef = useRef(notificationPreferences);
  const activeCallChannelRef = useRef<string>("");
  const currentCallModeRef = useRef<CallMode>("audio");
  const callStartedAtRef = useRef<number | null>(null);
  const callJoinTimeoutRef = useRef<number | null>(null);
  const callJoinRequestIdRef = useRef<string>("");
  const serverDeafenedSelfRef = useRef(false);
  const serverDeafenedPreviousLocalStateRef = useRef(false);
  const deafenedStateRef = useRef(deafened);
  deafenedStateRef.current = deafened;
  // A call is considered established only after the server acknowledges call:joined.
  // Failed microphone permission or rejected room entry must never play the hang-up sound.
  const callWasJoinedRef = useRef(false);
  const deafenedPreviousMicMutedRef = useRef(false);
  const joinedCallSoundRequestRef = useRef<string>("");
  const ringtoneRef = useRef<HTMLAudioElement | null>(null);
  const ringtoneObjectUrlRef = useRef<string | null>(null);
  const ringtoneRequestRef = useRef(0);
  const ringtoneLimitCleanupRef = useRef<(() => void) | null>(null);
  const soundPreviewRef = useRef<HTMLAudioElement | null>(null);
  const soundPreviewLimitCleanupRef = useRef<(() => void) | null>(null);
  const soundPreviewUrlRef = useRef<string | null>(null);
  const [previewingSound, setPreviewingSound] = useState<SoundKey | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const assetFileInputRef = useRef<HTMLInputElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const savedChatAssetsRef = useRef<SavedChatAsset[]>([]);
  const soundFileInputRef = useRef<HTMLInputElement>(null);
  const memberSoundFileInputRef = useRef<HTMLInputElement>(null);
  const pendingMemberSoundRef = useRef<{ userId: string; event: "join" | "leave" } | null>(null);
  const soundClipPreviewRef = useRef<HTMLAudioElement>(null);
  const serverImageInputRef = useRef<HTMLInputElement>(null);
  const serverImageTargetRef = useRef<"icon" | "banner" | null>(null);
  const soundClipDragRef = useRef<{ mode: "start" | "end" | "move"; anchorRatio: number; start: number; end: number } | null>(null);
  const cameraPreviewRef = useRef<HTMLVideoElement>(null);
  const pendingSoundKeyRef = useRef<SoundKey | null>(null);
  const rawMediaStreamRef = useRef<MediaStream | null>(null);
  const cameraPreviewStreamRef = useRef<MediaStream | null>(null);
  const microphoneTestStreamRef = useRef<MediaStream | null>(null);
  const microphoneTestContextRef = useRef<AudioContext | null>(null);
  const microphoneTestMonitorGainRef = useRef<GainNode | null>(null);
  const microphoneTestInputGainRef = useRef<GainNode | null>(null);
  const microphoneCallAudioStatesRef = useRef<Map<MediaStreamTrack, boolean> | null>(null);
  const microphoneTestFrameRef = useRef<number | null>(null);
  const audioProcessingContextRef = useRef<AudioContext | null>(null);
  const microphoneOutputGainRef = useRef<GainNode | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>([{ urls: "stun:stun.l.google.com:19302" }]);
  const cameraVideoSendersRef = useRef<Map<RTCPeerConnection, RTCRtpSender>>(new Map());
  const screenVideoSendersRef = useRef<Map<RTCPeerConnection, RTCRtpSender>>(new Map());
  const peerMediaSetupRef = useRef<Map<string, Promise<void>>>(new Map());
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const makingOfferPeersRef = useRef<Set<string>>(new Set());
  const settingRemoteAnswerPeersRef = useRef<Set<string>>(new Set());
  const ignoredOfferPeersRef = useRef<Set<string>>(new Set());
  const pendingRenegotiationPeersRef = useRef<Set<string>>(new Set());
  const negotiationQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  // Mede a qualidade do caminho de áudio recebido, sem depender apenas do
  // estado "connected" do WebRTC. As métricas são cumulativas por participante.
  useEffect(() => {
    if (!callActive && !callConnecting) {
      setCallQuality({ level: "checking", label: "Desconectado", detail: "Sem chamada ativa" });
      return;
    }

    let active = true;
    let measuring = false;

    const measureCallQuality = async () => {
      if (measuring) return;
      measuring = true;

      try {
        const peers = Array.from(peerConnectionsRef.current.values());
        if (peers.length === 0) {
          if (active) setCallQuality({ level: "checking", label: "Aguardando áudio", detail: "Aguardando participantes" });
          return;
        }

        let packetsSent = 0;
        let packetsReceived = 0;
        let packetsLost = 0;
        let maxJitterSeconds = 0;
        const roundTripTimes: number[] = [];

        await Promise.all(peers.map(async (peerConnection) => {
          const report = await peerConnection.getStats();
          report.forEach((stat) => {
            if (stat.type === "outbound-rtp") {
              const outbound = stat as RTCOutboundRtpStreamStats & { mediaType?: string; isRemote?: boolean };
              if (outbound.kind === "audio" || outbound.mediaType === "audio") {
                if (!outbound.isRemote) packetsSent += Number(outbound.packetsSent ?? 0);
              }
            }

            if (stat.type === "inbound-rtp") {
              const inbound = stat as RTCInboundRtpStreamStats & { mediaType?: string; isRemote?: boolean };
              if (inbound.kind !== "audio" && inbound.mediaType !== "audio") return;
              if (inbound.isRemote) return;
              packetsReceived += Number(inbound.packetsReceived ?? 0);
              packetsLost += Math.max(0, Number(inbound.packetsLost ?? 0));
              maxJitterSeconds = Math.max(maxJitterSeconds, Number(inbound.jitter ?? 0));
            }

            if (stat.type === "candidate-pair") {
              const pair = stat as RTCIceCandidatePairStats & { selected?: boolean };
              if (pair.state === "succeeded" && (pair.nominated || pair.selected) && typeof pair.currentRoundTripTime === "number") {
                roundTripTimes.push(pair.currentRoundTripTime);
              }
            }
          });
        }));

        if (!active) return;
        const packetLoss = packetsLost / Math.max(1, packetsReceived + packetsLost);
        const jitterMs = maxJitterSeconds * 1000;
        const rttMs = roundTripTimes.length ? Math.max(...roundTripTimes) * 1000 : 0;
        const details = [
          packetsSent > 0 ? "Envio de áudio OK" : "Sem envio de áudio",
          packetsReceived > 0 ? "Recepção de áudio OK" : "Sem áudio recebido",
          roundTripTimes.length ? `Latência ${Math.round(rttMs)} ms` : null,
          packetsReceived > 0 ? `Perda ${(packetLoss * 100).toFixed(1)}%` : null,
          maxJitterSeconds > 0 ? `Variação ${Math.round(jitterMs)} ms` : null
        ].filter(Boolean).join(" · ");

        if (packetsSent === 0 || packetsReceived === 0) {
          const label = packetsSent === 0 && packetsReceived === 0
            ? "Áudio sem tráfego"
            : packetsSent === 0 ? "Sem envio de áudio" : "Sem áudio recebido";
          setCallQuality({ level: "checking", label, detail: details });
          return;
        }

        const unstable = packetLoss > 0.07 || jitterMs > 45 || rttMs > 400;
        const excellent = packetLoss <= 0.025 && jitterMs <= 25 && (!roundTripTimes.length || rttMs <= 220);
        setCallQuality({
          level: unstable ? "poor" : excellent ? "excellent" : "good",
          label: unstable ? "Instável" : excellent ? "Excelente" : "Boa",
          detail: details
        });
      } catch (error) {
        console.debug("[rtc:quality] Não foi possível medir a qualidade da chamada:", error);
        if (active) setCallQuality({ level: "checking", label: "Áudio conectado", detail: "Métricas indisponíveis neste dispositivo" });
      } finally {
        measuring = false;
      }
    };

    void measureCallQuality();
    const interval = window.setInterval(() => { void measureCallQuality(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [callActive, callConnecting, Object.keys(remotePeers).length]);

  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop?.getUpdateStatus || !desktop.onUpdateStatus) return;

    let mounted = true;
    const applyUpdateStatus = (status: DesktopUpdateStatus) => {
      if (!mounted) return;
      setUpdateStatus(status);
      if (status.status === "available" || status.status === "downloaded") {
        setUpdateNoticeDismissed(false);
      }
    };

    const unsubscribe = desktop.onUpdateStatus(applyUpdateStatus);
    void desktop.getUpdateStatus().then(applyUpdateStatus).catch((error) => {
      console.warn("Não foi possível ler o status do atualizador:", error);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!callActive) {
      callStartedAtRef.current = null;
      setCallDurationSeconds(0);
      return;
    }
    callStartedAtRef.current = Date.now();
    const updateElapsed = () => setCallDurationSeconds(Math.max(0, Math.floor((Date.now() - (callStartedAtRef.current ?? Date.now())) / 1000)));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [callActive]);

  useEffect(() => {
    settingsRef.current = settings;
    localStorage.setItem("projeto-chat-settings", JSON.stringify(settings));
  }, [settings]);


  // O processamento do microfone usa Web Audio. Depois de permissões e
  // carregamento dos filtros, o navegador pode deixar esse contexto suspenso.
  // Retome-o na próxima interação, sem exigir que a pessoa compartilhe a tela.
  useEffect(() => {
    const resumeOutgoingMicrophone = () => {
      const context = audioProcessingContextRef.current;
      if (!context || context.state === "closed" || context.state === "running") return;
      void context.resume().then(() => {
        if (context.state === "running") {
          console.info("[audio:local] Contexto do microfone retomado após interação.");
        }
      }).catch((error) => {
        console.warn("[audio:local] Não foi possível retomar o contexto do microfone:", error);
      });
    };

    window.addEventListener("pointerdown", resumeOutgoingMicrophone, true);
    window.addEventListener("keydown", resumeOutgoingMicrophone, true);
    return () => {
      window.removeEventListener("pointerdown", resumeOutgoingMicrophone, true);
      window.removeEventListener("keydown", resumeOutgoingMicrophone, true);
    };
  }, []);

  useEffect(() => {
    const nextGain = clampMixerVolume(settings.microphoneVolume) / 100;
    const liveGain = microphoneOutputGainRef.current;
    if (liveGain) {
      const context = liveGain.context;
      if (context.state !== "closed") {
        if (context instanceof AudioContext && context.state === "suspended") void context.resume().catch(() => undefined);
        liveGain.gain.cancelScheduledValues(context.currentTime);
        liveGain.gain.setTargetAtTime(nextGain, context.currentTime, 0.035);
      }
    }
    const testGain = microphoneTestInputGainRef.current;
    const testContext = microphoneTestContextRef.current;
    if (testGain && testContext && testContext.state !== "closed") {
      testGain.gain.cancelScheduledValues(testContext.currentTime);
      testGain.gain.setTargetAtTime(nextGain, testContext.currentTime, 0.035);
    }
  }, [settings.microphoneVolume]);

  useEffect(() => { friendsRef.current = friends; }, [friends]);

  useEffect(() => {
    localStorage.setItem("projeto-chat-muted-users", JSON.stringify(mutedUserIds));
  }, [mutedUserIds]);

  useEffect(() => {
    localStorage.setItem("projeto-chat-peer-volumes", JSON.stringify(peerVolumes));
  }, [peerVolumes]);

  useEffect(() => {
    let active = true;
    void listChatAssets().then((assets) => {
      if (active) setSavedChatAssets(assets.map((asset) => ({ ...asset, previewUrl: URL.createObjectURL(asset.blob) })));
    }).catch((error) => console.warn("Biblioteca de emojis/figurinhas indisponível:", error));
    try {
      const storedCategories = JSON.parse(localStorage.getItem("projeto-chat-sticker-categories") || "[\"Geral\"]") as unknown;
      if (Array.isArray(storedCategories)) {
        const normalized = [...new Set(storedCategories.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, 28)).filter(Boolean))];
        if (!normalized.includes("Geral")) normalized.unshift("Geral");
        if (normalized.length) setStickerCategories(normalized);
      }
    } catch { /* Usa a categoria padrão. */ }
    return () => { active = false; };
  }, []);

  useEffect(() => {
    localStorage.setItem("projeto-chat-sticker-categories", JSON.stringify(stickerCategories));
  }, [stickerCategories]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!plusMenuRef.current?.contains(event.target as Node)) setPlusMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
  }, [plusMenuOpen]);

  useEffect(() => { savedChatAssetsRef.current = savedChatAssets; }, [savedChatAssets]);
  useEffect(() => () => {
    savedChatAssetsRef.current.forEach((asset) => { if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl); });
  }, []);

  useEffect(() => {
    if (!showServerSettings && !serverImageEditor) return;
    const closeImageAndServerSettings = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (serverImageEditor) closeServerImageEditor();
      else setShowServerSettings(false);
    };
    window.addEventListener("keydown", closeImageAndServerSettings);
    return () => window.removeEventListener("keydown", closeImageAndServerSettings);
  }, [showServerSettings, serverImageEditor]);

  useEffect(() => {
    if (!mediaViewer && !showCreateServerModal && !soundClipEditor) return;
    const closeOverlayOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMediaViewer(null);
      setShowCreateServerModal(false);
      if (soundClipEditor) closeSoundClipEditor();
    };
    window.addEventListener("keydown", closeOverlayOnEscape);
    return () => window.removeEventListener("keydown", closeOverlayOnEscape);
  }, [mediaViewer, showCreateServerModal, soundClipEditor]);

  useEffect(() => {
    if (activePage === "chat") return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActivePage("chat");
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [activePage]);

  useEffect(() => {
    const gain = microphoneTestMonitorGainRef.current;
    const context = microphoneTestContextRef.current;
    if (gain && context && context.state !== "closed") {
      gain.gain.setTargetAtTime(microphoneTestMonitoring ? 0.82 : 0, context.currentTime, 0.035);
    }
  }, [microphoneTestMonitoring]);

  useEffect(() => { authTokenRef.current = authToken; }, [authToken]);
  useEffect(() => { selectedServerRef.current = selectedServer; }, [selectedServer]);
  useEffect(() => { serversRef.current = servers; }, [servers]);
  useEffect(() => { activeGroupRef.current = activeGroup; }, [activeGroup]);
  useEffect(() => { activeDmUserRef.current = activeDmUser; }, [activeDmUser]);
  useEffect(() => { selectedServerChannelIdRef.current = selectedServerChannelId; }, [selectedServerChannelId]);
  useEffect(() => { if (!callActive && activePage === "screen") setActivePage("chat"); }, [callActive, activePage]);

  useEffect(() => {
    const receiveInviteLink = (rawUrl: string) => {
      try {
        const url = new URL(rawUrl);
        if (url.protocol !== "projetochat:") return;
        if (url.hostname === "bridge" || url.pathname.toLowerCase().startsWith("/bridge")) {
          const bridgeCode = url.searchParams.get("data") || url.searchParams.get("bridge") || "";
          if (!decodeBridgePayload(bridgeCode)) return;
          localStorage.setItem("projeto-chat-pending-bridge", bridgeCode);
          setPendingBridgeCode(bridgeCode);
          setAuthError("");
          return;
        }
        const code = (url.searchParams.get("code") || url.pathname.replace(/^\/+/, "") || "").trim().toUpperCase();
        if (!/^[A-F0-9]{8}$/.test(code)) return;
        localStorage.setItem("projeto-chat-pending-invite", code);
        setPendingInviteCode(code);
        setAuthError("");
      } catch (error) {
        console.warn("Link do Projeto Chat inválido:", error);
      }
    };
    const unsubscribe = window.desktop?.onDeepLink?.(receiveInviteLink);
    const initialInvite = new URLSearchParams(window.location.search).get("invite");
    if (initialInvite) receiveInviteLink(`projetochat://invite?code=${encodeURIComponent(initialInvite)}`);
    return () => { unsubscribe?.(); };
  }, []);

  useEffect(() => { activeConversationIdRef.current = getCurrentConversationId(); }, [activeDmUser?.id, activeGroup?.id, account?.id, selectedServer?.channelId, selectedServerChannelId]);
  useEffect(() => {
    notificationPreferencesRef.current = notificationPreferences;
    localStorage.setItem("projeto-chat-notification-preferences", JSON.stringify(notificationPreferences));
  }, [notificationPreferences]);
  useEffect(() => {
    const channelId = getCurrentConversationId();
    if (channelId) setUnreadCounts((current) => {
      if (!(channelId in current)) return current;
      const next = { ...current };
      delete next[channelId];
      return next;
    });
    setPinnedMessages([]);
    setPinsError("");
    setShowPinsPanel(false);
    setReplyingTo(null);
    setEditingMessageId(null);
    setEditingMessageDraft("");
    setPendingPasteAttachments((current) => {
      current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    setShowNotificationMenu(false);
    if (!channelId || connection !== "connected") return;
    void reloadPinnedMessages(channelId);
  }, [activeDmUser?.id, activeGroup?.id, selectedServer?.id, selectedServerChannelId, connection]);

  useEffect(() => {
    if (!authToken) { setAuthState("loggedOut"); return; }
    let active = true;
    fetch(`${getServerUrl()}/api/me`, { headers: { Authorization: `Bearer ${authToken}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error("Sessão inválida");
        return response.json() as Promise<{ user: Account }>;
      })
      .then((payload) => {
        if (!active) return;
        setAccount(payload.user);
        setProfileStatus(payload.user.status);
        setProfileBioDraft(payload.user.bio ?? "");
        setProfileBannerDraft(null);
        setAuthState("loggedIn");
        updateSettings({ displayName: payload.user.displayName });
      })
      .catch((error) => {
        if (!active) return;
        // Keep the stored session when the host is offline; only clear it for an actual HTTP/session error.
        if (error instanceof TypeError) {
          setAuthState("loggedOut");
          return;
        }
        localStorage.removeItem("projeto-chat-session");
        setAuthToken("");
        setAccount(null);
        setAuthState("loggedOut");
      });
    return () => { active = false; };
  // Session recovery runs only once on startup; login updates auth state directly.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (authTokenRef.current) headers.set("Authorization", `Bearer ${authTokenRef.current}`);
    if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await fetch(`${getServerUrl()}${path}`, { ...init, headers });
    } catch (error) {
      throw new Error(describeFetchFailure(error));
    }
    const payload = await response.json().catch(() => ({})) as T & { error?: string };
    if (!response.ok) throw new Error(payload.error || `Falha na solicitação (${response.status}).`);
    return payload;
  }

  useEffect(() => {
    if (authState !== "loggedIn" || !authToken || !pendingInviteCode) return;
    let active = true;
    void apiRequest<{ server: ServerSummary }>("/api/servers/join", {
      method: "POST",
      body: JSON.stringify({ inviteCode: pendingInviteCode })
    }).then(async (result) => {
      if (!active) return;
      await reloadServers();
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServer(result.server);
      setSelectedServerChannelId(result.server.channelId);
      setActivePage("chat");
      setFriendFeedback(`Você entrou em ${result.server.name} pelo convite.`);
      localStorage.removeItem("projeto-chat-pending-invite");
      setPendingInviteCode("");
    }).catch((error) => {
      if (!active) return;
      setFriendFeedback(error instanceof Error ? error.message : "Não foi possível aceitar o convite.");
      localStorage.removeItem("projeto-chat-pending-invite");
      setPendingInviteCode("");
    });
    return () => { active = false; };
  }, [authState, authToken, pendingInviteCode]);

  useEffect(() => {
    if (authState !== "loggedIn" || !authToken || !pendingBridgeCode) return;
    let active = true;
    const bridge = decodeBridgePayload(pendingBridgeCode);
    if (!bridge) {
      localStorage.removeItem("projeto-chat-pending-bridge");
      setPendingBridgeCode("");
      setFriendFeedback("O link de continuidade expirou ou é inválido. Gere outro pelo Chat Bridge.");
      return;
    }
    void apiRequest<{ servers: ServerSummary[] }>("/api/servers").then((payload) => {
      if (!active) return;
      const target = payload.servers.find((server) => server.id === bridge.serverId);
      if (!target) throw new Error("Sua conta não tem acesso ao servidor indicado no link.");
      const targetChannel = target.channels?.find((channel) => channel.id === bridge.channelId && channel.type === "text");
      setServers(payload.servers);
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServer(target);
      setSelectedServerChannelId(targetChannel?.id ?? target.channelId);
      setActivePage("chat");
      setFriendFeedback(`Continuidade aberta: ${target.name} · #${targetChannel?.name ?? "canal padrão"}.`);
      localStorage.removeItem("projeto-chat-pending-bridge");
      setPendingBridgeCode("");
    }).catch((error) => {
      if (!active) return;
      setFriendFeedback(error instanceof Error ? error.message : "Não foi possível abrir o contexto recebido.");
      localStorage.removeItem("projeto-chat-pending-bridge");
      setPendingBridgeCode("");
    });
    return () => { active = false; };
  }, [authState, authToken, pendingBridgeCode]);

  function getCurrentConversationId() {
    if (activeDmUser && account) return `dm_${[account.id, activeDmUser.id].sort().join("_")}`;
    if (activeGroup) return activeGroup.channelId;
    return selectedServer ? (selectedServerChannelId || selectedServer.channelId) : "";
  }

  async function reloadPinnedMessages(channelId = getCurrentConversationId()) {
    if (!channelId) { setPinnedMessages([]); return; }
    try {
      const payload = await apiRequest<{ pinned: PinnedMessageEntry[] }>(`/api/pins?channelId=${encodeURIComponent(channelId)}`);
      if (getCurrentConversationId() === channelId) setPinnedMessages(payload.pinned);
    } catch (error) {
      if (getCurrentConversationId() === channelId) {
        setPinnedMessages([]);
        setPinsError(error instanceof Error ? error.message : "Não foi possível carregar as mensagens fixadas.");
      }
    }
  }

  async function togglePinnedMessage(message: ChatMessage) {
    const channelId = getCurrentConversationId();
    if (!channelId) return;
    const isPinned = pinnedMessages.some((item) => item.messageId === message.id);
    try {
      await apiRequest("/api/pins", {
        method: isPinned ? "DELETE" : "POST",
        body: JSON.stringify({ channelId, messageId: message.id })
      });
      await reloadPinnedMessages(channelId);
    } catch (error) {
      setPinsError(error instanceof Error ? error.message : "Não foi possível atualizar a mensagem fixada.");
      window.setTimeout(() => setPinsError(""), 4500);
    }
  }

  function replyToMessage(message: ChatMessage) {
    setReplyingTo(message);
    setEditingMessageId(null);
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(), 40);
  }

  function beginEditMessage(message: ChatMessage) {
    setEditingMessageId(message.id);
    setEditingMessageDraft(message.content);
    setReplyingTo(null);
  }

  function saveEditedMessage(message: ChatMessage) {
    const content = editingMessageDraft.trim();
    const channelId = getCurrentConversationId();
    if (!socketRef.current?.connected || !channelId) return;
    if (!content && !message.attachments?.length) {
      setFriendFeedback("Uma mensagem sem texto precisa manter pelo menos um anexo.");
      return;
    }
    socketRef.current.emit("message:edit", { channelId, messageId: message.id, content });
    setEditingMessageId(null);
    setEditingMessageDraft("");
  }

  function deleteChatMessage(message: ChatMessage) {
    const channelId = getCurrentConversationId();
    if (!socketRef.current?.connected || !channelId) return;
    if (!window.confirm("Excluir esta mensagem? Essa ação não pode ser desfeita.")) return;
    socketRef.current.emit("message:delete", { channelId, messageId: message.id });
  }

  function toggleMessageReaction(message: ChatMessage, emoji: string) {
    const channelId = getCurrentConversationId();
    if (!channelId || !socketRef.current?.connected) return;
    socketRef.current.emit("message:reaction", { channelId, messageId: message.id, emoji });
  }

  function jumpToMessage(messageId: string) {
    setShowPinsPanel(false);
    window.setTimeout(() => {
      const target = document.getElementById(`message-${messageId}`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      target?.classList.add("message-jump-highlight");
      window.setTimeout(() => target?.classList.remove("message-jump-highlight"), 1500);
    }, 80);
  }

  function getNotificationModeForChannel(channelId: string): NotificationMode {
    const preferences = notificationPreferencesRef.current;
    const channelOverride = preferences[channelId];
    if (channelOverride) return channelOverride;
    const server = serversRef.current.find((item) => item.channels.some((channel) => channel.id === channelId));
    return server ? preferences[`server:${server.id}`] ?? "all" : "all";
  }

  function setCurrentNotificationMode(mode: NotificationMode) {
    const channelId = getCurrentConversationId();
    if (!channelId) return;
    setNotificationPreferences((current) => ({ ...current, [channelId]: mode }));
    setShowNotificationMenu(false);
  }

  function clearCurrentChannelNotificationOverride() {
    const channelId = getCurrentConversationId();
    if (!channelId) return;
    setNotificationPreferences((current) => {
      const next = { ...current };
      delete next[channelId];
      return next;
    });
    setShowNotificationMenu(false);
  }

  function setServerNotificationMode(mode: NotificationMode) {
    if (!selectedServer) return;
    setNotificationPreferences((current) => ({ ...current, [`server:${selectedServer.id}`]: mode }));
  }

  function getCurrentNotificationMode(): NotificationMode {
    const channelId = getCurrentConversationId();
    if (!channelId) return "all";
    const channelOverride = notificationPreferences[channelId];
    if (channelOverride) return channelOverride;
    return selectedServer ? notificationPreferences[`server:${selectedServer.id}`] ?? "all" : "all";
  }

  async function reloadFriends() {
    try {
      const payload = await apiRequest<{ friends: Account[]; incoming: FriendRequest[]; outgoing: FriendRequest[] }>("/api/friends");
      setFriends(payload.friends);
      setIncomingFriendRequests(payload.incoming);
      setOutgoingFriendRequests(payload.outgoing);
    } catch (error) { console.warn("Não foi possível atualizar amigos:", error); }
  }

  async function reloadBlockedUsers() {
    try {
      const payload = await apiRequest<{ blocked: Account[] }>("/api/blocks");
      setBlockedUsers(payload.blocked);
    } catch (error) { console.warn("Não foi possível carregar a lista de bloqueados:", error); }
  }

  async function reloadServers() {
    try {
      const payload = await apiRequest<{ servers: ServerSummary[] }>("/api/servers");
      // Compatibilidade com dados persistidos por versões anteriores: nenhuma
      // tela deve quebrar se um servidor antigo ainda não tiver categorias/roles.
      const normalizedServers = payload.servers.map((server) => ({
        ...server,
        categories: Array.isArray(server.categories) ? server.categories : [],
        channels: Array.isArray(server.channels) ? server.channels : [],
        roles: Array.isArray(server.roles) ? server.roles : [],
        currentUserRoleIds: Array.isArray(server.currentUserRoleIds) ? server.currentUserRoleIds : [],
        currentUserPermissions: Array.isArray(server.currentUserPermissions) ? server.currentUserPermissions : []
      }));
      setServers(normalizedServers);
      const current = selectedServerRef.current;
      const chosen = current ? normalizedServers.find((server) => server.id === current.id) ?? null : null;
      setSelectedServer(chosen);
      if (chosen && !chosen.channels.some((channel) => channel.id === selectedServerChannelIdRef.current && channel.type === "text")) {
        setSelectedServerChannelId(chosen.channelId);
      }
    } catch (error) { console.warn("Não foi possível carregar servidores:", error); }
  }

  async function reloadGroups() {
    try {
      const payload = await apiRequest<{ groups: GroupSummary[] }>("/api/groups");
      setGroups(payload.groups);
      setActiveGroup((current) => current ? payload.groups.find((group) => group.id === current.id) ?? null : null);
    } catch (error) { console.warn("Não foi possível carregar grupos:", error); }
  }

  useEffect(() => {
    if (authState !== "loggedIn" || !authToken) return;
    void listSoundOverrides().then((keys) => setMemberSoundKeys(keys.filter((key) => key.startsWith("member-")))).catch(() => undefined);
    void reloadFriends();
    void reloadBlockedUsers();
    void reloadServers();
    void reloadGroups();
    // Data is refreshed again by authenticated socket notifications.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState, authToken]);

  async function playSound(key: SoundKey, headphoneAction?: "mute" | "unmute") {
    const current = settingsRef.current;
    if (!current.soundsEnabled || current.soundVolume <= 0) {
      console.warn(`[sound:${key}] playback skipped`, {
        soundsEnabled: current.soundsEnabled,
        soundVolume: current.soundVolume
      });
      return;
    }
    let temporaryUrl: string | null = null;
    let playbackAudio: HTMLAudioElement | null = null;
    try {
      // O som do fone é disparado diretamente no clique do usuário. Não aguarde
      // o IndexedDB antes de audio.play(), pois isso pode consumir a ativação
      // transitória do navegador e fazer o efeito ser bloqueado.
      const override = key === "headphoneToggle" ? null : await loadSoundOverrideForPlayback(key);
      const bundledSource = key === "headphoneToggle"
        ? `./sounds/headphone-toggle.mp3?pc-audio=0.25.0-${headphoneAction ?? "toggle"}`
        : soundFiles[key];
      const source = override ? (temporaryUrl = URL.createObjectURL(override)) : bundledSource;
      const audio = new Audio(source);
      playbackAudio = audio;
      attachAudioDiagnostics(audio, `sound:${key}`);
      audio.volume = current.soundVolume;
      console.info(`[sound:${key}] playback requested`, {
        sourceType: override ? "custom" : "bundled",
        source: audio.src,
        soundsEnabled: current.soundsEnabled,
        soundVolume: current.soundVolume
      });
      const cleanupLimit = attachSoundDurationLimit(audio, {
        onFinish: () => {
          if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
        }
      });
      try {
        await audio.play();
        console.info(`[sound:${key}] play() resolved`, describeAudioState(audio));
      } catch (error) {
        cleanupLimit();
        throw error;
      }
    } catch (error) {
      if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
      console.error(`[sound:${key}] playback failed`, {
        error: describeAudioFailure(error, playbackAudio ?? undefined),
        audio: playbackAudio ? describeAudioState(playbackAudio) : null
      });
    }
  }

  async function playMemberEventSound(userId: string, event: "join" | "leave") {
    const current = settingsRef.current;
    if (!current.soundsEnabled || current.soundVolume <= 0) return;
    try {
      const key = `member-${event}-${userId}`;
      const blob = await loadSoundOverride(key);
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.volume = current.soundVolume;
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (error) { console.warn("Não foi possível tocar o som personalizado do participante:", error); }
  }

  function chooseMemberSound(userId: string, event: "join" | "leave") {
    pendingMemberSoundRef.current = { userId, event };
    memberSoundFileInputRef.current?.click();
  }

  async function handleMemberSoundSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    const pending = pendingMemberSoundRef.current;
    pendingMemberSoundRef.current = null;
    if (!file || !pending) return;
    if (!file.type.startsWith("audio/") || file.size > 5 * 1024 * 1024) {
      setFriendFeedback("Escolha um arquivo de áudio de até 5 MB.");
      return;
    }
    try {
      const key = `member-${pending.event}-${pending.userId}`;
      await saveSoundOverride(key, file);
      setMemberSoundKeys((current) => current.includes(key) ? current : [...current, key]);
      setFriendFeedback(`Som personalizado de ${pending.event === "join" ? "entrada" : "saída"} salvo.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível salvar o som."); }
  }

  function stopSoundPreview() {
    soundPreviewLimitCleanupRef.current?.();
    soundPreviewLimitCleanupRef.current = null;
    soundPreviewRef.current?.pause();
    if (soundPreviewRef.current) { soundPreviewRef.current.currentTime = 0; soundPreviewRef.current = null; }
    if (soundPreviewUrlRef.current) { URL.revokeObjectURL(soundPreviewUrlRef.current); soundPreviewUrlRef.current = null; }
    setPreviewingSound(null);
  }

  async function previewSound(key: SoundKey) {
    if (previewingSound === key) { stopSoundPreview(); return; }
    stopSoundPreview();
    const current = settingsRef.current;
    setSoundFeedback("");
    if (!current.soundsEnabled || current.soundVolume <= 0) {
      const reason = !current.soundsEnabled ? "os sons da interface estão desativados" : "o volume dos sons está em zero";
      const message = `Prévia não iniciada: ${reason} (soundsEnabled=${current.soundsEnabled}, soundVolume=${current.soundVolume}).`;
      console.warn(`[sound:${key}] preview skipped`, {
        soundsEnabled: current.soundsEnabled,
        soundVolume: current.soundVolume
      });
      setSoundFeedback(message);
      return;
    }
    let playbackAudio: HTMLAudioElement | null = null;
    try {
      const override = key === "headphoneToggle" ? null : await loadSoundOverrideForPlayback(key);
      const source = override ? (soundPreviewUrlRef.current = URL.createObjectURL(override)) : soundFiles[key];
      const audio = new Audio(source);
      playbackAudio = audio;
      soundPreviewRef.current = audio;
      attachAudioDiagnostics(audio, `sound:preview:${key}`, (message) => {
        if (soundPreviewRef.current === audio) setSoundFeedback(`Falha na prévia: ${message}`);
      });
      audio.volume = current.soundVolume;
      console.info(`[sound:preview:${key}] playback requested`, {
        sourceType: override ? "custom" : "bundled",
        source: audio.src,
        soundsEnabled: current.soundsEnabled,
        soundVolume: current.soundVolume
      });
      soundPreviewLimitCleanupRef.current = attachSoundDurationLimit(audio, { onFinish: stopSoundPreview });
      setPreviewingSound(key);
      await audio.play();
      console.info(`[sound:preview:${key}] play() resolved`, describeAudioState(audio));
      setSoundFeedback(`Prévia iniciada (${override ? "som personalizado" : "som original"}, volume ${Math.round(current.soundVolume * 100)}%).`);
    } catch (error) {
      const message = describeAudioFailure(error, playbackAudio ?? undefined);
      console.error(`[sound:preview:${key}] playback failed`, {
        error: message,
        audio: playbackAudio ? describeAudioState(playbackAudio) : null
      });
      stopSoundPreview();
      setSoundFeedback(`Não foi possível tocar a prévia: ${message}`);
    }
  }

  async function startRingtone() {
    // Invalida qualquer carregamento anterior antes de iniciar um novo toque.
    stopRingtone();
    const requestId = ringtoneRequestRef.current;
    setRingtoneSilenced(false);
    const current = settingsRef.current;
    if (!current.soundsEnabled || current.soundVolume <= 0) return;
    try {
      const override = await loadSoundOverride("incomingCall").catch(() => null);
      // A chamada pode ter sido atendida/encerrada enquanto o IndexedDB carregava o áudio.
      if (requestId !== ringtoneRequestRef.current) return;
      const source = override ? (ringtoneObjectUrlRef.current = URL.createObjectURL(override)) : soundFiles.incomingCall;
      const audio = new Audio(source);
      ringtoneRef.current = audio;
      audio.loop = true;
      audio.preload = "auto";
      audio.currentTime = 0;
      audio.volume = settingsRef.current.soundVolume;
      ringtoneLimitCleanupRef.current = attachSoundDurationLimit(audio, { loop: true });
      await audio.play();
      if (requestId !== ringtoneRequestRef.current) {
        audio.pause();
        audio.currentTime = 0;
      }
    } catch (error) {
      if (requestId === ringtoneRequestRef.current) {
        console.warn("Toque de chamada indisponível:", error);
        stopRingtone();
      }
    }
  }

  function stopRingtone() {
    // O contador também cancela um startRingtone que ainda esteja aguardando o IndexedDB.
    ringtoneRequestRef.current += 1;
    ringtoneLimitCleanupRef.current?.();
    ringtoneLimitCleanupRef.current = null;
    const audio = ringtoneRef.current;
    ringtoneRef.current = null;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audio.removeAttribute("src");
      audio.load();
    }
    if (ringtoneObjectUrlRef.current) {
      URL.revokeObjectURL(ringtoneObjectUrlRef.current);
      ringtoneObjectUrlRef.current = null;
    }
  }

  function updateSettings(patch: Partial<AppSettings>) {
    setSettings((current) => ({ ...current, ...patch }));
  }

  async function refreshAudioDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((device) => device.kind === "audioinput");
      const cameras = devices.filter((device) => device.kind === "videoinput");
      setAudioInputs(inputs);
      setVideoInputs(cameras);
      setDeviceStatus(inputs.length ? `${inputs.length} microfone(s) encontrado(s).` : "Nenhum microfone detectado.");
      setCameraStatus(cameras.length ? `${cameras.length} câmera(s) encontrada(s).` : "Nenhuma câmera detectada.");
    } catch {
      setDeviceStatus("Não foi possível listar os microfones.");
      setCameraStatus("Não foi possível listar as câmeras.");
    }
  }

  async function requestMicrophonePermission() {
    try {
      setDeviceStatus("Solicitando acesso ao microfone...");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      stream.getTracks().forEach((track) => track.stop());
      await refreshAudioDevices();
      setDeviceStatus("Permissão concedida. Escolha seu microfone na lista.");
    } catch (error) {
      console.warn("Acesso ao microfone recusado:", error);
      setDeviceStatus("Acesso negado. Confira as permissões de microfone do Windows.");
    }
  }

  async function requestCameraPermission() {
    try {
      setCameraStatus("Solicitando acesso à câmera...");
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stream.getTracks().forEach((track) => track.stop());
      await refreshAudioDevices();
      setCameraStatus("Permissão concedida. Escolha uma câmera ou inicie a prévia.");
    } catch (error) {
      console.warn("Acesso à câmera recusado:", error);
      setCameraStatus("Acesso negado. Confira as permissões de câmera do Windows.");
    }
  }

  async function startCameraPreview() {
    try {
      cameraPreviewStreamRef.current?.getTracks().forEach((track) => track.stop());
      cameraPreviewStreamRef.current = null;
      setCameraPreviewStream(null);
      const resolution = settings.cameraResolution === "1080p"
        ? { width: 1920, height: 1080 }
        : { width: 1280, height: 720 };
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: resolution.width },
          height: { ideal: resolution.height },
          frameRate: { ideal: 30, max: 30 },
          ...(settings.cameraDeviceId ? { deviceId: { exact: settings.cameraDeviceId } } : {})
        }
      });
      cameraPreviewStreamRef.current = stream;
      setCameraPreviewStream(stream);
      setCameraStatus("Prévia da câmera ativa. Somente você consegue ver esta imagem.");
      // A enumeração de dispositivos é auxiliar: algumas permissões/driver de
      // áudio do Windows podem rejeitá-la mesmo com o microfone já capturado.
      // Não deixe essa falha derrubar uma chamada que o servidor já aceitou.
      void refreshAudioDevices().catch((deviceError) => {
        console.warn("Não foi possível atualizar a lista de dispositivos durante a chamada:", deviceError);
      });
    } catch (error) {
      console.warn("Não foi possível iniciar a prévia da câmera:", error);
      setCameraStatus("Não foi possível abrir a câmera. Verifique se outro aplicativo está usando o dispositivo.");
    }
  }

  function stopCameraPreview() {
    cameraPreviewStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraPreviewStreamRef.current = null;
    setCameraPreviewStream(null);
    setCameraStatus("Prévia encerrada.");
  }

  function stopMicrophoneTest() {
    if (microphoneTestFrameRef.current !== null) cancelAnimationFrame(microphoneTestFrameRef.current);
    microphoneTestFrameRef.current = null;
    microphoneTestStreamRef.current?.getTracks().forEach((track) => track.stop());
    microphoneTestStreamRef.current = null;
    microphoneTestMonitorGainRef.current = null;
    microphoneTestInputGainRef.current = null;
    const previousCallAudioStates = microphoneCallAudioStatesRef.current;
    microphoneCallAudioStatesRef.current = null;
    if (previousCallAudioStates) {
      let anyTrackEnabled = false;
      previousCallAudioStates.forEach((wasEnabled, track) => {
        if (track.readyState === "live") {
          const restoreEnabled = settingsRef.current.pushToTalkEnabled ? false : wasEnabled;
          track.enabled = restoreEnabled;
          if (restoreEnabled) anyTrackEnabled = true;
        }
      });
      if (callActive) {
        setMuted(!anyTrackEnabled);
        publishCallMediaState(!anyTrackEnabled, deafened);
      }
    }
    void microphoneTestContextRef.current?.close().catch(() => undefined);
    microphoneTestContextRef.current = null;
    setMicrophoneTestMonitoring(false);
    setMicrophoneTestActive(false);
    setMicrophoneLevel(0);
    setMicrophoneTestStatus("Teste encerrado. Nenhum áudio foi enviado.");
  }

  async function startMicrophoneTest() {
    stopMicrophoneTest();
    if (callActive) {
      const audioTracks = localStreamRef.current?.getAudioTracks() ?? [];
      microphoneCallAudioStatesRef.current = new Map(audioTracks.map((track) => [track, track.enabled]));
      audioTracks.forEach((track) => { track.enabled = false; });
      setMuted(true);
      publishCallMediaState(true, deafened);
    }
    try {
      setMicrophoneTestStatus("Aguardando permissão do microfone...");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          ...(settings.microphoneDeviceId ? { deviceId: { exact: settings.microphoneDeviceId } } : {})
        },
        video: false
      });
      microphoneTestStreamRef.current = stream;
      const context = new AudioContext({ latencyHint: "interactive" });
      microphoneTestContextRef.current = context;
      const source = context.createMediaStreamSource(stream);
      const inputGain = context.createGain();
      inputGain.gain.value = clampMixerVolume(settingsRef.current.microphoneVolume) / 100;
      microphoneTestInputGainRef.current = inputGain;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -6;
      compressor.knee.value = 12;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.22;
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      const monitorGain = context.createGain();
      monitorGain.gain.value = 0;
      source.connect(inputGain);
      inputGain.connect(compressor);
      compressor.connect(analyser);
      analyser.connect(monitorGain);
      monitorGain.connect(context.destination);
      microphoneTestMonitorGainRef.current = monitorGain;
      await context.resume();
      const samples = new Uint8Array(analyser.fftSize);
      setMicrophoneTestActive(true);
      setMicrophoneTestStatus("Fale normalmente para verificar o nível de entrada.");
      const updateMeter = () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          sum += normalized * normalized;
        }
        const rms = Math.sqrt(sum / samples.length);
        setMicrophoneLevel(Math.min(100, Math.round(rms * 280)));
        microphoneTestFrameRef.current = requestAnimationFrame(updateMeter);
      };
      microphoneTestFrameRef.current = requestAnimationFrame(updateMeter);
      await refreshAudioDevices();
    } catch (error) {
      console.warn("Teste do microfone não iniciado:", error);
      stopMicrophoneTest();
      setMicrophoneTestStatus("Não foi possível abrir o microfone. Confira a permissão do Windows.");
    }
  }

  async function handleCustomSoundSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    const key = pendingSoundKeyRef.current;
    pendingSoundKeyRef.current = null;
    if (!file || !key) return;
    if (!file.type.startsWith("audio/")) {
      setSoundFeedback("Escolha um arquivo de áudio (MP3, WAV, OGG ou M4A).");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setSoundFeedback("O som precisa ter no máximo 8 MB.");
      return;
    }
    try {
      const context = new AudioContext();
      let duration = 0;
      let waveform: number[] = [];
      try {
        const decoded = await context.decodeAudioData(await file.arrayBuffer());
        duration = decoded.duration;
        waveform = buildWaveformPeaks(decoded);
      } finally { await context.close().catch(() => undefined); }
      if (!Number.isFinite(duration) || duration <= 0) throw new Error("A duração deste áudio não pôde ser identificada.");
      closeSoundClipEditor();
      const previewUrl = URL.createObjectURL(file);
      setSoundClipEditor({ key, file, duration, start: 0, end: Math.min(MAX_SOUND_DURATION_SECONDS, duration), previewUrl, waveform });
      setSoundFeedback("Escolha o trecho que deseja usar. O limite é de 5 segundos.");
    } catch (error) {
      setSoundFeedback(error instanceof Error ? `Não foi possível abrir esse áudio: ${error.message}` : "Não foi possível processar esse áudio. Tente MP3, WAV, OGG ou M4A.");
    }
  }

  function closeSoundClipEditor() {
    const audio = soundClipPreviewRef.current;
    if (audio) { audio.pause(); audio.currentTime = 0; }
    setSoundClipPreviewing(false);
    setSoundClipEditor((current) => {
      if (current?.previewUrl) URL.revokeObjectURL(current.previewUrl);
      return null;
    });
  }

  function updateSoundClipStart(value: number) {
    setSoundClipEditor((current) => {
      if (!current) return current;
      const start = Math.max(0, Math.min(value, Math.max(0, current.duration - 0.1)));
      const end = Math.min(current.duration, Math.max(start + 0.1, Math.min(current.end, start + MAX_SOUND_DURATION_SECONDS)));
      return { ...current, start, end };
    });
    setSoundClipPreviewing(false);
    if (soundClipPreviewRef.current) soundClipPreviewRef.current.pause();
  }

  function updateSoundClipEnd(value: number) {
    setSoundClipEditor((current) => {
      if (!current) return current;
      const end = Math.max(current.start + 0.1, Math.min(value, current.duration, current.start + MAX_SOUND_DURATION_SECONDS));
      return { ...current, end };
    });
    setSoundClipPreviewing(false);
    if (soundClipPreviewRef.current) soundClipPreviewRef.current.pause();
  }

  function handleClipWaveformPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!soundClipEditor) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const startRatio = soundClipEditor.start / soundClipEditor.duration;
    const endRatio = soundClipEditor.end / soundClipEditor.duration;
    let mode: "start" | "end" | "move";
    if (ratio > startRatio && ratio < endRatio) mode = "move";
    else mode = Math.abs(ratio - startRatio) <= Math.abs(ratio - endRatio) ? "start" : "end";
    soundClipDragRef.current = { mode, anchorRatio: ratio, start: soundClipEditor.start, end: soundClipEditor.end };
    event.currentTarget.setPointerCapture(event.pointerId);
    setSoundClipPreviewing(false);
    if (soundClipPreviewRef.current) soundClipPreviewRef.current.pause();
    handleClipWaveformPointerMove(event);
  }

  function handleClipWaveformPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = soundClipDragRef.current;
    if (!drag || !soundClipEditor) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const delta = (ratio - drag.anchorRatio) * soundClipEditor.duration;
    if (drag.mode === "move") {
      const length = drag.end - drag.start;
      const start = Math.max(0, Math.min(soundClipEditor.duration - length, drag.start + delta));
      setSoundClipEditor((current) => current ? { ...current, start, end: start + length } : current);
    } else if (drag.mode === "start") {
      const start = Math.max(0, Math.min(drag.end - 0.1, Math.min(drag.end - 0.1, drag.start + delta)));
      setSoundClipEditor((current) => current ? { ...current, start } : current);
    } else {
      const end = Math.max(drag.start + 0.1, Math.min(soundClipEditor.duration, drag.end + delta, drag.start + MAX_SOUND_DURATION_SECONDS));
      setSoundClipEditor((current) => current ? { ...current, end } : current);
    }
  }

  function handleClipWaveformPointerUp() {
    soundClipDragRef.current = null;
  }

  function toggleSoundClipPreview() {
    const audio = soundClipPreviewRef.current;
    if (!audio || !soundClipEditor) return;
    if (soundClipPreviewing) {
      audio.pause();
      setSoundClipPreviewing(false);
      return;
    }
    audio.currentTime = soundClipEditor.start;
    setSoundClipPreviewing(true);
    void audio.play().catch(() => { setSoundClipPreviewing(false); setSoundFeedback("Não foi possível reproduzir a prévia deste trecho."); });
  }

  function handleSoundClipPreviewTimeUpdate() {
    const audio = soundClipPreviewRef.current;
    if (!audio || !soundClipEditor || !soundClipPreviewing) return;
    if (audio.currentTime >= soundClipEditor.end) {
      audio.pause();
      audio.currentTime = soundClipEditor.start;
      setSoundClipPreviewing(false);
    }
  }

  async function saveCustomSoundClip() {
    if (!soundClipEditor) return;
    const editor = soundClipEditor;
    const selectedDuration = Math.min(MAX_SOUND_DURATION_SECONDS, editor.end - editor.start);
    try {
      const clipped = await trimCustomSoundToFiveSeconds(editor.file, editor.start, selectedDuration);
      await saveSoundOverride(editor.key, clipped.file);
      setCustomSoundKeys((current) => current.includes(editor.key) ? current : [...current, editor.key]);
      setSoundFeedback(`Trecho salvo: ${clipped.file.name} · ${selectedDuration.toFixed(2).replace(".", ",")}s.`);
      closeSoundClipEditor();
    } catch (error) {
      setSoundFeedback(error instanceof Error ? `Não foi possível salvar esse trecho: ${error.message}` : "Não foi possível salvar o trecho de áudio.");
    }
  }

  async function restoreDefaultSound(key: SoundKey) {
    try {
      await removeSoundOverride(key);
      setCustomSoundKeys((current) => current.filter((item) => item !== key));
      setSoundFeedback("Som original restaurado.");
    } catch (error) {
      setSoundFeedback(error instanceof Error ? error.message : "Não foi possível restaurar o som.");
    }
  }

  async function loadScreenSources() {
    if (!window.desktop?.getDisplaySources) {
      setScreenSourceStatus("A seleção de monitores está disponível na versão Windows do Projeto Chat.");
      return;
    }
    setLoadingScreenSources(true);
    setScreenShareError("");
    try {
      const sources = await window.desktop.getDisplaySources();
      setScreenSources(sources);
      const tabSources = sources.filter((source) => screenSourceTab === "screens" ? source.id.startsWith("screen:") : !source.id.startsWith("screen:"));
      const preferredId = tabSources.some((source) => source.id === selectedScreenSourceId)
        ? selectedScreenSourceId
        : (tabSources[0]?.id ?? "");
      setSelectedScreenSourceId(preferredId);
      if (preferredId && window.desktop?.selectDisplaySource) {
        const accepted = await window.desktop.selectDisplaySource(preferredId);
        if (!accepted) setScreenShareError("A fonte selecionada mudou. Atualize a lista de monitores.");
      }
      setScreenSourceStatus(sources.length ? `${sources.length} fonte(s) encontrada(s).` : "Nenhum monitor ou janela disponível.");
    } catch (error) {
      console.error("Falha ao listar fontes de tela:", error);
      setScreenSourceStatus("Não foi possível listar os monitores e janelas.");
    } finally {
      setLoadingScreenSources(false);
    }
  }

  useEffect(() => {
    void refreshAudioDevices();
    void listSoundOverrides().then((keys) => setCustomSoundKeys(keys.filter((key): key is SoundKey => Object.prototype.hasOwnProperty.call(soundFiles, key)))).catch((error) => console.warn("Biblioteca de sons indisponível:", error));
  }, []);

  useEffect(() => {
    if (!settings.soundsEnabled || settings.soundVolume <= 0) { stopSoundPreview(); stopRingtone(); }
  }, [settings.soundsEnabled, settings.soundVolume]);

  useEffect(() => {
    const video = cameraPreviewRef.current;
    if (!video) return;
    video.srcObject = cameraPreviewStream;
    if (cameraPreviewStream) void video.play().catch(() => undefined);
  }, [cameraPreviewStream]);

  useEffect(() => {
    if (activePage === "screen") void loadScreenSources();
    if (activePage !== "settings") {
      if (cameraPreviewStreamRef.current) stopCameraPreview();
      if (microphoneTestStreamRef.current) stopMicrophoneTest();
    }
  }, [activePage]);

  async function configureScreenVideoSender(sender: RTCRtpSender, quality = settingsRef.current.screenShareQuality, frameRate = settingsRef.current.screenShareFrameRate) {
    const maxBitrate = quality === "2160p" ? (frameRate >= 120 ? 120_000_000 : 55_000_000)
      : quality === "1440p" ? 28_000_000
      : quality === "1080p" ? 16_000_000 : 8_000_000;
    try {
      const parameters = sender.getParameters();
      if (parameters.encodings?.[0]) {
        parameters.encodings[0].maxBitrate = maxBitrate;
        parameters.encodings[0].maxFramerate = frameRate;
        parameters.degradationPreference = frameRate >= 90 ? "maintain-framerate" : "balanced";
        await sender.setParameters(parameters);
      }
    } catch (error) {
      console.warn("Não foi possível aplicar o limite de qualidade da transmissão; usando negociação automática.", error);
    }
  }

  function createPeerConnection(peerId: string, displayName: string, avatarData?: string, userId = "", username?: string, friendCode?: string, microphoneMuted = false, deafened = false, serverMuted = false, serverDeafened = false, handRaised = false, stageSpeaker = true) {
    const existing = peerConnectionsRef.current.get(peerId);
    if (existing) return existing;

    const peerConnection = new RTCPeerConnection({
      iceServers: iceServersRef.current,
      iceTransportPolicy: "all"
    });

    const audioTransceiver = peerConnection.addTransceiver("audio", { direction: "sendrecv" });
    try {
      const audioCodecs = RTCRtpSender.getCapabilities?.("audio")?.codecs ?? [];
      const opusCodecs = audioCodecs.filter((codec) => codec.mimeType.toLowerCase() === "audio/opus");
      const otherCodecs = audioCodecs.filter((codec) => codec.mimeType.toLowerCase() !== "audio/opus");
      if (opusCodecs.length && typeof audioTransceiver.setCodecPreferences === "function") {
        audioTransceiver.setCodecPreferences([...opusCodecs, ...otherCodecs]);
      }
    } catch (error) {
      console.debug("[rtc:audio] Preferência de codec indisponível; usando a negociação padrão:", error);
    }
    // Reserva a segunda faixa de áudio usada pelo cliente 0.28.0, mantendo
    // os mesmos índices de mídia ao conversar com alguém que ainda não atualizou.
    peerConnection.addTransceiver("audio", { direction: "inactive" });
    const cameraVideoTransceiver = peerConnection.addTransceiver("video", { direction: "sendrecv" });
    const screenVideoTransceiver = peerConnection.addTransceiver("video", { direction: "sendrecv" });

    const localStream = localStreamRef.current;
    const outgoingAudioTrack = localStream?.getAudioTracks()[0] ?? null;
    if (outgoingAudioTrack) outgoingAudioTrack.contentHint = "speech";

    const mediaSetup = Promise.all([
      audioTransceiver.sender.replaceTrack(outgoingAudioTrack),
      cameraVideoTransceiver.sender.replaceTrack(localStream?.getVideoTracks()[0] ?? null),
      screenVideoTransceiver.sender.replaceTrack(screenStreamRef.current?.getVideoTracks()[0] ?? null)
    ]).then(async () => {
      try {
        const audioParameters = audioTransceiver.sender.getParameters();
        if (audioParameters.encodings?.length) {
          audioParameters.encodings[0].maxBitrate = 96_000;
          await audioTransceiver.sender.setParameters(audioParameters);
        }
      } catch (error) {
        console.debug("[rtc:audio] Não foi possível definir o bitrate de voz; usando o padrão:", error);
      }
      if (screenStreamRef.current) await configureScreenVideoSender(screenVideoTransceiver.sender);
    });
    peerMediaSetupRef.current.set(peerId, mediaSetup);
    void mediaSetup.catch((error) => console.error("[webrtc] Falha ao preparar as faixas de mídia:", error));

    cameraVideoSendersRef.current.set(peerConnection, cameraVideoTransceiver.sender);
    screenVideoSendersRef.current.set(peerConnection, screenVideoTransceiver.sender);

    const remoteStream = new MediaStream();
    const remoteScreenStream = new MediaStream();
    setRemotePeers((current) => ({
      ...current,
      [peerId]: { userId, displayName, avatarData, username, friendCode, microphoneMuted, deafened, serverMuted, serverDeafened, handRaised, stageSpeaker, stream: remoteStream, screenStream: remoteScreenStream }
    }));

    peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit("webrtc:ice-candidate", {
          to: peerId,
          candidate: event.candidate.toJSON()
        });
      }
    };

    peerConnection.ontrack = (event) => {
      const transceiverIndex = peerConnection.getTransceivers().indexOf(event.transceiver);
      const screenMid = screenVideoTransceiver.mid;
      const isScreenTrack = event.track.kind === "video" && (
        event.transceiver === screenVideoTransceiver
        || (screenMid !== null && event.transceiver.mid === screenMid)
        || transceiverIndex === 3
      );
      const targetStream = isScreenTrack ? remoteScreenStream : remoteStream;
      console.info("[webrtc:track]", {
        peer: displayName,
        kind: event.track.kind,
        state: event.track.readyState,
        muted: event.track.muted,
        mid: event.transceiver.mid,
        transceiverIndex,
        route: isScreenTrack ? "screen" : event.track.kind === "video" ? "camera" : "voice"
      });
      const refreshRemoteTrackState = () => {
        setRemotePeers((current) => {
          const peer = current[peerId];
          return peer ? { ...current, [peerId]: { ...peer } } : current;
        });
      };
      event.track.addEventListener("unmute", () => {
        console.info(`[webrtc:track] Faixa ${event.track.kind} liberada por ${displayName} (${isScreenTrack ? "tela" : "câmera/voz"}).`);
        refreshRemoteTrackState();
      }, { once: true });
      event.track.addEventListener("mute", refreshRemoteTrackState);
      event.track.addEventListener("ended", refreshRemoteTrackState, { once: true });
      if (!targetStream.getTracks().some((track) => track.id === event.track.id)) targetStream.addTrack(event.track);
      setRemotePeers((current) => ({
        ...current,
        [peerId]: { userId, displayName, avatarData, username, friendCode, microphoneMuted, deafened, serverMuted, serverDeafened, handRaised, stageSpeaker, stream: remoteStream, screenStream: remoteScreenStream }
      }));
    };

    peerConnection.oniceconnectionstatechange = () => {
      const state = peerConnection.iceConnectionState;
      console.info(`[webrtc:ice] ${displayName} (${peerId}): ${state}`);

      if (state === "failed") {
        setCallStatus("Falha na conexão de áudio. Tentando reiniciar a rota de mídia...");
        try {
          peerConnection.restartIce();
          void negotiatePeer(peerId, peerConnection, "reinício ICE após falha");
        } catch (error) {
          console.warn(`[webrtc:ice] Não foi possível reiniciar a conexão com ${displayName}:`, error);
        }
      } else if (state === "disconnected") {
        setCallStatus("Conexão de áudio interrompida. Tentando reconectar...");
      } else if (state === "checking") {
        setCallStatus("Estabelecendo conexão de áudio...");
      } else if (state === "connected" || state === "completed") {
        setCallStatus("Conexão de áudio estabelecida.");
      }
    };

    peerConnection.onicecandidateerror = (event) => {
      console.warn("[webrtc:ice-error]", {
        peer: displayName,
        code: event.errorCode,
        message: event.errorText,
        url: event.url
      });
    };

    peerConnection.onconnectionstatechange = () => {
      console.info(`[webrtc:peer] ${displayName} (${peerId}): ${peerConnection.connectionState}`);

      if (peerConnection.connectionState === "failed") {
        setCallStatus("A conexão de mídia falhou. Verifique a rede e o servidor TURN.");
      }
    };

    peerConnectionsRef.current.set(peerId, peerConnection);
    return peerConnection;
  }

  function isPolitePeer(peerId: string) {
    const localPeerId = socketRef.current?.id ?? "";
    return Boolean(localPeerId && localPeerId.localeCompare(peerId) > 0);
  }

  async function negotiatePeer(peerId: string, peerConnection: RTCPeerConnection, reason: string) {
    const previous = negotiationQueueRef.current.get(peerId) ?? Promise.resolve();
    const negotiation = previous.catch(() => undefined).then(async () => {
      if (peerConnection.connectionState === "closed") return;
      if (peerConnection.signalingState !== "stable" || makingOfferPeersRef.current.has(peerId)) {
        pendingRenegotiationPeersRef.current.add(peerId);
        console.info(`[webrtc:negotiation] ${peerId}: ${reason} adiada (${peerConnection.signalingState}).`);
        return;
      }

      makingOfferPeersRef.current.add(peerId);
      try {
        await (peerMediaSetupRef.current.get(peerId) ?? Promise.resolve());
        if (peerConnection.signalingState !== "stable") {
          pendingRenegotiationPeersRef.current.add(peerId);
          return;
        }

        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);
        if (peerConnection.localDescription?.type !== "offer") return;

        socketRef.current?.emit("webrtc:offer", {
          to: peerId,
          description: peerConnection.localDescription
        });
        console.info(`[webrtc:negotiation] Oferta enviada para ${peerId} (${reason}).`, {
          signalingState: peerConnection.signalingState,
          transceivers: peerConnection.getTransceivers().map((transceiver) => ({
            kind: transceiver.receiver.track.kind,
            mid: transceiver.mid,
            direction: transceiver.direction,
            currentDirection: transceiver.currentDirection,
            sendingTrack: Boolean(transceiver.sender.track)
          }))
        });
      } catch (error) {
        console.error(`[webrtc:negotiation] Falha ao negociar com ${peerId} (${reason}):`, error);
        setCallStatus("Não foi possível atualizar o envio de áudio/vídeo. Tentando novamente ao estabilizar a chamada.");
        pendingRenegotiationPeersRef.current.add(peerId);
      } finally {
        makingOfferPeersRef.current.delete(peerId);
      }
    });

    negotiationQueueRef.current.set(peerId, negotiation.then(() => undefined, () => undefined));
    await negotiation;
  }

  function flushPendingNegotiation(peerId: string, peerConnection: RTCPeerConnection) {
    if (!pendingRenegotiationPeersRef.current.has(peerId) || peerConnection.signalingState !== "stable") return;
    pendingRenegotiationPeersRef.current.delete(peerId);
    void Promise.resolve().then(() => negotiatePeer(peerId, peerConnection, "alteração de mídia pendente"));
  }

  async function sendOffer(peer: PeerSummary) {
    const peerConnection = createPeerConnection(peer.peerId, peer.displayName, peer.avatarData, peer.userId, peer.username, peer.friendCode, peer.microphoneMuted, peer.deafened, peer.serverMuted, peer.serverDeafened, peer.handRaised, peer.stageSpeaker);
    await negotiatePeer(peer.peerId, peerConnection, "entrada inicial na chamada");
  }

  async function applyPendingCandidates(peerId: string, peerConnection: RTCPeerConnection) {
    const pending = pendingCandidatesRef.current.get(peerId) ?? [];
    pendingCandidatesRef.current.delete(peerId);
    for (const candidate of pending) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        console.warn("Candidato ICE ignorado:", error);
      }
    }
  }

  useEffect(() => {
    if (authState !== "loggedIn" || !authToken || !account) return;
    let active = true;
    let connectionSocket: Socket | null = null;

    // Baixe as credenciais TURN antes de abrir o socket: o servidor pode enviar
    // a lista de participantes imediatamente após a conexão e os peers precisam
    // nascer já com a configuração ICE central correta.
    const startConnection = async () => {
      try {
        const rtcConfig = await apiRequest<{ iceServers: RTCIceServer[]; turnConfigured: boolean }>("/api/rtc/ice");
        if (Array.isArray(rtcConfig.iceServers) && rtcConfig.iceServers.length > 0) {
          iceServersRef.current = rtcConfig.iceServers;
        }
        console.info(`[rtc] Configuração ICE carregada: ${iceServersRef.current.length} servidor(es); TURN ${rtcConfig.turnConfigured ? "ativo" : "não disponível"}.`);
        if (!rtcConfig.turnConfigured) {
          console.info("Projeto Chat: STUN disponível; configure TURN no servidor central para redes mais restritas.");
        }
      } catch (error) {
        console.warn("Não foi possível carregar a configuração ICE do servidor; usando STUN padrão:", error);
      }
      if (!active) return;

      const connectionSocketInstance = io(getServerUrl(), {
        auth: { token: authToken },
        reconnection: true,
        reconnectionAttempts: Infinity,
        timeout: 5000
      });
      connectionSocket = connectionSocketInstance;
      socketRef.current = connectionSocketInstance;

      connectionSocketInstance.on("connect", () => {
      setConnection("connected");
      // Renova as credenciais em reconexões; peers novos já usam o ICE atualizado.
      void apiRequest<{ iceServers: RTCIceServer[]; turnConfigured: boolean }>("/api/rtc/ice")
        .then((rtcConfig) => {
          if (Array.isArray(rtcConfig.iceServers) && rtcConfig.iceServers.length > 0) iceServersRef.current = rtcConfig.iceServers;
          console.info(`[rtc] Credenciais ICE renovadas; TURN ${rtcConfig.turnConfigured ? "ativo" : "não disponível"}.`);
        })
        .catch((error) => console.warn("Não foi possível renovar a configuração ICE:", error));
      const dmTarget = activeDmUserRef.current;
      const groupTarget = activeGroupRef.current;
      if (dmTarget) connectionSocketInstance.emit("dm:join", { friendUserId: dmTarget.id });
      else if (groupTarget) connectionSocketInstance.emit("group:join", { groupId: groupTarget.id });
      else if (selectedServerRef.current) connectionSocketInstance.emit("channel:join", selectedServerChannelIdRef.current || selectedServerRef.current.channelId);
    });
    connectionSocketInstance.on("disconnect", () => {
      stopRingtone();
      setIncomingCall(null);
      setOutgoingCall(null);
      setOutgoingCallStarting(null);
      if (callInviteBusyRef.current) {
        const message = "A conexão com o servidor foi perdida. A chamada foi encerrada.";
        setCallConnectionError(message);
        endCall(true, message);
      }
      callInviteBusyRef.current = false;
      setConnection("disconnected");
    });
    connectionSocketInstance.on("connect_error", () => {
      stopRingtone();
      if (callInviteBusyRef.current) {
        const message = "A conexão de voz caiu ao falar com o servidor. Verifique a rede e tente novamente.";
        setCallConnectionError(message);
        endCall(true, message);
      }
      setConnection("disconnected");
    });
    connectionSocketInstance.on("message:new", (message: ChatMessage) => {
      if (message.channelId !== activeConversationIdRef.current) return;
      setMessages((current) => {
        if (current.some((item) => item.id === message.id)) return current;
        return [...current, message];
      });
      if (message.senderId && message.senderId !== account.id) {
        const mode = getNotificationModeForChannel(message.channelId);
        const text = message.content.toLocaleLowerCase("pt-BR");
        const mention = text.includes(`@${account.username.toLocaleLowerCase("pt-BR")}`)
          || text.includes(`@${account.displayName.toLocaleLowerCase("pt-BR")}`);
        if (mode === "all" || (mode === "mentions" && mention)) playSound("messageReceived");
      }
    });
    connectionSocketInstance.on("message:notification", (message: ChatMessage) => {
      if (!message?.channelId || message.senderId === account.id || message.channelId === activeConversationIdRef.current) return;
      const mode = getNotificationModeForChannel(message.channelId);
      if (mode !== "mute") {
        setUnreadCounts((current) => ({ ...current, [message.channelId]: Math.min(99, (current[message.channelId] ?? 0) + 1) }));
      }
      const text = (message.content ?? "").toLocaleLowerCase("pt-BR");
      const mention = text.includes(`@${account.username.toLocaleLowerCase("pt-BR")}`)
        || text.includes(`@${account.displayName.toLocaleLowerCase("pt-BR")}`);
      if (mode === "all" || (mode === "mentions" && mention)) playSound("messageReceived");
    });
    connectionSocketInstance.on("pins:update", (payload: { channelId: string }) => {
      if (payload?.channelId && payload.channelId === activeConversationIdRef.current) void reloadPinnedMessages(payload.channelId);
    });
    connectionSocketInstance.on("message:updated", (message: ChatMessage) => {
      if (!message?.channelId) return;
      setMessages((current) => current.map((item) => item.id === message.id ? message : item));
      setPinnedMessages((current) => current.map((item) => item.messageId === message.id ? { ...item, message } : item));
    });
    connectionSocketInstance.on("message:deleted", (payload: { channelId: string; messageId: string }) => {
      if (!payload?.channelId || !payload?.messageId) return;
      setMessages((current) => current.filter((item) => item.id !== payload.messageId));
      setPinnedMessages((current) => current.filter((item) => item.messageId !== payload.messageId));
      setEditingMessageId((current) => current === payload.messageId ? null : current);
      setReplyingTo((current) => current?.id === payload.messageId ? null : current);
    });
    connectionSocketInstance.on("message:action-error", (payload: { message?: string }) => {
      setFriendFeedback(payload?.message || "Não foi possível executar esta ação na mensagem.");
    });

    connectionSocketInstance.on("call:peers", (peers: PeerSummary[]) => {
      for (const peer of peers) void sendOffer(peer);
      setCallStatus(peers.length > 0 ? "Conectando aos participantes..." : "Você entrou. Aguardando outras pessoas...");
    });

    connectionSocketInstance.on("call:peer-joined", (peer: PeerSummary) => {
      createPeerConnection(peer.peerId, peer.displayName, peer.avatarData, peer.userId, peer.username, peer.friendCode, peer.microphoneMuted, peer.deafened, peer.serverMuted, peer.serverDeafened, peer.handRaised, peer.stageSpeaker);
      void playMemberEventSound(peer.userId, "join");
      setCallStatus(`${peer.displayName} entrou na chamada.`);
    });

    connectionSocketInstance.on("call:peer-left", (payload: { peerId: string }) => {
      const leavingPeer = remotePeers[payload.peerId];
      if (leavingPeer?.userId) void playMemberEventSound(leavingPeer.userId, "leave");
      const peerConnection = peerConnectionsRef.current.get(payload.peerId);
      peerConnection?.close();
      if (peerConnection) {
        cameraVideoSendersRef.current.delete(peerConnection);
        screenVideoSendersRef.current.delete(peerConnection);
      }
      peerMediaSetupRef.current.delete(payload.peerId);
      peerConnectionsRef.current.delete(payload.peerId);
      pendingCandidatesRef.current.delete(payload.peerId);
      makingOfferPeersRef.current.delete(payload.peerId);
      settingRemoteAnswerPeersRef.current.delete(payload.peerId);
      ignoredOfferPeersRef.current.delete(payload.peerId);
      pendingRenegotiationPeersRef.current.delete(payload.peerId);
      negotiationQueueRef.current.delete(payload.peerId);
      setRemotePeers((current) => {
        const next = { ...current };
        delete next[payload.peerId];
        return next;
      });
      setCallStatus("Um participante saiu da chamada.");
    });

    connectionSocketInstance.on("call:media-state", (payload: { peerId: string; userId: string; microphoneMuted: boolean; deafened: boolean; serverMuted?: boolean; serverDeafened?: boolean }) => {
      if (!payload?.peerId) return;
      setRemotePeers((current) => {
        const peer = current[payload.peerId];
        if (!peer) return current;
        return { ...current, [payload.peerId]: { ...peer, microphoneMuted: payload.microphoneMuted === true || payload.deafened === true, deafened: payload.deafened === true, serverMuted: typeof payload.serverMuted === "boolean" ? payload.serverMuted : peer.serverMuted, serverDeafened: typeof payload.serverDeafened === "boolean" ? payload.serverDeafened : peer.serverDeafened } };
      });
    });
    connectionSocketInstance.on("call:moderation-state", (payload: { targetUserId: string; microphoneMuted: boolean; deafened: boolean; serverMuted: boolean; serverDeafened: boolean }) => {
      if (!payload?.targetUserId) return;
      if (payload.targetUserId === account.id) {
        let restoredLocalDeafened = deafened;
        setServerMutedSelf(payload.serverMuted === true);
        if (payload.serverDeafened && !serverDeafenedSelfRef.current) {
          serverDeafenedPreviousLocalStateRef.current = deafenedStateRef.current;
        }
        if (payload.serverDeafened) {
          serverDeafenedSelfRef.current = true;
          setServerDeafenedSelf(true);
          setDeafened(true);
        } else if (serverDeafenedSelfRef.current) {
          serverDeafenedSelfRef.current = false;
          setServerDeafenedSelf(false);
          restoredLocalDeafened = serverDeafenedPreviousLocalStateRef.current;
          setDeafened(restoredLocalDeafened);
          serverDeafenedPreviousLocalStateRef.current = false;
        }
        if (payload.serverMuted || payload.serverDeafened) {
          localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
          setMuted(true);
        } else {
          // A remoção da moderação não abre o microfone automaticamente.
          setMuted(true);
          localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
          publishCallMediaState(true, restoredLocalDeafened);
        }
        setCallStatus(payload.serverDeafened ? "Você foi ensurdecido por um moderador." : payload.serverMuted ? "Seu microfone foi silenciado por um moderador." : "A moderação de áudio foi removida. Seu microfone continua no estado seguro (mudo)." );
        return;
      }
      setRemotePeers((current) => {
        const next = { ...current };
        for (const [peerId, peer] of Object.entries(current)) {
          if (peer.userId !== payload.targetUserId) continue;
          next[peerId] = {
            ...peer,
            microphoneMuted: payload.microphoneMuted === true,
            deafened: payload.deafened === true,
            serverMuted: payload.serverMuted === true,
            serverDeafened: payload.serverDeafened === true
          };
        }
        return next;
      });
    });
    connectionSocketInstance.on("call:stage-roster", (payload: { participants: Array<{ peerId: string; userId: string; handRaised: boolean; stageSpeaker: boolean }> }) => {
      if (!Array.isArray(payload?.participants)) return;
      setRemotePeers((current) => {
        const next = { ...current };
        payload.participants.forEach((entry) => {
          const peer = next[entry.peerId];
          if (peer) next[entry.peerId] = { ...peer, handRaised: entry.handRaised, stageSpeaker: entry.stageSpeaker };
        });
        return next;
      });
    });
    connectionSocketInstance.on("call:stage-state", (payload: { peerId: string; targetUserId: string; handRaised: boolean; stageSpeaker: boolean; microphoneMuted?: boolean; serverMuted?: boolean }) => {
      if (payload.targetUserId === account.id) {
        setStageCallState((current) => ({ ...current, active: true, speaker: payload.stageSpeaker, handRaised: payload.handRaised }));
        if (!payload.stageSpeaker) {
          localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
          setMuted(true);
          publishCallMediaState(true, deafenedStateRef.current);
        } else {
          setCallStatus("A liderança liberou seu microfone. Você pode falar quando quiser.");
        }
      }
      setRemotePeers((current) => {
        const peer = current[payload.peerId];
        if (!peer) return current;
        return { ...current, [payload.peerId]: { ...peer, handRaised: payload.handRaised, stageSpeaker: payload.stageSpeaker, microphoneMuted: payload.microphoneMuted ?? peer.microphoneMuted, serverMuted: payload.serverMuted ?? peer.serverMuted } };
      });
    });
    connectionSocketInstance.on("call:force-move", (payload: { channelId: string; channelName?: string }) => {
      if (!payload?.channelId || !activeCallChannelRef.current) return;
      const mode = currentCallModeRef.current;
      endCall(true, `Você foi movido para ${payload.channelName || "outra sala de voz"}. Reconectando...`);
      window.setTimeout(() => { void startCall(mode, payload.channelId); }, 350);
    });
    connectionSocketInstance.on("call:moderation-error", (payload: { message?: string }) => {
      setCallStatus(payload?.message || "Não foi possível executar a ação de moderação.");
    });
    connectionSocketInstance.on("call:moderation-success", (payload: { message?: string }) => {
      if (payload?.message) setCallStatus(payload.message);
      setCallParticipantMenu(null);
    });

    connectionSocketInstance.on("friends:update", () => { void reloadFriends(); });
    connectionSocketInstance.on("blocks:update", () => { void reloadBlockedUsers(); });
    connectionSocketInstance.on("privacy:blocked", () => {
      if (activeDmUserRef.current) {
        setActiveDmUser(null);
        setMessages([]);
        setFriendFeedback("Esta conversa foi encerrada por uma alteração de bloqueio.");
      }
    });
    connectionSocketInstance.on("call:blocked", () => {
      setCallInviteFeedback("A chamada foi encerrada porque uma das contas bloqueou a outra.");
      endCall(true, "A chamada foi encerrada por causa de um bloqueio.");
    });
    connectionSocketInstance.on("groups:update", () => { void reloadGroups(); });
    connectionSocketInstance.on("group:deleted", (payload: { groupId: string }) => {
      if (activeGroupRef.current?.id === payload.groupId) {
        if (activeCallChannelRef.current === activeGroupRef.current.voiceChannelId) endCall();
        setActiveGroup(null);
      }
      void reloadGroups();
    });
    connectionSocketInstance.on("server:channels-updated", () => { void reloadServers(); });
    connectionSocketInstance.on("server:settings-updated", () => { void reloadServers(); });
    connectionSocketInstance.on("server:members-updated", () => { void reloadServers(); if (selectedServerRef.current) void reloadServerMembers(selectedServerRef.current.id); });
    connectionSocketInstance.on("server:roles-updated", () => { void reloadServers(); if (selectedServerRef.current) void reloadServerMembers(selectedServerRef.current.id); });
    connectionSocketInstance.on("server:voice-roster", (payload: { channelId: string; participants: PeerSummary[] }) => {
      if (!payload?.channelId || !Array.isArray(payload.participants)) return;
      setServerVoiceRosters((current) => ({ ...current, [payload.channelId]: payload.participants }));
    });
    connectionSocketInstance.on("presence:update", (presence: { userId: string; online: boolean }) => {
      setFriends((current) => current.map((friend) => friend.id === presence.userId ? { ...friend, online: presence.online } : friend));
      setActiveGroup((current) => current ? { ...current, members: current.members.map((member) => member.id === presence.userId ? { ...member, online: presence.online } : member) } : current);
    });
    connectionSocketInstance.on("profile:update", (updated: Account) => {
      if (updated.id === account.id) {
        setAccount(updated);
        setProfileBioDraft(updated.bio ?? "");
        setProfileBannerDraft(null);
      }
      setFriends((current) => current.map((friend) => friend.id === updated.id ? updated : friend));
      setActiveGroup((current) => current ? { ...current, members: current.members.map((member) => member.id === updated.id ? { ...member, ...updated } : member) } : current);
      setServerMembers((current) => current.map((member) => member.id === updated.id ? { ...member, ...updated } : member));
    });
    connectionSocketInstance.on("call:incoming", (payload: IncomingCall) => {
      if (callInviteBusyRef.current) return;
      callInviteBusyRef.current = true;
      setIncomingCall(payload);
      const peer = friendsRef.current.find((friend) => friend.id === payload.fromUserId);
      if (peer) {
        setActiveDmUser(peer);
        setActiveGroup(null);
        setSelectedServer(null);
        setActivePage("chat");
      }
      startRingtone();
    });
    connectionSocketInstance.on("call:outgoing", (payload: OutgoingCall) => {
      callInviteBusyRef.current = true;
      setOutgoingCallStarting(null);
      setOutgoingCall(payload);
      startRingtone();
    });
    connectionSocketInstance.on("call:accepted", (payload: { callId: string; mode: CallMode; peerUserId?: string; peerDisplayName?: string }) => {
      stopRingtone();
      setOutgoingCallStarting(null);
      setOutgoingCall(null);
      const peer = friendsRef.current.find((friend) => friend.id === payload.peerUserId);
      if (peer) {
        setActiveDmUser(peer);
        setActiveGroup(null);
        setSelectedServer(null);
      }
      setActivePage("chat");
      void startCall(payload.mode, payload.callId, true);
    });
    connectionSocketInstance.on("call:accepted-local", (payload: { callId: string; mode: CallMode; peerUserId?: string; peerDisplayName?: string }) => {
      stopRingtone();
      setIncomingCall(null);
      const peer = friendsRef.current.find((friend) => friend.id === payload.peerUserId);
      if (peer) {
        setActiveDmUser(peer);
        setActiveGroup(null);
        setSelectedServer(null);
      }
      setActivePage("chat");
      void startCall(payload.mode, payload.callId, true);
    });
    connectionSocketInstance.on("call:joined", (payload: { channelId: string; participants: number; requestId?: string; stageMode?: boolean; stageSpeaker?: boolean; handRaised?: boolean }) => {
      if (payload.channelId !== activeCallChannelRef.current) return;
      if (payload.requestId && payload.requestId !== callJoinRequestIdRef.current) return;
      if (callJoinTimeoutRef.current !== null) window.clearTimeout(callJoinTimeoutRef.current);
      callJoinTimeoutRef.current = null;
      setCallConnecting(false);
      setCallActive(true);
      const isStage = payload.stageMode === true;
      const isSpeaker = payload.stageSpeaker !== false;
      setStageCallState({ active: isStage, speaker: isSpeaker, handRaised: payload.handRaised === true });
      if (isStage && !isSpeaker) {
        localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
        setMuted(true);
        publishCallMediaState(true, deafenedStateRef.current);
        setCallStatus("Você entrou como ouvinte. Levante a mão para pedir autorização para falar.");
      }
      callWasJoinedRef.current = true;
      setCallConnectionError("");
      setCallStatus(payload.participants > 1 ? "Conectado à chamada." : "Você entrou. Aguardando outras pessoas...");
      const soundRequestId = payload.requestId || callJoinRequestIdRef.current || payload.channelId;
      if (joinedCallSoundRequestRef.current !== soundRequestId) {
        joinedCallSoundRequestRef.current = soundRequestId;
        playSound("joinedCall");
      }
    });
    connectionSocketInstance.on("call:join-error", (payload: { channelId?: string; message: string; requestId?: string }) => {
      if (payload.channelId && activeCallChannelRef.current && payload.channelId !== activeCallChannelRef.current) return;
      if (payload.requestId && payload.requestId !== callJoinRequestIdRef.current) return;
      if (callJoinTimeoutRef.current !== null) window.clearTimeout(callJoinTimeoutRef.current);
      callJoinTimeoutRef.current = null;
      const message = payload.message || "Não foi possível entrar na chamada.";
      setCallConnectionError(message);
      endCall(false, message);
      setCallInviteFeedback(message);
    });
    connectionSocketInstance.on("call:ended", (payload: { callId: string; reason?: string }) => {
      if (payload.callId && activeCallChannelRef.current && payload.callId !== activeCallChannelRef.current) return;
      const message = payload.reason === "blocked" ? "A chamada foi encerrada porque uma conta foi bloqueada." : "A outra pessoa encerrou a chamada.";
      endCall(true, message);
    });
    connectionSocketInstance.on("call:declined", () => {
      setOutgoingCallStarting(null);
      callInviteBusyRef.current = false;
      stopRingtone(); setOutgoingCall(null); setCallInviteFeedback("A pessoa recusou a chamada.");
    });
    connectionSocketInstance.on("call:cancelled", () => {
      setOutgoingCallStarting(null);
      callInviteBusyRef.current = false;
      stopRingtone(); setIncomingCall(null); setOutgoingCall(null);
    });
    connectionSocketInstance.on("call:timeout", () => {
      setOutgoingCallStarting(null);
      callInviteBusyRef.current = false;
      stopRingtone(); setIncomingCall(null); setOutgoingCall(null); setCallInviteFeedback("A chamada expirou sem resposta.");
    });
    connectionSocketInstance.on("call:invite-error", (payload: { callId?: string; message: string }) => {
      setOutgoingCallStarting(null);
      callInviteBusyRef.current = false;
      stopRingtone(); setOutgoingCall(null); setCallInviteFeedback(payload.message);
    });

    connectionSocketInstance.on("webrtc:offer", async ({ from, description }: OfferSignal) => {
      const peerConnection = createPeerConnection(from, "Participante");
      try {
        const readyForOffer = !makingOfferPeersRef.current.has(from)
          && (peerConnection.signalingState === "stable" || settingRemoteAnswerPeersRef.current.has(from));
        const offerCollision = description.type === "offer" && !readyForOffer;
        const ignoreOffer = !isPolitePeer(from) && offerCollision;

        ignoredOfferPeersRef.current.delete(from);
        if (ignoreOffer) {
          ignoredOfferPeersRef.current.add(from);
          console.info(`[webrtc:negotiation] Oferta simultânea de ${from} ignorada pelo participante impolite.`);
          return;
        }

        if (description.type === "answer") settingRemoteAnswerPeersRef.current.add(from);
        await peerConnection.setRemoteDescription(new RTCSessionDescription(description));
        settingRemoteAnswerPeersRef.current.delete(from);
        await applyPendingCandidates(from, peerConnection);

        if (description.type === "offer") {
          const answer = await peerConnection.createAnswer();
          await peerConnection.setLocalDescription(answer);
          connectionSocketInstance.emit("webrtc:answer", {
            to: from,
            description: peerConnection.localDescription
          });
        }
        flushPendingNegotiation(from, peerConnection);
      } catch (error) {
        settingRemoteAnswerPeersRef.current.delete(from);
        console.error("Falha ao processar negociação WebRTC:", error, {
          signalingState: peerConnection.signalingState,
          connectionState: peerConnection.connectionState
        });
        setCallStatus("Não foi possível negociar o áudio/vídeo com este participante.");
      }
    });

    connectionSocketInstance.on("webrtc:answer", async ({ from, description }: OfferSignal) => {
      const peerConnection = peerConnectionsRef.current.get(from);
      if (!peerConnection) return;
      try {
        settingRemoteAnswerPeersRef.current.add(from);
        await peerConnection.setRemoteDescription(new RTCSessionDescription(description));
        settingRemoteAnswerPeersRef.current.delete(from);
        ignoredOfferPeersRef.current.delete(from);
        await applyPendingCandidates(from, peerConnection);
        flushPendingNegotiation(from, peerConnection);
      } catch (error) {
        settingRemoteAnswerPeersRef.current.delete(from);
        console.error("Falha ao aplicar resposta WebRTC:", error);
      }
    });

    connectionSocketInstance.on("webrtc:ice-candidate", async ({ from, candidate }: IceSignal) => {
      const peerConnection = peerConnectionsRef.current.get(from);
      if (!peerConnection || !peerConnection.remoteDescription) {
        const pending = pendingCandidatesRef.current.get(from) ?? [];
        pending.push(candidate);
        pendingCandidatesRef.current.set(from, pending);
        return;
      }
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        if (!ignoredOfferPeersRef.current.has(from)) {
          console.warn("Falha ao adicionar candidato ICE:", error);
        }
      }
    });

    };

    void startConnection();
    return () => {
      active = false;
      connectionSocket?.disconnect();
      if (socketRef.current === connectionSocket) socketRef.current = null;
      stopRingtone();
    };
  }, [authState, authToken, account?.id]);

  useEffect(() => {
    if (authState !== "loggedIn" || connection !== "connected" || !socketRef.current?.connected || !account) return;
    let active = true;
    setMessages([]);
    if (activeDmUser) {
      socketRef.current.emit("dm:join", { friendUserId: activeDmUser.id });
      void apiRequest<{ messages: ChatMessage[] }>(`/api/dm/${encodeURIComponent(activeDmUser.id)}/messages`)
        .then((payload) => { if (active) setMessages(payload.messages); })
        .catch((error) => console.warn("Não foi possível carregar a conversa privada:", error));
    } else if (activeGroup) {
      socketRef.current.emit("group:join", { groupId: activeGroup.id });
      void apiRequest<{ messages: ChatMessage[] }>(`/api/groups/${encodeURIComponent(activeGroup.id)}/messages`)
        .then((payload) => { if (active) setMessages(payload.messages); })
        .catch((error) => console.warn("Não foi possível carregar o grupo:", error));
    } else if (selectedServer) {
      socketRef.current.emit("dm:leave");
      socketRef.current.emit("group:leave");
      const channelId = selectedServerChannelId || selectedServer.channelId;
      socketRef.current.emit("channel:join", channelId);
      void apiRequest<{ messages: ChatMessage[] }>(`/api/messages?channelId=${encodeURIComponent(channelId)}`)
        .then((payload) => { if (active) setMessages(payload.messages); })
        .catch((error) => console.warn("Não foi possível carregar o histórico:", error));
    } else {
      socketRef.current.emit("dm:leave");
      socketRef.current.emit("group:leave");
    }
    return () => { active = false; };
  }, [authState, activeDmUser?.id, activeGroup?.id, selectedServer?.id, selectedServerChannelId, connection, account?.id]);

  useEffect(() => {
    const callId = incomingCall?.callId ?? outgoingCall?.callId;
    if (!callId) return;
    const timeout = window.setTimeout(() => {
      if (incomingCall?.callId === callId) socketRef.current?.emit("call:decline", { callId });
      if (outgoingCall?.callId === callId) socketRef.current?.emit("call:cancel", { callId });
      stopRingtone();
      setIncomingCall((current) => current?.callId === callId ? null : current);
      setOutgoingCall((current) => current?.callId === callId ? null : current);
      setOutgoingCallStarting(null);
      callInviteBusyRef.current = false;
      setCallInviteFeedback("A chamada expirou sem resposta.");
    }, 60_000);
    return () => window.clearTimeout(timeout);
  }, [incomingCall?.callId, outgoingCall?.callId]);

  useEffect(() => {
    if (!callActive || !settings.pushToTalkEnabled || microphoneTestActive || deafened || serverMutedSelf || serverDeafenedSelf || (stageCallState.active && !stageCallState.speaker)) { setPttPressed(false); return; }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (pttCapturing || target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.code !== settings.pushToTalkKey) return;
      event.preventDefault();
      if (event.repeat) return;
      localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = true; });
      setMuted(false);
      setPttPressed(true);
      publishCallMediaState(false, false);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== settings.pushToTalkKey) return;
      event.preventDefault();
      localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
      setMuted(true);
      setPttPressed(false);
      publishCallMediaState(true, false);
    };
    const onBlur = () => {
      localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
      setMuted(true);
      setPttPressed(false);
      publishCallMediaState(true, false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [callActive, settings.pushToTalkEnabled, settings.pushToTalkKey, pttCapturing, microphoneTestActive, deafened, serverMutedSelf, serverDeafenedSelf]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    return () => {
      peerConnectionsRef.current.forEach((peerConnection) => peerConnection.close());
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      rawMediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      cameraPreviewStreamRef.current?.getTracks().forEach((track) => track.stop());
      microphoneTestStreamRef.current?.getTracks().forEach((track) => track.stop());
      if (microphoneTestFrameRef.current !== null) cancelAnimationFrame(microphoneTestFrameRef.current);
      void microphoneTestContextRef.current?.close().catch(() => undefined);
      void audioProcessingContextRef.current?.close().catch(() => undefined);
      microphoneOutputGainRef.current = null;
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const connectionLabel = useMemo(() => {
    if (connection === "connected") return "Conectado ao servidor";
    if (connection === "connecting") return "Conectando ao servidor...";
    return "Servidor desconectado";
  }, [connection]);

  function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || content.length > MAX_MESSAGE_LENGTH || !socketRef.current?.connected) return;

    if (activeDmUserRef.current) {
      socketRef.current.emit("dm:send", { toUserId: activeDmUserRef.current.id, content, replyToMessageId: replyingTo?.id });
    } else if (activeGroupRef.current) {
      socketRef.current.emit("group:send", { groupId: activeGroupRef.current.id, content, replyToMessageId: replyingTo?.id });
    } else {
      socketRef.current.emit("message:send", {
        channelId: selectedServerChannelIdRef.current || selectedServerRef.current?.channelId || "",
        content,
        displayName: settings.displayName || DISPLAY_NAME,
        replyToMessageId: replyingTo?.id
      });
    }
    setDraft("");
    setReplyingTo(null);
  }

  async function uploadFiles(selected: File[]): Promise<boolean> {
    if (selected.length === 0) return false;
    setUploadError(null);

    if (!socketRef.current?.connected) {
      setUploadError("Conecte-se ao servidor antes de enviar arquivos.");
      return false;
    }
    if (!activeDmUserRef.current && !activeGroupRef.current && !selectedServerRef.current) {
      setUploadError("Abra uma conversa ou canal antes de enviar arquivos.");
      return false;
    }
    if (selected.length > MAX_ATTACHMENTS) {
      setUploadError(`Envie no máximo ${MAX_ATTACHMENTS} arquivos por mensagem.`);
      return false;
    }
    const oversized = selected.find((file) => file.size > MAX_FILE_SIZE_BYTES);
    if (oversized) {
      setUploadError(`${oversized.name} ultrapassa o limite de 25 MB.`);
      return false;
    }

    const formData = new FormData();
    selected.forEach((file) => formData.append("files", file));
    setUploading(true);

    try {
      const response = await fetch(`${getServerUrl()}/api/upload`, {
        method: "POST",
        headers: authTokenRef.current ? { Authorization: `Bearer ${authTokenRef.current}` } : {},
        body: formData
      });
      const payload = await response.json() as { files?: ChatAttachment[]; error?: string };
      if (!response.ok || !payload.files?.length) {
        throw new Error(payload.error || "O servidor não conseguiu receber os arquivos.");
      }

      if (activeDmUserRef.current) {
        socketRef.current?.emit("dm:send", { toUserId: activeDmUserRef.current.id, content: draft.trim(), attachments: payload.files, replyToMessageId: replyingTo?.id });
      } else if (activeGroupRef.current) {
        socketRef.current?.emit("group:send", { groupId: activeGroupRef.current.id, content: draft.trim(), attachments: payload.files, replyToMessageId: replyingTo?.id });
      } else {
        socketRef.current?.emit("message:send", {
          channelId: selectedServerChannelIdRef.current || selectedServerRef.current?.channelId || "",
          content: draft.trim(), attachments: payload.files, displayName: settings.displayName || DISPLAY_NAME, replyToMessageId: replyingTo?.id
        });
      }
      setDraft("");
      setReplyingTo(null);
      return true;
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "Falha ao enviar arquivos.");
      return false;
    } finally {
      setUploading(false);
    }
  }

  async function sendPastedAttachments() {
    if (!pendingPasteAttachments.length || uploading) return;
    const files = pendingPasteAttachments.map((item) => item.file);
    const sent = await uploadFiles(files);
    if (sent) {
      setPendingPasteAttachments((current) => {
        current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
        return [];
      });
    }
  }

  function removePastedAttachment(id: string) {
    setPendingPasteAttachments((current) => {
      const removed = current.find((item) => item.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  }

  function handleComposerPaste(event: ReactClipboardEvent<HTMLElement>) {
    const imageFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/") && item.type !== "image/svg+xml")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!imageFiles.length) return;
    event.preventDefault();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const normalized = imageFiles.slice(0, MAX_ATTACHMENTS).map((file, index) => new File([file], `print-${timestamp}-${index + 1}.${getImageExtension(file.type)}`, { type: file.type, lastModified: Date.now() }));
    const room = Math.max(0, MAX_ATTACHMENTS - pendingPasteAttachments.length);
    const accepted = normalized.slice(0, room).map((file) => ({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) }));
    setPendingPasteAttachments((current) => [...current, ...accepted]);
    setPlusMenuOpen(false);
    setUploadError(accepted.length < normalized.length ? `É possível preparar até ${MAX_ATTACHMENTS} anexos por mensagem.` : null);
  }

  function openAssetPicker(tab: "emoji" | "stickers" = "emoji") {
    setAssetPickerTab(tab);
    setShowAssetPicker(true);
    setPlusMenuOpen(false);
    setAssetFeedback("");
  }

  function startAssetImport(kind: "emoji" | "sticker") {
    setAssetUploadKind(kind);
    setShowAssetPicker(false);
    setAssetDraftFile(null);
    setAssetDraftPreviewUrl("");
    setAssetFileInputRefSafe();
  }

  function setAssetFileInputRefSafe() {
    window.setTimeout(() => assetFileInputRef.current?.click(), 0);
  }

  function handleAssetFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    if (!file) { setShowAssetPicker(true); return; }
    if (!file.type.startsWith("image/") || file.type === "image/svg+xml") {
      setAssetFeedback("Escolha uma imagem PNG, JPG, GIF ou WebP. SVG não é aceito por segurança.");
      setShowAssetPicker(true);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setAssetFeedback("Cada emoji ou figurinha pode ter no máximo 5 MB.");
      setShowAssetPicker(true);
      return;
    }
    setAssetDraftFile(file);
    setAssetDraftPreviewUrl(URL.createObjectURL(file));
    setAssetDraftName(file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 32));
    setAssetDraftCategory(selectedStickerCategory || stickerCategories[0] || "Geral");
    setAssetFeedback("");
  }

  async function saveAssetDraft() {
    if (!assetDraftFile || !assetDraftName.trim()) return;
    const asset: SavedChatAsset = {
      id: crypto.randomUUID(), name: assetDraftName.trim().slice(0, 32), kind: assetUploadKind,
      category: assetUploadKind === "emoji" ? "Meus emojis" : (assetDraftCategory || "Geral"),
      mimeType: assetDraftFile.type, blob: assetDraftFile, createdAt: new Date().toISOString(), previewUrl: URL.createObjectURL(assetDraftFile)
    };
    try {
      await storeChatAsset(asset);
      setSavedChatAssets((current) => [...current, asset]);
      setAssetDraftFile(null);
      if (assetDraftPreviewUrl) URL.revokeObjectURL(assetDraftPreviewUrl);
      setAssetDraftPreviewUrl("");
      setAssetDraftName("");
      setShowAssetPicker(true);
      setAssetPickerTab(asset.kind === "emoji" ? "emoji" : "stickers");
      setSelectedStickerCategory(asset.category);
      setAssetFeedback(`${asset.kind === "emoji" ? "Emoji" : "Figurinha"} “${asset.name}” salvo na sua biblioteca.`);
    } catch (error) {
      if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
      setAssetFeedback(error instanceof Error ? error.message : "Não foi possível salvar a imagem na biblioteca.");
    }
  }

  async function deleteSavedAsset(asset: SavedChatAsset) {
    try {
      await removeChatAssetFromDatabase(asset.id);
      if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
      setSavedChatAssets((current) => current.filter((item) => item.id !== asset.id));
    } catch (error) {
      setAssetFeedback(error instanceof Error ? error.message : "Não foi possível remover o item.");
    }
  }

  function createStickerCategory() {
    const name = newStickerCategoryDraft.trim().replace(/[\r\n]/g, " ").slice(0, 28);
    if (!name) return;
    if (stickerCategories.some((item) => item.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
      setAssetFeedback("Essa categoria já existe.");
      return;
    }
    setStickerCategories((current) => [...current, name]);
    setSelectedStickerCategory(name);
    setNewStickerCategoryDraft("");
    setAssetFeedback(`Categoria “${name}” criada.`);
  }

  function renameStickerCategory(category: string) {
    if (category === "Geral") return;
    const next = window.prompt("Novo nome da categoria:", category)?.trim().slice(0, 28);
    if (!next || next === category) return;
    if (stickerCategories.some((item) => item !== category && item.toLocaleLowerCase("pt-BR") === next.toLocaleLowerCase("pt-BR"))) {
      setAssetFeedback("Já existe uma categoria com esse nome.");
      return;
    }
    setStickerCategories((current) => current.map((item) => item === category ? next : item));
    if (selectedStickerCategory === category) setSelectedStickerCategory(next);
    const updatedAssets = savedChatAssets.map((item) => item.kind === "sticker" && item.category === category ? { ...item, category: next } : item);
    setSavedChatAssets(updatedAssets);
    void Promise.all(updatedAssets.filter((item) => item.kind === "sticker" && item.category === next).map(storeChatAsset));
    setAssetFeedback(`Categoria renomeada para “${next}”.`);
  }

  function deleteStickerCategory(category: string) {
    if (category === "Geral") return;
    if (!window.confirm(`Excluir a categoria “${category}”? As figurinhas serão movidas para Geral.`)) return;
    setStickerCategories((current) => current.filter((item) => item !== category));
    const updatedAssets = savedChatAssets.map((item) => item.kind === "sticker" && item.category === category ? { ...item, category: "Geral" } : item);
    setSavedChatAssets(updatedAssets);
    void Promise.all(updatedAssets.filter((item) => item.kind === "sticker" && item.category === "Geral").map(storeChatAsset));
    if (selectedStickerCategory === category) setSelectedStickerCategory("Geral");
  }

  async function sendSavedChatAsset(asset: SavedChatAsset) {
    const safeName = asset.name.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 28) || "asset";
    const prefix = asset.kind === "emoji" ? "pc_emoji_" : "pc_sticker_";
    const file = new File([asset.blob], `${prefix}${safeName}.${getImageExtension(asset.mimeType)}`, { type: asset.mimeType, lastModified: Date.now() });
    setShowAssetPicker(false);
    await uploadFiles([file]);
  }

  async function handleFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    await uploadFiles(selected);
  }

  function handleChatDragOver(event: DragEvent<HTMLElement>) {
    if (activePage !== "chat" || (!activeDmUserRef.current && !activeGroupRef.current && !selectedServerRef.current) || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDraggingFiles(true);
  }

  function handleChatDragLeave(event: DragEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false);
  }

  function handleChatDrop(event: DragEvent<HTMLElement>) {
    if (activePage !== "chat" || (!activeDmUserRef.current && !activeGroupRef.current && !selectedServerRef.current)) return;
    event.preventDefault();
    setDraggingFiles(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) void uploadFiles(files);
  }

  function openAttachment(attachment: ChatAttachment) {
    if (getAttachmentPreviewKind(attachment)) {
      setImageZoomPercent(100);
      setImageFitMode("fit");
      setMediaViewer(attachment);
    } else void downloadAttachment(attachment);
  }

  async function downloadAttachment(attachment: ChatAttachment) {
    try {
      const response = await fetch(getAttachmentUrl(attachment));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      playSound("downloadComplete");
    } catch (error) {
      console.error("Falha ao baixar arquivo:", error);
      setUploadError("Não foi possível baixar o arquivo. Verifique a conexão com o servidor.");
    }
  }

  async function submitAuthentication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthError("");
    setAuthNotice("");
    setAuthActionUrl("");
    try {
      const registering = authMode === "register";
      const endpoint = registering ? "/api/auth/register" : "/api/auth/login";
      let response: Response;
      try {
        response = await fetch(`${getServerUrl()}${endpoint}`, {
          method: "POST",
          mode: "cors",
          cache: "no-store",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            identifier: authUsername.trim(),
            username: authUsername.trim(),
            ...(registering ? { email: authEmail.trim().toLowerCase(), displayName: authDisplayName || authUsername } : {}),
            password: authPassword
          })
        });
      } catch (error) {
        throw new Error(describeFetchFailure(error));
      }
      const data = await response.json().catch(() => ({})) as { error?: string; code?: string; token?: string; user?: Account; requiresEmailVerification?: boolean; message?: string; developmentVerificationUrl?: string };
      if (!response.ok) {
        if (data.code === "EMAIL_NOT_VERIFIED") {
          setAuthResendOpen(true);
          if (authUsername.includes("@")) setAuthEmail(authUsername.trim().toLowerCase());
        }
        throw new Error(data.error || `O servidor respondeu com erro HTTP ${response.status}.`);
      }
      if (data.requiresEmailVerification) {
        setAuthPassword("");
        setAuthNotice(data.message || "Conta criada. Confira seu e-mail para confirmar o endereço.");
        setAuthActionUrl(data.developmentVerificationUrl || "");
        return;
      }
      if (!data.token || !data.user) throw new Error("O servidor respondeu, mas não retornou os dados da conta. Atualize o servidor anfitrião para a mesma versão do aplicativo.");
      const payload = data as { token: string; user: Account };
      localStorage.setItem("projeto-chat-session", payload.token);
      authTokenRef.current = payload.token;
      setAuthToken(payload.token);
      setAccount(payload.user);
      setProfileStatus(payload.user.status);
      updateSettings({ displayName: payload.user.displayName });
      setAuthPassword("");
      setAuthState("loggedIn");
    } catch (error) { setAuthError(describeFetchFailure(error)); }
  }

  async function requestDesktopPasswordReset() {
    setAuthError(""); setAuthNotice(""); setAuthActionUrl("");
    const targetEmail = authEmail.trim().toLowerCase();
    if (!targetEmail) { setAuthError("Informe seu e-mail no campo abaixo para receber o link de redefinição."); return; }
    try {
      const response = await fetch(`${getServerUrl()}/api/auth/password/forgot`, {
        method: "POST", mode: "cors", cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email: targetEmail })
      });
      const data = await response.json().catch(() => ({})) as { error?: string; message?: string; developmentResetUrl?: string };
      if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}.`);
      setAuthNotice(data.message || "Se a conta existir, enviaremos instruções para redefinir a senha.");
      setAuthActionUrl(data.developmentResetUrl || "");
    } catch (error) { setAuthError(describeFetchFailure(error)); }
  }

  async function resendDesktopVerification() {
    setAuthError(""); setAuthNotice(""); setAuthActionUrl("");
    const targetEmail = authEmail.trim().toLowerCase();
    if (!targetEmail) { setAuthError("Informe o e-mail usado no cadastro para reenviar a confirmação."); return; }
    try {
      const response = await fetch(`${getServerUrl()}/api/auth/resend-verification`, {
        method: "POST", mode: "cors", cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email: targetEmail })
      });
      const data = await response.json().catch(() => ({})) as { error?: string; message?: string; developmentVerificationUrl?: string };
      if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}.`);
      setAuthNotice(data.message || "Se a conta estiver pendente, enviaremos um novo link.");
      setAuthActionUrl(data.developmentVerificationUrl || "");
    } catch (error) { setAuthError(describeFetchFailure(error)); }
  }

  async function logout() {
    const token = authTokenRef.current || authToken;
    const serverUrl = getServerUrl();

    // Encerrar recursos locais primeiro, sem esperar pela internet.
    try {
      endCall();
    } catch (error) {
      console.warn("Não foi possível encerrar a chamada:", error);
    }

    const activeSocket = socketRef.current;
    socketRef.current = null;
    activeSocket?.disconnect();

    localStorage.removeItem("projeto-chat-session");
    authTokenRef.current = "";

    setAuthToken("");
    setAccount(null);
    setFriends([]);
    setBlockedUsers([]);
    setServers([]);
    setSelectedServer(null);
    setSelectedServerChannelId("");
    setGroups([]);
    setActiveGroup(null);
    setActiveDmUser(null);
    setAuthPassword("");
    setAuthError("");
    setAuthNotice("");
    setAuthActionUrl("");
    setFriendFeedback("");
    setAccountMenuOpen(false);
    setActivePage("chat");
    setAuthState("loggedOut");

    // Revogar a sessão remota sem bloquear a saída local.
    if (token) {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 3000);

      try {
        await fetch(`${serverUrl}/api/auth/logout`, {
          method: "POST",
          mode: "cors",
          cache: "no-store",
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json"
          },
          signal: controller.signal
        });
      } catch (error) {
        console.warn("Logout local concluído; revogação remota não confirmada.", error);
      } finally {
        window.clearTimeout(timeoutId);
      }
    }
  }
  async function sendFriendRequestTo(identifier: string) {
    if (!identifier.trim()) { setFriendFeedback("Não foi possível identificar esta conta para adicionar."); return; }
    setFriendFeedback("");
    try {
      const result = await apiRequest<{ message: string }>("/api/friends/request", { method: "POST", body: JSON.stringify({ friendCode: identifier.trim() }) });
      setFriendFeedback(result.message);
      await reloadFriends();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível enviar o pedido."); }
  }

  async function sendFriendRequest() {
    await sendFriendRequestTo(friendCodeDraft);
    setFriendCodeDraft("");
  }

  function toggleRemoteMute(userId: string) {
    if (!userId) return;
    setMutedUserIds((current) => current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]);
  }

  function setRemotePeerVolume(userId: string, value: number) {
    if (!userId) return;
    const volume = clampMixerVolume(value);
    setPeerVolumes((current) => ({ ...current, [userId]: volume }));
  }

  function getRemotePeerVolume(userId: string) {
    return clampMixerVolume(peerVolumes[userId] ?? 100);
  }

  function getServerForActiveVoiceCall(): ServerSummary | null {
    const channelId = activeCallChannelRef.current;
    if (!channelId) return null;
    return servers.find((server) => server.channels.some((channel) => channel.id === channelId && channel.type === "voice")) ?? null;
  }

  function canModerateCallParticipant(targetUserId: string): boolean {
    if (!targetUserId || targetUserId === account?.id) return false;
    const server = getServerForActiveVoiceCall();
    if (server) {
      if (server.isOwner) return true;
      if (!server.currentUserPermissions?.includes("manage_voice_members") || server.ownerId === targetUserId) return false;
      const actorPosition = Math.max(0, ...server.roles.filter((role) => server.currentUserRoleIds.includes(role.id)).map((role) => role.position));
      const targetMember = serverMembers.find((member) => member.id === targetUserId);
      // Até carregar os dados do membro, não mostrar ações privilegiadas.
      // O servidor continua sendo a autoridade final para cada ação.
      if (!targetMember || targetMember.isOwner) return false;
      const targetPosition = Math.max(0, ...server.roles.filter((role) => targetMember.roleIds.includes(role.id)).map((role) => role.position));
      return actorPosition > targetPosition;
    }
    const group = groups.find((item) => item.voiceChannelId === activeCallChannelRef.current);
    return Boolean(group && group.ownerId === account?.id && group.memberCount > 1);
  }

  function openCallParticipantMenu(peer: Pick<RemotePeer, "userId" | "displayName" | "username" | "friendCode" | "avatarData">, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const width = 292;
    const estimatedHeight = Math.min(window.innerHeight * 0.82, 560) + 12;
    const x = Math.max(10, Math.min(event.clientX, window.innerWidth - width - 10));
    const y = Math.max(10, Math.min(event.clientY, window.innerHeight - estimatedHeight - 10));
    setCallParticipantMenu({
      userId: peer.userId,
      displayName: peer.displayName,
      username: peer.username,
      friendCode: peer.friendCode,
      avatarData: peer.avatarData,
      x,
      y
    });
    const server = getServerForActiveVoiceCall();
    if (server) {
      // As permissões e cargos do menu precisam usar o servidor da chamada,
      // mesmo que o usuário tenha navegado para outra área enquanto continua conectado.
      const changedServer = selectedServerRef.current?.id !== server.id;
      if (changedServer) {
        selectedServerRef.current = server;
        setSelectedServer(server);
        setServerMembers([]);
      }
      if (changedServer || !serverMembers.some((member) => member.id === peer.userId)) void reloadServerMembers(server.id);
    }
  }

  async function openCallParticipantProfile() {
    if (!callParticipantMenu) return;
    const peer = callParticipantMenu;
    setCallParticipantMenu(null);
    let user = account?.id === peer.userId ? account
      : friends.find((item) => item.id === peer.userId)
      ?? serverMembers.find((item) => item.id === peer.userId)
      ?? activeGroup?.members.find((item) => item.id === peer.userId);
    if (!user) {
      try {
        const result = await apiRequest<{ user: Account }>(`/api/users/${encodeURIComponent(peer.userId)}`);
        user = result.user;
      } catch (error) {
        setCallStatus(error instanceof Error ? error.message : "Não foi possível carregar o perfil desta pessoa.");
        return;
      }
    }
    const server = getServerForActiveVoiceCall();
    if (server) {
      if (selectedServerRef.current?.id !== server.id) {
        selectedServerRef.current = server;
        setSelectedServer(server);
      }
      let member = serverMembers.find((item) => item.id === peer.userId);
      if (!member) {
        try {
          const result = await apiRequest<{ members: ServerMember[] }>(`/api/servers/${encodeURIComponent(server.id)}/members`);
          if (selectedServerRef.current?.id === server.id) setServerMembers(result.members);
          member = result.members.find((item) => item.id === peer.userId);
        } catch { /* perfil global continua disponível sem os cargos do servidor */ }
      }
      if (member) {
        const roles = server.roles.filter((role) => member!.roleIds.includes(role.id)).sort((a, b) => b.position - a.position);
        const actorPosition = Math.max(0, ...server.roles.filter((role) => server.currentUserRoleIds.includes(role.id)).map((role) => role.position));
        const targetPosition = Math.max(0, ...roles.map((role) => role.position));
        const isOwnerSelf = server.isOwner && member.isOwner && member.id === account?.id;
        const canAssignRoles = (server.isOwner || server.currentUserPermissions.includes("manage_members"))
          && (!member.isOwner || isOwnerSelf) && (server.isOwner || targetPosition <= actorPosition);
        setProfilePreview({
          user,
          serverId: server.id,
          serverName: server.name,
          serverIsOwner: member.isOwner,
          serverRoles: roles,
          serverRoleIds: [...member.roleIds],
          canManageMemberRoles: canAssignRoles
        });
        return;
      }
    }
    setProfilePreview({ user });
  }

  function moderateCallParticipant(action: "move" | "set-server-muted" | "set-server-deafened", enabled?: boolean, targetChannelId?: string) {
    if (!callParticipantMenu || !socketRef.current?.connected) return;
    socketRef.current.emit("call:moderate", {
      action,
      targetUserId: callParticipantMenu.userId,
      ...(typeof enabled === "boolean" ? { enabled } : {}),
      ...(targetChannelId ? { targetChannelId } : {})
    });
  }

  function toggleStageHand() {
    if (!stageCallState.active || !socketRef.current?.connected) return;
    const raised = !stageCallState.handRaised;
    setStageCallState((current) => ({ ...current, handRaised: raised }));
    socketRef.current.emit("call:stage-raise-hand", { raised });
    setCallStatus(raised ? "Você levantou a mão. Aguarde a liberação da liderança." : "Você abaixou a mão.");
  }

  function moderateStageSpeaker(targetUserId: string, approved: boolean) {
    socketRef.current?.emit("call:stage-approve", { targetUserId, approved });
  }

  async function blockUser(user: Pick<Account, "id" | "displayName">) {
    if (!window.confirm(`Bloquear ${user.displayName}? Isso encerra a amizade e impede mensagens, solicitações e chamadas privadas.`)) return;
    try {
      await apiRequest(`/api/blocks/${encodeURIComponent(user.id)}`, { method: "POST" });
      setMutedUserIds((current) => current.includes(user.id) ? current : [...current, user.id]);
      if (activeDmUserRef.current?.id === user.id) { setActiveDmUser(null); setMessages([]); }
      await Promise.all([reloadFriends(), reloadBlockedUsers()]);
      setFriendFeedback(`${user.displayName} foi bloqueado.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível bloquear esta conta."); }
  }

  async function unblockUser(user: Account) {
    try {
      await apiRequest(`/api/blocks/${encodeURIComponent(user.id)}`, { method: "DELETE" });
      await reloadBlockedUsers();
      setFriendFeedback(`${user.displayName} foi desbloqueado. Para voltar a conversar, envie uma nova solicitação de amizade.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível desbloquear esta conta."); }
  }

  async function respondFriendRequest(requestId: string, accept: boolean) {
    try {
      await apiRequest(`/api/friends/${requestId}/${accept ? "accept" : "decline"}`, { method: "POST" });
      await reloadFriends();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível responder."); }
  }

  function createWorkspace() {
    setServerTemplate("friends");
    setServerNameDraft("");
    setShowCreateServerModal(true);
  }

  async function submitCreateWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = serverNameDraft.trim();
    if (name.length < 2 || creatingServer) return;
    setCreatingServer(true);
    try {
      const result = await apiRequest<{ server: ServerSummary }>("/api/servers", {
        method: "POST",
        body: JSON.stringify({ name, template: serverTemplate })
      });
      await reloadServers();
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServer(result.server);
      setSelectedServerChannelId(result.server.channelId);
      setActivePage("chat");
      setShowCreateServerModal(false);
      setFriendFeedback(`Servidor ${result.server.name} criado.`);
    } catch (error) {
      setFriendFeedback(error instanceof Error ? error.message : "Não foi possível criar o servidor.");
    } finally {
      setCreatingServer(false);
    }
  }

  async function joinWorkspace() {
    const inviteCode = window.prompt("Cole o código de convite do servidor:");
    if (!inviteCode?.trim()) return;
    try {
      const result = await apiRequest<{ server: ServerSummary }>("/api/servers/join", { method: "POST", body: JSON.stringify({ inviteCode }) });
      await reloadServers();
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServer(result.server);
      setSelectedServerChannelId(result.server.channelId);
      setActivePage("chat");
      setFriendFeedback(`Você entrou em ${result.server.name}.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível entrar no servidor."); }
  }

  async function createGroup() {
    if (friends.length === 0) { setFriendFeedback("Adicione amigos antes de criar um grupo."); return; }
    const name = window.prompt("Qual será o nome do grupo?");
    if (!name?.trim()) return;
    const friendChoices = friends.map((friend) => `@${friend.username} — ${friend.displayName}`).join("\n");
    const selection = window.prompt(`Digite os nomes de usuário separados por vírgula.\n\n${friendChoices}`);
    if (!selection?.trim()) return;
    const usernames = selection.split(",").map((value) => value.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
    const chosen = friends.filter((friend) => usernames.includes(friend.username.toLowerCase()) || usernames.includes(friend.displayName.toLowerCase()));
    if (chosen.length === 0) { setFriendFeedback("Não encontrei nenhum amigo com esses nomes."); return; }
    try {
      const result = await apiRequest<{ group: GroupSummary }>("/api/groups", { method: "POST", body: JSON.stringify({ name, memberIds: chosen.map((friend) => friend.id) }) });
      await reloadGroups();
      setActiveDmUser(null);
      setSelectedServer(null);
      setActiveGroup(result.group);
      setActivePage("chat");
      setFriendFeedback(`Grupo ${result.group.name} criado com ${result.group.memberCount} participantes.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível criar o grupo."); }
  }

  async function addFriendToGroup(group: GroupSummary) {
    const candidates = friends.filter((friend) => !group.members.some((member) => member.id === friend.id));
    if (candidates.length === 0) { setFriendFeedback("Todos os seus amigos já estão neste grupo."); return; }
    const selection = window.prompt(`Digite o nome de usuário do amigo que deseja adicionar:\n${candidates.map((friend) => `@${friend.username}`).join("\n")}`);
    if (!selection?.trim()) return;
    const friend = candidates.find((item) => item.username.toLowerCase() === selection.trim().replace(/^@/, "").toLowerCase());
    if (!friend) { setFriendFeedback("Não encontrei esse amigo na sua lista."); return; }
    try {
      await apiRequest(`/api/groups/${group.id}/members`, { method: "POST", body: JSON.stringify({ friendId: friend.id }) });
      await reloadGroups();
      setFriendFeedback(`${friend.displayName} foi adicionado ao grupo.`);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível adicionar o amigo."); }
  }

  async function leaveOrDeleteGroup(group: GroupSummary) {
    const isOwner = group.ownerId === account?.id;
    const confirmed = window.confirm(isOwner ? `Excluir o grupo ${group.name} e seu histórico para todos?` : `Sair do grupo ${group.name}?`);
    if (!confirmed) return;
    try {
      if (callActive && activeCallChannelRef.current === group.voiceChannelId) endCall();
      if (isOwner) await apiRequest(`/api/groups/${group.id}`, { method: "DELETE" });
      else await apiRequest(`/api/groups/${group.id}/leave`, { method: "POST" });
      setActiveGroup(null);
      await reloadGroups();
      setFriendFeedback(isOwner ? "Grupo excluído." : "Você saiu do grupo.");
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível encerrar a participação."); }
  }

  function openCreateServerChannel(type: "text" | "voice", categoryId: string) {
    if (!selectedServer || !serverHasPermission("manage_channels")) return;
    setChannelCreateDialog({ type, categoryId });
    setChannelNameDraft(type === "text" ? "novo-canal" : "Sala de voz");
    setChannelCreateError("");
  }

  async function createServerChannel(name: string, type: "text" | "voice", categoryId: string) {
    if (!selectedServer || !serverHasPermission("manage_channels")) throw new Error("Seu cargo não permite criar canais neste servidor.");
    const result = await apiRequest<{ channel: ServerChannel; server: ServerSummary }>(`/api/servers/${selectedServer.id}/channels`, {
      method: "POST", body: JSON.stringify({ name, type, categoryId })
    });
    setServers((current) => current.map((server) => server.id === result.server.id ? result.server : server));
    setSelectedServer(result.server);
    if (type === "text") {
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServerChannelId(result.channel.id);
      setActivePage("chat");
    }
    setFriendFeedback(type === "text" ? `Canal #${result.channel.name} criado.` : `Canal de voz ${result.channel.name} criado. Clique nele para entrar.`);
  }

  async function submitCreateServerChannel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channelCreateDialog || channelCreating) return;
    const name = channelNameDraft.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLocaleLowerCase("pt-BR");
    if (name.length < 2) { setChannelCreateError("O nome precisa ter pelo menos 2 caracteres."); return; }
    setChannelCreating(true);
    setChannelCreateError("");
    try {
      await createServerChannel(name, channelCreateDialog.type, channelCreateDialog.categoryId);
      setChannelCreateDialog(null);
    } catch (error) {
      setChannelCreateError(error instanceof Error ? error.message : "Não foi possível criar o canal.");
    } finally { setChannelCreating(false); }
  }

  function openCreateServerCategory(type: "text" | "voice") {
    if (!selectedServer || !serverHasPermission("manage_channels")) {
      setFriendFeedback("Seu cargo não permite criar categorias neste servidor.");
      return;
    }
    setShowAddCategoryMenu(false);
    setCategoryCreateError("");
    setCategoryCreateDialog({ type, name: type === "text" ? "Nova categoria" : "Salas de voz" });
  }

  async function submitCreateServerCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedServer || !categoryCreateDialog || categoryCreating) return;
    if (!serverHasPermission("manage_channels")) {
      setCategoryCreateError("Seu cargo não permite criar categorias neste servidor.");
      return;
    }
    const name = categoryCreateDialog.name.trim().replace(/\s+/g, " ").slice(0, 40);
    if (name.length < 2) {
      setCategoryCreateError("O nome precisa ter pelo menos 2 caracteres.");
      return;
    }
    const serverId = selectedServer.id;
    setCategoryCreating(true);
    setCategoryCreateError("");
    try {
      const result = await apiRequest<{ category: ServerCategory; server: ServerSummary }>(`/api/servers/${encodeURIComponent(serverId)}/categories`, {
        method: "POST",
        body: JSON.stringify({ name, type: categoryCreateDialog.type })
      });
      // Atualiza a categoria pela resposta da API imediatamente; não depende de um reload
      // que poderia terminar depois de outra seleção de servidor.
      selectedServerRef.current = result.server;
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setCollapsedServerCategories((current) => current.filter((id) => id !== result.category.id));
      setCategoryCreateDialog(null);
      setFriendFeedback(`Categoria “${result.category.name}” criada.`);
    } catch (error) {
      setCategoryCreateError(error instanceof Error ? error.message : "Não foi possível criar a categoria.");
    } finally {
      setCategoryCreating(false);
    }
  }

  async function editServerCategory(category: ServerCategory) {
    if (!selectedServer || !serverHasPermission("manage_channels")) return;
    const name = window.prompt("Novo nome da categoria:", category.name);
    if (!name?.trim() || name.trim() === category.name) return;
    try {
      await apiRequest(`/api/servers/${selectedServer.id}/categories/${category.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      await reloadServers();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível editar a categoria."); }
  }

  async function deleteServerCategory(category: ServerCategory) {
    if (!selectedServer || !serverHasPermission("manage_channels") || !window.confirm(`Excluir a categoria “${category.name}”? Os canais serão movidos para outra categoria do mesmo tipo.`)) return;
    try {
      await apiRequest(`/api/servers/${selectedServer.id}/categories/${category.id}`, { method: "DELETE" });
      await reloadServers();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível excluir a categoria."); }
  }

  async function deleteServerChannel(channel: ServerChannel) {
    if (!selectedServer || !serverHasPermission("manage_channels") || !window.confirm(`Excluir o canal “${channel.name}”? Esta ação não pode ser desfeita.`)) return;
    try {
      await apiRequest(`/api/servers/${selectedServer.id}/channels/${channel.id}`, { method: "DELETE" });
      if (selectedServerChannelId === channel.id) setSelectedServerChannelId(selectedServer.channelId);
      await reloadServers();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível excluir o canal."); }
  }

  function openChannelSettings(channel?: ServerChannel) {
    if (!selectedServer) return;
    const target = channel ?? selectedServer.channels.find((item) => item.id === selectedServerChannelId);
    if (!target) return;
    setChannelSettingsError("");
    const categories = Array.isArray(selectedServer.categories) ? selectedServer.categories : [];
    setChannelSettingsDraft({
      serverId: selectedServer.id,
      categories: [...categories],
      channel: { ...target },
      name: target.name,
      topic: target.topic ?? "",
      categoryId: target.categoryId ?? categories.find((item) => item.type === target.type)?.id ?? "",
      stageMode: target.stageMode === true
    });
    setShowNotificationMenu(false);
  }

  async function saveChannelSettings() {
    if (!channelSettingsDraft || channelSettingsSaving) return;
    const draft = channelSettingsDraft;
    const name = draft.name.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLocaleLowerCase("pt-BR");
    if (name.length < 2) { setChannelSettingsError("O nome precisa ter pelo menos 2 caracteres."); return; }
    setChannelSettingsSaving(true);
    setChannelSettingsError("");
    try {
      const result = await apiRequest<{ server: ServerSummary }>(`/api/servers/${draft.serverId}/channels/${draft.channel.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name, topic: draft.topic.trim(), categoryId: draft.categoryId || null, ...(draft.channel.type === "voice" ? { stageMode: draft.stageMode } : {}) })
      });
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setSelectedServer((current) => current?.id === result.server.id ? result.server : current);
      setChannelSettingsDraft(null);
    } catch (error) {
      setChannelSettingsError(error instanceof Error ? error.message : "Não foi possível salvar as configurações do canal.");
    } finally { setChannelSettingsSaving(false); }
  }

  function canSetVoiceChannelStatus(channel: ServerChannel) {
    const ownerServer = servers.find((server) => server.channels.some((item) => item.id === channel.id));
    return Boolean(ownerServer && (ownerServer.isOwner || ownerServer.currentUserPermissions?.includes("manage_voice_status")));
  }

  function setVoiceChannelStatus(channel: ServerChannel) {
    const ownerServer = servers.find((server) => server.channels.some((item) => item.id === channel.id));
    if (!ownerServer || channel.type !== "voice" || !(ownerServer.isOwner || ownerServer.currentUserPermissions?.includes("manage_voice_status"))) {
      setFriendFeedback("Seu cargo não permite definir o status desta sala. Peça ao dono para liberar 'Definir status das salas de voz' no cargo Membro.");
      return;
    }
    setVoiceStatusError("");
    setVoiceStatusEditor({ serverId: ownerServer.id, channel, value: channel.status ?? "" });
  }

  async function saveVoiceChannelStatus() {
    if (!voiceStatusEditor || voiceStatusSaving) return;
    setVoiceStatusSaving(true);
    setVoiceStatusError("");
    try {
      const result = await apiRequest<{ server: ServerSummary }>(`/api/servers/${voiceStatusEditor.serverId}/channels/${voiceStatusEditor.channel.id}`, {
        method: "PATCH", body: JSON.stringify({ status: voiceStatusEditor.value.trim().slice(0, 70) })
      });
      if (selectedServer?.id === result.server.id) setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setVoiceStatusEditor(null);
    } catch (error) {
      setVoiceStatusError(error instanceof Error ? error.message : "Não foi possível atualizar o status da sala.");
    } finally {
      setVoiceStatusSaving(false);
    }
  }

  function serverHasPermission(permission: ServerPermission) {
    return Boolean(selectedServer && (selectedServer.isOwner || selectedServer.currentUserPermissions?.includes(permission)));
  }

  function getServerMemberRole(member?: Pick<ServerMember, "roleIds"> | null): ServerRole | undefined {
    if (!selectedServer || !member) return undefined;
    return selectedServer.roles.filter((role) => member.roleIds.includes(role.id)).sort((a, b) => b.position - a.position)[0];
  }

  function getAssignableServerRoles(): ServerRole[] {
    if (!selectedServer) return [];
    if (selectedServer.isOwner) return selectedServer.roles;
    const actorPosition = Math.max(0, ...selectedServer.roles.filter((role) => selectedServer.currentUserRoleIds.includes(role.id)).map((role) => role.position));
    return selectedServer.roles.filter((role) =>
      role.position <= actorPosition
      && !role.permissions.some((permission) => permission === "manage_server" || permission === "manage_roles")
    );
  }

  function canManageMemberRoles(member: ServerMember): boolean {
    if (!selectedServer || !serverHasPermission("manage_members")) return false;
    // O dono pode atribuir cargos à própria conta para testar nomes, cores e badges.
    // Isso não reduz suas permissões: o servidor sempre concede ao proprietário acesso total.
    if (member.isOwner) return Boolean(selectedServer.isOwner && member.id === account?.id);
    if (selectedServer.isOwner) return true;
    const actorPosition = Math.max(0, ...selectedServer.roles.filter((role) => selectedServer.currentUserRoleIds.includes(role.id)).map((role) => role.position));
    const memberPosition = Math.max(0, ...selectedServer.roles.filter((role) => member.roleIds.includes(role.id)).map((role) => role.position));
    return memberPosition <= actorPosition;
  }

  function canManageServerRole(role: ServerRole): boolean {
    if (!selectedServer) return false;
    if (selectedServer.isOwner) return true;
    const actorPosition = Math.max(0, ...selectedServer.roles.filter((item) => selectedServer.currentUserRoleIds.includes(item.id)).map((item) => item.position));
    const protectedRole = role.permissions.some((permission) => permission === "manage_server" || permission === "manage_roles");
    return role.position <= actorPosition && !protectedRole;
  }

  function openProfilePreview(user: Account, member?: ServerMember) {
    const server = selectedServerRef.current;
    const currentMember = server
      ? serverMembers.find((item) => item.id === user.id) ?? (member?.id === user.id ? member : undefined)
      : undefined;
    if (server && currentMember) {
      const roles = server.roles.filter((role) => currentMember.roleIds.includes(role.id)).sort((a, b) => b.position - a.position);
      setProfilePreview({
        user,
        serverId: server.id,
        serverName: server.name,
        serverIsOwner: currentMember.isOwner,
        serverRoles: roles,
        serverRoleIds: [...currentMember.roleIds],
        canManageMemberRoles: canManageMemberRoles(currentMember)
      });
    } else {
      setProfilePreview({ user });
    }
  }

  function openProfileByUserId(userId: string | undefined) {
    if (!userId) return;
    const currentServerMember = selectedServer ? serverMembers.find((member) => member.id === userId) : undefined;
    const user = account?.id === userId ? account
      : currentServerMember
      ?? friends.find((friend) => friend.id === userId)
      ?? activeGroup?.members.find((member) => member.id === userId);
    if (user) openProfilePreview(user, currentServerMember);
  }

  async function reloadServerMembers(serverId = selectedServer?.id) {
    if (!serverId) { setServerMembers([]); return; }
    try {
      const result = await apiRequest<{ members: ServerMember[] }>(`/api/servers/${serverId}/members`);
      if (selectedServerRef.current?.id === serverId || showRoleManager) setServerMembers(result.members);
    } catch (error) {
      setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível carregar os membros do servidor.");
    }
  }

  function openRoleManager() {
    if (!selectedServer || (!serverHasPermission("manage_roles") && !serverHasPermission("manage_members"))) return;
    setRoleManagerFeedback("");
    const firstRole = selectedServer.roles.filter((role) => canManageServerRole(role)).slice().sort((a, b) => b.position - a.position)[0];
    setSelectedRoleId(firstRole?.id ?? "");
    if (firstRole) {
      setRoleNameDraft(firstRole.name);
      setRoleColorDraft(firstRole.color);
      setRolePermissionsDraft(firstRole.permissions);
    } else {
      setRoleNameDraft("");
      setRoleColorDraft("#aab2c0");
      setRolePermissionsDraft([]);
    }
    setNewOwnerIdDraft("");
    setShowRoleManager(true);
    void reloadServerMembers(selectedServer.id);
  }

  async function createServerRole() {
    if (!selectedServer || !serverHasPermission("manage_roles") || roleSaving) return;
    const name = roleNameDraft.trim();
    if (name.length < 2) { setRoleManagerFeedback("O nome do cargo precisa ter pelo menos 2 caracteres."); return; }
    setRoleSaving(true);
    try {
      const result = await apiRequest<{ role: ServerRole; server: ServerSummary }>(`/api/servers/${selectedServer.id}/roles`, { method: "POST", body: JSON.stringify({ name, color: roleColorDraft, permissions: rolePermissionsDraft }) });
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setSelectedRoleId(result.role.id);
      setRoleNameDraft(result.role.name);
      setRoleColorDraft(result.role.color);
      setRolePermissionsDraft(result.role.permissions);
      setRoleManagerFeedback(`Cargo ${result.role.name} criado.`);
      await reloadServerMembers(result.server.id);
    } catch (error) { setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível criar o cargo."); }
    finally { setRoleSaving(false); }
  }

  async function saveServerRole() {
    if (!selectedServer || !selectedRoleId || !serverHasPermission("manage_roles") || roleSaving) return;
    setRoleSaving(true);
    try {
      const result = await apiRequest<{ role: ServerRole; server: ServerSummary }>(`/api/servers/${selectedServer.id}/roles/${selectedRoleId}`, { method: "PATCH", body: JSON.stringify({ name: roleNameDraft, color: roleColorDraft, permissions: rolePermissionsDraft }) });
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setRoleManagerFeedback(`Cargo ${result.role.name} atualizado.`);
      await reloadServerMembers(result.server.id);
    } catch (error) { setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível salvar o cargo."); }
    finally { setRoleSaving(false); }
  }

  async function deleteServerRole() {
    if (!selectedServer || !selectedRoleId || !serverHasPermission("manage_roles")) return;
    const role = selectedServer.roles.find((item) => item.id === selectedRoleId);
    if (!role || !window.confirm(`Excluir o cargo ${role.name}? Ele será removido de todos os membros.`)) return;
    try {
      const result = await apiRequest<{ server: ServerSummary }>(`/api/servers/${selectedServer.id}/roles/${selectedRoleId}`, { method: "DELETE" });
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      const next = result.server.roles.slice().sort((a, b) => b.position - a.position)[0];
      setSelectedRoleId(next?.id ?? "");
      setRoleNameDraft(next?.name ?? "");
      setRoleColorDraft(next?.color ?? "#aab2c0");
      setRolePermissionsDraft(next?.permissions ?? []);
      setRoleManagerFeedback("Cargo excluído.");
      await reloadServerMembers(result.server.id);
    } catch (error) { setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível excluir o cargo."); }
  }

  async function toggleMemberRole(member: ServerMember, roleId: string, enabled: boolean) {
    if (!selectedServer || !canManageMemberRoles(member)) return;
    if (!getAssignableServerRoles().some((role) => role.id === roleId)) {
      setRoleManagerFeedback("Você só pode atribuir cargos iguais ou inferiores ao seu cargo mais alto.");
      return;
    }
    const roleIds = enabled ? [...new Set([...member.roleIds, roleId])] : member.roleIds.filter((id) => id !== roleId);
    try {
      await apiRequest(`/api/servers/${selectedServer.id}/members/${member.id}/roles`, { method: "PUT", body: JSON.stringify({ roleIds }) });
      const roleNames = selectedServer.roles.filter((role) => roleIds.includes(role.id)).map((role) => role.name);
      setServerMembers((current) => current.map((item) => item.id === member.id ? { ...item, roleIds, roleNames } : item));
      setProfilePreview((current) => current?.user.id === member.id ? {
        ...current,
        serverRoleIds: roleIds,
        serverRoles: selectedServer.roles.filter((role) => roleIds.includes(role.id)).sort((a, b) => b.position - a.position)
      } : current);
      setRoleManagerFeedback(`Cargos de ${member.displayName} atualizados.`);
      await reloadServers();
    } catch (error) { setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível atribuir o cargo."); }
  }

  async function transferServerOwnership() {
    if (!selectedServer?.isOwner || !newOwnerIdDraft) return;
    const nextOwner = serverMembers.find((member) => member.id === newOwnerIdDraft);
    if (!nextOwner || !window.confirm(`Transferir a liderança de ${selectedServer.name} para ${nextOwner.displayName}? Você passará a ser administrador.`)) return;
    try {
      const result = await apiRequest<{ server: ServerSummary }>(`/api/servers/${selectedServer.id}/transfer-ownership`, { method: "POST", body: JSON.stringify({ newOwnerId: nextOwner.id }) });
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setRoleManagerFeedback(`Liderança transferida para ${nextOwner.displayName}. Você agora é administrador.`);
      setNewOwnerIdDraft("");
      await reloadServerMembers(result.server.id);
    } catch (error) { setRoleManagerFeedback(error instanceof Error ? error.message : "Não foi possível transferir a liderança."); }
  }

  async function testAndSaveServerUrl() {
    let candidate = serverUrlDraft.trim();
    if (!candidate) { setServerUrlFeedback("Informe o endereço do servidor."); return; }
    if (!/^https?:\/\//i.test(candidate)) {
      const localAddress = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(candidate);
      candidate = `${localAddress ? "http" : "https"}://${candidate}`;
    }
    candidate = candidate.replace(/\/+$/, "");
    try { new URL(candidate); } catch { setServerUrlFeedback("Endereço inválido. Exemplo: http://192.168.1.20:3001"); return; }
    setServerUrlTesting(true);
    setServerUrlFeedback("Testando conexão...");
    try {
      const response = await fetch(`${candidate}/api/health`, { method: "GET", mode: "cors", cache: "no-store", headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`O servidor respondeu com status ${response.status}.`);
      const health = await response.json() as { ok?: boolean };
      if (!health.ok) throw new Error("O endereço não parece ser um servidor Projeto Chat.");
      localStorage.setItem("projeto-chat-server-url", candidate);
      localStorage.removeItem("projeto-chat-session");
      setServerUrlFeedback("Conexão confirmada! Reiniciando o aplicativo...");
      window.setTimeout(() => window.location.reload(), 350);
    } catch (error) {
      setServerUrlFeedback(describeFetchFailure(error, candidate));
    } finally { setServerUrlTesting(false); }
  }

  useEffect(() => {
    if (selectedServer && connection === "connected") void reloadServerMembers(selectedServer.id);
    else setServerMembers([]);
  }, [selectedServer?.id, connection]);

  async function openModerationAuditLog(server: ServerSummary) {
    setServerContextMenu(null);
    setAuditLogError("");
    setShowAuditLog(true);
    try {
      const result = await apiRequest<{ logs: AuditLogEntry[] }>(`/api/servers/${encodeURIComponent(server.id)}/audit-logs`);
      setAuditLogEntries(result.logs);
    } catch (error) { setAuditLogError(error instanceof Error ? error.message : "Não foi possível carregar o histórico."); }
  }

  async function createTemporaryVoiceRoom(server: ServerSummary) {
    try {
      const result = await apiRequest<{ channel: ServerChannel; server: ServerSummary }>(`/api/servers/${encodeURIComponent(server.id)}/temp-voice-room`, { method: "POST", body: JSON.stringify({ name: `Sala de ${account?.displayName ?? "voz"}` }) });
      setSelectedServer(result.server);
      setServers((current) => current.map((item) => item.id === result.server.id ? result.server : item));
      setSelectedServerChannelId(result.channel.id);
      requestServerVoiceCall(result.server, result.channel);
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível criar uma sala temporária."); }
  }

  function openServerContextMenu(server: ServerSummary, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const canEdit = server.isOwner || server.currentUserPermissions.includes("manage_server");
    const canAudit = server.isOwner || server.currentUserPermissions.includes("manage_server") || server.currentUserPermissions.includes("manage_voice_members");
    const height = 120 + (canEdit ? 38 : 0) + (canAudit ? 38 : 0);
    const width = 250;
    setServerContextMenu({ serverId: server.id, x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)) });
    setServerMemberContextMenu(null);
  }

  function openServerSettingsFor(server: ServerSummary) {
    if (!(server.isOwner || server.currentUserPermissions.includes("manage_server"))) return;
    setSelectedServer(server);
    selectedServerRef.current = server;
    setServerSettingsName(server.name);
    setServerSettingsDescription(server.description ?? "");
    setServerSettingsIcon(server.iconData);
    setServerSettingsBanner(server.bannerData);
    setServerSettingsFeedback("");
    setServerContextMenu(null);
    setShowServerSettings(true);
  }

  async function leaveServer(server: ServerSummary) {
    setServerContextMenu(null);
    if (server.isOwner && server.memberCount > 1) {
      window.alert("Você é o dono deste servidor. Antes de sair, transfira a liderança para outro membro em Cargos e permissões.");
      return;
    }
    const confirmText = server.isOwner
      ? `Você é o único membro de “${server.name}”. Sair excluirá permanentemente este servidor, seus canais e mensagens. Deseja continuar?`
      : `Tem certeza de que deseja sair do servidor “${server.name}”? Você precisará de um novo convite para entrar novamente.`;
    if (!window.confirm(confirmText)) return;
    try {
      await apiRequest(`/api/servers/${encodeURIComponent(server.id)}/leave`, { method: "DELETE" });
      setServers((current) => current.filter((item) => item.id !== server.id));
      if (selectedServerRef.current?.id === server.id) {
        selectedServerRef.current = null;
        setSelectedServer(null);
        setSelectedServerChannelId("");
        setActivePage("chat");
      }
      setServerMembers([]);
      setFriendFeedback(`Você saiu do servidor “${server.name}”.`);
      await reloadServers();
    } catch (error) {
      setFriendFeedback(error instanceof Error ? error.message : "Não foi possível sair do servidor.");
    }
  }

  function openServerMemberContextMenuAt(server: ServerSummary, memberId: string, clientX: number, clientY: number) {
    const width = 292;
    const height = Math.min(440, 175 + server.roles.length * 34);
    setServerMemberContextMenu({
      serverId: server.id,
      memberId,
      x: Math.max(8, Math.min(clientX, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - height - 8))
    });
    setServerContextMenu(null);
  }

  function openServerMemberContextMenu(member: ServerMember, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!selectedServer) return;
    openServerMemberContextMenuAt(selectedServer, member.id, event.clientX, event.clientY);
    if (!serverMembers.some((item) => item.id === member.id)) void reloadServerMembers(selectedServer.id);
  }

  function handleServerVoiceMemberContextMenu(participant: PeerSummary, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const server = getServerForActiveVoiceCall() ?? selectedServer;
    if (!server) return;

    const changedServer = selectedServerRef.current?.id !== server.id;
    if (changedServer) {
      selectedServerRef.current = server;
      setSelectedServer(server);
      setServerMembers([]);
    }

    const peer = remotePeers[participant.peerId];
    if (peer && participant.userId !== account?.id) {
      openCallParticipantMenu(peer, event);
      if (changedServer || !serverMembers.some((item) => item.id === participant.userId)) void reloadServerMembers(server.id);
      return;
    }

    const member = serverMembers.find((item) => item.id === participant.userId);
    openServerMemberContextMenuAt(server, participant.userId, event.clientX, event.clientY);
    if (!member || changedServer) {
      void apiRequest<{ members: ServerMember[] }>(`/api/servers/${encodeURIComponent(server.id)}/members`)
        .then((result) => setServerMembers(result.members))
        .catch(() => setFriendFeedback("Não foi possível carregar os cargos deste participante."));
    }
  }

  function openServerSettings() {
    if (!selectedServer || !serverHasPermission("manage_server")) return;
    setServerSettingsName(selectedServer.name);
    setServerSettingsDescription(selectedServer.description ?? "");
    setServerSettingsIcon(selectedServer.iconData);
    setServerSettingsBanner(selectedServer.bannerData);
    setServerSettingsFeedback("");
    setShowServerSettings(true);
  }

  async function saveServerSettings() {
    if (!selectedServer) return;
    setServerSettingsSaving(true);
    setServerSettingsFeedback("");
    try {
      const result = await apiRequest<{ server: ServerSummary }>(`/api/servers/${selectedServer.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: serverSettingsName, description: serverSettingsDescription, iconData: serverSettingsIcon ?? null, bannerData: serverSettingsBanner ?? null })
      });
      setSelectedServer(result.server);
      await reloadServers();
      setServerSettingsFeedback("Configurações do servidor salvas.");
    } catch (error) {
      setServerSettingsFeedback(error instanceof Error ? error.message : "Não foi possível salvar as configurações.");
    } finally { setServerSettingsSaving(false); }
  }

  function selectServerImage(target: "icon" | "banner") {
    serverImageTargetRef.current = target;
    serverImageInputRef.current?.click();
  }

  function handleServerImageSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    const target = serverImageTargetRef.current;
    serverImageTargetRef.current = null;
    if (!file || !target) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      setServerSettingsFeedback("Escolha uma imagem PNG, JPG ou WEBP de até 5 MB.");
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setServerImageEditor({ target, file, previewUrl });
  }

  function closeServerImageEditor() {
    setServerImageEditor((current) => {
      if (current?.previewUrl) URL.revokeObjectURL(current.previewUrl);
      return null;
    });
  }

  async function applyServerImageCrop(data: string) {
    const editor = serverImageEditor;
    if (!editor) return;
    try {
      if (editor.target === "avatar") {
        const result = await apiRequest<{ user: Account }>("/api/profile", {
          method: "PATCH",
          body: JSON.stringify({ displayName: settingsRef.current.displayName, status: profileStatus, avatarData: data, bio: profileBioDraft, bannerData: profileBannerDraft === "" ? null : profileBannerDraft ?? account?.bannerData ?? null })
        });
        setAccount(result.user);
        setProfileFeedback("Foto de perfil atualizada.");
      } else if (editor.target === "icon") {
        setServerSettingsIcon(data);
        setServerSettingsFeedback("Ícone ajustado. Salve as configurações para publicar.");
      } else {
        setServerSettingsBanner(data);
        setServerSettingsFeedback("Banner ajustado. Salve as configurações para publicar.");
      }
      closeServerImageEditor();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível salvar a imagem.";
      if (editor.target === "avatar") setProfileFeedback(message);
      else setServerSettingsFeedback(message);
      throw error;
    }
  }

  async function moveServerChannel(channel: ServerChannel) {
    if (!selectedServer || !serverHasPermission("manage_channels")) return;
    const categories = (Array.isArray(selectedServer.categories) ? selectedServer.categories : []).filter((category) => category.type === channel.type && category.id !== channel.categoryId);
    if (!categories.length) { setFriendFeedback("Crie outra categoria deste tipo para mover o canal."); return; }
    const list = categories.map((category, index) => `${index + 1}. ${category.name}`).join("\n");
    const choice = window.prompt(`Mover “${channel.name}” para qual categoria?\n${list}\n\nDigite o número:`, "1");
    if (!choice) return;
    const selected = categories[Number(choice) - 1];
    if (!selected) { setFriendFeedback("Categoria inválida."); return; }
    try {
      await apiRequest(`/api/servers/${selectedServer.id}/channels/${channel.id}`, { method: "PATCH", body: JSON.stringify({ categoryId: selected.id }) });
      await reloadServers();
    } catch (error) { setFriendFeedback(error instanceof Error ? error.message : "Não foi possível mover o canal."); }
  }

  async function writeClipboardText(text: string) {
    // Primeiro tenta a área de transferência nativa do Electron. Ela funciona
    // mesmo quando a janela não tem foco de gesto exigido pelo Clipboard API.
    if (window.desktop?.writeClipboardText) {
      try {
        const copied = await window.desktop.writeClipboardText(text);
        if (copied) return;
      } catch (error) {
        console.warn("Clipboard nativo indisponível; tentando alternativa do navegador:", error);
      }
    }
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (error) {
        console.debug("Clipboard API indisponível; tentando cópia compatível:", error);
      }
    }
    // Fallback para navegadores/ambientes que não expõem navigator.clipboard.
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-10000px";
    textarea.style.top = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Não foi possível copiar o convite. Tente novamente ou copie o código manualmente.");
  }

  async function copyServerInvite(server: ServerSummary) {
    const inviteUrl = `${getServerUrl()}/invite/${encodeURIComponent(server.inviteCode)}`;
    try {
      await writeClipboardText(inviteUrl);
      setFriendFeedback(`Link de convite copiado: ${inviteUrl}`);
    } catch (error) {
      setFriendFeedback(error instanceof Error ? error.message : `Link de convite: ${inviteUrl} · Código: ${server.inviteCode}`);
    }
  }

  async function saveProfile() {
    try {
      const result = await apiRequest<{ user: Account }>("/api/profile", { method: "PATCH", body: JSON.stringify({
        displayName: settings.displayName,
        status: profileStatus,
        avatarData: account?.avatarData ?? null,
        bio: profileBioDraft.trim().slice(0, 240),
        bannerData: profileBannerDraft === "" ? null : profileBannerDraft ?? account?.bannerData ?? null
      }) });
      setAccount(result.user);
      setProfileBioDraft(result.user.bio ?? "");
      setProfileBannerDraft(null);
      updateSettings({ displayName: result.user.displayName });
      setProfileFeedback("Perfil atualizado.");
    } catch (error) { setProfileFeedback(error instanceof Error ? error.message : "Não foi possível salvar o perfil."); }
  }

  async function handleProfileBannerSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      setProfileFeedback("Escolha um banner PNG, JPG ou WEBP de até 5 MB.");
      return;
    }
    try {
      const image = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 400;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Não foi possível preparar a imagem do banner.");
      const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
      const width = image.width * scale;
      const height = image.height * scale;
      context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      image.close();
      setProfileBannerDraft(canvas.toDataURL("image/jpeg", 0.76));
      setProfileFeedback("Banner preparado. Clique em Salvar perfil para publicar.");
    } catch (error) {
      setProfileFeedback(error instanceof Error ? error.message : "Não foi possível preparar o banner.");
    }
  }

  async function handleAvatarSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
      setProfileFeedback("Escolha uma imagem PNG, JPG ou WEBP de até 5 MB.");
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setServerImageEditor({ target: "avatar", file, previewUrl });
  }

  function editCallPersonalStatus() {
    const nextStatus = window.prompt("Defina um status curto para esta chamada:", callPersonalStatus);
    if (nextStatus === null) return;
    setCallPersonalStatus(nextStatus.trim().slice(0, 70));
  }

  function placeFriendCall(friend: Account) {
    if (!socketRef.current?.connected) { setCallInviteFeedback("Conecte-se ao servidor para chamar alguém."); return; }
    if (callInviteBusyRef.current || activeCallChannelRef.current || incomingCall || outgoingCall) {
      setCallInviteFeedback("Você já tem uma chamada ativa ou pendente. Encerre-a antes de iniciar outra.");
      return;
    }
    callInviteBusyRef.current = true;
    setCallInviteFeedback("");
    setOutgoingCallStarting(friend.displayName);
    setOutgoingCall(null);
    setActiveDmUser(friend);
    setActiveGroup(null);
    setSelectedServer(null);
    setActivePage("chat");
    socketRef.current.emit("call:invite", { targetUserId: friend.id, mode: "audio" });
  }

  function inviteFriendToCall(friend: Account) {
    if (activeCallChannelRef.current) {
      setCallSwitchTarget({ kind: "friend", friend, mode: "audio" });
      return;
    }
    placeFriendCall(friend);
  }

  function requestServerVoiceCall(server: ServerSummary, channel: ServerChannel) {
    if (activeCallChannelRef.current && activeCallChannelRef.current !== channel.id) {
      setCallSwitchTarget({ kind: "server", serverId: server.id, channelId: channel.id, channelName: channel.name });
      return;
    }
    if (activeCallChannelRef.current === channel.id) { setActivePage("chat"); return; }
    void startCall("audio", channel.id);
  }

  function requestGroupVoiceCall(group: GroupSummary) {
    if (activeCallChannelRef.current && activeCallChannelRef.current !== group.voiceChannelId) {
      setCallSwitchTarget({ kind: "group", group });
      return;
    }
    if (activeCallChannelRef.current === group.voiceChannelId) { setActivePage("chat"); return; }
    void startCall("audio", group.voiceChannelId);
  }

  function confirmCallSwitch() {
    const target = callSwitchTarget;
    if (!target) return;
    setCallSwitchTarget(null);
    if (activeCallChannelRef.current) endCall(false, "Trocando de chamada...");
    if (target.kind === "server") {
      const server = serversRef.current.find((item) => item.id === target.serverId);
      if (!server) { setCallInviteFeedback("O servidor não está mais disponível."); return; }
      setSelectedServer(server);
      setActiveDmUser(null);
      setActiveGroup(null);
      setSelectedServerChannelId(server.channelId);
      setActivePage("chat");
      window.setTimeout(() => void startCall("audio", target.channelId), 0);
    } else if (target.kind === "group") {
      setActiveDmUser(null);
      setSelectedServer(null);
      setActiveGroup(target.group);
      setActivePage("chat");
      window.setTimeout(() => void startCall("audio", target.group.voiceChannelId), 0);
    } else {
      setActiveDmUser(target.friend);
      setActiveGroup(null);
      setSelectedServer(null);
      setActivePage("chat");
      window.setTimeout(() => placeFriendCall(target.friend), 0);
    }
  }

  function acceptIncomingCall() {
    if (!incomingCall || !socketRef.current?.connected) return;
    callInviteBusyRef.current = true;
    stopRingtone();
    socketRef.current.emit("call:accept", { callId: incomingCall.callId });
  }

  function declineIncomingCall() {
    if (!incomingCall) return;
    socketRef.current?.emit("call:decline", { callId: incomingCall.callId });
    callInviteBusyRef.current = false;
    stopRingtone();
    setIncomingCall(null);
  }

  async function startCall(mode: CallMode, targetId?: string, isPrivateCall = false) {
    if (activeCallChannelRef.current) return;
    currentCallModeRef.current = mode;
    if (!socketRef.current?.connected) {
      callInviteBusyRef.current = false;
      const message = "O servidor precisa estar conectado para iniciar uma chamada.";
      setCallConnectionError(message);
      setCallStatus(message);
      return;
    }
    const currentGroup = activeGroupRef.current;
    const currentServer = selectedServerRef.current;
    const defaultServerVoice = currentServer?.channels.find((channel) => channel.type === "voice")?.id;
    const roomId = targetId ?? (currentGroup ? currentGroup.voiceChannelId : defaultServerVoice);
    if (!roomId) {
      callInviteBusyRef.current = false;
      const message = "Nenhum canal de voz disponível neste espaço.";
      setCallConnectionError(message);
      setCallStatus(message);
      return;
    }

    callInviteBusyRef.current = true;
    setCallConnectionError("");
    if (callJoinTimeoutRef.current !== null) window.clearTimeout(callJoinTimeoutRef.current);
    callJoinTimeoutRef.current = null;
    activeCallChannelRef.current = roomId;
    callWasJoinedRef.current = false;
    joinedCallSoundRequestRef.current = "";
    const joinRequestId = `join-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    callJoinRequestIdRef.current = joinRequestId;
    // Somente IDs de chamadas privadas podem ser enviados em call:abort.
    // IDs de canais de voz do servidor/grupo são apenas salas Socket.IO.
    activeCallIdRef.current = isPrivateCall ? targetId ?? null : null;
    setCallActive(false);
    setCallConnecting(true);
    setDeafened(false);
    setServerMutedSelf(false);
    setServerDeafenedSelf(false);
    serverDeafenedSelfRef.current = false;
    serverDeafenedPreviousLocalStateRef.current = false;
    deafenedPreviousMicMutedRef.current = false;
    setCallMode(mode);
    setCallStatus("Preparando microfone e conexão de voz...");
    setActivePage("chat");

    try {
      const resolution = settings.cameraResolution === "1080p"
        ? { width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } };
      const rawStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: settings.echoCancellation,
          noiseSuppression: false,
          autoGainControl: settings.autoGainControl,
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
          sampleSize: { ideal: 16 },
          ...(settings.microphoneDeviceId ? { deviceId: { exact: settings.microphoneDeviceId } } : {})
        },
        video: mode === "video" ? {
          ...resolution,
          frameRate: { ideal: 30, max: 30 },
          ...(settings.cameraDeviceId ? { deviceId: { exact: settings.cameraDeviceId } } : {})
        } : false
      });
      rawMediaStreamRef.current = rawStream;
      const rawAudioTrack = rawStream.getAudioTracks()[0];
      if (!rawAudioTrack) throw new Error("O microfone não forneceu uma faixa de áudio.");
      let outgoingAudioTrack = rawAudioTrack;
      try {
        const processed = await createProcessedMicrophoneTrack(
          rawAudioTrack,
          settings.noiseSuppressionLevel,
          settings.mouseClickReduction,
          settings.microphoneVolume
        );
        outgoingAudioTrack = processed.track;
        audioProcessingContextRef.current = processed.context;
        microphoneOutputGainRef.current = processed.gain;
        setDeviceStatus(`Ganho do microfone ativo: ${settings.microphoneVolume}% · filtro de voz ${settings.noiseSuppressionLevel}%${settings.mouseClickReduction ? " · redução de ruídos impulsivos ligada" : ""}.`);
      } catch (filterError) {
        console.warn("O filtro avançado de áudio não iniciou:", filterError);
        try {
          await rawAudioTrack.applyConstraints({ noiseSuppression: true }).catch(() => undefined);
          const fallback = await createFallbackMicrophoneGainTrack(rawAudioTrack, settings.microphoneVolume);
          outgoingAudioTrack = fallback.track;
          audioProcessingContextRef.current = fallback.context;
          microphoneOutputGainRef.current = fallback.gain;
          setDeviceStatus(`Redução de ruído avançada indisponível; ganho do microfone ativo em ${settings.microphoneVolume}%.`);
        } catch (gainError) {
          console.warn("Não foi possível criar o ganho do microfone:", gainError);
          microphoneOutputGainRef.current = null;
          setDeviceStatus("O ganho de software não pôde ser iniciado neste dispositivo; usando o microfone sem amplificação.");
        }
      }
      outgoingAudioTrack.contentHint = "speech";
      const stream = new MediaStream([...rawStream.getVideoTracks(), outgoingAudioTrack]);
      const micStartsEnabled = settings.pushToTalkEnabled ? false : settings.microphoneOnEntry;
      stream.getAudioTracks().forEach((track) => { track.enabled = micStartsEnabled; });
      localStreamRef.current = stream;
      setLocalPreview(stream);
      setMuted(!micStartsEnabled);
      setPttPressed(false);
      setCameraOff(mode !== "video");
      // Mantém a interface em "conectando" até o servidor confirmar call:joined.
      // Assim, a barra não pisca e não mostra "conectado" antes de entrar na sala.
      socketRef.current.emit("call:join", {
        channelId: roomId,
        displayName: settings.displayName || DISPLAY_NAME,
        requestId: joinRequestId,
        microphoneMuted: !micStartsEnabled,
        deafened: false
      });
      setCallStatus("Solicitando entrada na sala de voz...");
      // Se o servidor não confirmar a entrada, mantemos um aviso visível em vez
      // de deixar a barra piscar e desaparecer sem explicação.
      callJoinTimeoutRef.current = window.setTimeout(() => {
        if (activeCallChannelRef.current !== roomId) return;
        const message = "O servidor não confirmou sua entrada na sala de voz. Verifique a conexão e tente novamente.";
        setCallConnectionError(message);
        endCall(false, message);
      }, 15000);
      await refreshAudioDevices();
    } catch (error) {
      console.error("Não foi possível acessar dispositivos de mídia:", error);
      const message = error instanceof Error ? error.message : "Não foi possível acessar o microfone ou a câmera. Verifique as permissões do Windows.";
      if (callJoinTimeoutRef.current !== null) window.clearTimeout(callJoinTimeoutRef.current);
      callJoinTimeoutRef.current = null;
      setCallConnectionError(message);
      endCall(false, message);
      setCallInviteFeedback(message);
    }
  }

  function endCall(remote = false, message = "") {
    const wasSharing = screenSharing;
    const shouldPlayEndedSound = !remote && callWasJoinedRef.current;
    if (callJoinTimeoutRef.current !== null) window.clearTimeout(callJoinTimeoutRef.current);
    callJoinTimeoutRef.current = null;
    callJoinRequestIdRef.current = "";
    const privateCallId = activeCallIdRef.current;
    const callChannelId = activeCallChannelRef.current;
    if (microphoneTestActive) stopMicrophoneTest();
    stopRingtone();
    if (!remote) {
      if (privateCallId) socketRef.current?.emit("call:abort", { callId: privateCallId });
      if (callChannelId) socketRef.current?.emit("call:leave", { channelId: callChannelId });
    }
    callInviteBusyRef.current = false;
    activeCallIdRef.current = null;
    activeCallChannelRef.current = "";
    callWasJoinedRef.current = false;
    joinedCallSoundRequestRef.current = "";
    setCallConnecting(false);
    setOutgoingCall(null);
    setOutgoingCallStarting(null);
    setIncomingCall(null);
    setPttPressed(false);
    peerConnectionsRef.current.forEach((peerConnection) => peerConnection.close());
    peerConnectionsRef.current.clear();
    cameraVideoSendersRef.current.clear();
    screenVideoSendersRef.current.clear();
    peerMediaSetupRef.current.clear();
    pendingCandidatesRef.current.clear();
    makingOfferPeersRef.current.clear();
    settingRemoteAnswerPeersRef.current.clear();
    ignoredOfferPeersRef.current.clear();
    pendingRenegotiationPeersRef.current.clear();
    negotiationQueueRef.current.clear();
    screenStreamRef.current?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    screenStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    rawMediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    rawMediaStreamRef.current = null;
    void audioProcessingContextRef.current?.close().catch(() => undefined);
    audioProcessingContextRef.current = null;
    microphoneOutputGainRef.current = null;
    setRemotePeers({});
    setLocalPreview(null);
    setLocalScreenPreview(null);
    setViewingRemoteScreen(null);
    setCallActive(false);
    setCallPersonalStatus("");
    setMuted(false);
    setDeafened(false);
    setServerMutedSelf(false);
    setServerDeafenedSelf(false);
    serverDeafenedSelfRef.current = false;
    serverDeafenedPreviousLocalStateRef.current = false;
    setCallParticipantMenu(null);
    setStageCallState({ active: false, speaker: true, handRaised: false });
    deafenedPreviousMicMutedRef.current = false;
    setCameraOff(false);
    setScreenSharing(false);
    setCallStatus(message || (remote ? "A chamada foi encerrada." : "Você saiu da chamada."));
    if (wasSharing) playSound("screenShareEnded");
    // A join failure is cleanup, not a completed call. Only play the leave
    // sound after the server previously confirmed this call as established.
    if (shouldPlayEndedSound) playSound("endedCall");
  }

  function publishCallMediaState(microphoneMuted = muted, isDeafened = deafened) {
    if (!activeCallChannelRef.current) return;
    socketRef.current?.emit("call:media-state", {
      microphoneMuted: microphoneMuted || isDeafened,
      deafened: isDeafened
    });
  }

  function toggleMicrophone() {
    if (stageCallState.active && !stageCallState.speaker) {
      setCallStatus("Você está na plateia. Levante a mão e aguarde a liberação para falar.");
      return;
    }
    if (serverMutedSelf) {
      setCallStatus("Seu microfone foi silenciado por um moderador. Aguarde a liberação.");
      return;
    }
    if (deafened) {
      setCallStatus("Desative o ensurdecimento antes de alterar o microfone.");
      return;
    }
    if (microphoneTestActive) {
      setCallStatus("O áudio da chamada está pausado durante o teste de microfone.");
      return;
    }
    if (settingsRef.current.pushToTalkEnabled) {
      setCallStatus("Push-to-Talk está ativo. Use a tecla configurada para falar.");
      return;
    }
    const nextMuted = !muted;
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMuted(nextMuted);
    publishCallMediaState(nextMuted, false);
    playSound(nextMuted ? "microphoneOff" : "microphoneOn");
  }


  function toggleDeafen() {
    if (!callActive || serverDeafenedSelf) return;
    if (!deafened) {
      deafenedPreviousMicMutedRef.current = muted;
      setDeafened(true);
      setMuted(true);
      localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
      publishCallMediaState(true, true);
      setCallStatus("Ensurdecido: microfone e áudio dos participantes silenciados.");
      void playSound("headphoneToggle", "mute");
      return;
    }
    const restoreMuted = deafenedPreviousMicMutedRef.current || settingsRef.current.pushToTalkEnabled;
    deafenedPreviousMicMutedRef.current = false;
    setDeafened(false);
    setMuted(restoreMuted);
    localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !restoreMuted; });
    publishCallMediaState(restoreMuted, false);
    setCallStatus(settingsRef.current.pushToTalkEnabled
      ? "Áudio reativado; o microfone continua aguardando a tecla Push-to-Talk."
      : restoreMuted ? "Áudio de saída reativado; microfone continua mutado." : "Áudio e microfone reativados.");
    void playSound("headphoneToggle", "unmute");
  }

  async function toggleCamera() {
    const currentStream = localStreamRef.current;
    const existingTrack = currentStream?.getVideoTracks()[0] ?? null;

    if (existingTrack) {
      const nextEnabled = !existingTrack.enabled;
      existingTrack.enabled = nextEnabled;
      setCameraOff(!nextEnabled);
      setLocalPreview(currentStream ?? null);
      if (nextEnabled) {
        const renegotiations = Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, peerConnection]) => {
          const sender = cameraVideoSendersRef.current.get(peerConnection);
          const transceiver = sender
            ? peerConnection.getTransceivers().find((item) => item.sender === sender)
            : undefined;
          if (transceiver && transceiver.direction !== "sendrecv") transceiver.direction = "sendrecv";
          await negotiatePeer(peerId, peerConnection, "câmera reativada");
        });
        await Promise.allSettled(renegotiations);
      }
      setCallStatus(nextEnabled ? "Câmera ativada." : "Câmera desativada.");
      return;
    }

    try {
      const resolution = settingsRef.current.cameraResolution === "1080p"
        ? { width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } };
      const cameraStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...resolution,
          frameRate: { ideal: 30, max: 30 },
          ...(settingsRef.current.cameraDeviceId ? { deviceId: { exact: settingsRef.current.cameraDeviceId } } : {})
        }
      });
      const cameraTrack = cameraStream.getVideoTracks()[0];
      if (!cameraTrack) throw new Error("A câmera não forneceu uma faixa de vídeo.");

      const nextStream = new MediaStream([...(currentStream?.getTracks() ?? []), cameraTrack]);
      localStreamRef.current = nextStream;
      setLocalPreview(nextStream);
      const replacements = Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, peerConnection]) => {
        let sender = cameraVideoSendersRef.current.get(peerConnection);
        if (!sender) {
          sender = peerConnection.addTransceiver(cameraTrack, { direction: "sendrecv" }).sender;
          cameraVideoSendersRef.current.set(peerConnection, sender);
        } else {
          await sender.replaceTrack(cameraTrack);
        }
        const transceiver = peerConnection.getTransceivers().find((item) => item.sender === sender);
        if (transceiver && transceiver.direction !== "sendrecv") transceiver.direction = "sendrecv";
        await negotiatePeer(peerId, peerConnection, "câmera iniciada durante a chamada");
      });
      await Promise.all(replacements);
      setCameraOff(false);
      setCallStatus("Câmera ativada e negociada com os participantes.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível ativar a câmera.";
      setCallStatus(message);
      console.error("Falha ao ativar câmera durante a chamada:", error);
    }
  }

  function openRemoteScreen() {
    const entry = Object.entries(remotePeers).find(([, peer]) => hasReceivingVideo(peer.screenStream));
    if (!entry) {
      setCallStatus("Ninguém está compartilhando a tela neste momento.");
      return;
    }
    setViewingRemoteScreen({
      peerId: entry[0],
      stream: entry[1].screenStream,
      label: `Tela compartilhada por ${entry[1].displayName}`
    });
  }

  async function stopScreenShare() {
    const screenStream = screenStreamRef.current;
    screenStreamRef.current = null;
    screenStream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });

    const replacements = Array.from(peerConnectionsRef.current.values()).map(async (peerConnection) => {
      await screenVideoSendersRef.current.get(peerConnection)?.replaceTrack(null);
    });
    await Promise.allSettled(replacements);
    setLocalScreenPreview(null);
    setScreenSharing(false);
    setCallStatus("Compartilhamento de tela encerrado.");
    playSound("screenShareEnded");
  }

  async function selectScreenSource(sourceId: string) {
    setSelectedScreenSourceId(sourceId);
    setScreenShareError("");
    if (window.desktop?.selectDisplaySource) {
      setRegisteringScreenSource(true);
      const accepted = await window.desktop.selectDisplaySource(sourceId);
      setRegisteringScreenSource(false);
      if (!accepted) setScreenShareError("Esta janela ou monitor não está mais disponível. Atualize a lista.");
    }
  }

  async function startScreenShare() {
    if (!callActive || screenSharing) return;
    if (!selectedScreenSourceId) {
      setScreenShareError("Selecione um monitor ou uma janela antes de compartilhar.");
      setActivePage("screen");
      return;
    }
    try {
      setScreenShareError("");
      const quality = settingsRef.current.screenShareQuality;
      const dimensions = quality === "720p" ? { width: 1280, height: 720 }
        : quality === "1440p" ? { width: 2560, height: 1440 }
        : quality === "2160p" ? { width: 3840, height: 2160 }
        : { width: 1920, height: 1080 };
      const frameRate = settingsRef.current.screenShareFrameRate;
      // O loopback embutido do Electron captura a mistura geral do Windows.
      // Até existir captura nativa isolada por processo (WASAPI), não enviamos áudio.
      if (settingsRef.current.shareSystemAudio) updateSettings({ shareSystemAudio: false });
      // A fonte já foi registrada por selectScreenSource(). Não faça outra
      // chamada IPC assíncrona antes de getDisplayMedia: isso pode consumir
      // a ativação do clique necessária para iniciar a captura de tela.
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: dimensions.width },
          height: { ideal: dimensions.height },
          frameRate: { ideal: frameRate, max: frameRate }
        },
        audio: false
      });
      const screenTrack = screenStream.getVideoTracks()[0];
      if (!screenTrack) throw new Error("Nenhuma tela foi selecionada.");
      screenStreamRef.current = screenStream;

      const replacements = Array.from(peerConnectionsRef.current.entries()).map(async ([peerId, peerConnection]) => {
        let screenVideoSender = screenVideoSendersRef.current.get(peerConnection);
        if (!screenVideoSender) {
          screenVideoSender = peerConnection.addTransceiver(screenTrack, { direction: "sendrecv" }).sender;
          screenVideoSendersRef.current.set(peerConnection, screenVideoSender);
        } else {
          await screenVideoSender.replaceTrack(screenTrack);
        }
        const transceiver = peerConnection.getTransceivers().find((item) => item.sender === screenVideoSender);
        if (transceiver && transceiver.direction !== "sendrecv") transceiver.direction = "sendrecv";
        await configureScreenVideoSender(screenVideoSender, quality, frameRate);
        await negotiatePeer(peerId, peerConnection, "compartilhamento de tela iniciado");
      });
      await Promise.all(replacements);

      const actual = screenTrack.getSettings();
      const actualWidth = actual.width ?? dimensions.width;
      const actualHeight = actual.height ?? dimensions.height;
      const actualFps = Math.round(actual.frameRate ?? frameRate);
      const captureInfo = `${actualWidth}×${actualHeight} · ${actualFps} FPS`;
      const belowRequested = actualWidth < dimensions.width || actualHeight < dimensions.height || actualFps < frameRate;

      setLocalScreenPreview(new MediaStream([screenTrack]));
      setScreenSharing(true);
      const audioInfo = " sem áudio do sistema (proteção contra eco e vazamento de outros aplicativos)";
      setCallStatus(`Compartilhando ${captureInfo}${belowRequested ? " (limite detectado pelo dispositivo ou pela conexão)" : ""}${audioInfo}.`);
      playSound("screenShareStarted");
      screenTrack.onended = () => { void stopScreenShare(); };
    } catch (error) {
      console.error("Falha ao compartilhar tela:", error);
      const message = error instanceof Error && error.name === "NotAllowedError"
        ? "Compartilhamento cancelado."
        : error instanceof Error ? error.message : "Não foi possível iniciar o compartilhamento de tela.";
      setScreenShareError(message);
      setCallStatus(message);
    }
  }

  async function handleScreenShareAction() {
    if (!callActive) {
      setCallStatus("Entre em uma chamada antes de compartilhar sua tela.");
      return;
    }
    if (screenSharing) {
      await stopScreenShare();
      return;
    }
    setActivePage("screen");
  }

  const hasCallVideo = callMode === "video"
    || screenSharing
    || hasReceivingVideo(localPreview)
    || Object.values(remotePeers).some((peer) =>
      hasReceivingVideo(peer.stream) || hasReceivingVideo(peer.screenStream)
    );

  if (authState === "checking") {
    return <div className="auth-screen"><div className="auth-card"><div className="auth-brand"><img src="./mascot.webp" alt="Mascote do Projeto Chat" /></div><h1>Conectando à sua conta</h1><p>Verificando sua sessão com segurança...</p></div></div>;
  }

  if (authState === "loggedOut" || !account) {
    return (
      <div className="auth-screen">
        <form className="auth-card" onSubmit={(event) => void submitAuthentication(event)}>
          <div className="auth-brand"><img src="./mascot.webp" alt="Mascote do Projeto Chat" /></div>
          <h1>{authMode === "register" ? "Crie sua conta" : "Bem-vindo de volta"}</h1>
          <p>{authMode === "register" ? "Crie sua conta e comece adicionando seus amigos." : "Entre para conversar com seus amigos."}</p>
          {authMode === "register" && <label>Nome de exibição<input value={authDisplayName} onChange={(event) => setAuthDisplayName(event.currentTarget.value)} placeholder="Como as pessoas vão te ver" maxLength={32}/></label>}
          {authMode === "register" && <label>E-mail<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.currentTarget.value)} placeholder="voce@exemplo.com" autoComplete="email" maxLength={254} required/></label>}
          <label>{authMode === "register" ? "Nome de usuário" : "Nome de usuário ou e-mail"}<input value={authUsername} onChange={(event) => setAuthUsername(event.currentTarget.value)} placeholder={authMode === "register" ? "ex.: josue_123" : "seu_usuario ou voce@exemplo.com"} autoComplete="username" minLength={authMode === "register" ? 3 : 1} maxLength={authMode === "register" ? 20 : 254} required/></label>
          {!(authMode === "login" && authRecoveryOpen) && <label>Senha<input type="password" value={authPassword} onChange={(event) => setAuthPassword(event.currentTarget.value)} placeholder="Mínimo de 8 caracteres" autoComplete={authMode === "register" ? "new-password" : "current-password"} minLength={authMode === "register" ? 8 : 1} maxLength={128} required/></label>}
          {pendingInviteCode && <div className="auth-invite-notice" role="status">Convite recebido! Entre ou crie sua conta para entrar no servidor automaticamente. Código: <strong>{pendingInviteCode}</strong></div>}
          {pendingBridgeCode && <div className="auth-invite-notice" role="status">Link de continuidade recebido. Entre na sua conta para abrir o servidor e canal compartilhados.</div>}
          {authError && <div className="auth-error" role="alert">{authError}</div>}
          {authNotice && <div className="auth-invite-notice" role="status">{authNotice}</div>}
          {authActionUrl && <a className="auth-switch" href={authActionUrl} target="_blank" rel="noreferrer">Abrir link de teste</a>}
          {authMode === "login" && authRecoveryOpen && <label>E-mail para recuperação<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.currentTarget.value)} placeholder="voce@exemplo.com" autoComplete="email" maxLength={254}/></label>}
          {authMode === "login" && authResendOpen && <label>E-mail para confirmação<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.currentTarget.value)} placeholder="voce@exemplo.com" autoComplete="email" maxLength={254}/></label>}
          <button className="auth-submit" type="submit">{authMode === "register" ? "Criar conta" : "Entrar"}</button>
          {authMode === "login" && <div className="auth-actions-secondary">
            <button className="auth-switch" type="button" onClick={() => { setAuthRecoveryOpen((value) => !value); setAuthResendOpen(false); setAuthError(""); setAuthNotice(""); }}>{authRecoveryOpen ? "Fechar recuperação" : "Esqueci minha senha"}</button>
            {authRecoveryOpen && <button className="auth-switch" type="button" onClick={() => void requestDesktopPasswordReset()}>Enviar link de redefinição</button>}
            {authResendOpen && <button className="auth-switch" type="button" onClick={() => void resendDesktopVerification()}>Reenviar confirmação de e-mail</button>}
          </div>}
          <button className="auth-switch" type="button" onClick={() => { setAuthMode(authMode === "login" ? "register" : "login"); setAuthError(""); setAuthNotice(""); setAuthActionUrl(""); setAuthRecoveryOpen(false); setAuthResendOpen(false); }}>{authMode === "register" ? "Já tenho uma conta · Entrar" : "Ainda não tenho conta · Criar conta"}</button>
          <details className="auth-server-connection"><summary>Endereço do servidor central</summary><button type="button" className="auth-switch" onClick={() => setServerUrlDraft("https://projeto-chat-api.onrender.com")}>Usar servidor oficial do Projeto Chat</button><label>Servidor do Projeto Chat<input value={serverUrlDraft} onChange={(event) => setServerUrlDraft(event.currentTarget.value)} placeholder="https://chat.seudominio.com" spellCheck={false}/></label><button type="button" className="secondary-button" onClick={() => void testAndSaveServerUrl()} disabled={serverUrlTesting}>{serverUrlTesting ? "Testando..." : "Testar e conectar"}</button>{serverUrlFeedback && <small role="status">{serverUrlFeedback}</small>}<small>Todos os participantes precisam usar o mesmo endereço público HTTPS. Depois da hospedagem, não será necessário Radmin.</small></details>
          <small>Use uma senha exclusiva. Sua conta e seus servidores ficam no servidor central configurado acima.</small>
        </form>
      </div>
    );
  }

  const isHome = !activeDmUser && !activeGroup && !selectedServer;
  const pendingRequestCount = incomingFriendRequests.length;
  const homeFriends = homeTab === "online" ? friends.filter((friend) => friend.online) : friends;
  const normalizedDmSearch = dmSearchDraft.trim().toLocaleLowerCase("pt-BR");
  const sidebarFriends = friends.filter((friend) => !normalizedDmSearch || friend.displayName.toLocaleLowerCase("pt-BR").includes(normalizedDmSearch) || friend.username.toLocaleLowerCase("pt-BR").includes(normalizedDmSearch));
  const sidebarGroups = groups.filter((group) => !normalizedDmSearch || group.name.toLocaleLowerCase("pt-BR").includes(normalizedDmSearch));
  const currentServerChannel = selectedServer?.channels.find((channel) => channel.id === selectedServerChannelId) ?? null;
  const activeCallVoiceChannel = servers.flatMap((server) => server.channels).find((channel) => channel.id === activeCallChannelRef.current && channel.type === "voice") ?? null;
  const activeCallServer = getServerForActiveVoiceCall();
  const contextMenuPeer = callParticipantMenu ? Object.values(remotePeers).find((peer) => peer.userId === callParticipantMenu.userId) : undefined;
  const contextMenuIsFriend = callParticipantMenu ? friends.some((friend) => friend.id === callParticipantMenu.userId) : false;
  const contextMenuIsBlocked = callParticipantMenu ? blockedUsers.some((blocked) => blocked.id === callParticipantMenu.userId) : false;
  const contextMenuCanModerate = callParticipantMenu ? canModerateCallParticipant(callParticipantMenu.userId) : false;
  const callDurationLabel = `${Math.floor(callDurationSeconds / 3600).toString().padStart(2, "0")}:${Math.floor((callDurationSeconds % 3600) / 60).toString().padStart(2, "0")}:${(callDurationSeconds % 60).toString().padStart(2, "0")}`;

  function openHubModule(moduleId: string) {
    if (moduleId === "studio") setActivePage("studio");
    else if (moduleId === "director") setActivePage("director");
    else if (moduleId === "instant-replay") setActivePage("instantReplay");
    else if (moduleId === "replay") setActivePage("replay");
    else if (moduleId === "coach") setActivePage("coach");
    else if (moduleId === "bridge") setActivePage("bridge");
  }

  function openBridgeContext(payload: BridgePayload) {
    const target = servers.find((server) => server.id === payload.serverId);
    if (!target) {
      setFriendFeedback("Este dispositivo não tem acesso ao servidor indicado no link.");
      return;
    }
    const targetChannel = target.channels.find((channel) => channel.id === payload.channelId && channel.type === "text");
    setActiveDmUser(null);
    setActiveGroup(null);
    setSelectedServer(target);
    setSelectedServerChannelId(targetChannel?.id ?? target.channelId);
    setActivePage("chat");
    setFriendFeedback(`Continuidade aberta: ${target.name} · #${targetChannel?.name ?? "canal padrão"}.`);
  }

  return (
    <div className="app-shell" data-theme={settings.theme}>
      {updateStatus && !updateNoticeDismissed && ["available", "downloading", "downloaded"].includes(updateStatus.status) && (
        <div className="desktop-update-notice" role="status" aria-live="polite">
          <div className="desktop-update-notice-copy">
            <strong>{updateStatus.status === "downloaded" ? "Atualização pronta para instalar" : "Nova atualização do Projeto Chat"}</strong>
            <span>
              {updateStatus.status === "downloaded"
                ? `A versão ${updateStatus.version ?? "nova"} foi baixada. Reinicie para atualizar.`
                : updateStatus.status === "downloading"
                  ? `Baixando a versão ${updateStatus.version ?? "nova"}: ${updateStatus.percent ?? 0}%`
                  : updateStatus.message ?? `A versão ${updateStatus.version ?? "nova"} está disponível. O download começará automaticamente.`}
            </span>
            {updateStatus.status === "downloading" && (
              <div className="desktop-update-progress"><span style={{ width: `${updateStatus.percent ?? 0}%` }} /></div>
            )}
          </div>
          {updateStatus.status === "downloaded" && (
            <button type="button" className="desktop-update-install" onClick={() => void window.desktop?.installUpdate?.()}>
              Reiniciar e atualizar
            </button>
          )}
          <button type="button" className="desktop-update-dismiss" aria-label="Dispensar aviso de atualização" onClick={() => setUpdateNoticeDismissed(true)}>×</button>
        </div>
      )}
      <aside className="server-rail" aria-label="Servidores">
        <button type="button" className="brand-mark" title="Projeto Chat · Amigos" onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("add"); setActivePage("chat"); }}><img src="./mascot.webp" alt="Mascote do Projeto Chat" /></button>
        <button type="button" className={`server-icon home-server-icon ${!selectedServer && activePage === "chat" ? "active" : ""}`} title="Mensagens diretas e amigos" onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("add"); setActivePage("chat"); }}>☻</button>
        <button type="button" className={`server-icon hub-server-icon ${activePage === "hub" ? "active" : ""}`} title="Projeto Chat Hub" aria-label="Abrir Projeto Chat Hub" onClick={() => setActivePage("hub")}>⌂</button>
        <div className="rail-separator" />
        <div className="server-rail-scroll" aria-label="Seus servidores">
          {servers.map((server) => <button key={server.id} type="button" className={`server-icon server-rail-item ${selectedServer?.id === server.id ? "active" : ""}`} title={`${server.name} · botão direito para opções`} onContextMenu={(event) => openServerContextMenu(server, event)} onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(server); setSelectedServerChannelId(server.channelId); setActivePage("chat"); }}><span>{server.iconData ? <img src={server.iconData} alt=""/> : server.template === "friends" ? "✦" : server.name.slice(0, 1).toUpperCase()}</span></button>)}
        </div>
        <button type="button" className="server-icon add-server" title="Criar servidor" onClick={() => void createWorkspace()}>＋</button>
        <button type="button" className="server-icon join-server" title="Entrar em um servidor por convite" onClick={() => void joinWorkspace()}>↪</button>
        <div className="rail-bottom">
          <button className={`rail-tool ${activePage === "settings" ? "active" : ""}`} title="Configurações" onClick={() => setActivePage((page) => page === "settings" ? "chat" : "settings")}>⚙</button>
        </div>
      </aside>

      <aside className="channel-sidebar">
        {!selectedServer ? (
          <header className="dm-sidebar-header">
            <label className="dm-search-control"><span>⌕</span><input value={dmSearchDraft} onChange={(event) => setDmSearchDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); const query = dmSearchDraft.trim().toLocaleLowerCase("pt-BR"); const match = friends.find((friend) => friend.displayName.toLocaleLowerCase("pt-BR") === query || friend.username.toLocaleLowerCase("pt-BR") === query); if (match) { setActiveGroup(null); setSelectedServer(null); setActiveDmUser(match); setActivePage("chat"); } else if (query) { setFriendCodeDraft(dmSearchDraft.trim()); setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("add"); setActivePage("chat"); } }} placeholder="Encontre ou comece uma conversa" aria-label="Encontre ou comece uma conversa" /></label>
          </header>
        ) : (
          <>
            {selectedServer.bannerData && <div className="server-banner-strip" style={{ backgroundImage: `url(${selectedServer.bannerData})` }} />}
            <header className="dm-sidebar-header server-sidebar-header">
              <button className="workspace-picker" onContextMenu={(event) => selectedServer && openServerContextMenu(selectedServer, event)} onClick={() => serverHasPermission("manage_server") ? openServerSettings() : void copyServerInvite(selectedServer)} title={serverHasPermission("manage_server") ? "Abrir configurações do servidor" : "Copiar convite do servidor"}><span className="workspace-server-icon">{selectedServer.iconData ? <img src={selectedServer.iconData} alt=""/> : selectedServer.name.slice(0, 1).toUpperCase()}</span><span className="workspace-server-name">{selectedServer.name}</span><span className="chevron">⌄</span></button>
              {serverHasPermission("manage_server") && <button className="workspace-header-action" title="Configurações do servidor" onClick={openServerSettings}>⚙</button>}
              {(serverHasPermission("manage_roles") || serverHasPermission("manage_members")) && <button className="workspace-header-action" title="Cargos e membros" onClick={openRoleManager}>♙</button>}
              <button className="workspace-header-action" title="Convidar pessoas" onClick={() => void copyServerInvite(selectedServer)}>＋</button>
            </header>
          </>
        )}
        <div className="sidebar-scroll">
          {!selectedServer ? <>
            <nav className="dm-sidebar-navigation" aria-label="Navegação principal">
              <button className={`dm-nav-link ${isHome && homeTab !== "pending" && homeTab !== "blocked" ? "active" : ""}`} onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("add"); setActivePage("chat"); }}><span className="dm-nav-icon">♟</span>Amigos</button>
              <button className={`dm-nav-link ${isHome && homeTab === "pending" ? "active" : ""}`} onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("pending"); setActivePage("chat"); }}><span className="dm-nav-icon">✉</span>Solicitações de mensagens{pendingRequestCount > 0 && <small>{pendingRequestCount}</small>}</button>
              <button className={`dm-nav-link ${isHome && homeTab === "blocked" ? "active" : ""}`} onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("blocked"); setActivePage("chat"); }}><span className="dm-nav-icon">⊘</span>Bloqueados{blockedUsers.length > 0 && <small>{blockedUsers.length}</small>}</button>
            </nav>
            <div className="sidebar-soft-divider" />
            <div className="sidebar-section-title dm-section-title"><span>MENSAGENS DIRETAS</span><button title="Adicionar amigo" onClick={() => { setActiveDmUser(null); setActiveGroup(null); setSelectedServer(null); setHomeTab("add"); setActivePage("chat"); }}>＋</button></div>
            {sidebarFriends.map((friend) => <button key={friend.id} className={`channel-link direct-message-link ${activeDmUser?.id === friend.id ? "selected" : ""}`} onClick={() => { setActiveGroup(null); setSelectedServer(null); setActiveDmUser(friend); setActivePage("chat"); }}><span className={`direct-message-avatar ${friend.online ? "online" : ""}`}>{friend.avatarData ? <img src={friend.avatarData} alt=""/> : friend.displayName.slice(0, 1).toUpperCase()}</span><span>{friend.displayName}</span>{(unreadCounts[`dm_${[account?.id ?? "", friend.id].sort().join("_")}`] ?? 0) > 0 && <small className="unread-count">{Math.min(99, unreadCounts[`dm_${[account?.id ?? "", friend.id].sort().join("_")}`])}</small>}{friend.online && <i className="live-dot"/>}</button>)}
            {sidebarFriends.length === 0 && <div className="sidebar-invite-hint">{normalizedDmSearch ? "Nenhuma conversa encontrada." : "Suas conversas com amigos aparecerão aqui."}</div>}
            <div className="sidebar-section-title dm-section-title groups-section-title"><span>GRUPOS</span><button title="Criar grupo" onClick={() => void createGroup()}>＋</button></div>
            {sidebarGroups.map((group) => <button key={group.id} className={`channel-link group-channel-link ${activeGroup?.id === group.id ? "selected" : ""}`} onClick={() => { setActiveDmUser(null); setSelectedServer(null); setActiveGroup(group); setActivePage("chat"); }} title={`${group.name} · ${group.memberCount} participantes`}><span className="group-symbol">◉</span><span>{group.name}</span>{(unreadCounts[group.channelId] ?? 0) > 0 ? <small className="unread-count">{Math.min(99, unreadCounts[group.channelId])}</small> : <small>{group.memberCount}</small>}</button>)}
            {sidebarGroups.length === 0 && groups.length === 0 && !normalizedDmSearch && <div className="sidebar-invite-hint">Crie um grupo para conversar com vários amigos ao mesmo tempo.</div>}
          </> : <>
            {(["text", "voice"] as const).map((type) => <div className={`server-category-group server-category-${type}`} key={type}>
              {(Array.isArray(selectedServer.categories) ? selectedServer.categories : []).filter((category) => category.type === type).map((category) => <section className="server-category" key={category.id}>
                <div className="server-category-heading">
                  <button className="server-category-toggle" onClick={() => setCollapsedServerCategories((current) => current.includes(category.id) ? current.filter((id) => id !== category.id) : [...current, category.id])}><span>{collapsedServerCategories.includes(category.id) ? "›" : "⌄"}</span>{category.name.toUpperCase()}</button>
                  <div className="server-category-tools">
                    {serverHasPermission("manage_channels") && <button title={`Criar canal de ${type === "text" ? "texto" : "voz"} em ${category.name}`} aria-label={`Criar canal de ${type === "text" ? "texto" : "voz"} em ${category.name}`} onClick={() => openCreateServerChannel(type, category.id)}>＋</button>}
                    {serverHasPermission("manage_channels") && <details className="server-more-menu"><summary title="Opções da categoria">•••</summary><div><button onClick={() => void editServerCategory(category)}>Renomear categoria</button><button className="danger-text" onClick={() => void deleteServerCategory(category)}>Excluir categoria</button></div></details>}
                  </div>
                </div>
                {!collapsedServerCategories.includes(category.id) && selectedServer.channels.filter((channel) => channel.type === type && channel.categoryId === category.id).map((channel) => <div className="server-channel-entry" key={channel.id}>
                  <button className={`channel-link ${type === "voice" ? "voice-channel-link" : ""} ${!activeGroup && !activeDmUser && selectedServerChannelId === channel.id ? "selected" : ""} ${callActive && activeCallChannelRef.current === channel.id ? "voice-live-channel" : ""}`} onClick={() => {
                    if (type === "text") { setActiveDmUser(null); setActiveGroup(null); setSelectedServerChannelId(channel.id); setActivePage("chat"); }
                    else if (selectedServer) requestServerVoiceCall(selectedServer, channel);
                  }}><span className={type === "text" ? "hash" : "voice-icon"}>{type === "text" ? "#" : "◖"}</span><span>{channel.name}</span>{type === "text" && (unreadCounts[channel.id] ?? 0) > 0 && <small className="unread-count">{Math.min(99, unreadCounts[channel.id])}</small>}{type === "voice" && callActive && activeCallChannelRef.current === channel.id && <small className="voice-call-timer">{Math.floor(callDurationSeconds / 3600).toString().padStart(2,"0")}:{Math.floor((callDurationSeconds % 3600) / 60).toString().padStart(2,"0")}:{(callDurationSeconds % 60).toString().padStart(2,"0")}</small>}{type === "voice" && !callActive && (serverVoiceRosters[channel.id]?.length ?? 0) > 0 && <small className="voice-member-count">{serverVoiceRosters[channel.id].length}</small>}</button>
                  {type === "voice" && (channel.status || canSetVoiceChannelStatus(channel)) && <button type="button" className={`voice-channel-status ${!canSetVoiceChannelStatus(channel) ? "status-readonly" : ""}`} onClick={() => canSetVoiceChannelStatus(channel) && setVoiceChannelStatus(channel)} title={canSetVoiceChannelStatus(channel) ? "Definir status da sala de voz" : "Status da sala de voz"}><span>{channel.status || "Definir status"}</span>{canSetVoiceChannelStatus(channel) && <i>✎</i>}</button>}
                  {type === "voice" && (serverVoiceRosters[channel.id]?.length ?? 0) > 0 && <div className="voice-channel-members">{serverVoiceRosters[channel.id].map((participant) => <div className="voice-channel-member" key={participant.peerId} onContextMenu={(event) => handleServerVoiceMemberContextMenu(participant, event)} title="Clique com o botão direito para ver o perfil e as opções"><VoiceActivityAvatar stream={participant.peerId === socketRef.current?.id ? localStreamRef.current : remotePeers[participant.peerId]?.stream} disabled={participant.peerId === socketRef.current?.id ? (muted || deafened || (settings.pushToTalkEnabled && !pttPressed)) : (participant.microphoneMuted === true || participant.deafened === true || mutedUserIds.includes(participant.userId))} color={settings.speakingIndicatorColor} avatarUrl={participant.avatarData} label={participant.displayName} /><span>{participant.displayName}{participant.userId === account?.id ? " (você)" : ""}</span><span className="participant-media-icons">{participant.microphoneMuted && <b title="Microfone mutado">🎙̸</b>}{participant.deafened && <b title="Fone e microfone mutados">🎧̸</b>}{participant.userId !== account?.id && mutedUserIds.includes(participant.userId) && <b title="Você silenciou o áudio desta pessoa">🔇</b>}</span><i title="Conectado à voz"/></div>)}</div>}
                  {serverHasPermission("manage_channels") && <details className="server-channel-more"><summary title="Configurações do canal">⚙</summary><div><button onClick={() => openChannelSettings(channel)}>Configurações do canal</button><button onClick={() => void moveServerChannel(channel)}>Mover de categoria</button><button className="danger-text" onClick={() => void deleteServerChannel(channel)}>Excluir canal</button></div></details>}
                </div>)}
              </section>)}
            </div>)}
            {serverHasPermission("manage_channels") && <div className="server-add-category-menu">
              <button type="button" className="server-add-category-trigger" aria-expanded={showAddCategoryMenu} onClick={() => setShowAddCategoryMenu((open) => !open)}>＋ Adicionar categoria <span>{showAddCategoryMenu ? "⌃" : "⌄"}</span></button>
              {showAddCategoryMenu && <div className="server-add-category-options">
                <button type="button" onClick={() => openCreateServerCategory("text")}>▤ Categoria de texto</button>
                <button type="button" onClick={() => openCreateServerCategory("voice")}>◖ Categoria de voz</button>
              </div>}
            </div>}
            <div className="server-sidebar-info"><strong>{selectedServer.memberCount} membro(s)</strong><small>{selectedServer.description || "Convide amigos para esta comunidade."}</small><div className="server-sidebar-actions"><button className="secondary-button" onClick={() => void copyServerInvite(selectedServer)}>Copiar convite · {selectedServer.inviteCode}</button><button className="secondary-button" onClick={() => void createTemporaryVoiceRoom(selectedServer)}>＋ Sala temporária</button></div></div>
          </>}
          {activeGroup && !selectedServer && <button className={`channel-link voice-channel-link ${activeCallChannelRef.current === activeGroup.voiceChannelId ? "selected" : ""}`} onClick={() => requestGroupVoiceCall(activeGroup)}><span className="voice-icon">◖</span><span>Voz do grupo</span>{activeCallChannelRef.current === activeGroup.voiceChannelId && <span className="live-dot"/>}</button>}
        </div>
        {(callActive || callConnecting) && <div className={`voice-connection-card ${callConnecting ? "is-connecting" : ""}`}>
          <div className="voice-connection-heading"><span className="voice-connection-dot"/><div><strong>{callConnecting ? "Conectando à voz" : "Conectado à voz"}</strong><small>{activeCallVoiceChannel?.name ?? (activeDmUser ? `Chamada com ${activeDmUser.displayName}` : activeGroup?.name ?? "Chamada em andamento")}</small></div></div>
          <div className="voice-connection-actions">
            <button type="button" className={cameraOff ? "control-off" : ""} onClick={() => void toggleCamera()} disabled={!callActive} title={cameraOff ? "Ativar câmera" : "Desativar câmera"}>▣</button>
            <button type="button" onClick={() => screenSharing ? void stopScreenShare() : void handleScreenShareAction()} disabled={!callActive} title={screenSharing ? "Parar compartilhamento de tela" : "Compartilhar tela"}>{screenSharing ? "▣" : "▤"}</button>
            <button type="button" onClick={() => setActivePage("chat")} title="Voltar para a chamada">↗</button>
            <button type="button" className="voice-connection-disconnect" onClick={() => endCall()} title="Desconectar da voz">☎</button>
          </div>
          <div className="voice-connection-meta">{callConnecting ? "Estabelecendo conexão…" : `Em chamada · ${callDurationLabel}`}</div>
        </div>}
        {outgoingCall && !callActive && !callConnecting && <div className="voice-connection-card is-connecting">
          <div className="voice-connection-heading"><span className="voice-connection-dot"/><div><strong>Chamando {outgoingCall.toDisplayName}</strong><small>Ligação enviada · aguardando resposta</small></div></div>
          <div className="voice-connection-actions"><button type="button" className="voice-connection-disconnect" onClick={() => { socketRef.current?.emit("call:cancel", { callId: outgoingCall.callId }); callInviteBusyRef.current = false; stopRingtone(); setOutgoingCall(null); }} title="Cancelar ligação">■ Cancelar</button></div>
        </div>}
        {outgoingCallStarting && !outgoingCall && !callActive && !callConnecting && <div className="voice-connection-card is-connecting">
          <div className="voice-connection-heading"><span className="voice-connection-dot"/><div><strong>Ligando para {outgoingCallStarting}</strong><small>Enviando convite de chamada…</small></div></div>
          <div className="voice-connection-meta">Aguardando confirmação do servidor</div>
        </div>}
        {callConnectionError && !callActive && !callConnecting && <div className="voice-connection-card is-error" role="status">
          <div className="voice-connection-heading"><span className="voice-connection-dot"/><div><strong>Não foi possível entrar na chamada</strong><small>{callConnectionError}</small></div></div>
          <div className="voice-connection-error-actions"><button type="button" onClick={() => setCallConnectionError("")}>Fechar aviso</button></div>
        </div>}
        <div className="sidebar-user">
          <div className="mini-avatar">{account?.avatarData ? <img src={account.avatarData} alt=""/> : (account?.displayName || settings.displayName).slice(0, 1).toUpperCase()}<span className="presence-dot"/></div>
          <div className="user-label"><strong>{account?.displayName || settings.displayName || DISPLAY_NAME}</strong><span>{callActive ? (deafened ? "Ensurdecido" : settings.pushToTalkEnabled ? (pttPressed ? "Transmitindo · PTT" : "Pressione para falar") : muted ? "Microfone mutado" : "Microfone ativo") : `@${account?.username ?? "visitante"}`}</span></div>
          <button
            type="button"
            className={`user-action voice-profile-control ${muted || deafened ? "control-off" : ""}`}
            title={!callActive ? "Microfone disponível durante chamadas" : serverMutedSelf ? "Seu microfone foi silenciado por um moderador" : deafened ? "Reative o fone antes de alterar o microfone" : settings.pushToTalkEnabled ? "Push-to-Talk ativo" : microphoneTestActive ? "Microfone pausado durante o teste" : muted ? "Ativar microfone" : "Mutar microfone"}
            aria-label={muted || deafened ? "Ativar microfone" : "Mutar microfone"}
            aria-pressed={muted || deafened}
            onClick={toggleMicrophone}
            disabled={!callActive || settings.pushToTalkEnabled || microphoneTestActive || deafened || serverMutedSelf}
          >{muted || deafened ? "🎙̸" : "🎤"}</button>
          <button
            type="button"
            className={`user-action voice-profile-control ${deafened ? "control-off deafen-active" : ""}`}
            title={!callActive ? "Fone disponível durante chamadas" : serverDeafenedSelf ? "Um moderador precisa remover o ensurdecimento" : deafened ? "Reativar áudio e microfone" : "Mutar fone e microfone"}
            aria-label={deafened ? "Reativar áudio e microfone" : "Mutar fone e microfone"}
            aria-pressed={deafened}
            onClick={toggleDeafen}
            disabled={!callActive || serverDeafenedSelf}
          >{deafened ? "🎧̸" : "🎧"}</button>
          <button className="user-action" title="Configurações" onClick={() => setActivePage((page) => page === "settings" ? "chat" : "settings")}>⚙</button>
          <div className="account-menu-anchor" style={{ position: "relative" }}>
            <button
              type="button"
              className="user-action"
              title="Conta e sessão"
              aria-label="Abrir menu da conta"
              aria-expanded={accountMenuOpen}
              onClick={() => setAccountMenuOpen((open) => !open)}
            >⋯</button>

            {accountMenuOpen && (
              <div
                className="account-menu-popup"
                role="menu"
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: "calc(100% + 10px)",
                  width: 235,
                  padding: 8,
                  display: "grid",
                  gap: 5,
                  backgroundColor: settings.theme === "light" ? "#ffffff" : settings.theme === "darker" ? "#101116" : "#20232c",
                  color: settings.theme === "light" ? "#252a34" : "#f2f4f8",
                  border: "1px solid rgba(140,150,170,.35)",
                  borderRadius: 12,
                  boxShadow: "0 16px 40px rgba(0,0,0,.4)",
                  zIndex: 9999
                }}
              >
                <div style={{ padding: "8px 10px", display: "grid", gap: 3, borderBottom: "1px solid rgba(140,150,170,.25)" }}>
                  <strong>{account?.displayName || account?.username || "Minha conta"}</strong>
                  <small>@{account?.username || ""}</small>
                </div>

                <button type="button" role="menuitem"
                  style={{ width: "100%", textAlign: "left", padding: "10px", border: 0, borderRadius: 8, background: "transparent", color: "inherit", cursor: "pointer", font: "inherit" }}
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setActivePage("settings");
                  }}
                >Meu perfil e configurações</button>

                <button type="button" role="menuitem"
                  style={{ width: "100%", textAlign: "left", padding: "10px", border: 0, borderRadius: 8, background: "transparent", color: "inherit", cursor: "pointer", font: "inherit" }}
                  onClick={() => {
                    if (window.confirm("Deseja trocar de conta? Você voltará à tela de login.")) void logout();
                  }}
                >Trocar de conta</button>

                <button type="button" role="menuitem"
                  style={{ width: "100%", textAlign: "left", padding: "10px", border: 0, borderRadius: 8, background: "transparent", color: "#ef9292", cursor: "pointer", font: "inherit" }}
                  onClick={() => {
                    if (window.confirm("Deseja sair do Projeto Chat?")) void logout();
                  }}
                >Sair do Projeto Chat</button>
              </div>
            )}
          </div>
        </div>
      </aside>

      <main className={`chat-area ${draggingFiles ? "dragging-files" : ""}`} tabIndex={0} onPaste={handleComposerPaste} onDragOver={handleChatDragOver} onDragLeave={handleChatDragLeave} onDrop={handleChatDrop}>
        {draggingFiles && activePage === "chat" && <div className="chat-drop-overlay"><div><strong>Solte para enviar</strong><span>Fotos e arquivos serão anexados à conversa.</span></div></div>}
        {activePage === "hub" && <ChatHub onOpenModule={openHubModule} />}
        {(activePage === "studio" || activePage === "director" || activePage === "instantReplay") && <CreatorTools
          page={activePage === "instantReplay" ? "instant-replay" : activePage}
          onBack={() => setActivePage("hub")}
          callActive={callActive}
          localStream={localStreamRef.current}
          remotePeers={Object.entries(remotePeers).map(([id, peer]) => ({ id, userId: peer.userId, displayName: peer.displayName, stream: peer.stream }))}
        />}
        {(activePage === "replay" || activePage === "coach" || activePage === "bridge") && <CompanionTools
          page={activePage as CompanionPage}
          onBack={() => setActivePage("hub")}
          userId={account?.id ?? "local"}
          currentServer={selectedServer ? { id: selectedServer.id, name: selectedServer.name, channelId: selectedServerChannelId || selectedServer.channelId, channels: selectedServer.channels.map((channel) => ({ id: channel.id, name: channel.name, type: channel.type })) } : null}
          onOpenBridge={openBridgeContext}
        />}
        {activePage === "chat" && isHome && <section className="friends-home">
          <header className="friends-home-header"><div><span className="friends-home-icon">☻</span><strong>Amigos</strong></div><div className={`connection-pill ${connection}`}><span className="connection-dot" />{connectionLabel}</div></header>
          <div className="friends-home-scroll">
            <div className="friends-home-intro"><span className="friends-home-eyebrow">SEU ESPAÇO</span><h1>Encontre <span>seus amigos</span>.</h1><p>Adicione pessoas pelo nome de usuário ou código. Quando aceitarem seu pedido, a conversa aparecerá na lista à esquerda.</p></div>
            <nav className="friends-home-tabs" aria-label="Navegação de amigos">
              <button className={homeTab === "add" ? "active" : ""} onClick={() => setHomeTab("add")}>Adicionar amigo</button>
              <button className={homeTab === "all" ? "active" : ""} onClick={() => setHomeTab("all")}>Todos <small>{friends.length}</small></button>
              <button className={homeTab === "online" ? "active" : ""} onClick={() => setHomeTab("online")}>Online</button>
              <button className={homeTab === "pending" ? "active" : ""} onClick={() => setHomeTab("pending")}>Solicitações {pendingRequestCount > 0 && <small>{pendingRequestCount}</small>}</button>
              <button className={homeTab === "blocked" ? "active" : ""} onClick={() => setHomeTab("blocked")}>Bloqueados <small>{blockedUsers.length}</small></button>
            </nav>
            {homeTab === "add" && <section className="add-friend-home-card"><div className="add-friend-home-copy"><span className="add-friend-home-symbol">＋</span><div><h2>Adicionar amigos</h2><p>Você pode usar o código de amigo ou o nome de usuário.</p></div></div><form className="add-friend-home-form" onSubmit={(event) => { event.preventDefault(); void sendFriendRequest(); }}><input value={friendCodeDraft} onChange={(event) => setFriendCodeDraft(event.currentTarget.value)} placeholder="Ex.: josue_123 ou JOSUE#1234" aria-label="Nome de usuário ou código de amigo"/><button className="primary-button" type="submit" disabled={!friendCodeDraft.trim() || connection !== "connected"}>Enviar pedido</button></form><div className="my-friend-code"><span>Seu código</span><strong>{account?.friendCode ?? "—"}</strong><button type="button" onClick={() => account && void navigator.clipboard?.writeText(account.friendCode)}>Copiar</button></div>{friendFeedback && <p className="home-feedback" role="status">{friendFeedback}</p>}</section>}
            {homeTab === "blocked" && <section className="home-list-card"><div className="home-list-heading"><div><h2>Contas bloqueadas</h2><p>Essas pessoas não podem enviar mensagens privadas, pedidos ou chamadas para você.</p></div><strong>{blockedUsers.length}</strong></div>{blockedUsers.length === 0 ? <div className="home-empty-state">Você não bloqueou ninguém.</div> : blockedUsers.map((blocked) => <div className="home-friend-row" key={blocked.id}><div className="home-friend-avatar">{blocked.avatarData ? <img src={blocked.avatarData} alt=""/> : blocked.displayName.slice(0, 1).toUpperCase()}</div><div className="home-friend-info"><strong>{blocked.displayName}</strong><small>@{blocked.username} · Bloqueado</small></div><div className="home-friend-actions"><button className="secondary-button" onClick={() => void unblockUser(blocked)}>Desbloquear</button></div></div>)}</section>}
            {homeTab === "pending" && <section className="home-list-card"><div className="home-list-heading"><div><h2>Solicitações recebidas</h2><p>Pedidos de amizade esperando sua resposta.</p></div><strong>{incomingFriendRequests.length}</strong></div>{incomingFriendRequests.length === 0 && outgoingFriendRequests.length === 0 ? <div className="home-empty-state">Você não tem solicitações pendentes.</div> : <>{incomingFriendRequests.map((request) => request.user && <div className="home-friend-row" key={request.id}><div className="home-friend-avatar">{request.user.avatarData ? <img src={request.user.avatarData} alt=""/> : request.user.displayName.slice(0, 1).toUpperCase()}</div><div className="home-friend-info"><strong>{request.user.displayName}</strong><small>@{request.user.username} · enviou um pedido</small></div><div className="home-friend-actions"><button className="primary-button" onClick={() => void respondFriendRequest(request.id, true)}>Aceitar</button><button className="secondary-button" onClick={() => void respondFriendRequest(request.id, false)}>Recusar</button></div></div>)}{outgoingFriendRequests.map((request) => request.user && <div className="home-friend-row" key={request.id}><div className="home-friend-avatar">{request.user.avatarData ? <img src={request.user.avatarData} alt=""/> : request.user.displayName.slice(0, 1).toUpperCase()}</div><div className="home-friend-info"><strong>{request.user.displayName}</strong><small>@{request.user.username} · aguardando resposta</small></div><div className="home-friend-actions"><span className="request-pending-chip">Pendente</span></div></div>)}</>}</section>}
            {(homeTab === "all" || homeTab === "online") && <section className="home-list-card"><div className="home-list-heading"><div><h2>{homeTab === "online" ? "Amigos online" : "Todos os amigos"}</h2><p>Selecione alguém para abrir sua conversa.</p></div><strong>{homeFriends.length}</strong></div>{homeFriends.length === 0 ? <div className="home-empty-state">{homeTab === "online" ? "Nenhum amigo está online agora." : "Sua lista ainda está vazia. Adicione alguém para começar."}</div> : homeFriends.map((friend) => <div className="home-friend-row" key={friend.id}><div className={`home-friend-avatar profile-trigger ${friend.online ? "online" : ""}`} role="button" tabIndex={0} onClick={() => openProfilePreview(friend)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(friend); } }} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(friend); }} title="Ver perfil">{friend.avatarData ? <img src={friend.avatarData} alt=""/> : friend.displayName.slice(0, 1).toUpperCase()}<i/></div><div className="home-friend-info"><strong className="profile-trigger" role="button" tabIndex={0} onClick={() => openProfilePreview(friend)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(friend); } }} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(friend); }} title="Ver perfil">{friend.displayName}</strong><small>@{friend.username} · {friend.online ? "Online" : "Offline"}</small></div><div className="home-friend-actions"><button className="primary-button" onClick={() => { setActiveDmUser(friend); setHomeTab("all"); }}>Mensagem</button>{friend.online && <button className="secondary-button" onClick={() => inviteFriendToCall(friend)}>Ligar</button>}</div></div>)}</section>}
            {homeTab === "add" && friends.length > 0 && <section className="home-list-card home-recent-card"><div className="home-list-heading"><div><h2>Seus amigos</h2><p>Abra uma conversa com um clique.</p></div><button className="text-button" onClick={() => setHomeTab("all")}>Ver todos</button></div>{friends.slice(0, 4).map((friend) => <div className="home-friend-row" key={friend.id}><div className={`home-friend-avatar ${friend.online ? "online" : ""}`}>{friend.avatarData ? <img src={friend.avatarData} alt=""/> : friend.displayName.slice(0, 1).toUpperCase()}<i/></div><div className="home-friend-info"><strong>{friend.displayName}</strong><small>@{friend.username} · {friend.online ? "Online" : "Offline"}</small></div><div className="home-friend-actions"><button className="primary-button" onClick={() => setActiveDmUser(friend)}>Mensagem</button></div></div>)}</section>}
            <section className="home-create-server-card"><div><span className="home-create-server-icon">✦</span><div><h2>Quer reunir mais pessoas?</h2><p>Crie um servidor para organizar seus amigos ou começar uma comunidade.</p></div></div><button className="primary-button" onClick={createWorkspace}>＋ Criar servidor</button></section>
          </div>
        </section>}

        {activePage === "chat" && !isHome && <>
        <header className="channel-header">
          <div className="channel-heading">{activeDmUser?.avatarData ? <img className="dm-header-avatar" src={activeDmUser.avatarData} alt=""/> : <span className="header-hash">{activeDmUser ? "✉" : "#"}</span>}<strong>{activeDmUser ? activeDmUser.displayName : activeGroup ? activeGroup.name : `${selectedServer?.name ?? "Servidor"} · ${selectedServer?.channels.find((channel) => channel.id === (selectedServerChannelId || selectedServer.channelId))?.name ?? "geral"}`}</strong><span className="header-divider" /><span className="channel-topic">{activeDmUser ? `Conversa privada com @${activeDmUser.username}` : activeGroup ? `${activeGroup.memberCount} participantes · conversa em grupo` : currentServerChannel?.topic || "Um lugar para começar a conversa."}</span></div>
          <div className="header-actions">
            <div className={`connection-pill ${connection}`}><span className="connection-dot" />{connectionLabel}</div>
            <button className={`header-button pins-header-button ${showPinsPanel ? "pressed" : ""}`} title="Mensagens fixadas" onClick={() => { setShowPinsPanel(true); void reloadPinnedMessages(); }}>📌</button>
            <div className="header-popover-wrap">
              <button className={`header-button ${showNotificationMenu ? "pressed" : ""}`} title="Configurações de notificação" aria-label="Configurações de notificação" aria-expanded={showNotificationMenu} onClick={() => { setShowNotificationMenu((value) => !value); setShowPinsPanel(false); }}>🔔</button>
              {showNotificationMenu && <div className="notification-popover" role="menu">
                {selectedServer && <>
                  <strong>Notificações do servidor</strong>
                  <small>Configuração padrão para todos os canais deste servidor.</small>
                  {([ ["all", "Todas as mensagens"], ["mentions", "Somente menções"], ["none", "Nenhuma"], ["mute", "Silenciar servidor"] ] as [NotificationMode, string][]).map(([mode, title]) => <button key={`server-${mode}`} role="menuitemradio" aria-checked={(notificationPreferences[`server:${selectedServer.id}`] ?? "all") === mode} className={(notificationPreferences[`server:${selectedServer.id}`] ?? "all") === mode ? "selected" : ""} onClick={() => setServerNotificationMode(mode)}><span className="notification-option-check">{(notificationPreferences[`server:${selectedServer.id}`] ?? "all") === mode ? "✓" : ""}</span><span><b>{title}</b></span></button>)}
                  <div className="notification-popover-divider" />
                  <strong>Substituição deste canal</strong>
                  <small>{notificationPreferences[getCurrentConversationId()] ? "Este canal tem uma preferência própria." : "Usando a configuração padrão do servidor."}</small>
                  {([ ["all", "Todas as mensagens", "Avisar sobre cada mensagem"], ["mentions", "Somente menções", "Avisar apenas quando mencionarem você"], ["none", "Nenhuma", "Sem som; mantém indicador de não lidas"], ["mute", "Silenciar canal", "Sem som e sem contador de não lidas"] ] as [NotificationMode, string, string][]).map(([mode, title, description]) => <button key={`channel-${mode}`} role="menuitemradio" aria-checked={(notificationPreferences[getCurrentConversationId()] ?? (notificationPreferences[`server:${selectedServer.id}`] ?? "all")) === mode} className={(notificationPreferences[getCurrentConversationId()] ?? (notificationPreferences[`server:${selectedServer.id}`] ?? "all")) === mode ? "selected" : ""} onClick={() => setCurrentNotificationMode(mode)}><span className="notification-option-check">{(notificationPreferences[getCurrentConversationId()] ?? (notificationPreferences[`server:${selectedServer.id}`] ?? "all")) === mode ? "✓" : ""}</span><span><b>{title}</b><small>{description}</small></span></button>)}
                  {notificationPreferences[getCurrentConversationId()] && <button className="notification-reset-button" onClick={clearCurrentChannelNotificationOverride}>Usar padrão do servidor</button>}
                </>}
                {!selectedServer && <>
                  <strong>Notificações desta conversa</strong>
                  <small>Preferência salva somente para esta conversa.</small>
                  {([ ["all", "Todas as mensagens", "Avisar sobre cada mensagem"], ["mentions", "Somente menções", "Avisar apenas quando mencionarem você"], ["none", "Nenhuma", "Não tocar som nesta conversa"], ["mute", "Silenciar conversa", "Silenciar também menções e avisos"] ] as [NotificationMode, string, string][]).map(([mode, title, description]) => <button key={mode} role="menuitemradio" aria-checked={getCurrentNotificationMode() === mode} className={getCurrentNotificationMode() === mode ? "selected" : ""} onClick={() => setCurrentNotificationMode(mode)}><span className="notification-option-check">{getCurrentNotificationMode() === mode ? "✓" : ""}</span><span><b>{title}</b><small>{description}</small></span></button>)}
                </>}
              </div>}
            </div>
            {selectedServer && currentServerChannel && serverHasPermission("manage_channels") && <button className="header-button" title="Configurações do canal" aria-label="Configurações do canal" onClick={() => openChannelSettings(currentServerChannel)}>⚙</button>}
            {activeGroup && <><button className="header-button" title="Adicionar amigo ao grupo" onClick={() => void addFriendToGroup(activeGroup)}>＋</button><button className="header-button group-leave-button" title={activeGroup.ownerId === account?.id ? "Excluir grupo" : "Sair do grupo"} onClick={() => void leaveOrDeleteGroup(activeGroup)}>⇥</button></>}
            {activeDmUser && <button className="header-button block-header-button" title={`Bloquear ${activeDmUser.displayName}`} onClick={() => void blockUser(activeDmUser)}>⊘</button>}
            <button className={`header-button ${showMembers ? "pressed" : ""}`} title="Mostrar membros" onClick={() => setShowMembers((value) => !value)}>☷</button>
          </div>
        </header>

        <section className="messages-scroll">
          <div className="welcome-block">
            <div className="welcome-symbol">{activeDmUser ? "✉" : activeGroup ? "◉" : "#"}</div>
            <h1>{activeDmUser ? <>Conversa com <span>{activeDmUser.displayName}</span></> : activeGroup ? <>Bem-vindo ao grupo <span>{activeGroup.name}</span>!</> : <>Bem-vindo ao servidor <span>{selectedServer?.name ?? ""}</span>!</>}</h1>
            <p>{activeDmUser ? "Esta conversa é privada e só pode ser acessada por vocês dois." : activeGroup ? `Este grupo tem ${activeGroup.memberCount} participantes. Comece a conversa!` : `Este é o início do canal ${selectedServer?.channels.find((channel) => channel.id === (selectedServerChannelId || selectedServer?.channelId))?.name ?? "geral"}. Puxe uma cadeira e diga olá.`}</p>
            <div className="welcome-rule"><span>HOJE</span></div>
          </div>

          {messages.map((message) => (
            <article className={`message-row ${pinnedMessages.some((item) => item.messageId === message.id) ? "is-pinned-message" : ""}`} id={`message-${message.id}`} key={message.id} title="Segure Shift e clique para fixar ou desafixar" onClick={(event) => { if (!event.shiftKey) return; const target = event.target as HTMLElement; if (target.closest("button, a, input, video, audio, textarea, .profile-trigger, .message-more-menu")) return; event.preventDefault(); void togglePinnedMessage(message); }}>
              <div className={`message-avatar ${message.author === "Sistema" ? "system-avatar" : "profile-trigger"}`} onClick={() => message.senderId && openProfileByUserId(message.senderId)} onContextMenu={(event) => { if (!message.senderId) return; event.preventDefault(); openProfileByUserId(message.senderId); }} title={message.senderId ? "Ver perfil" : undefined}>{message.author === "Sistema" ? "✦" : (message.senderId === account?.id ? account?.avatarData : (selectedServer ? serverMembers.find((member) => member.id === message.senderId)?.avatarData : undefined) ?? friends.find((friend) => friend.id === message.senderId)?.avatarData) ? <img src={message.senderId === account?.id ? account?.avatarData : (selectedServer ? serverMembers.find((member) => member.id === message.senderId)?.avatarData : undefined) ?? friends.find((friend) => friend.id === message.senderId)?.avatarData} alt=""/> : message.author.slice(0, 1).toUpperCase()}</div>
              <div className="message-content">
                <div className="message-meta"><strong className={message.senderId ? "profile-trigger" : ""} style={{ color: selectedServer && message.channelId === getCurrentConversationId() ? getServerMemberRole(serverMembers.find((member) => member.id === message.senderId))?.color : undefined }} onClick={() => message.senderId && openProfileByUserId(message.senderId)} onContextMenu={(event) => { if (!message.senderId) return; event.preventDefault(); openProfileByUserId(message.senderId); }} title={message.senderId ? "Ver perfil" : undefined}>{message.author}</strong>{message.author === "Sistema" && <span className="system-tag">SISTEMA</span>}{pinnedMessages.some((item) => item.messageId === message.id) && <span className="pinned-message-tag">📌 FIXADA</span>}{message.editedAt && <small className="message-edited-label">(editada)</small>}<time>{formatTime(message.createdAt)}</time></div>
                {message.replyTo && <button type="button" className="message-reply-reference" onClick={() => jumpToMessage(message.replyTo!.messageId)}><strong>↪ {message.replyTo.author}</strong><span>{message.replyTo.content}</span></button>}
                {editingMessageId === message.id ? <div className="message-edit-box"><textarea value={editingMessageDraft} maxLength={MAX_MESSAGE_LENGTH} onChange={(event) => setEditingMessageDraft(event.currentTarget.value)} aria-label="Editar mensagem"/><div><button type="button" className="secondary-button" onClick={() => { setEditingMessageId(null); setEditingMessageDraft(""); }}>Cancelar</button><button type="button" className="primary-button" onClick={() => saveEditedMessage(message)}>Salvar</button></div></div> : message.content && <p>{message.content}</p>}
                {message.attachments?.map((attachment) => {
                  const customAssetKind = getCustomAssetKind(attachment.name);
                  if (customAssetKind && getAttachmentPreviewKind(attachment) === "image") {
                    return <button type="button" key={attachment.id} className={`chat-shared-asset chat-shared-${customAssetKind}`} onClick={() => openAttachment(attachment)} title={customAssetKind === "sticker" ? "Abrir figurinha" : "Abrir emoji personalizado"}><img src={getAttachmentUrl(attachment)} alt={attachment.name.replace(/^pc_(?:sticker|emoji)_/, "").replace(/\.[^.]+$/, "")} loading="lazy"/></button>;
                  }
                  return <button type="button" className={`attachment-card attachment-${getAttachmentPreviewKind(attachment) ?? "file"}`} key={attachment.id} onClick={() => openAttachment(attachment)} title={getAttachmentPreviewKind(attachment) ? `Visualizar ${attachment.name}` : `Baixar ${attachment.name}`}>
                    {getAttachmentPreviewKind(attachment) === "image" ? <img className="attachment-thumb" src={getAttachmentUrl(attachment)} alt={attachment.name} loading="lazy" /> : <span className="attachment-file-icon">{getAttachmentPreviewKind(attachment) === "video" ? "▶" : getAttachmentPreviewKind(attachment) === "audio" ? "♫" : "↧"}</span>}
                    <span className="attachment-details"><strong>{attachment.name}</strong><small>{formatBytes(attachment.size)} · {getAttachmentPreviewKind(attachment) ? "Clique para visualizar" : "Clique para baixar"}</small></span>
                    {getAttachmentPreviewKind(attachment) && <span className="attachment-open-badge">Abrir</span>}
                  </button>;
                })}
                {message.reactions && message.reactions.length > 0 && <div className="message-reaction-list">{message.reactions.map((reaction) => <button type="button" key={reaction.emoji} className={`message-reaction-chip ${reaction.userIds.includes(account?.id ?? "") ? "selected" : ""}`} onClick={() => toggleMessageReaction(message, reaction.emoji)} aria-pressed={reaction.userIds.includes(account?.id ?? "")} title={`${reaction.userIds.length} reação(ões)`} >{reaction.emoji}<span>{reaction.userIds.length}</span></button>)}</div>}
                <div className="message-hover-tools">
                  <details className="message-more-menu">
                    <summary title="Mais ações" aria-label="Mais ações da mensagem">•••</summary>
                    <div className="message-more-popover" role="menu">
                      <button type="button" role="menuitem" onClick={() => replyToMessage(message)}>↩ Responder</button>
                      <button type="button" role="menuitem" onClick={() => { const text = message.content || message.attachments?.map((item) => item.name).join(", ") || ""; void navigator.clipboard?.writeText(text).then(() => setFriendFeedback("Mensagem copiada."), () => setFriendFeedback("Não foi possível copiar a mensagem.")); }}>⧉ Copiar mensagem</button>
                      {message.senderId === account?.id && <button type="button" role="menuitem" onClick={() => beginEditMessage(message)}>✎ Editar mensagem</button>}
                      {(message.senderId === account?.id || (selectedServer && (selectedServer.isOwner || selectedServer.currentUserPermissions.includes("manage_messages")))) && <button type="button" role="menuitem" className="danger-menu-item" onClick={() => deleteChatMessage(message)}>⌫ Excluir mensagem</button>}
                      <div className="message-reaction-quick">{["👍", "❤️", "😂", "😮", "😢", "🔥"].map((emoji) => <button key={emoji} type="button" title={`Reagir com ${emoji}`} onClick={() => toggleMessageReaction(message, emoji)}>{emoji}</button>)}</div>
                      {(!selectedServer || selectedServer.isOwner || selectedServer.currentUserPermissions.includes("pin_messages")) && <button type="button" role="menuitem" onClick={() => void togglePinnedMessage(message)}>{pinnedMessages.some((item) => item.messageId === message.id) ? "📌 Desafixar mensagem" : "⚑ Fixar mensagem"}</button>}
                      <button type="button" role="menuitem" disabled title="A denúncia será adicionada em uma atualização futura.">⚑ Denunciar (em breve)</button>
                    </div>
                  </details>
                </div>
              </div>
            </article>
          ))}
          <div ref={messagesEndRef} />
        </section>

        {(callActive || callConnecting) && (
          <section className={`call-stage ${callMode === "audio" && !screenSharing ? "call-stage-audio" : "call-stage-video"}`} aria-label="Chamada em andamento">
            <div className="call-stage-heading">
              <div className="call-stage-heading-main">
                <div className="call-title-line">
                  <span className="call-live-indicator" />
                  <strong>{activeCallVoiceChannel ? `# ${activeCallVoiceChannel.name}` : activeGroup ? activeGroup.name : activeDmUser ? `Chamada com ${activeDmUser.displayName}` : "Chamada"}</strong>
                  <span className="call-duration-pill">{callDurationLabel}</span>
                </div>
                <div className="call-status-line">
                  <small>{callConnecting ? "Conectando à sala de voz…" : settings.pushToTalkEnabled ? (pttPressed ? "Transmitindo · solte a tecla para mutar" : `Push-to-Talk · segure ${settings.pushToTalkKey === "Space" ? "Espaço" : settings.pushToTalkKey} para falar`) : callStatus || "Conectado à chamada"}</small>
                  {activeCallVoiceChannel ? (
                    canSetVoiceChannelStatus(activeCallVoiceChannel) ? <button type="button" className="call-set-status" onClick={() => setVoiceChannelStatus(activeCallVoiceChannel)}>{activeCallVoiceChannel.status || "Definir status"}</button> : <small className="call-set-status-readonly">{activeCallVoiceChannel.status || ""}</small>
                  ) : (
                    <button type="button" className="call-set-status" onClick={editCallPersonalStatus}>{callPersonalStatus || "Definir status"}</button>
                  )}
                </div>
              </div>
              <div className="call-header-meta">
                <span className={`call-quality-pill call-quality-${callQuality.level}`} title={callQuality.detail}>
                  <i aria-hidden="true" />
                  <strong>{callQuality.label}</strong>
                  {callQuality.detail && <small>{callQuality.detail}</small>}
                </span>
                <span className="call-participant-total">{Object.keys(remotePeers).length + 1} conectado(s)</span>
              </div>
            </div>

            {Object.entries(remotePeers).map(([peerId, peer]) => (
              <RemoteAudioPlayer
                key={peerId}
                stream={peer.stream}
                muted={microphoneTestActive || deafened || mutedUserIds.includes(peer.userId) || peer.serverMuted || peer.serverDeafened}
                volume={Math.min(300, settings.headphoneVolume * getRemotePeerVolume(peer.userId) / 100)}
              />
            ))}

            {hasCallVideo && (
              <div className="call-video-grid">
                {localPreview && hasReceivingVideo(localPreview) && <VideoTile stream={localPreview} label={account?.displayName ?? DISPLAY_NAME} avatarUrl={account?.avatarData} muted self peerMuted={muted || deafened || (settings.pushToTalkEnabled && !pttPressed)} microphoneMuted={muted || (settings.pushToTalkEnabled && !pttPressed)} deafened={deafened} speakingColor={settings.speakingIndicatorColor} />}
                {localScreenPreview && <VideoTile stream={localScreenPreview} label="Sua tela compartilhada" muted self speakingColor={settings.speakingIndicatorColor} />}
                {Object.entries(remotePeers).flatMap(([peerId, peer]) => [
                  hasReceivingVideo(peer.stream)
                    ? <VideoTile key={`${peerId}-camera`} stream={peer.stream} label={peer.displayName} avatarUrl={peer.avatarData} muted peerMuted={mutedUserIds.includes(peer.userId)} microphoneMuted={peer.microphoneMuted} deafened={peer.deafened} speakingColor={settings.speakingIndicatorColor} onToggleMute={() => toggleRemoteMute(peer.userId)} canAddFriend={Boolean(peer.userId && !friends.some((friend) => friend.id === peer.userId) && peer.userId !== account?.id)} onAddFriend={() => void sendFriendRequestTo(peer.friendCode || peer.username || "")} onBlock={peer.userId ? () => void blockUser({ id: peer.userId, displayName: peer.displayName }) : undefined} onOpenMenu={(event) => openCallParticipantMenu(peer, event)} />
                    : null,
                  hasReceivingVideo(peer.screenStream)
                    ? <VideoTile key={`${peerId}-screen`} stream={peer.screenStream} label={`Tela de ${peer.displayName}`} muted peerMuted={mutedUserIds.includes(peer.userId)} speakingColor={settings.speakingIndicatorColor} onOpenMenu={(event) => openCallParticipantMenu(peer, event)} />
                    : null
                ])}
              </div>
            )}

            {callMode === "video" && Object.keys(remotePeers).length > 0 && <div className="call-video-audio-mixer"><strong>Volume individual</strong>{Object.entries(remotePeers).map(([peerId, peer]) => <label className="call-video-volume-row" key={peerId}><span>{peer.displayName}</span><input aria-label={`Volume de ${peer.displayName}`} type="range" min="0" max="300" step="5" value={getRemotePeerVolume(peer.userId)} onChange={(event) => setRemotePeerVolume(peer.userId, Number(event.currentTarget.value))}/><b>{getRemotePeerVolume(peer.userId)}%</b><button type="button" className="text-button" onClick={() => toggleRemoteMute(peer.userId)}>{mutedUserIds.includes(peer.userId) ? "Ativar" : "Mutar"}</button></label>)}</div>}

            {callMode === "audio" && !hasCallVideo && (
              <>
                <div className="call-participants-heading">PESSOAS CONECTADAS</div>
                <div className="call-participant-list">
                  <div className="call-participant-card self">
                    <VoiceActivityAvatar stream={localStreamRef.current} disabled={muted || deafened || (settings.pushToTalkEnabled && !pttPressed)} color={settings.speakingIndicatorColor} avatarUrl={account?.avatarData} label={account?.displayName ?? DISPLAY_NAME} />
                    <span className="call-participant-label"><strong>{account?.displayName ?? DISPLAY_NAME} (você)</strong><small>{deafened ? "Ensurdecido · fone e microfone mutados" : muted ? "Microfone mutado" : settings.pushToTalkEnabled ? (pttPressed ? "Transmitindo voz" : "Push-to-Talk · aguardando tecla") : "Microfone ativo"}</small></span>
                    <span className="participant-media-icons">{(muted || deafened || (settings.pushToTalkEnabled && !pttPressed)) && <b title="Seu microfone está mutado">🎙̸</b>}{deafened && <b title="Seu fone também está mutado">🎧̸</b>}</span>
                    <i className={`call-participant-indicator ${muted || deafened ? "muted" : ""}`} />
                  </div>
                  {Object.entries(remotePeers).map(([peerId, peer]) => (
                    <div className="call-participant-card call-participant-clickable" key={peerId} onClick={(event) => openCallParticipantMenu(peer, event)} onContextMenu={(event) => { event.preventDefault(); openCallParticipantMenu(peer, event); }} title="Clique para ver as opções deste participante">
                      <VoiceActivityAvatar stream={peer.stream} disabled={peer.microphoneMuted || peer.deafened || mutedUserIds.includes(peer.userId)} color={settings.speakingIndicatorColor} avatarUrl={peer.avatarData} label={peer.displayName} />
                      <span className="call-participant-label"><strong>{peer.displayName}{peer.handRaised ? " ✋" : ""}</strong><small>{stageCallState.active && peer.stageSpeaker === false ? "Plateia · aguardando liberação" : peer.deafened ? "Ensurdecido · fone e microfone mutados" : peer.microphoneMuted ? "Microfone mutado" : mutedUserIds.includes(peer.userId) ? "Som silenciado só para você" : "Microfone ativo"}</small></span>
                      <span className="participant-media-icons">{peer.microphoneMuted && <b title={peer.serverMuted ? "Microfone silenciado para todos por um moderador" : "Microfone mutado"}>🎙̸</b>}{peer.deafened && <b title={peer.serverDeafened ? "Ensurdecido por um moderador" : "Fone e microfone mutados"}>🎧̸</b>}{mutedUserIds.includes(peer.userId) && <b title="Você silenciou o áudio desta pessoa">🔇</b>}</span>
                      <i className={`call-participant-indicator ${peer.microphoneMuted || peer.deafened || mutedUserIds.includes(peer.userId) ? "muted" : ""}`} />
                      <details className="participant-volume-control" onClick={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}><summary title="Volume individual">♫</summary><div className="participant-volume-popover"><div className="participant-volume-heading"><strong>Volume de {peer.displayName}</strong><span>{getRemotePeerVolume(peer.userId)}%</span></div><input aria-label={`Volume de ${peer.displayName}`} type="range" min="0" max="300" step="5" value={getRemotePeerVolume(peer.userId)} onChange={(event) => setRemotePeerVolume(peer.userId, Number(event.currentTarget.value))}/><button type="button" className="text-button" onClick={() => toggleRemoteMute(peer.userId)}>{mutedUserIds.includes(peer.userId) ? "Ativar som" : "Silenciar pessoa"}</button></div></details>
                    </div>
                  ))}
                  {Object.keys(remotePeers).length === 0 && <div className="call-participants-empty">Aguardando outras pessoas entrarem…</div>}
                </div>
              </>
            )}
            <div className="call-control-dock" aria-label="Controles da chamada">
              {stageCallState.active && <button type="button" className={`call-dock-button ${stageCallState.handRaised ? "sharing-active" : ""}`} onClick={toggleStageHand} title={stageCallState.handRaised ? "Abaixar a mão" : "Pedir para falar no palco"}><span>{stageCallState.handRaised ? "✋" : "✋"}</span><small>{stageCallState.handRaised ? "Mão levantada" : "Levantar mão"}</small></button>}
              <div className="call-dock-tools">
                <button
                  type="button"
                  className={`call-dock-button ${muted ? "control-off" : ""}`}
                  onClick={toggleMicrophone}
                  disabled={serverMutedSelf || serverDeafenedSelf || settings.pushToTalkEnabled || microphoneTestActive}
                  aria-pressed={muted}
                  title={settings.pushToTalkEnabled ? `Push-to-Talk ativo: segure ${settings.pushToTalkKey === "Space" ? "Espaço" : settings.pushToTalkKey} para falar` : muted ? "Ativar microfone" : "Mutar microfone"}
                >
                  <span>{muted ? "🎙̸" : "🎙"}</span>
                  <small>{settings.pushToTalkEnabled ? "Push-to-Talk" : muted ? "Ativar mic" : "Mutar mic"}</small>
                </button>
                <button
                  type="button"
                  className={`call-dock-button ${deafened ? "deafen-active" : ""}`}
                  onClick={toggleDeafen}
                  disabled={!callActive || serverDeafenedSelf}
                  aria-pressed={deafened}
                  title={deafened ? "Reativar áudio dos participantes" : "Ensurdecer: mutar saída e microfone"}
                >
                  <span>{deafened ? "🔇" : "🎧"}</span>
                  <small>{deafened ? "Ativar áudio" : "Ensurdecer"}</small>
                </button>
                <button className={`call-dock-button ${cameraOff ? "control-off" : ""}`} onClick={() => void toggleCamera()} title={cameraOff ? "Ativar câmera" : "Desativar câmera"}><span>▣</span><small>{cameraOff ? "Ativar câmera" : "Desativar câmera"}</small></button>
                <button className={`call-dock-button ${screenSharing ? "sharing-active" : ""}`} onClick={() => void handleScreenShareAction()} title={screenSharing ? "Parar compartilhamento" : "Compartilhar tela"}><span>▤</span><small>{screenSharing ? "Parar tela" : "Mostrar tela"}</small></button>
                <button className={`call-dock-button ${settings.transmissionMuted ? "control-off" : ""}`} onClick={() => updateSettings({ transmissionMuted: !settings.transmissionMuted })} title={settings.transmissionMuted ? "Ativar áudio das transmissões recebidas" : "Silenciar áudio das transmissões recebidas"}><span>{settings.transmissionMuted ? "🔇" : "🔊"}</span><small>{settings.transmissionMuted ? "Ativar tela" : "Mutar tela"}</small></button>
              </div>
              <div className="call-dock-separator" />
              {Object.values(remotePeers).some((peer) => hasReceivingVideo(peer.screenStream)) && <button className="call-dock-button" onClick={openRemoteScreen} title="Ver a tela compartilhada"><span>▣</span><small>Ver tela</small></button>}
              <button className="call-dock-hangup" onClick={() => endCall()} title="Sair da chamada"><span>☎</span><small>Sair da chamada</small></button>
            </div>
          </section>
        )}

        <div className="composer-wrap">
          {connection !== "connected" && <div className="offline-hint">O servidor ainda não está conectado. Inicie o projeto pelo comando <code>npm.cmd run dev</code>.</div>}
          {uploadError && <div className="upload-error">{uploadError}</div>}
          {pendingPasteAttachments.length > 0 && <div className="pending-paste-strip" aria-label="Anexos preparados para envio">
            <div className="pending-paste-heading"><strong>{pendingPasteAttachments.length} imagem(ns) pronta(s) para enviar</strong><small>Confira os prints antes de anexar à mensagem.</small></div>
            <div className="pending-paste-previews">{pendingPasteAttachments.map((item) => <div className="pending-paste-item" key={item.id}><img src={item.previewUrl} alt={item.file.name}/><span title={item.file.name}>{item.file.name}</span><button type="button" title="Remover anexo" aria-label={`Remover ${item.file.name}`} onClick={() => removePastedAttachment(item.id)}>×</button></div>)}</div>
            <button type="button" className="primary-button pending-paste-send" onClick={() => void sendPastedAttachments()} disabled={uploading || connection !== "connected"}>{uploading ? "Enviando..." : "Enviar anexo"}</button>
          </div>}
          {replyingTo && <div className="replying-composer-bar"><span><strong>Respondendo a {replyingTo.author}</strong><small>{replyingTo.content || replyingTo.attachments?.map((item) => item.name).join(", ") || "Anexo"}</small></span><button type="button" onClick={() => setReplyingTo(null)} title="Cancelar resposta" aria-label="Cancelar resposta">×</button></div>}
          <form className="composer" onSubmit={handleSend}>
            <div className="composer-attach-wrap" ref={plusMenuRef}>
              <button className={`composer-plus ${plusMenuOpen ? "active" : ""}`} type="button" title="Anexar conteúdo" aria-label="Anexar conteúdo" aria-expanded={plusMenuOpen} onClick={() => setPlusMenuOpen((value) => !value)} disabled={uploading || connection !== "connected"}>＋</button>
              {plusMenuOpen && <div className="composer-attach-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { setPlusMenuOpen(false); fileInputRef.current?.click(); }}><span>📎</span><span><strong>Enviar arquivo</strong><small>Documentos e outros arquivos</small></span></button>
                <button type="button" role="menuitem" onClick={() => { setPlusMenuOpen(false); imageFileInputRef.current?.click(); }}><span>🖼️</span><span><strong>Enviar imagem</strong><small>Fotos e capturas de tela</small></span></button>
                <button type="button" role="menuitem" onClick={() => openAssetPicker("stickers")}><span>✨</span><span><strong>Emojis e figurinhas</strong><small>Abra sua biblioteca pessoal</small></span></button>
                <p>Você também pode colar uma imagem com Ctrl+V.</p>
              </div>}
            </div>
            <input ref={fileInputRef} className="hidden-file-input" type="file" multiple onChange={(event) => void handleFilesSelected(event)} aria-label="Selecionar arquivos para enviar" />
            <input ref={imageFileInputRef} className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" multiple onChange={(event) => void handleFilesSelected(event)} aria-label="Selecionar imagens para enviar" />
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={uploading ? "Enviando arquivo(s)..." : activeDmUser ? `Mensagem para ${activeDmUser.displayName}` : activeGroup ? `Mensagem para ${activeGroup.name}` : `Conversar em #${selectedServer?.channels.find((channel) => channel.id === (selectedServerChannelId || selectedServer?.channelId))?.name ?? "geral"}`}
              maxLength={MAX_MESSAGE_LENGTH}
              aria-label="Escreva uma mensagem. Cole imagens com Ctrl+V."
              disabled={uploading}
            />
            <span className="composer-counter">{draft.length > 0 ? `${draft.length}/${MAX_MESSAGE_LENGTH}` : ""}</span>
            <button className="emoji-button" type="button" title="Emojis e figurinhas" aria-label="Abrir emojis e figurinhas" onClick={() => openAssetPicker("emoji")}>☺</button>
            <button className="send-button" type="submit" disabled={!draft.trim() || connection !== "connected" || uploading} title="Enviar mensagem">➤</button>
          </form>
          <div className="composer-caption">Anexe pelo +, arraste arquivos para o chat ou cole prints com Ctrl+V. Até {MAX_ATTACHMENTS} arquivos, 25 MB cada.</div>
        </div>
        </>}

        {activePage === "screen" && <>
          <header className="channel-header">
            <div className="channel-heading"><span className="page-heading-icon">▤</span><strong>Compartilhar tela</strong><span className="header-divider" /><span className="channel-topic">Escolha o que os participantes poderão ver.</span></div>
            <div className="header-actions"><div className={`connection-pill ${connection}`}><span className="connection-dot" />{connectionLabel}</div><button className="page-close-button" onClick={() => setActivePage("chat")} title="Fechar compartilhamento de tela">×</button></div>
          </header>
          <section className="utility-page screen-page">
            <div className="utility-hero"><div className="utility-icon screen-icon">▤</div><div><h1>Compartilhe sua tela</h1><p>Selecione um monitor inteiro ou uma janela específica. A transmissão só começa quando você clicar em compartilhar.</p></div></div>
            {!callActive && <div className="notice-panel"><div className="notice-symbol">☎</div><div className="notice-copy"><strong>Você ainda não entrou em uma chamada</strong><span>Entre na sala de conversa para que outras pessoas possam assistir à sua transmissão.</span></div><button className="primary-button" onClick={() => activeDmUser ? inviteFriendToCall(activeDmUser) : void startCall("audio")} disabled={connection !== "connected" || (!activeDmUser && !activeGroup && !selectedServer)}>Entrar em chamada</button></div>}
            {callActive && <div className="notice-panel success-panel"><div className="notice-symbol">♫</div><div className="notice-copy"><strong>{settings.pushToTalkEnabled ? "Push-to-Talk está ativo" : muted ? "Você está na chamada com o microfone mutado" : "Você está na chamada com o microfone ativo"}</strong><span>{Object.keys(remotePeers).length} outro(s) participante(s) conectado(s). {deafened ? "Você está ensurdecido." : ""} {activeCallVoiceChannel ? "Os controles de microfone e fone ficam ao lado do seu perfil." : "Use os controles na barra inferior da chamada."}</span></div></div>}
            <div className="screen-share-options">
              <div className="screen-source-tabs" role="tablist" aria-label="Tipo de compartilhamento">
                <button type="button" role="tab" aria-selected={screenSourceTab === "screens"} className={screenSourceTab === "screens" ? "active" : ""} onClick={() => { setScreenSourceTab("screens"); setSelectedScreenSourceId(""); }}>▣ Telas</button>
                <button type="button" role="tab" aria-selected={screenSourceTab === "apps"} className={screenSourceTab === "apps" ? "active" : ""} onClick={() => { setScreenSourceTab("apps"); setSelectedScreenSourceId(""); }}>▤ Aplicativos</button>
              </div>
              <div className="screen-preset-block">
                <div className="screen-preset-heading"><strong>Perfis rápidos</strong><span>Escolha um ponto de partida e ajuste manualmente se preferir.</span></div>
                <div className="screen-preset-grid">
                  {screenSharePresets.map((preset) => <button type="button" key={preset.id} className={`screen-preset-card ${settings.screenShareQuality === preset.quality && settings.screenShareFrameRate === preset.frameRate ? "active" : ""} ${preset.id === "extreme" ? "experimental" : ""}`} onClick={() => updateSettings({ screenShareQuality: preset.quality, screenShareFrameRate: preset.frameRate })} title={`${preset.description}. O desempenho real depende do monitor, GPU, encoder, CPU e conexão.`}>
                    <strong>{preset.label}</strong><span>{preset.description}</span>
                  </button>)}
                </div>
              </div>
              <div className="screen-capture-settings">
                <label>Qualidade
                  <select value={settings.screenShareQuality} onChange={(event) => updateSettings({ screenShareQuality: event.currentTarget.value as AppSettings["screenShareQuality"] })}>
                    <option value="720p">720p · Econômica</option><option value="1080p">1080p · Alta</option><option value="1440p">1440p · QHD</option><option value="2160p">4K · Ultra HD (experimental)</option>
                  </select>
                </label>
                <label>FPS desejado
                  <select value={settings.screenShareFrameRate} onChange={(event) => updateSettings({ screenShareFrameRate: Number(event.currentTarget.value) as AppSettings["screenShareFrameRate"] })}>
                    <option value={15}>15 FPS</option><option value={30}>30 FPS</option><option value={60}>60 FPS</option><option value={90}>90 FPS</option><option value={120}>120 FPS</option><option value={144}>144 FPS</option><option value={165}>165 FPS</option><option value={200}>200 FPS · Experimental</option>
                  </select>
                </label>
                <label className="screen-audio-toggle"><input type="checkbox" checked={false} disabled/><span><b>Áudio do compartilhamento — temporariamente bloqueado</b><small>O áudio ficará desativado até conseguirmos isolar o som do aplicativo escolhido e excluir o próprio Projeto Chat.</small></span></label>
                <button className="secondary-button refresh-button" onClick={() => void loadScreenSources()} disabled={loadingScreenSources}>↻ Atualizar</button>
              </div>
              <p className="screen-capture-note">O áudio está temporariamente bloqueado em qualquer fonte para impedir eco e vazamento de outros aplicativos. A próxima etapa será integrar captura isolada por processo (WASAPI), para transmitir somente o som do aplicativo escolhido. O vídeo continua funcionando normalmente. 4K/200 FPS é um modo experimental e não uma garantia: o monitor precisa fornecer essa taxa, e GPU, encoder, CPU, upload e conexão de cada participante precisam acompanhar. O Discord documenta até 4K/60 FPS em planos Nitro; aqui oferecemos 4K/200 como tentativa avançada, mostrando a captura real obtida. Se houver travamentos, reduza primeiro o FPS ou a resolução.</p>
            </div>
            {loadingScreenSources ? <div className="empty-source-state">Procurando {screenSourceTab === "screens" ? "telas" : "aplicativos"}...</div> : screenSources.filter((source) => screenSourceTab === "screens" ? source.id.startsWith("screen:") : !source.id.startsWith("screen:")).length > 0 ? (
              <div className="source-grid">{screenSources.filter((source) => screenSourceTab === "screens" ? source.id.startsWith("screen:") : !source.id.startsWith("screen:")).map((source) => <button key={source.id} className={`source-card ${selectedScreenSourceId === source.id ? "selected" : ""}`} disabled={loadingScreenSources || registeringScreenSource} onClick={() => void selectScreenSource(source.id)}><div className="source-preview-wrap"><img className="source-preview" src={source.thumbnail} alt={`Prévia de ${source.name}`} /><span className="source-kind">{source.id.startsWith("screen:") ? "TELA" : "APLICATIVO"}</span>{selectedScreenSourceId === source.id && <span className="source-check">✓</span>}</div><span className="source-name">{source.name}</span></button>)}</div>
            ) : <div className="empty-source-state">{screenSourceTab === "screens" ? "Nenhuma tela encontrada." : "Nenhum aplicativo encontrado."}</div>}
            {screenSourceStatus && <p className="source-status">{screenSourceStatus}</p>}
            {screenShareError && <div className="upload-error screen-error">{screenShareError}</div>}
            <div className="screen-footer"><div className="screen-selection-summary"><span className={`selection-dot ${selectedScreenSourceId ? "selected" : ""}`} /><span>{screenSources.find((source) => source.id === selectedScreenSourceId)?.name ?? "Nenhuma fonte selecionada"}</span></div>{screenSharing ? <button className="danger-button" onClick={() => void stopScreenShare()}>■ Parar compartilhamento</button> : <button className="primary-button share-button" onClick={() => void startScreenShare()} disabled={!callActive || !selectedScreenSourceId || loadingScreenSources || registeringScreenSource}>▤ Compartilhar tela</button>}</div>
          </section>
        </>}

        {activePage === "settings" && <>
          <header className="channel-header settings-window-header"><div className="channel-heading"><span className="page-heading-icon">⚙</span><strong>Configurações</strong><span className="header-divider" /><span className="channel-topic">Áudio, vídeo, sons e aparência do aplicativo.</span></div><button className="page-close-button" onClick={() => setActivePage("chat")} title="Fechar configurações">×</button></header>
          <section className="utility-page settings-page">
            <div className="utility-hero"><div className="utility-icon settings-icon">⚙</div><div><h1>Configurações</h1><p>Deixe o Projeto Chat com a sua cara e ajuste seus dispositivos antes de entrar em uma chamada.</p></div></div>

            <section className="settings-card server-connection-settings-card">
              <div className="settings-card-heading"><div><h2>Conexão do servidor central</h2><p>Contas, comunidades e mensagens ficam na instância escolhida; todos os seus amigos devem usar o mesmo endereço.</p></div><span className="settings-card-icon">⌁</span></div>
              <label className="field-label">Endereço atual<input className="settings-input" value={serverUrlDraft} onChange={(event) => setServerUrlDraft(event.currentTarget.value)} spellCheck={false} placeholder="https://projeto-chat-api.onrender.com"/></label><button type="button" className="text-button" onClick={() => setServerUrlDraft("https://projeto-chat-api.onrender.com")}>Restaurar endereço oficial</button>
              <button type="button" className="secondary-button" onClick={() => void testAndSaveServerUrl()} disabled={serverUrlTesting}>{serverUrlTesting ? "Testando conexão..." : "Testar e trocar servidor"}</button>
              {serverUrlFeedback && <p className="settings-feedback" role="status">{serverUrlFeedback}</p>}
              <small>Ao trocar o servidor, o aplicativo reinicia e pede login novamente. Todos os seus amigos precisam usar o mesmo endereço HTTPS para compartilhar contas, mensagens e comunidades.</small>
            </section>
            <section className="settings-card appearance-settings-card">
              <div className="settings-card-heading"><div><h2>Aparência</h2><p>Escolha como o Projeto Chat será exibido neste computador.</p></div><span className="settings-card-icon">◐</span></div>
              <div className="theme-choice-grid" role="group" aria-label="Tema do aplicativo">
                <button type="button" className={`theme-choice theme-choice-light ${settings.theme === "light" ? "selected" : ""}`} onClick={() => updateSettings({ theme: "light" })}><span className="theme-swatch"><i/><i/><i/></span><strong>Claro</strong><small>Fundo claro e painéis suaves</small></button>
                <button type="button" className={`theme-choice theme-choice-dark ${settings.theme === "dark" ? "selected" : ""}`} onClick={() => updateSettings({ theme: "dark" })}><span className="theme-swatch"><i/><i/><i/></span><strong>Escuro</strong><small>O tema padrão</small></button>
                <button type="button" className={`theme-choice theme-choice-darker ${settings.theme === "darker" ? "selected" : ""}`} onClick={() => updateSettings({ theme: "darker" })}><span className="theme-swatch"><i/><i/><i/></span><strong>Mais escuro</strong><small>Preto e contraste reduzido</small></button>
              </div>
              <div className="speaking-color-settings">
                <div className="speaking-color-heading"><div><strong>Contorno de voz ativa</strong><small>A borda aparece no avatar e no cartão da pessoa enquanto ela estiver falando.</small></div></div>
                <div className="speaking-color-preview">
                  <span className="call-participant-avatar speaking" style={{ "--speaking-color": settings.speakingIndicatorColor } as CSSProperties}>A</span>
                  <span><strong>Prévia do destaque</strong><small>Alguém está falando…</small></span>
                  <i style={{ backgroundColor: settings.speakingIndicatorColor, boxShadow: `0 0 0 3px ${settings.speakingIndicatorColor}22` }} />
                </div>
                <div className="speaking-color-picker-row">
                  <label className="field-label" htmlFor="speaking-indicator-color">Escolher cor</label>
                  <input id="speaking-indicator-color" type="color" value={settings.speakingIndicatorColor} onChange={(event) => updateSettings({ speakingIndicatorColor: event.currentTarget.value.toLowerCase() })} aria-label="Cor do contorno de voz ativa" />
                  <strong>{settings.speakingIndicatorColor.toUpperCase()}</strong>
                </div>
                <div className="speaking-color-presets" role="group" aria-label="Cores predefinidas">
                  {[{ label: "Verde", value: "#49d493" }, { label: "Azul", value: "#45a9ff" }, { label: "Roxo", value: "#a78bfa" }, { label: "Rosa", value: "#f472b6" }, { label: "Laranja", value: "#fb923c" }, { label: "Vermelho", value: "#f87171" }].map((preset) => <button key={preset.value} type="button" className={settings.speakingIndicatorColor === preset.value ? "selected" : ""} style={{ "--preset-color": preset.value } as CSSProperties} onClick={() => updateSettings({ speakingIndicatorColor: preset.value })} aria-label={`Usar cor ${preset.label}`} title={preset.label}><span /></button>)}
                </div>
              </div>
            </section>

            <section className="settings-card">
              <div className="settings-card-heading"><div><h2>Perfil</h2><p>Como seu nome aparece nas mensagens e chamadas.</p></div><span className="settings-card-icon">♙</span></div>
              <div className="profile-banner-editor" style={{ backgroundImage: (profileBannerDraft ?? account?.bannerData) ? `url(${profileBannerDraft ?? account?.bannerData})` : undefined }}>
                <span>{(profileBannerDraft ?? account?.bannerData) ? "Banner do perfil" : "Prévia do banner"}</span>
              </div>
              <div className="profile-banner-actions"><input className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" id="profile-banner-file" onChange={(event) => void handleProfileBannerSelected(event)}/><label className="secondary-button upload-avatar-label" htmlFor="profile-banner-file">Alterar banner</label>{(profileBannerDraft ?? account?.bannerData) && <button type="button" className="text-button danger-text" onClick={() => setProfileBannerDraft("")}>Remover banner</button>}</div>
              <div className="profile-editor-row"><div className="profile-avatar-large">{account?.avatarData ? <img src={account.avatarData} alt="Sua foto de perfil"/> : (account?.displayName || settings.displayName).slice(0, 1).toUpperCase()}</div><div className="profile-editor-actions"><strong>{account?.friendCode}</strong><small>Seu código para adicionar amigos.</small><input className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" id="profile-avatar-file" onChange={(event) => void handleAvatarSelected(event)}/><label className="secondary-button upload-avatar-label" htmlFor="profile-avatar-file">Alterar foto e enquadrar</label></div></div>
              <label className="field-label" htmlFor="display-name">Nome de exibição</label>
              <input id="display-name" className="settings-input" value={settings.displayName} onChange={(event) => updateSettings({ displayName: event.currentTarget.value.slice(0, 32) })} maxLength={32} placeholder="Seu nome" />
              <label className="field-label" htmlFor="profile-bio">Descrição</label>
              <textarea id="profile-bio" className="settings-input profile-bio-input" value={profileBioDraft} onChange={(event) => setProfileBioDraft(event.currentTarget.value.slice(0, 240))} maxLength={240} placeholder="Conte um pouco sobre você..." />
              <small className="field-hint profile-bio-counter">{profileBioDraft.length}/240 caracteres</small>
              <label className="field-label profile-status-label" htmlFor="profile-status">Status</label>
              <select id="profile-status" className="settings-input settings-select" value={profileStatus} onChange={(event) => setProfileStatus(event.currentTarget.value as Account["status"])}><option value="online">Online</option><option value="idle">Ausente</option><option value="dnd">Não perturbe</option><option value="invisible">Invisível</option></select>
              <div className="profile-save-row"><button className="primary-button" onClick={() => void saveProfile()}>Salvar perfil</button><button type="button" className="secondary-button" onClick={() => { if (window.confirm("Deseja sair da conta?")) void logout(); }}>Sair da conta</button></div>
              {profileFeedback && <p className="settings-feedback">{profileFeedback}</p>}
              <p className="field-hint">Foto e banner aceitam PNG, JPG ou WEBP de até 5 MB. A descrição aceita até 240 caracteres. Nome, fotos, descrição e status ficam salvos no servidor desta instalação.</p>
            </section>

            <section className="settings-card">
              <div className="settings-card-heading"><div><h2>Câmera</h2><p>Escolha o dispositivo, confira o enquadramento e ajuste a qualidade das chamadas.</p></div><span className="settings-card-icon">▣</span></div>
              <div className="camera-settings-layout">
                <div className="camera-preview-box">
                  {cameraPreviewStream ? <video ref={cameraPreviewRef} className="camera-preview-video" autoPlay playsInline muted /> : <div className="camera-preview-placeholder"><span>▣</span><strong>Prévia da câmera</strong><small>Sua imagem aparecerá aqui. Ninguém na chamada verá este teste.</small></div>}
                </div>
                <div className="camera-settings-controls">
                  <label className="field-label" htmlFor="camera-device">Dispositivo de câmera</label>
                  <select id="camera-device" className="settings-input settings-select" value={settings.cameraDeviceId} onChange={(event) => updateSettings({ cameraDeviceId: event.currentTarget.value })}>
                    <option value="">Câmera padrão do Windows</option>
                    {videoInputs.map((device, index) => <option key={device.deviceId || `camera-${index}`} value={device.deviceId}>{device.label || `Câmera ${index + 1}`}</option>)}
                  </select>
                  <label className="field-label camera-quality-label" htmlFor="camera-resolution">Qualidade da câmera</label>
                  <select id="camera-resolution" className="settings-input settings-select" value={settings.cameraResolution} onChange={(event) => updateSettings({ cameraResolution: event.currentTarget.value as AppSettings["cameraResolution"] })}>
                    <option value="720p">HD · 720p</option><option value="1080p">Full HD · 1080p</option>
                  </select>
                  <div className="camera-preview-actions">
                    <button className="secondary-button" onClick={() => void requestCameraPermission()}>Detectar câmeras</button>
                    {cameraPreviewStream ? <button className="danger-button" onClick={stopCameraPreview}>Parar prévia</button> : <button className="primary-button" onClick={() => void startCameraPreview()}>Testar câmera</button>}
                  </div>
                  <p className="field-hint">{cameraStatus}</p>
                  <p className="field-hint">A câmera e a resolução escolhidas serão usadas quando você ativar a câmera durante uma chamada.</p>
                </div>
              </div>
            </section>

            <section className="settings-card">
              <div className="settings-card-heading"><div><h2>Microfone e tratamento de áudio</h2><p>Controle o som enviado às outras pessoas. O ganho de volume é aplicado em tempo real; filtros de ruído e dispositivo são aplicados na próxima chamada.</p></div><span className="settings-card-icon">♫</span></div>
              <label className="setting-toggle-row"><span><strong>Ativar microfone ao entrar</strong><small>Desligue para começar as chamadas no mudo.</small></span><input type="checkbox" checked={settings.microphoneOnEntry} onChange={(event) => updateSettings({ microphoneOnEntry: event.currentTarget.checked })} /></label>
              <div className="field-row"><div><label className="field-label" htmlFor="microphone-device">Dispositivo de entrada</label><p className="field-hint">Escolha o microfone que será usado nas chamadas.</p></div><button className="secondary-button" onClick={() => void requestMicrophonePermission()}>Detectar microfones</button></div>
              <select id="microphone-device" className="settings-input settings-select" value={settings.microphoneDeviceId} onChange={(event) => updateSettings({ microphoneDeviceId: event.currentTarget.value })}><option value="">Microfone padrão do Windows</option>{audioInputs.map((device, index) => <option key={device.deviceId || `microphone-${index}`} value={device.deviceId}>{device.label || `Microfone ${index + 1}`}</option>)}</select>
              <div className="device-status-row"><span className="status-dot" />{deviceStatus}</div>
              <div className="settings-subsection">
                <div className="volume-row"><label className="field-label" htmlFor="microphone-volume">Volume do microfone nas chamadas</label><strong>{settings.microphoneVolume}%</strong></div>
                <input id="microphone-volume" className="volume-slider" type="range" min="0" max="300" step="5" value={settings.microphoneVolume} onChange={(event) => updateSettings({ microphoneVolume: Number(event.currentTarget.value) })}/>
                <div className="range-labels"><span>0% · Mudo</span><span>100% · Normal</span><span>300% · 3×</span></div>
                <p className="field-hint">Amplifica sua voz antes de enviá-la e também afeta o teste/retorno do microfone. Durante uma chamada, o ajuste é aplicado em tempo real. Acima de 100%, teste com cuidado: ganho alto pode distorcer a voz.</p>
              </div>
              <div className="microphone-test-panel">
                <div className="microphone-meter-header"><strong>Teste de microfone</strong><span>{microphoneLevel}%</span></div>
                <div className="microphone-meter-track"><span style={{ width: `${microphoneLevel}%` }} /></div>
                <div className="microphone-test-actions"><small>{microphoneTestStatus}</small><div className="microphone-test-buttons">{microphoneTestActive && <button className={`secondary-button ${microphoneTestMonitoring ? "monitor-active" : ""}`} onClick={() => setMicrophoneTestMonitoring((value) => !value)}>{microphoneTestMonitoring ? "🔊 Parar retorno" : "🎧 Ouvir minha voz"}</button>}{microphoneTestActive ? <button className="danger-button" onClick={stopMicrophoneTest}>Parar teste</button> : <button className="secondary-button" onClick={() => void startMicrophoneTest()}>Testar microfone</button>}</div></div>
              </div>
              <div className="settings-subsection">
                <div className="volume-row"><label className="field-label" htmlFor="noise-level">Supressor de ruído</label><strong>{settings.noiseSuppressionLevel}%</strong></div>
                <input id="noise-level" className="volume-slider" type="range" min="0" max="100" step="5" value={settings.noiseSuppressionLevel} onChange={(event) => updateSettings({ noiseSuppressionLevel: Number(event.currentTarget.value) })} />
                <div className="range-labels"><span>Desativado</span><span>Suave</span><span>Forte</span></div>
                <p className="field-hint">Processamento RNNoise com mistura ajustável: quanto maior o nível, maior a participação do áudio filtrado. Níveis muito altos podem alterar vozes mais suaves.</p>
              </div>
              <label className="setting-toggle-row"><span><strong>Reduzir cliques do mouse e ruídos entre falas</strong><small>Combina o supressor neural com um filtro de sons baixos nos intervalos. Cliques fortes durante a fala ainda podem escapar.</small></span><input type="checkbox" checked={settings.mouseClickReduction} onChange={(event) => updateSettings({ mouseClickReduction: event.currentTarget.checked })} /></label>
              <div className="settings-subsection ptt-settings">
                <label className="setting-toggle-row"><span><strong>Push-to-Talk (pressionar para falar)</strong><small>O microfone fica mudo até você segurar a tecla escolhida durante a chamada.</small></span><input type="checkbox" checked={settings.pushToTalkEnabled} onChange={(event) => {
                  const enabled = event.currentTarget.checked;
                  updateSettings({ pushToTalkEnabled: enabled });
                  if (callActive) {
                    const nextMuted = enabled || !settings.microphoneOnEntry;
                    localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !nextMuted; });
                    setMuted(nextMuted);
                    publishCallMediaState(nextMuted, deafened);
                  }
                }} /></label>
                <div className="field-row"><div><label className="field-label" htmlFor="ptt-key">Tecla para falar</label><p className="field-hint">Clique no campo e pressione a tecla desejada.</p></div><input id="ptt-key" className="settings-input ptt-key-input" readOnly value={pttCapturing ? "Pressione uma tecla…" : (settings.pushToTalkKey === "Space" ? "Espaço" : settings.pushToTalkKey)} onClick={() => setPttCapturing(true)} onKeyDown={(event) => {
                  if (!pttCapturing) return;
                  event.preventDefault(); event.stopPropagation();
                  updateSettings({ pushToTalkKey: event.code }); setPttCapturing(false);
                }} onBlur={() => setPttCapturing(false)} />
                </div>
                {settings.pushToTalkEnabled && <p className="field-hint">{microphoneTestActive ? "Push-to-Talk fica pausado durante o teste de microfone." : callActive ? (pttPressed ? "Você está transmitindo sua voz." : "Segure a tecla para falar.") : "O Push-to-Talk será ativado na próxima chamada."}</p>}
              </div>
              <label className="setting-toggle-row"><span><strong>Cancelamento de eco</strong><small>Ajuda a evitar que o áudio dos alto-falantes volte pelo microfone.</small></span><input type="checkbox" checked={settings.echoCancellation} onChange={(event) => updateSettings({ echoCancellation: event.currentTarget.checked })} /></label>
              <label className="setting-toggle-row"><span><strong>Volume automático do microfone</strong><small>O sistema ajusta o ganho para manter a voz em um nível estável.</small></span><input type="checkbox" checked={settings.autoGainControl} onChange={(event) => updateSettings({ autoGainControl: event.currentTarget.checked })} /></label>
              <p className="field-hint">O teste começa apenas medindo o nível. Ative “Ouvir minha voz” para monitorar o microfone localmente. Use fones de ouvido para evitar eco ou microfonia; nada é transmitido aos outros.</p>
            </section>

            <section className="settings-card">
              <div className="settings-card-heading"><div><h2>Volume do fone e transmissões</h2><p>Estes controles afetam somente o áudio recebido nas chamadas, sem alterar o volume do Windows ou os efeitos da interface.</p></div><span className="settings-card-icon">🎧</span></div>
              <div className="settings-subsection">
                <div className="volume-row"><label className="field-label" htmlFor="headphone-volume">Volume das pessoas na chamada</label><strong>{settings.headphoneVolume}%</strong></div>
                <input id="headphone-volume" className="volume-slider" type="range" min="0" max="300" step="5" value={settings.headphoneVolume} onChange={(event) => updateSettings({ headphoneVolume: Number(event.currentTarget.value) })}/>
                <div className="range-labels"><span>0% · Mudo</span><span>100% · Normal</span><span>300% · 3×</span></div>
                <p className="field-hint">Volume geral das vozes recebidas. Você também pode ajustar cada pessoa separadamente durante a chamada.</p>
              </div>
              <div className="settings-subsection">
                <div className="volume-row"><label className="field-label" htmlFor="transmission-volume">Volume das transmissões recebidas</label><strong>{settings.transmissionVolume}%</strong></div>
                <input id="transmission-volume" className="volume-slider" type="range" min="0" max="300" step="5" value={settings.transmissionVolume} onChange={(event) => updateSettings({ transmissionVolume: Number(event.currentTarget.value) })}/>
                <div className="range-labels"><span>0% · Mudo</span><span>100% · Normal</span><span>300% · 3×</span></div>
              </div>
              <label className="setting-toggle-row"><span><strong>Silenciar áudio das transmissões</strong><small>Silencia o áudio compartilhado pelas outras pessoas sem mutar as vozes delas.</small></span><input type="checkbox" checked={settings.transmissionMuted} onChange={(event) => updateSettings({ transmissionMuted: event.currentTarget.checked })}/></label>
              <p className="field-hint">O controle de áudio recebido já está separado da voz de cada participante. O envio do áudio da sua própria tela continua bloqueado por segurança até a captura isolada por aplicativo ficar pronta.</p>
            </section>

            <section className="settings-card">
              <div className="settings-card-heading"><div><h2>Sons e notificações</h2><p>Teste, substitua ou restaure cada efeito sonoro. Seus arquivos personalizados ficam salvos neste computador.</p></div><span className="settings-card-icon">♫</span></div>
              <label className="setting-toggle-row"><span><strong>Ativar sons da interface</strong><small>Mensagens, chamadas, microfone, downloads e compartilhamento.</small></span><input type="checkbox" checked={settings.soundsEnabled} onChange={(event) => updateSettings({ soundsEnabled: event.currentTarget.checked })} /></label>
              <div className="volume-row"><label className="field-label" htmlFor="sound-volume">Volume dos sons</label><strong>{Math.round(settings.soundVolume * 100)}%</strong></div>
              <input id="sound-volume" className="volume-slider" type="range" min="0" max="1" step="0.05" value={settings.soundVolume} onChange={(event) => updateSettings({ soundVolume: Number(event.currentTarget.value) })} disabled={!settings.soundsEnabled} />
              <input ref={soundFileInputRef} className="hidden-file-input" type="file" accept="audio/*" onChange={(event) => void handleCustomSoundSelected(event)} />
              <div className="sound-custom-list">
                {([
                  ["messageReceived", "Mensagem recebida"],
                  ["downloadComplete", "Download concluído"],
                  ["incomingCall", "Chamada recebida"],
                  ["joinedCall", "Entrou na chamada"],
                  ["endedCall", "Chamada encerrada"],
                  ["microphoneOn", "Microfone ativado"],
                  ["microphoneOff", "Microfone mutado"],
                  ["headphoneToggle", "Fone mutado / reativado"],
                  ["screenShareStarted", "Compartilhamento iniciado"],
                  ["screenShareEnded", "Compartilhamento encerrado"]
                ] as [SoundKey, string][]).map(([key, label]) => (
                  <div className="sound-custom-row" key={key}>
                    <div className="sound-custom-label"><strong>{label}</strong><small>{customSoundKeys.includes(key) ? "Som personalizado" : "Som original"}</small></div>
                    <div className="sound-custom-actions">
                      <button className="sound-action-button" disabled={!settings.soundsEnabled} onClick={() => void previewSound(key)} title={previewingSound === key ? `Parar ${label}` : `Testar ${label}`}>{previewingSound === key ? "■ Parar" : "▶ Testar"}</button>
                      <button className="sound-action-button" onClick={() => { pendingSoundKeyRef.current = key; soundFileInputRef.current?.click(); }} title={`Escolher novo som para ${label}`}>↥ Alterar</button>
                      {customSoundKeys.includes(key) && <button className="sound-action-button restore-sound" onClick={() => void restoreDefaultSound(key)} title="Restaurar som original">Restaurar</button>}
                    </div>
                  </div>
                ))}
              </div>
              {soundFeedback && <p className="settings-feedback" role="status">{soundFeedback}</p>}
              <p className="field-hint">Formatos aceitos: MP3, WAV, OGG ou M4A · até 8 MB por arquivo. Todo efeito tem no máximo 5 segundos; arquivos maiores são cortados automaticamente.</p>
            </section>

            <section className="settings-card about-card"><div className="settings-card-heading"><div><h2>Sobre</h2><p>Informações desta compilação.</p></div><span className="settings-card-icon">ⓘ</span></div><div className="about-row"><span>Aplicativo</span><strong>Projeto Chat</strong></div><div className="about-row"><span>Versão</span><strong>0.24.0</strong></div><div className="about-row"><span>Servidor</span><strong className={`about-connection ${connection}`}>{connectionLabel}</strong></div></section>
          </section>
        </>}
        {callActive && activePage !== "chat" && (
          <div className="call-control-dock call-control-dock-secondary" aria-label="Controles da chamada">
            <div className="call-dock-tools">
              <button className={`call-dock-button ${cameraOff ? "control-off" : ""}`} onClick={() => void toggleCamera()} title={cameraOff ? "Ativar câmera" : "Desativar câmera"}><span>▣</span><small>{cameraOff ? "Ativar câmera" : "Desativar câmera"}</small></button>
              {activePage !== "screen" && <button className="call-dock-button" onClick={() => void handleScreenShareAction()} title="Abrir compartilhamento de tela"><span>▤</span><small>Mostrar tela</small></button>}
              <button className="call-dock-button" onClick={() => setActivePage("chat")} title="Voltar para a conversa"><span>#</span><small>Conversa</small></button>
            </div>
            <div className="call-dock-separator" />
            {Object.values(remotePeers).some((peer) => hasReceivingVideo(peer.screenStream)) && <button className="call-dock-button" onClick={openRemoteScreen} title="Ver a tela compartilhada"><span>▣</span><small>Ver tela</small></button>}
              <button className="call-dock-hangup" onClick={() => endCall()} title="Sair da chamada"><span>☎</span><small>Sair da chamada</small></button>
          </div>
        )}
      </main>

      {viewingRemoteScreen && <SharedScreenViewer stream={viewingRemoteScreen.stream} label={viewingRemoteScreen.label} onClose={() => setViewingRemoteScreen(null)} />}
      {incomingCall && <div className="call-invite-overlay"><div className="call-invite-card"><div className="call-invite-avatar">{friends.find((friend) => friend.id === incomingCall.fromUserId)?.avatarData ? <img src={friends.find((friend) => friend.id === incomingCall.fromUserId)?.avatarData} alt=""/> : incomingCall.fromDisplayName.slice(0, 1).toUpperCase()}</div><h2>{incomingCall.fromDisplayName} está chamando</h2><p>{incomingCall.mode === "video" ? "Chamada de vídeo recebida" : "Chamada de voz recebida"}</p><div className="call-invite-actions"><button className="secondary-button" onClick={() => { stopRingtone(); setRingtoneSilenced(true); }} disabled={ringtoneSilenced}>{ringtoneSilenced ? "Som parado" : "■ Parar som"}</button><button className="danger-button" onClick={declineIncomingCall}>Recusar</button><button className="primary-button" onClick={acceptIncomingCall}>Atender</button></div></div></div>}
      {outgoingCall && !callActive && !callConnecting && <div className="outgoing-call-toast"><span className="ringing-pulse"/> Chamando {outgoingCall.toDisplayName}… <button onClick={() => { socketRef.current?.emit("call:cancel", { callId: outgoingCall.callId }); callInviteBusyRef.current = false; stopRingtone(); setOutgoingCall(null); }}>■ Parar / cancelar</button></div>}
      {outgoingCallStarting && !outgoingCall && !callActive && !callConnecting && <div className="outgoing-call-toast"><span className="ringing-pulse"/> Ligando para {outgoingCallStarting}… <small>Enviando convite</small></div>}
      {showMembers && activePage === "chat" && !isHome && <aside className="member-sidebar friend-sidebar">
        {selectedServer ? <>
          <div className="member-group-title">MEMBROS — {serverMembers.length || selectedServer.memberCount}</div>
          {serverMembers.map((member) => <div className="friend-item server-member-item" key={member.id}>
            <div className={`friend-avatar profile-trigger ${member.online ? "friend-online" : ""}`} role="button" tabIndex={0} onClick={() => openProfilePreview(member, member)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(member, member); } }} onContextMenu={(event) => openServerMemberContextMenu(member, event)} title="Clique esquerdo: perfil · botão direito: cargos e opções">{member.avatarData ? <img src={member.avatarData} alt=""/> : member.displayName.slice(0, 1).toUpperCase()}<span className="presence-dot"/></div>
            <div className="friend-main profile-trigger" role="button" tabIndex={0} onClick={() => openProfilePreview(member, member)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(member, member); } }} onContextMenu={(event) => openServerMemberContextMenu(member, event)} title="Clique esquerdo: perfil · botão direito: opções"><strong style={{ color: getServerMemberRole(member)?.color }}>{member.displayName}{member.isOwner && <span className="server-owner-crown" title="Dono do servidor" aria-label="Dono do servidor">♛</span>}</strong><small>{member.isOwner ? `Dono do servidor${member.roleNames.length ? ` · ${member.roleNames.join(" · ")}` : ""}` : member.roleNames.length ? member.roleNames.join(" · ") : member.online ? "Online" : "Offline"}</small></div>
            {canManageMemberRoles(member) && <button className="server-member-manage" title={`Gerenciar cargos de ${member.displayName}`} onClick={openRoleManager}>•••</button>}
          </div>)}
          {(serverHasPermission("manage_roles") || serverHasPermission("manage_members")) && <button className="secondary-button group-add-member-wide" onClick={openRoleManager}>♙ Cargos e permissões</button>}
        </> : activeGroup ? <>
          <div className="member-group-title">MEMBROS DO GRUPO — {activeGroup.memberCount}</div>
          {activeGroup.members.map((member) => <div className="friend-item" key={member.id}><div className={`friend-avatar profile-trigger ${member.online ? "friend-online" : ""}`} role="button" tabIndex={0} onClick={() => openProfilePreview(member)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(member); } }} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(member); }} title="Ver perfil">{member.avatarData ? <img src={member.avatarData} alt=""/> : member.displayName.slice(0, 1).toUpperCase()}<span className="presence-dot"/></div><div className="friend-main profile-trigger" role="button" tabIndex={0} onClick={() => openProfilePreview(member)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(member); } }} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(member); }} title="Ver perfil"><strong>{member.displayName}</strong><small>{member.online ? "Online" : "Offline"}{member.id === activeGroup.ownerId ? " · Criador" : ""}</small></div></div>)}
          {activeGroup.ownerId === account?.id && <button className="secondary-button group-add-member-wide" onClick={() => void addFriendToGroup(activeGroup)}>＋ Adicionar amigo</button>}
        </> : <>
        <div className="member-group-title">SEU CÓDIGO DE AMIGO</div>
        <div className="own-friend-code"><strong>{account?.friendCode ?? "—"}</strong><button title="Copiar código de amigo" onClick={() => account && void navigator.clipboard?.writeText(account.friendCode)}>⧉</button></div>
        <div className="add-friend-row"><input value={friendCodeDraft} onChange={(event) => setFriendCodeDraft(event.currentTarget.value)} placeholder="Nome ou código" aria-label="Nome ou código do amigo"/><button onClick={() => void sendFriendRequest()} disabled={!friendCodeDraft.trim()}>＋</button></div>
        {friendFeedback && <div className="friend-feedback">{friendFeedback}</div>}
        {callInviteFeedback && <div className="friend-feedback">{callInviteFeedback}</div>}
        {incomingFriendRequests.length > 0 && <>
          <div className="member-group-title friend-group-gap">SOLICITAÇÕES — {incomingFriendRequests.length}</div>
          {incomingFriendRequests.map((request) => request.user && <div className="friend-item" key={request.id}>
            <div className="friend-avatar">{request.user.avatarData ? <img src={request.user.avatarData} alt=""/> : request.user.displayName.slice(0, 1).toUpperCase()}</div>
            <div className="friend-main"><strong>{request.user.displayName}</strong><small>@{request.user.username}</small></div>
            <div className="friend-request-actions"><button title="Aceitar" onClick={() => void respondFriendRequest(request.id, true)}>✓</button><button title="Recusar" onClick={() => void respondFriendRequest(request.id, false)}>×</button><button title={`Bloquear ${request.user.displayName}`} onClick={() => void blockUser(request.user!)}>⊘</button></div>
          </div>)}
        </>}
        <div className="member-group-title friend-group-gap">AMIGOS — {friends.length}</div>
        {friends.map((friend) => <div className="friend-item" key={friend.id}>
          <div className={`friend-avatar profile-trigger ${friend.online ? "friend-online" : ""}`} role="button" tabIndex={0} onClick={() => openProfilePreview(friend)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfilePreview(friend); } }} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(friend); }} title="Ver perfil">{friend.avatarData ? <img src={friend.avatarData} alt=""/> : friend.displayName.slice(0, 1).toUpperCase()}<span className="presence-dot"/></div>
          <button className="friend-main friend-open-dm profile-trigger" onClick={() => openProfilePreview(friend)} onContextMenu={(event) => { event.preventDefault(); openProfilePreview(friend); }} title={`Ver perfil de ${friend.displayName}`}><strong>{friend.displayName}</strong><small>{friend.online ? "Online" : friend.status === "dnd" ? "Não perturbe" : "Offline"}</small></button>
          <div className="friend-call-actions"><button title="Abrir conversa privada" onClick={() => { setActiveGroup(null); setSelectedServer(null); setActiveDmUser(friend); setActivePage("chat"); }}>✉</button><button disabled={!friend.online} title="Chamada de voz" onClick={() => inviteFriendToCall(friend)}>☎</button><details className="friend-more-menu"><summary title="Mais opções">•••</summary><div className="friend-more-popover"><button onClick={() => toggleRemoteMute(friend.id)}>{mutedUserIds.includes(friend.id) ? "Ativar áudio nas chamadas" : "Mutar nas chamadas"}</button><button className="block-option" onClick={() => void blockUser(friend)}>Bloquear</button></div></details></div>
        </div>)}
        {friends.length === 0 && <div className="members-footer">Adicione amigos usando o nome de usuário ou o código exibido acima.</div>}
        {outgoingFriendRequests.length > 0 && <div className="members-footer">{outgoingFriendRequests.length} solicitação(ões) enviada(s), aguardando resposta.</div>}
        {blockedUsers.length > 0 && <><div className="member-group-title friend-group-gap">CONTAS BLOQUEADAS — {blockedUsers.length}</div>{blockedUsers.map((blocked) => <div className="friend-item blocked-friend-item" key={blocked.id}><div className="friend-avatar">{blocked.avatarData ? <img src={blocked.avatarData} alt=""/> : blocked.displayName.slice(0,1).toUpperCase()}</div><div className="friend-main"><strong>{blocked.displayName}</strong><small>Bloqueado</small></div><button className="unblock-user-button" onClick={() => void unblockUser(blocked)}>Desbloquear</button></div>)}</>}
        </>}
      </aside>}

      {showRoleManager && selectedServer && createPortal(<div className="role-manager-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !roleSaving) setShowRoleManager(false); }}><section className="role-manager-modal" role="dialog" aria-modal="true" aria-label="Cargos e membros do servidor">
        <header><div><span className="modal-eyebrow">ADMINISTRAÇÃO DO SERVIDOR</span><h2>Cargos e membros</h2><p>Defina o que cada cargo pode fazer neste servidor.</p></div><button type="button" className="page-close-button" onClick={() => setShowRoleManager(false)} aria-label="Fechar">×</button></header>
        <div className="role-manager-layout">
          <aside className="role-manager-list"><div className="role-manager-list-heading"><strong>CARGOS</strong>{serverHasPermission("manage_roles") && <button type="button" onClick={() => { setSelectedRoleId(""); setRoleNameDraft(""); setRoleColorDraft("#aab2c0"); setRolePermissionsDraft([]); setRoleManagerFeedback(""); }} title="Criar cargo">＋</button>}</div>
            {selectedServer.roles.filter((role) => canManageServerRole(role)).slice().sort((a, b) => b.position - a.position).map((role) => <button type="button" key={role.id} className={`role-manager-role-item ${selectedRoleId === role.id ? "selected" : ""}`} onClick={() => { setSelectedRoleId(role.id); setRoleNameDraft(role.name); setRoleColorDraft(role.color); setRolePermissionsDraft(role.permissions); setRoleManagerFeedback(""); }}><i style={{ background: role.color }}/><span>{role.name}</span></button>)}
          </aside>
          <div className="role-manager-main">
            {serverHasPermission("manage_roles") && <>
            <section className="role-editor-card"><div className="role-editor-heading"><div><h3>{selectedRoleId ? "Editar cargo" : "Criar novo cargo"}</h3><p>Nome, cor e permissões.</p></div>{selectedRoleId && <button type="button" className="text-button danger-text" onClick={() => void deleteServerRole()}>Excluir cargo</button>}</div>
              <div className="role-editor-fields"><label>Nome do cargo<input className="settings-input" value={roleNameDraft} onChange={(event) => setRoleNameDraft(event.currentTarget.value.slice(0,24))} placeholder="Ex.: Moderador" maxLength={24}/></label><label>Cor do cargo<input className="role-color-input" type="color" value={roleColorDraft} onChange={(event) => setRoleColorDraft(event.currentTarget.value)}/></label></div>
              <div className="role-permission-list"><strong>PERMISSÕES</strong>
                {([["manage_server", "Gerenciar o servidor", "Editar nome, descrição e identidade."], ["manage_channels", "Gerenciar canais", "Criar, editar e excluir canais e categorias."], ["manage_roles", "Gerenciar cargos", "Criar e editar cargos."], ["manage_members", "Gerenciar membros", "Atribuir cargos aos membros."], ["pin_messages", "Fixar mensagens", "Fixar e desafixar mensagens nos canais."], ["manage_messages", "Gerenciar mensagens", "Permissão reservada para ferramentas de moderação futuras."], ["manage_voice_status", "Definir status de voz", "Alterar o status exibido nas salas de voz."], ["manage_voice_members", "Gerenciar participantes de voz", "Mover, silenciar para todos e ensurdecer participantes abaixo do seu cargo."]] as [ServerPermission, string, string][]).map(([permission, title, description]) => <label className="role-permission-row" key={permission}><input type="checkbox" checked={rolePermissionsDraft.includes(permission)} onChange={(event) => { const checked = event.currentTarget.checked; setRolePermissionsDraft((current) => checked ? (current.includes(permission) ? current : [...current, permission]) : current.filter((item) => item !== permission)); }}/><span><b>{title}</b><small>{description}</small></span></label>)}
              </div>
              <footer><button type="button" className="primary-button" onClick={() => void (selectedRoleId ? saveServerRole() : createServerRole())} disabled={roleSaving || roleNameDraft.trim().length < 2}>{roleSaving ? "Salvando..." : selectedRoleId ? "Salvar cargo" : "Criar cargo"}</button></footer>
            </section>
            </>}
            {serverHasPermission("manage_members") && <section className="role-editor-card role-members-card"><div className="role-editor-heading"><div><h3>{selectedRoleId ? `Membros com ${selectedServer.roles.find((role) => role.id === selectedRoleId)?.name ?? "este cargo"}` : "Adicionar pessoas a um cargo"}</h3><p>Selecione um cargo e marque quem deve recebê-lo. Como proprietário, você também pode atribuir cargos à sua própria conta para testar a aparência e as permissões; os demais membros seguem a hierarquia.</p></div></div>{selectedRoleId ? <div className="role-member-assignment-list">{serverMembers.filter((member) => !member.isOwner || (selectedServer.isOwner && member.id === account?.id)).map((member) => <div className="role-member-assignment" key={member.id} onContextMenu={(event) => openServerMemberContextMenu(member, event)}><div className="role-member-identity"><span className="role-member-avatar">{member.avatarData ? <img src={member.avatarData} alt=""/> : member.displayName.slice(0,1).toUpperCase()}</span><span><b>{member.displayName}</b><small>{member.online ? "Online" : "Offline"}</small></span></div>{canManageMemberRoles(member) ? <label className="role-member-single-check"><input type="checkbox" checked={member.roleIds.includes(selectedRoleId)} onChange={(event) => void toggleMemberRole(member, selectedRoleId, event.currentTarget.checked)}/><i style={{ background: selectedServer.roles.find((role) => role.id === selectedRoleId)?.color ?? "#aab2c0" }}/><span>{member.roleIds.includes(selectedRoleId) ? "Cargo atribuído" : "Adicionar cargo"}</span></label> : <small className="role-hierarchy-blocked">Membro acima do seu nível hierárquico.</small>}</div>)}{serverMembers.filter((member) => !member.isOwner || (selectedServer.isOwner && member.id === account?.id)).length === 0 && <p className="role-empty-members">Ainda não há outros membros no servidor. Copie o convite para chamar seu amigo.</p>}</div> : <p className="role-empty-members">Escolha um cargo à esquerda para adicionar ou remover pessoas.</p>}</section>}
            {selectedServer.isOwner && <section className="role-editor-card transfer-owner-card"><div className="role-editor-heading"><div><h3>Transferir liderança</h3><p>O novo dono terá controle total. Você receberá o cargo Administrador.</p></div><span className="owner-crown">♛</span></div><div className="transfer-owner-controls"><select className="settings-input" value={newOwnerIdDraft} onChange={(event) => setNewOwnerIdDraft(event.currentTarget.value)}><option value="">Escolher membro...</option>{serverMembers.filter((member) => !member.isOwner).map((member) => <option key={member.id} value={member.id}>{member.displayName} (@{member.username})</option>)}</select><button type="button" className="danger-button" disabled={!newOwnerIdDraft} onClick={() => void transferServerOwnership()}>Transferir liderança</button></div></section>}
            {roleManagerFeedback && <p className="settings-feedback role-manager-feedback" role="status">{roleManagerFeedback}</p>}
          </div>
        </div>
      </section></div>, document.body)}

      {channelCreateDialog && createPortal(<div className="channel-create-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !channelCreating) setChannelCreateDialog(null); }}><form className="channel-create-modal" role="dialog" aria-modal="true" aria-label={channelCreateDialog.type === "text" ? "Criar canal de texto" : "Criar canal de voz"} onSubmit={(event) => void submitCreateServerChannel(event)}><header><div><span className="modal-eyebrow">NOVO CANAL · {channelCreateDialog.type === "text" ? "TEXTO" : "VOZ"}</span><h2>{channelCreateDialog.type === "text" ? "Criar canal de texto" : "Criar canal de voz"}</h2><p>{channelCreateDialog.type === "text" ? "Um espaço para mensagens, arquivos e conversas." : "Uma sala onde os membros podem entrar e conversar por voz."}</p></div><button type="button" className="page-close-button" onClick={() => setChannelCreateDialog(null)} disabled={channelCreating} aria-label="Fechar">×</button></header><label className="field-label" htmlFor="new-server-channel-name">Nome do canal</label><div className="channel-name-input-wrap"><span>{channelCreateDialog.type === "text" ? "#" : "◖"}</span><input id="new-server-channel-name" className="settings-input" value={channelNameDraft} onChange={(event) => setChannelNameDraft(event.currentTarget.value.slice(0,32))} maxLength={32} minLength={2} autoFocus placeholder={channelCreateDialog.type === "text" ? "novo-canal" : "Sala de voz"}/></div>{channelCreateError && <p className="settings-feedback" role="alert">{channelCreateError}</p>}<footer><button type="button" className="secondary-button" onClick={() => setChannelCreateDialog(null)} disabled={channelCreating}>Cancelar</button><button type="submit" className="primary-button" disabled={channelCreating || channelNameDraft.trim().replace(/^#+/, "").length < 2}>{channelCreating ? "Criando..." : "Criar canal"}</button></footer></form></div>, document.body)}
      {categoryCreateDialog && createPortal(<div className="channel-create-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !categoryCreating) setCategoryCreateDialog(null); }}><form className="channel-create-modal" role="dialog" aria-modal="true" aria-label={categoryCreateDialog.type === "text" ? "Criar categoria de texto" : "Criar categoria de voz"} onSubmit={(event) => void submitCreateServerCategory(event)}><header><div><span className="modal-eyebrow">NOVA CATEGORIA · {categoryCreateDialog.type === "text" ? "TEXTO" : "VOZ"}</span><h2>Adicionar categoria</h2><p>{categoryCreateDialog.type === "text" ? "Organize os canais de texto do servidor." : "Organize as salas de voz do servidor."}</p></div><button type="button" className="page-close-button" onClick={() => setCategoryCreateDialog(null)} disabled={categoryCreating} aria-label="Fechar">×</button></header><label className="field-label" htmlFor="new-server-category-name">Nome da categoria</label><input id="new-server-category-name" className="settings-input" autoFocus value={categoryCreateDialog.name} onChange={(event) => setCategoryCreateDialog((current) => current ? { ...current, name: event.currentTarget.value.slice(0,40) } : current)} maxLength={40} minLength={2} placeholder={categoryCreateDialog.type === "text" ? "INFORMAÇÕES" : "SALAS DE VOZ"}/>{categoryCreateError && <p className="settings-feedback" role="alert">{categoryCreateError}</p>}<footer><button type="button" className="secondary-button" onClick={() => setCategoryCreateDialog(null)} disabled={categoryCreating}>Cancelar</button><button type="submit" className="primary-button" disabled={categoryCreating || categoryCreateDialog.name.trim().length < 2}>{categoryCreating ? "Criando..." : "Criar categoria"}</button></footer></form></div>, document.body)}

      {showAssetPicker && createPortal(<div className="chat-assets-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowAssetPicker(false); }}><section className="chat-assets-modal" role="dialog" aria-modal="true" aria-label="Emojis e figurinhas">
        <header><div><span className="modal-eyebrow">SUA BIBLIOTECA</span><h2>Emojis e figurinhas</h2><p>Crie imagens para enviar nos seus chats. A biblioteca fica salva neste computador.</p></div><button type="button" className="page-close-button" onClick={() => setShowAssetPicker(false)} aria-label="Fechar">×</button></header>
        <nav className="chat-assets-tabs"><button type="button" className={assetPickerTab === "emoji" ? "active" : ""} onClick={() => setAssetPickerTab("emoji")}>Emojis</button><button type="button" className={assetPickerTab === "stickers" ? "active" : ""} onClick={() => setAssetPickerTab("stickers")}>Figurinhas</button><span/><button type="button" className="secondary-button" onClick={() => startAssetImport(assetPickerTab === "emoji" ? "emoji" : "sticker")}>＋ Criar {assetPickerTab === "emoji" ? "emoji" : "figurinha"}</button></nav>
        {assetPickerTab === "emoji" ? <div className="chat-assets-content"><h3>Emojis</h3><div className="unicode-emoji-grid">{COMMON_CHAT_EMOJIS.map((emoji) => <button type="button" key={emoji} onClick={() => { setDraft((current) => `${current}${emoji}`); setShowAssetPicker(false); }} title={`Inserir ${emoji}`}>{emoji}</button>)}</div><h3>Meus emojis personalizados</h3>{savedChatAssets.filter((asset) => asset.kind === "emoji").length === 0 ? <p className="chat-assets-empty">Você ainda não criou emojis personalizados.</p> : <div className="chat-assets-grid">{savedChatAssets.filter((asset) => asset.kind === "emoji").map((asset) => <div className="chat-asset-item" key={asset.id}><button type="button" className="chat-asset-send" onClick={() => void sendSavedChatAsset(asset)} title={`Enviar ${asset.name}`}><img src={asset.previewUrl} alt=""/><strong>{asset.name}</strong></button><button type="button" className="chat-asset-delete" onClick={() => void deleteSavedAsset(asset)} title="Excluir da biblioteca">×</button></div>)}</div>}</div> : <div className="chat-assets-content"><div className="sticker-category-toolbar"><div className="sticker-category-tabs">{stickerCategories.map((category) => <button type="button" key={category} className={selectedStickerCategory === category ? "active" : ""} onClick={() => setSelectedStickerCategory(category)}>{category}</button>)}</div><div className="sticker-category-tools"><input value={newStickerCategoryDraft} onChange={(event) => setNewStickerCategoryDraft(event.currentTarget.value)} placeholder="Nova categoria" maxLength={28}/><button type="button" className="secondary-button" onClick={createStickerCategory}>Criar</button>{selectedStickerCategory !== "Geral" && <><button type="button" className="text-button" onClick={() => renameStickerCategory(selectedStickerCategory)} title="Renomear categoria">✎</button><button type="button" className="text-button danger-text" onClick={() => deleteStickerCategory(selectedStickerCategory)} title="Excluir categoria">×</button></>}</div></div>
          {savedChatAssets.filter((asset) => asset.kind === "sticker" && asset.category === selectedStickerCategory).length === 0 ? <div className="chat-assets-empty"><span>✨</span><strong>Esta categoria está vazia</strong><p>Crie uma figurinha e organize sua coleção do seu jeito.</p><button type="button" className="primary-button" onClick={() => startAssetImport("sticker")}>＋ Criar figurinha</button></div> : <div className="chat-assets-grid sticker-assets-grid">{savedChatAssets.filter((asset) => asset.kind === "sticker" && asset.category === selectedStickerCategory).map((asset) => <div className="chat-asset-item" key={asset.id}><button type="button" className="chat-asset-send" onClick={() => void sendSavedChatAsset(asset)} title={`Enviar ${asset.name}`}><img src={asset.previewUrl} alt=""/><strong>{asset.name}</strong></button><button type="button" className="chat-asset-delete" onClick={() => void deleteSavedAsset(asset)} title="Excluir da biblioteca">×</button></div>)}</div>}
        </div>}
        {assetFeedback && <p className="chat-assets-feedback" role="status">{assetFeedback}</p>}
        <footer><small>Imagens até 5 MB · PNG, JPG, GIF, WebP ou AVIF. Figurinhas são enviadas no chat como imagens.</small><button type="button" className="secondary-button" onClick={() => setShowAssetPicker(false)}>Fechar</button></footer>
      </section></div>, document.body)}

      {assetDraftFile && <div className="chat-assets-overlay asset-save-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) { setAssetDraftFile(null); if (assetDraftPreviewUrl) URL.revokeObjectURL(assetDraftPreviewUrl); setAssetDraftPreviewUrl(""); } }}><section className="asset-save-modal" role="dialog" aria-modal="true" aria-label="Salvar emoji ou figurinha"><header><div><span className="modal-eyebrow">NOVA IMAGEM</span><h2>Salvar {assetUploadKind === "emoji" ? "emoji" : "figurinha"}</h2><p>Ela ficará disponível na sua biblioteca pessoal.</p></div><button type="button" className="page-close-button" onClick={() => { setAssetDraftFile(null); if (assetDraftPreviewUrl) URL.revokeObjectURL(assetDraftPreviewUrl); setAssetDraftPreviewUrl(""); }} aria-label="Fechar">×</button></header><div className="asset-draft-preview"><img src={assetDraftPreviewUrl} alt="Prévia do novo item"/></div><label className="field-label">Nome<input className="settings-input" value={assetDraftName} onChange={(event) => setAssetDraftName(event.currentTarget.value.slice(0,32))} maxLength={32} placeholder="Nome do item"/></label>{assetUploadKind === "sticker" && <label className="field-label">Categoria<select className="settings-input" value={assetDraftCategory} onChange={(event) => setAssetDraftCategory(event.currentTarget.value)}>{stickerCategories.map((category) => <option key={category} value={category}>{category}</option>)}</select></label>}<footer><button type="button" className="secondary-button" onClick={() => { setAssetDraftFile(null); if (assetDraftPreviewUrl) URL.revokeObjectURL(assetDraftPreviewUrl); setAssetDraftPreviewUrl(""); }}>Cancelar</button><button type="button" className="primary-button" onClick={() => void saveAssetDraft()} disabled={!assetDraftName.trim()}>Salvar na biblioteca</button></footer></section></div>}
      <input ref={assetFileInputRef} className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={handleAssetFileSelected}/>

      {callParticipantMenu && createPortal(<div className="call-member-menu-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCallParticipantMenu(null); }}>
        <section className="call-member-context-menu" role="dialog" aria-label={`Opções de ${callParticipantMenu.displayName}`} style={{ left: callParticipantMenu.x, top: callParticipantMenu.y }} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
          <header className="call-member-context-heading">
            <span className="call-member-context-avatar">{callParticipantMenu.avatarData ? <img src={callParticipantMenu.avatarData} alt=""/> : callParticipantMenu.displayName.slice(0, 1).toUpperCase()}</span>
            <span><strong>{callParticipantMenu.displayName}</strong><small>{callParticipantMenu.username ? `@${callParticipantMenu.username}` : "Participante da chamada"}</small><small className="call-member-context-status">{contextMenuPeer?.serverDeafened ? "🎧 Ensurdecido pelo moderador" : contextMenuPeer?.serverMuted ? "🎙 Microfone silenciado pelo moderador" : contextMenuPeer?.deafened ? "🎧 Ensurdecido" : contextMenuPeer?.microphoneMuted ? "🎙 Microfone mutado" : "● Áudio ativo"}{mutedUserIds.includes(callParticipantMenu.userId) ? " · 🔇 Silenciado para você" : ""}</small></span>
            <button type="button" aria-label="Fechar menu" onClick={() => setCallParticipantMenu(null)}>×</button>
          </header>
          <button type="button" className="call-member-menu-item" onClick={() => void openCallParticipantProfile()}><span>◉</span> Ver perfil</button>
          {!contextMenuIsFriend && !contextMenuIsBlocked && <button type="button" className="call-member-menu-item" onClick={() => { const identifier = callParticipantMenu.friendCode || callParticipantMenu.username || ""; void sendFriendRequestTo(identifier); setCallParticipantMenu(null); }}><span>＋</span> Adicionar amigo</button>}
          {contextMenuIsBlocked
            ? <button type="button" className="call-member-menu-item" onClick={() => { const blocked = blockedUsers.find((item) => item.id === callParticipantMenu.userId); setCallParticipantMenu(null); if (blocked) void unblockUser(blocked); }}><span>✓</span> Desbloquear</button>
            : <button type="button" className="call-member-menu-item danger" onClick={() => { const peer = callParticipantMenu; setCallParticipantMenu(null); void blockUser({ id: peer.userId, displayName: peer.displayName }); }}><span>⊘</span> Bloquear</button>}
          {activeCallServer && (() => { const member = serverMembers.find((item) => item.id === callParticipantMenu.userId); return member && canManageMemberRoles(member) ? <><div className="call-member-menu-separator"/><div className="call-member-menu-section-label">CARGOS DO SERVIDOR</div>{getAssignableServerRoles().map((role) => <label className="call-member-menu-item role-context-toggle" key={role.id}><input type="checkbox" checked={member.roleIds.includes(role.id)} onChange={(event) => void toggleMemberRole(member, role.id, event.currentTarget.checked)}/><i style={{ background: role.color }}/>{role.name}</label>)}</> : null; })()}
          <div className="call-member-menu-separator"/>
          <div className="call-member-menu-volume">
            <div><strong>Volume desta pessoa</strong><b>{getRemotePeerVolume(callParticipantMenu.userId)}%</b></div>
            <input aria-label={`Volume de ${callParticipantMenu.displayName}`} type="range" min="0" max="300" step="5" value={getRemotePeerVolume(callParticipantMenu.userId)} onChange={(event) => setRemotePeerVolume(callParticipantMenu.userId, Number(event.currentTarget.value))}/>
            <button type="button" className="call-member-menu-item compact" onClick={() => { toggleRemoteMute(callParticipantMenu.userId); }}>{mutedUserIds.includes(callParticipantMenu.userId) ? "Ativar áudio só para mim" : "Silenciar só para mim"}</button>
          </div>
          <div className="call-member-menu-personal-sounds">
            <div className="call-member-menu-section-label">SONS PERSONALIZADOS</div>
            <button type="button" className="call-member-menu-item compact" onClick={() => chooseMemberSound(callParticipantMenu.userId, "join")}>♬ {memberSoundKeys.includes(`member-join-${callParticipantMenu.userId}`) ? "Alterar som de entrada" : "Escolher som de entrada"}</button>
            <button type="button" className="call-member-menu-item compact" onClick={() => chooseMemberSound(callParticipantMenu.userId, "leave")}>♬ {memberSoundKeys.includes(`member-leave-${callParticipantMenu.userId}`) ? "Alterar som de saída" : "Escolher som de saída"}</button>
          </div>
          {contextMenuCanModerate && <>
            <div className="call-member-menu-separator"/>
            <div className="call-member-menu-section-label">MODERAÇÃO DA CHAMADA</div>
            <button type="button" className="call-member-menu-item" onClick={() => moderateCallParticipant("set-server-muted", !(contextMenuPeer?.serverMuted ?? false))}><span>🎙</span>{contextMenuPeer?.serverMuted ? "Remover silenciamento para todos" : "Silenciar microfone para todos"}</button>
            <button type="button" className="call-member-menu-item" onClick={() => moderateCallParticipant("set-server-deafened", !(contextMenuPeer?.serverDeafened ?? false))}><span>🎧</span>{contextMenuPeer?.serverDeafened ? "Remover ensurdecimento global" : "Ensurdecer para todos"}</button>
            {activeCallServer && activeCallServer.channels.filter((channel) => channel.type === "voice" && channel.id !== activeCallChannelRef.current).length > 0 && <div className="call-member-menu-move"><strong>Mover para</strong>{activeCallServer.channels.filter((channel) => channel.type === "voice" && channel.id !== activeCallChannelRef.current).map((channel) => <button type="button" key={channel.id} onClick={() => moderateCallParticipant("move", undefined, channel.id)}>◖ {channel.name}</button>)}</div>}
          </>}
          {stageCallState.active && contextMenuCanModerate && contextMenuPeer && <>
            <div className="call-member-menu-separator"/><div className="call-member-menu-section-label">MODO PALCO</div>
            {contextMenuPeer.handRaised && <button type="button" className="call-member-menu-item" onClick={() => moderateStageSpeaker(callParticipantMenu.userId, true)}><span>🎤</span> Liberar para falar</button>}
            {contextMenuPeer.stageSpeaker !== false && <button type="button" className="call-member-menu-item" onClick={() => moderateStageSpeaker(callParticipantMenu.userId, false)}><span>↘</span> Voltar para a plateia</button>}
          </>}
          {!contextMenuCanModerate && <div className="call-member-menu-hint">As ações de moderação dependem do cargo ou da liderança desta sala.</div>}
        </section>
      </div>, document.body)}

      <input ref={memberSoundFileInputRef} className="hidden-file-input" type="file" accept="audio/*" onChange={(event) => void handleMemberSoundSelected(event)} />

      {serverContextMenu && createPortal(<div className="call-member-menu-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setServerContextMenu(null); }}><section className="call-member-context-menu server-context-menu" role="menu" aria-label="Opções do servidor" style={{ left: serverContextMenu.x, top: serverContextMenu.y }} onMouseDown={(event) => event.stopPropagation()}>{(() => { const server = servers.find((item) => item.id === serverContextMenu.serverId); if (!server) return null; const canEdit = server.isOwner || server.currentUserPermissions.includes("manage_server"); const canAudit = server.isOwner || server.currentUserPermissions.includes("manage_server") || server.currentUserPermissions.includes("manage_voice_members"); return <><header className="call-member-context-heading"><span className="call-member-context-avatar">{server.iconData ? <img src={server.iconData} alt=""/> : server.name.slice(0,1).toUpperCase()}</span><span><strong>{server.name}</strong><small>{server.memberCount} membro(s)</small></span></header><button type="button" className="call-member-menu-item" onClick={() => { setServerContextMenu(null); void copyServerInvite(server); }}><span>＋</span> Convidar para o servidor</button>{canEdit && <button type="button" className="call-member-menu-item" onClick={() => openServerSettingsFor(server)}><span>⚙</span> Editar servidor</button>}{canAudit && <button type="button" className="call-member-menu-item" onClick={() => void openModerationAuditLog(server)}><span>☷</span> Histórico de moderação</button>}<div className="call-member-menu-separator"/><button type="button" className="call-member-menu-item danger" onClick={() => void leaveServer(server)}><span>↪</span> Sair do servidor</button></>; })()}</section></div>, document.body)}

      {serverMemberContextMenu && selectedServer?.id === serverMemberContextMenu.serverId && createPortal(<div className="call-member-menu-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setServerMemberContextMenu(null); }}><section className="call-member-context-menu server-member-context-menu" role="dialog" aria-label="Opções do membro" style={{ left: serverMemberContextMenu.x, top: serverMemberContextMenu.y }} onMouseDown={(event) => event.stopPropagation()}>{(() => { const member = serverMembers.find((item) => item.id === serverMemberContextMenu.memberId); if (!member) return <p className="call-member-menu-hint">Carregando membro…</p>; const canAssign = canManageMemberRoles(member); return <><header className="call-member-context-heading"><span className="call-member-context-avatar">{member.avatarData ? <img src={member.avatarData} alt=""/> : member.displayName.slice(0,1).toUpperCase()}</span><span><strong>{member.displayName}</strong><small>{member.isOwner ? "Dono do servidor" : member.roleNames.join(" · ") || "Sem cargo"}</small></span><button type="button" onClick={() => setServerMemberContextMenu(null)} aria-label="Fechar">×</button></header><button type="button" className="call-member-menu-item" onClick={() => { setServerMemberContextMenu(null); openProfilePreview(member, member); }}><span>◉</span> Ver perfil</button>{canAssign ? <><div className="call-member-menu-separator"/><div className="call-member-menu-section-label">ATRIBUIR / REMOVER CARGOS</div>{getAssignableServerRoles().map((role) => <label className="call-member-menu-item role-context-toggle" key={role.id}><input type="checkbox" checked={member.roleIds.includes(role.id)} onChange={(event) => void toggleMemberRole(member, role.id, event.currentTarget.checked)}/><i style={{ background: role.color }}/>{role.name}</label>)}</> : <div className="call-member-menu-hint">Você não tem permissão ou este membro está acima da sua hierarquia.</div>}</>; })()}</section></div>, document.body)}

      {showAuditLog && createPortal(<div className="pins-panel-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowAuditLog(false); }}><section className="pins-panel-modal audit-log-modal" role="dialog" aria-modal="true" aria-label="Histórico de moderação"><header><div><span className="modal-eyebrow">REGISTRO DO SERVIDOR</span><h2>Histórico de moderação</h2><p>Últimas ações registradas neste servidor.</p></div><button type="button" className="page-close-button" onClick={() => setShowAuditLog(false)} aria-label="Fechar">×</button></header>{auditLogError && <p className="settings-feedback" role="alert">{auditLogError}</p>}{auditLogEntries.length === 0 && !auditLogError ? <div className="pins-empty-state"><span>☷</span><strong>Nenhuma ação registrada</strong><p>As ações de voz e alterações de cargos aparecerão aqui.</p></div> : <div className="audit-log-list">{auditLogEntries.map((entry) => <article className="audit-log-entry" key={entry.id}><div><strong>{entry.action.replace(/-/g, " ")}</strong><time>{new Date(entry.createdAt).toLocaleString("pt-BR")}</time></div><p>{entry.details}</p><small>Por {entry.actorName}{entry.targetName ? ` · Alvo: ${entry.targetName}` : ""}</small></article>)}</div>}<footer><button type="button" className="secondary-button" onClick={() => setShowAuditLog(false)}>Fechar</button></footer></section></div>, document.body)}





      {profilePreview && createPortal(<div className="profile-preview-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setProfilePreview(null); }}><section className="profile-preview-card" role="dialog" aria-modal="true" aria-label={`Perfil de ${profilePreview.user.displayName}`}>
        <div className="profile-preview-banner" style={{ backgroundImage: profilePreview.user.bannerData ? `url(${profilePreview.user.bannerData})` : undefined }} />
        <button type="button" className="page-close-button profile-preview-close" onClick={() => setProfilePreview(null)} aria-label="Fechar perfil">×</button>
        <div className="profile-preview-identity"><div className="profile-preview-avatar">{profilePreview.user.avatarData ? <img src={profilePreview.user.avatarData} alt=""/> : profilePreview.user.displayName.slice(0, 1).toUpperCase()}</div><div><h2>{profilePreview.user.displayName}{profilePreview.serverIsOwner && <span className="server-owner-crown" title="Dono do servidor">♛</span>}</h2><p>@{profilePreview.user.username} · {profilePreview.user.online ? "Online" : profilePreview.user.status === "dnd" ? "Não perturbe" : profilePreview.user.status === "idle" ? "Ausente" : "Offline"}</p></div></div>
        <div className="profile-preview-body"><div className="profile-preview-section"><strong>Sobre mim</strong><p>{profilePreview.user.bio?.trim() || "Esta pessoa ainda não adicionou uma descrição."}</p></div>
          {profilePreview.serverName && <div className="profile-preview-section profile-preview-server"><strong>Servidor em comum · {profilePreview.serverName}</strong>{profilePreview.serverIsOwner && <span className="profile-role-chip owner-chip">♛ Dono do servidor</span>}{profilePreview.serverRoles?.length ? <div className="profile-role-list">{profilePreview.serverRoles.map((role) => <span className="profile-role-chip" key={role.id} style={{ borderColor: role.color, color: role.color }}><i style={{ background: role.color }}/>{role.name}</span>)}</div> : !profilePreview.serverIsOwner ? <span className="profile-role-chip">Sem cargo atribuído</span> : <span className="profile-role-chip">Sem cargo adicional</span>}{profilePreview.canManageMemberRoles && selectedServer?.id === profilePreview.serverId && <div className="profile-profile-role-editor"><strong>Gerenciar cargos desta pessoa</strong><p>Adicione ou remova cargos que estejam no mesmo nível ou abaixo do seu.</p><div className="profile-role-assignment-list">{getAssignableServerRoles().map((role) => <label key={role.id} className="profile-role-assignment"><input type="checkbox" checked={(profilePreview.serverRoleIds ?? []).includes(role.id)} onChange={(event) => { const member = serverMembers.find((item) => item.id === profilePreview.user.id); if (member) void toggleMemberRole(member, role.id, event.currentTarget.checked); }}/><i style={{ background: role.color }}/><span>{role.name}</span></label>)}</div></div>}</div>}
          <div className="profile-preview-section profile-preview-details"><strong>Detalhes</strong><span>Código de amigo: {profilePreview.user.friendCode}</span><span>Conta criada em: {(profilePreview.user.createdAt ? new Date(profilePreview.user.createdAt).toLocaleDateString("pt-BR") : "—")}</span></div>
        </div><footer><button type="button" className="secondary-button" onClick={() => setProfilePreview(null)}>Fechar</button>{profilePreview.user.id !== account?.id && friends.some((friend) => friend.id === profilePreview.user.id) && <button type="button" className="primary-button" onClick={() => { const target = profilePreview.user; setProfilePreview(null); setActiveDmUser(target); setActiveGroup(null); setSelectedServer(null); setActivePage("chat"); }}>Enviar mensagem</button>}</footer>
      </section></div>, document.body)}

      {callSwitchTarget && createPortal(<div className="call-switch-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCallSwitchTarget(null); }}><section className="call-switch-modal" role="dialog" aria-modal="true" aria-labelledby="call-switch-title"><div className="call-switch-icon">⇄</div><h2 id="call-switch-title">Mudar de chamada?</h2><p>Você está em uma chamada agora. Para entrar em <strong>{callSwitchTarget.kind === "server" ? `#${callSwitchTarget.channelName}` : callSwitchTarget.kind === "group" ? callSwitchTarget.group.name : `uma chamada com ${callSwitchTarget.friend.displayName}`}</strong>, será necessário sair da chamada atual.</p><div className="call-switch-actions"><button type="button" className="secondary-button" onClick={() => setCallSwitchTarget(null)}>Continuar aqui</button><button type="button" className="primary-button" onClick={confirmCallSwitch}>Sair e mudar</button></div></section></div>, document.body)}

      {showPinsPanel && createPortal(<div className="pins-panel-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowPinsPanel(false); }}><section className="pins-panel-modal" role="dialog" aria-modal="true" aria-label="Mensagens fixadas"><header><div><span className="modal-eyebrow">ATALHOS DA CONVERSA</span><h2>Mensagens fixadas</h2><p>{pinnedMessages.length} mensagem(ns) importante(s)</p></div><button type="button" className="page-close-button" onClick={() => setShowPinsPanel(false)} aria-label="Fechar">×</button></header>{pinsError && <p className="settings-feedback" role="alert">{pinsError}</p>}{pinnedMessages.length === 0 ? <div className="pins-empty-state"><span>📌</span><strong>Nenhuma mensagem fixada ainda</strong><p>Use Shift + clique em uma mensagem para fixá-la, se seu cargo permitir.</p></div> : <div className="pins-list">{pinnedMessages.map((entry) => <article className="pinned-entry" key={entry.messageId}><div className="pinned-entry-meta"><span>📌 {entry.message.author}</span><time>{formatTime(entry.message.createdAt)}</time></div><p>{entry.message.content || (entry.message.attachments?.map((item) => item.name).join(", ") ?? "Anexo")}</p><footer><button type="button" className="secondary-button" onClick={() => jumpToMessage(entry.messageId)}>Ir para mensagem</button>{(!selectedServer || selectedServer.isOwner || selectedServer.currentUserPermissions.includes("pin_messages")) && <button type="button" className="text-button danger-text" onClick={() => void togglePinnedMessage(entry.message)}>Desafixar</button>}</footer></article>)}</div>}</section></div>, document.body)}

      {showCreateServerModal && <div className="create-server-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCreateServerModal(false); }}><form className="create-server-modal" onSubmit={(event) => void submitCreateWorkspace(event)}><header><div><span className="modal-eyebrow">NOVO ESPAÇO</span><h2>Crie seu servidor</h2><p>Escolha como pretende reunir as pessoas.</p></div><button type="button" className="page-close-button" onClick={() => setShowCreateServerModal(false)} aria-label="Fechar">×</button></header><div className="server-template-grid"><button type="button" className={`server-template-card ${serverTemplate === "friends" ? "selected" : ""}`} onClick={() => setServerTemplate("friends")}><div className="server-template-art friends-template-art"><div className="art-chat-bubble bubble-one">e aí! 👋</div><div className="art-chat-bubble bubble-two">bora jogar?</div><div className="art-avatar-stack"><span>J</span><span>M</span><span>A</span></div></div><strong>Para mim e meus amigos</strong><small>Um espaço privado para conversar, jogar e compartilhar momentos.</small><span className="template-radio"/></button><button type="button" className={`server-template-card ${serverTemplate === "community" ? "selected" : ""}`} onClick={() => setServerTemplate("community")}><div className="server-template-art community-template-art"><div className="art-community-rail"><i/><i/><i/></div><div className="art-community-channels"><span># anúncios</span><span># geral</span><span># mídia</span><b>◖ voz geral</b></div><div className="art-community-members"><i/><i/><i/><i/></div></div><strong>Para uma comunidade</strong><small>Organize canais de anúncios, conversa, mídia e voz para mais pessoas.</small><span className="template-radio"/></button></div><label className="server-name-field">Nome do servidor<input value={serverNameDraft} onChange={(event) => setServerNameDraft(event.currentTarget.value)} placeholder={serverTemplate === "friends" ? "Ex.: Galera do Josué" : "Ex.: Comunidade Gamer"} maxLength={48} minLength={2} required/></label><footer><button type="button" className="secondary-button" onClick={() => setShowCreateServerModal(false)}>Cancelar</button><button type="submit" className="primary-button" disabled={creatingServer || serverNameDraft.trim().length < 2}>{creatingServer ? "Criando..." : "Criar servidor"}</button></footer></form></div>}

      {channelSettingsDraft && createPortal(<div className="channel-settings-overlay" data-theme={settings.theme} role="presentation" style={{ position: "fixed", inset: 0, zIndex: 2147483647, display: "flex", alignItems: "center", justifyContent: "center", padding: 20, overflowY: "auto", background: "rgba(6,8,13,.78)", opacity: 1, visibility: "visible", isolation: "isolate" }} onMouseDown={(event) => { if (event.target === event.currentTarget && !channelSettingsSaving) setChannelSettingsDraft(null); }}><form className="channel-settings-modal" role="dialog" aria-modal="true" aria-label="Configurações do canal" style={{ display: "block", position: "relative", zIndex: 1, width: "min(500px, calc(100vw - 40px))", maxHeight: "90vh", overflow: "auto", margin: "auto", padding: 22, color: settings.theme === "light" ? "#303543" : "#e8eaf1", background: settings.theme === "light" ? "#f7f8fb" : settings.theme === "darker" ? "#090a0e" : "#20232c", border: "1px solid rgba(255,255,255,.16)", borderRadius: 14, boxShadow: "0 24px 90px rgba(0,0,0,.65)", opacity: 1, visibility: "visible", filter: "none", transform: "none" }} onSubmit={(event) => { event.preventDefault(); void saveChannelSettings(); }}><header><div><span className="modal-eyebrow">{channelSettingsDraft.channel.type === "text" ? "CANAL DE TEXTO" : "CANAL DE VOZ"}</span><h2>Configurações do canal</h2><p>Personalize o nome, o assunto e a categoria deste canal.</p></div><button type="button" className="page-close-button" onClick={() => setChannelSettingsDraft(null)} disabled={channelSettingsSaving} aria-label="Fechar">×</button></header><label className="field-label" htmlFor="channel-settings-name">Nome do canal</label><div className="channel-name-input-wrap"><span>{channelSettingsDraft.channel.type === "text" ? "#" : "◖"}</span><input id="channel-settings-name" className="settings-input" value={channelSettingsDraft.name} onChange={(event) => { const value = event.currentTarget.value.slice(0, 32); setChannelSettingsDraft((current) => current ? { ...current, name: value } : current); }} maxLength={32}/></div><label className="field-label" htmlFor="channel-settings-topic">Assunto / descrição</label><textarea id="channel-settings-topic" className="settings-input channel-settings-topic" value={channelSettingsDraft.topic} onChange={(event) => { const value = event.currentTarget.value.slice(0, 160); setChannelSettingsDraft((current) => current ? { ...current, topic: value } : current); }} maxLength={160} placeholder="Sobre o que é este canal?"/>{channelSettingsDraft.channel.type === "voice" && <label className="setting-toggle-row channel-stage-toggle"><span><strong>Modo palco</strong><small>Participantes entram como ouvintes e precisam levantar a mão para pedir autorização para falar.</small></span><input type="checkbox" checked={channelSettingsDraft.stageMode} onChange={(event) => setChannelSettingsDraft((current) => current ? { ...current, stageMode: event.currentTarget.checked } : current)}/></label>}<label className="field-label" htmlFor="channel-settings-category">Categoria</label><select id="channel-settings-category" className="settings-input" value={channelSettingsDraft.categoryId} onChange={(event) => { const value = event.currentTarget.value; setChannelSettingsDraft((current) => current ? { ...current, categoryId: value } : current); }}><option value="">Sem categoria</option>{channelSettingsDraft.categories.filter((category) => category.type === channelSettingsDraft.channel.type).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select>{channelSettingsError && <p className="settings-feedback" role="alert">{channelSettingsError}</p>}<footer><button type="button" className="secondary-button" onClick={() => setChannelSettingsDraft(null)} disabled={channelSettingsSaving}>Cancelar</button><button type="submit" className="primary-button" disabled={channelSettingsSaving || channelSettingsDraft.name.trim().length < 2}>{channelSettingsSaving ? "Salvando..." : "Salvar alterações"}</button></footer></form></div>, document.body)}

      {showServerSettings && selectedServer && createPortal(<div className="server-settings-overlay" data-theme={settings.theme} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowServerSettings(false); }}><section className="server-settings-modal" role="dialog" aria-modal="true" aria-label="Configurações do servidor"><header><div><span className="modal-eyebrow">PERSONALIZAÇÃO</span><h2>Configurações do servidor</h2><p>Edite a identidade e as informações deste espaço.</p></div><button type="button" className="page-close-button" onClick={() => setShowServerSettings(false)} aria-label="Fechar">×</button></header><input ref={serverImageInputRef} className="hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" onChange={handleServerImageSelected}/><div className="server-settings-content"><div className="server-settings-identity"><div className="server-settings-banner-preview" style={serverSettingsBanner ? { backgroundImage: `url(${serverSettingsBanner})` } : undefined}><span>Banner do servidor</span></div><div className="server-settings-icon-row"><div className="server-settings-icon-preview">{serverSettingsIcon ? <img src={serverSettingsIcon} alt="Ícone do servidor"/> : serverSettingsName.slice(0,1).toUpperCase()}</div><div><strong>Ícone do servidor</strong><small>Recorte quadrado, com zoom e enquadramento.</small><div className="server-image-actions"><button type="button" className="secondary-button" onClick={() => selectServerImage("icon")}>Escolher ícone</button>{serverSettingsIcon && <button type="button" className="text-button danger-text" onClick={() => setServerSettingsIcon(undefined)}>Remover</button>}</div></div></div><div className="server-image-actions server-banner-actions"><button type="button" className="secondary-button" onClick={() => selectServerImage("banner")}>Escolher banner</button>{serverSettingsBanner && <button type="button" className="text-button danger-text" onClick={() => setServerSettingsBanner(undefined)}>Remover banner</button>}</div></div><label className="field-label" htmlFor="server-settings-name">Nome do servidor</label><input id="server-settings-name" className="settings-input" value={serverSettingsName} onChange={(event) => setServerSettingsName(event.currentTarget.value.slice(0,48))} maxLength={48}/><label className="field-label server-description-label" htmlFor="server-settings-description">Descrição</label><textarea id="server-settings-description" className="settings-input server-description-input" value={serverSettingsDescription} onChange={(event) => setServerSettingsDescription(event.currentTarget.value.slice(0,240))} maxLength={240} placeholder="Conte às pessoas sobre este servidor."/><div className="server-invite-setting"><span><strong>Convite do servidor</strong><small>{selectedServer.inviteCode}</small></span><button type="button" className="secondary-button" onClick={() => void copyServerInvite(selectedServer)}>Copiar convite</button></div>{(serverHasPermission("manage_roles") || serverHasPermission("manage_members")) && <button type="button" className="secondary-button role-manager-launch" onClick={openRoleManager}>♙ Gerenciar cargos e membros</button>}{(serverHasPermission("manage_voice_members") || serverHasPermission("manage_server")) && <button type="button" className="secondary-button role-manager-launch" onClick={() => void openModerationAuditLog(selectedServer)}>☷ Histórico de moderação</button>}{serverSettingsFeedback && <p className="settings-feedback" role="status">{serverSettingsFeedback}</p>}</div><footer><button className="secondary-button" onClick={() => setShowServerSettings(false)}>Fechar</button><button className="primary-button" onClick={() => void saveServerSettings()} disabled={serverSettingsSaving || serverSettingsName.trim().length < 2}>{serverSettingsSaving ? "Salvando..." : "Salvar alterações"}</button></footer></section></div>, document.body)}

      {serverImageEditor && <ImageCropModal target={serverImageEditor.target} src={serverImageEditor.previewUrl} theme={settings.theme} onClose={closeServerImageEditor} onApply={applyServerImageCrop} />}

      {soundClipEditor && <div className="sound-clip-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeSoundClipEditor(); }}><section className="sound-clip-modal" role="dialog" aria-modal="true" aria-label="Selecionar trecho do som"><header><div><span className="modal-eyebrow">SOM PERSONALIZADO</span><h2>Escolha o trecho</h2><p>{soundClipEditor.file.name} · duração original {soundClipEditor.duration.toFixed(2).replace(".", ",")}s</p></div><button type="button" className="page-close-button" onClick={closeSoundClipEditor} aria-label="Fechar">×</button></header><audio ref={soundClipPreviewRef} src={soundClipEditor.previewUrl} preload="auto" onTimeUpdate={handleSoundClipPreviewTimeUpdate} onEnded={() => setSoundClipPreviewing(false)} /><div className="clip-waveform-editor" role="slider" aria-label="Seleção do trecho de áudio" aria-valuemin={0} aria-valuemax={soundClipEditor.duration} aria-valuenow={soundClipEditor.start} tabIndex={0} onPointerDown={handleClipWaveformPointerDown} onPointerMove={handleClipWaveformPointerMove} onPointerUp={handleClipWaveformPointerUp} onPointerCancel={handleClipWaveformPointerUp} onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); updateSoundClipStart(Math.max(0, soundClipEditor.start - 0.1)); } if (event.key === "ArrowRight") { event.preventDefault(); updateSoundClipEnd(Math.min(soundClipEditor.duration, soundClipEditor.end + 0.1)); } }}><div className="clip-waveform-bars">{soundClipEditor.waveform.map((peak, index) => { const time = ((index + 0.5) / soundClipEditor.waveform.length) * soundClipEditor.duration; const selected = time >= soundClipEditor.start && time <= soundClipEditor.end; return <i key={index} className={selected ? "selected" : ""} style={{ height: `${Math.max(5, peak * 88)}%` }}/>; })}</div><div className="clip-selection-window" style={{ left: `${soundClipEditor.start / soundClipEditor.duration * 100}%`, width: `${(soundClipEditor.end - soundClipEditor.start) / soundClipEditor.duration * 100}%` }}/><i className="clip-selection-handle clip-start-handle" style={{ left: `${soundClipEditor.start / soundClipEditor.duration * 100}%` }}/><i className="clip-selection-handle clip-end-handle" style={{ left: `${soundClipEditor.end / soundClipEditor.duration * 100}%` }}/></div><div className="clip-duration-summary"><strong>{soundClipEditor.start.toFixed(2).replace(".", ",")}s — {soundClipEditor.end.toFixed(2).replace(".", ",")}s · {(soundClipEditor.end - soundClipEditor.start).toFixed(2).replace(".", ",")}s selecionados</strong><span>Arraste a área marcada ou suas bordas · máximo 5 segundos</span></div><label className="clip-range-label"><span>Início <strong>{soundClipEditor.start.toFixed(2).replace(".", ",")}s</strong></span><input type="range" min="0" max={Math.max(0, soundClipEditor.duration - 0.1)} step="0.05" value={soundClipEditor.start} onChange={(event) => updateSoundClipStart(Number(event.currentTarget.value))}/></label><label className="clip-range-label"><span>Fim <strong>{soundClipEditor.end.toFixed(2).replace(".", ",")}s</strong></span><input type="range" min={Math.min(soundClipEditor.duration, soundClipEditor.start + 0.1)} max={Math.max(Math.min(soundClipEditor.duration, soundClipEditor.start + MAX_SOUND_DURATION_SECONDS), soundClipEditor.start + 0.1)} step="0.05" value={soundClipEditor.end} onChange={(event) => updateSoundClipEnd(Number(event.currentTarget.value))}/></label><p className="clip-selection-hint">Arraste a faixa selecionada para mover o trecho, ou puxe as bordas para ajustar início e fim. A forma de onda mostra o áudio real.</p><footer><button type="button" className="secondary-button" onClick={toggleSoundClipPreview}>{soundClipPreviewing ? "■ Parar prévia" : "▶ Ouvir trecho"}</button><div><button type="button" className="secondary-button" onClick={closeSoundClipEditor}>Cancelar</button><button type="button" className="primary-button" onClick={() => void saveCustomSoundClip()} disabled={soundClipEditor.end - soundClipEditor.start > MAX_SOUND_DURATION_SECONDS + 0.001}>Salvar trecho</button></div></footer></section></div>}

      {voiceStatusEditor && createPortal(<div className="voice-status-editor-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setVoiceStatusEditor(null); }}><section className="voice-status-editor-modal" role="dialog" aria-modal="true" aria-label="Definir status da sala de voz"><header><div><span className="modal-eyebrow">SALA DE VOZ</span><h2>Definir status</h2><p>Mostre aos participantes o que está acontecendo nesta sala.</p></div><button type="button" className="page-close-button" onClick={() => setVoiceStatusEditor(null)} aria-label="Fechar">×</button></header><label className="field-label">Status da sala<input autoFocus maxLength={70} value={voiceStatusEditor.value} onChange={(event) => { const value = event.currentTarget.value; setVoiceStatusEditor((current) => current ? { ...current, value } : current); }} placeholder="Ex.: Jogando Fortnite · Pode entrar"/><small className="voice-status-char-count">{voiceStatusEditor.value.length}/70</small></label><div className="voice-status-presets"><span>Sugestões rápidas</span>{["🎮 Jogando Fortnite", "🟢 Pode entrar", "🎧 Só ouvindo", "☕ Já volto"].map((preset) => <button type="button" key={preset} onClick={() => setVoiceStatusEditor((current) => current ? { ...current, value: preset } : current)}>{preset}</button>)}</div>{voiceStatusError && <p className="settings-feedback" role="alert">{voiceStatusError}</p>}<footer><button type="button" className="secondary-button" onClick={() => setVoiceStatusEditor((current) => current ? { ...current, value: "" } : current)}>Limpar</button><button type="button" className="secondary-button" onClick={() => setVoiceStatusEditor(null)}>Cancelar</button><button type="button" className="primary-button" onClick={() => void saveVoiceChannelStatus()} disabled={voiceStatusSaving}>{voiceStatusSaving ? "Salvando…" : "Salvar status"}</button></footer></section></div>, document.body)}
      {mediaViewer && <div className="media-viewer-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setMediaViewer(null); }}><section className={`media-viewer-modal media-viewer-${getAttachmentPreviewKind(mediaViewer)}`} role="dialog" aria-modal="true" aria-label={`Visualizador de ${mediaViewer.name}`}><header className="media-viewer-header"><div><strong>{mediaViewer.name}</strong><small>{formatBytes(mediaViewer.size)} · {mediaViewer.mimeType}</small></div><div className="media-viewer-header-tools">{getAttachmentPreviewKind(mediaViewer) === "image" && <div className="media-image-controls"><button type="button" className="zoom-button" title="Diminuir zoom" onClick={() => setImageZoomPercent((value) => Math.max(25, value - 10))}>−</button><input aria-label="Zoom da imagem" type="range" min="25" max="300" step="5" value={imageZoomPercent} onChange={(event) => setImageZoomPercent(Number(event.currentTarget.value))}/><strong>{imageZoomPercent}%</strong><button type="button" className="zoom-button" title="Aumentar zoom" onClick={() => setImageZoomPercent((value) => Math.min(300, value + 10))}>＋</button><button type="button" className="zoom-fit-button" onClick={() => { setImageZoomPercent(100); setImageFitMode("fit"); }}>Ajustar</button><button type="button" className={`zoom-fit-button ${imageFitMode === "fill" ? "selected" : ""}`} onClick={() => setImageFitMode((value) => value === "fit" ? "fill" : "fit")}>{imageFitMode === "fill" ? "Preencher" : "Caber"}</button></div>}<button className="secondary-button media-download-button" onClick={() => void downloadAttachment(mediaViewer)}>Baixar</button><button className="page-close-button" onClick={() => setMediaViewer(null)} aria-label="Fechar visualizador">×</button></div></header><div className={`media-viewer-stage ${getAttachmentPreviewKind(mediaViewer) === "image" ? "image-viewer-stage" : ""}`}>{getAttachmentPreviewKind(mediaViewer) === "image" && <div className="image-viewer-viewport"><img src={getAttachmentUrl(mediaViewer)} alt={mediaViewer.name} style={{ transform: `scale(${imageZoomPercent / 100})`, objectFit: imageFitMode === "fill" ? "cover" : "contain" }} /></div>}{getAttachmentPreviewKind(mediaViewer) === "video" && <MediaVideoPlayer src={getAttachmentUrl(mediaViewer)} name={mediaViewer.name} mimeType={mediaViewer.mimeType} onDownload={() => void downloadAttachment(mediaViewer)}/>}{getAttachmentPreviewKind(mediaViewer) === "audio" && <div className="audio-viewer-content"><div className="audio-viewer-art">♫</div><h2>{mediaViewer.name}</h2><p>Reprodução de áudio</p><audio src={getAttachmentUrl(mediaViewer)} controls preload="metadata"/></div>}</div></section></div>}
    </div>
  );
}

export default App;
