export interface ChatAttachment {
  id: string;
  name: string;
  url: string;
  size: number;
  mimeType: string;
}

export interface ChatMessageReaction {
  emoji: string;
  userIds: string[];
}

export interface ChatMessageReply {
  messageId: string;
  author: string;
  content: string;
}

export interface ChatMessage {
  id: string;
  channelId: string;
  content: string;
  author: string;
  createdAt: string;
  editedAt?: string;
  attachments?: ChatAttachment[];
  senderId?: string;
  replyTo?: ChatMessageReply;
  reactions?: ChatMessageReaction[];
}

export interface SendMessagePayload {
  channelId: string;
  content: string;
  attachments?: ChatAttachment[];
  displayName?: string;
  replyToMessageId?: string;
}

export interface DesktopDisplaySource {
  id: string;
  name: string;
  kind?: "screen" | "window";
  thumbnail: string;
  displayId: string;
}

export interface DesktopBridge {
  platform: string;
  appVersion: string;
  writeClipboardText?(value: string): Promise<boolean>;
  getDisplaySources(): Promise<DesktopDisplaySource[]>;
  selectDisplaySource(sourceId: string): Promise<boolean>;
}

declare global {
  interface Window {
    desktop: DesktopBridge;
  }
}

export const DEFAULT_CHANNEL_ID: string;
export const MAX_MESSAGE_LENGTH: number;
export const MAX_ATTACHMENTS: number;
export const MAX_FILE_SIZE_BYTES: number;
