import dotenv from "dotenv";
import nodemailer from "nodemailer";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { Pool, type PoolClient } from "pg";
import { Server as SocketServer, type Socket } from "socket.io";
import {
  MAX_ATTACHMENTS,
  MAX_FILE_SIZE_BYTES,
  MAX_MESSAGE_LENGTH,
  type ChatAttachment,
  type ChatMessage,
  type SendMessagePayload
} from "@projeto-chat/shared";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
// Em desenvolvimento, lê apps/server/.env. Em Docker, as variáveis vêm do env_file.
dotenv.config({ path: path.resolve(moduleDirectory, "../.env"), quiet: true });

const app = express();
if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);
const httpServer = createServer(app);
const port = Number(process.env.PORT ?? 3001);
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(moduleDirectory, "../../..", "storage");
const uploadDir = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(dataDir, "uploads");
const databasePath = path.join(dataDir, "database.json");

// Conexão de diagnóstico com o Supabase. Nesta etapa ela NÃO substitui o JSON:
// serve somente para validar a URI antes de iniciar a migração dos dados.
const supabaseDbUrl = process.env.SUPABASE_DB_URL?.trim();
const databaseProvider = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === "postgres" ? "postgres" : "json";
const supabasePool = supabaseDbUrl
  ? new Pool({
      connectionString: supabaseDbUrl,
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000
    })
  : null;

async function verifySupabaseConnection() {
  if (!supabasePool) {
    const message = "SUPABASE_DB_URL não configurada.";
    if (databaseProvider === "postgres") throw new Error(`[Supabase] ${message} DATABASE_PROVIDER=postgres exige uma conexão válida.`);
    console.info(`[Supabase] ${message} O servidor continuará usando database.json.`);
    return;
  }

  try {
    const result = await supabasePool.query<{ database_name: string; schema_name: string }>(
      "select current_database() as database_name, current_schema() as schema_name"
    );
    const databaseName = String(result.rows[0]?.database_name ?? "desconhecido");
    const schemaName = String(result.rows[0]?.schema_name ?? "desconhecido");
    console.info(`[Supabase] Conexão PostgreSQL confirmada (${databaseName}/${schemaName}).`);
    console.info(databaseProvider === "postgres"
      ? "[Supabase] Modo PostgreSQL principal ativado."
      : "[Supabase] Modo de diagnóstico: a persistência do app continua em database.json.");
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : "erro desconhecido";
    const safeMessage = rawMessage.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[URI ocultada]");
    if (databaseProvider === "postgres") throw new Error(`[Supabase] Falha na conexão; inicialização cancelada para evitar usar um banco diferente. ${safeMessage}`);
    console.error("[Supabase] Não foi possível validar a conexão:", safeMessage);
    console.error("[Supabase] O banco JSON continua sendo a fonte de dados.");
  }
}

await mkdir(uploadDir, { recursive: true });


type UserRecord = {
  id: string;
  username: string;
  displayName: string;
  friendCode: string;
  status: "online" | "idle" | "dnd" | "invisible";
  avatarData?: string;
  bio?: string;
  bannerData?: string;
  passwordSalt: string;
  passwordHash: string;
  email?: string;
  emailVerifiedAt?: string;
  emailVerificationTokenHash?: string;
  emailVerificationExpiresAt?: string;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: string;
  createdAt: string;
};
type FriendRelation = { id: string; fromUserId: string; toUserId: string; status: "pending" | "accepted" | "declined"; createdAt: string };
type BlockRelation = { id: string; userId: string; blockedUserId: string; createdAt: string };
type ServerCategory = { id: string; name: string; type: "text" | "voice"; createdAt: string };
type ServerChannel = { id: string; name: string; type: "text" | "voice"; categoryId?: string; topic?: string; status?: string; stageMode?: boolean; temporary?: boolean; createdAt: string };
type ServerPermission = "manage_server" | "manage_channels" | "manage_roles" | "manage_members" | "pin_messages" | "manage_messages" | "manage_voice_status" | "manage_voice_members";
type ServerRole = { id: string; name: string; color: string; permissions: ServerPermission[]; position: number; createdAt: string };
type WorkspaceRecord = { id: string; name: string; description?: string; iconData?: string; bannerData?: string; ownerId: string; inviteCode: string; channelId: string; categories: ServerCategory[]; channels: ServerChannel[]; memberIds: string[]; roles?: ServerRole[]; memberRoleIds?: Record<string, string[]>; voiceStatusPermissionMigrated?: boolean; voiceMembersPermissionMigrated?: boolean; createdAt: string; template?: "friends" | "community" };
type GroupRecord = { id: string; name: string; ownerId: string; channelId: string; voiceChannelId: string; memberIds: string[]; createdAt: string };
type PinnedMessageRecord = { channelId: string; messageId: string; pinnedBy: string; pinnedAt: string };
type StoredSession = { tokenHash: string; userId: string; createdAt: string; expiresAt: string };
type DatabaseState = { users: UserRecord[]; friendRelations: FriendRelation[]; blocks: BlockRelation[]; servers: WorkspaceRecord[]; groups: GroupRecord[]; messages: ChatMessage[]; pinnedMessages: PinnedMessageRecord[]; sessions: StoredSession[] };
type PublicUser = Omit<UserRecord,
  | "passwordSalt" | "passwordHash" | "email" | "emailVerifiedAt"
  | "emailVerificationTokenHash" | "emailVerificationExpiresAt"
  | "passwordResetTokenHash" | "passwordResetExpiresAt"
> & { online: boolean };
type CallInvite = { callId: string; fromUserId: string; fromSocketId: string; toUserId: string; fromDisplayName: string; mode: "audio" | "video"; createdAt: number; accepted: boolean };

type ModerationAuditRecord = { id: string; serverId: string; actorId: string; targetId?: string; action: string; details: string; createdAt: string };
type CallParticipantState = {
  displayName: string;
  userId: string;
  avatarData?: string;
  selfMicrophoneMuted: boolean;
  selfDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  microphoneMuted: boolean;
  deafened: boolean;
  handRaised?: boolean;
  stageSpeaker?: boolean;
};

let database: DatabaseState & { auditLogs?: ModerationAuditRecord[] } = { users: [], friendRelations: [], blocks: [], servers: [], groups: [], messages: [], pinnedMessages: [], sessions: [], auditLogs: [] };
let saveQueue = Promise.resolve();
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const sessions = new Map<string, { userId: string; expiresAt: number }>();
const authAttemptBuckets = new Map<string, { count: number; resetAt: number }>();
const activeSockets = new Map<string, Set<string>>();
const callParticipants = new Map<string, Map<string, CallParticipantState>>();
const callInvites = new Map<string, CallInvite>();
const activePrivateCallRooms = new Map<string, Set<string>>();
// Socketes exatos que aceitaram/iniciaram uma chamada privada. Isso evita que
// várias janelas da mesma conta tentem criar peers duplicados e permite limpar
// a chamada caso um dos clientes feche antes de terminar a conexão WebRTC.
const activePrivateCallSockets = new Map<string, Set<string>>();

const SERVER_PERMISSION_KEYS: ServerPermission[] = ["manage_server", "manage_channels", "manage_roles", "manage_members", "pin_messages", "manage_messages", "manage_voice_status", "manage_voice_members"];
const SERVER_PERMISSION_LABELS: Record<ServerPermission, string> = {
  manage_server: "Gerenciar servidor",
  manage_channels: "Gerenciar canais e categorias",
  manage_roles: "Gerenciar cargos",
  manage_members: "Gerenciar membros",
  pin_messages: "Fixar mensagens",
  manage_messages: "Gerenciar mensagens",
  manage_voice_status: "Definir status das salas de voz",
  manage_voice_members: "Gerenciar participantes de voz"
};

function createDefaultServerRoles(serverId: string): ServerRole[] {
  const createdAt = new Date().toISOString();
  return [
    { id: `role_admin_${serverId}`, name: "Administrador", color: "#e7a34b", permissions: [...SERVER_PERMISSION_KEYS], position: 3, createdAt },
    { id: `role_moderator_${serverId}`, name: "Moderador", color: "#65b8e8", permissions: ["pin_messages", "manage_messages", "manage_voice_status", "manage_voice_members"], position: 2, createdAt },
    { id: `role_member_${serverId}`, name: "Membro", color: "#aab2c0", permissions: ["pin_messages", "manage_voice_status"], position: 1, createdAt }
  ];
}

function ensureServerRoles(server: WorkspaceRecord) {
  if (!Array.isArray(server.roles) || server.roles.length === 0) server.roles = createDefaultServerRoles(server.id);
  if (!server.memberRoleIds || typeof server.memberRoleIds !== "object") server.memberRoleIds = {};
  const memberRole = server.roles.find((role) => role.id === `role_member_${server.id}`) ?? server.roles.find((role) => role.name.toLowerCase() === "membro") ?? server.roles[server.roles.length - 1];

  // Migração única: membros antigos recebem a permissão de definir status de voz.
  // Depois disso, o dono continua podendo remover a permissão no editor de cargos.
  if (!server.voiceStatusPermissionMigrated) {
    if (memberRole && !memberRole.permissions.includes("manage_voice_status")) memberRole.permissions.push("manage_voice_status");
    for (const memberId of server.memberIds) {
      if (memberId === server.ownerId) continue;
      if (!Array.isArray(server.memberRoleIds[memberId]) || server.memberRoleIds[memberId].length === 0) {
        server.memberRoleIds[memberId] = memberRole ? [memberRole.id] : [];
      }
    }
    server.voiceStatusPermissionMigrated = true;
  }

  // Migração única: cargos padrão de moderação recebem controle de participantes de voz.
  // O proprietário pode remover essa permissão posteriormente no editor de cargos.
  if (!server.voiceMembersPermissionMigrated) {
    const moderatorRole = server.roles.find((role) => role.id === `role_moderator_${server.id}`)
      ?? server.roles.find((role) => role.name.toLocaleLowerCase("pt-BR") === "moderador");
    if (moderatorRole && !moderatorRole.permissions.includes("manage_voice_members")) moderatorRole.permissions.push("manage_voice_members");
    server.voiceMembersPermissionMigrated = true;
  }

  for (const memberId of server.memberIds) {
    if (memberId === server.ownerId) continue;
    if (!Array.isArray(server.memberRoleIds[memberId])) server.memberRoleIds[memberId] = memberRole ? [memberRole.id] : [];
  }
  for (const memberId of Object.keys(server.memberRoleIds)) {
    if (!server.memberIds.includes(memberId)) delete server.memberRoleIds[memberId];
    else server.memberRoleIds[memberId] = server.memberRoleIds[memberId].filter((roleId) => server.roles!.some((role) => role.id === roleId));
  }
}

function getServerPermissions(server: WorkspaceRecord, userId: string): ServerPermission[] {
  if (server.ownerId === userId) return [...SERVER_PERMISSION_KEYS];
  ensureServerRoles(server);
  const roleIds = server.memberRoleIds?.[userId] ?? [];
  const permissions = new Set<ServerPermission>();
  for (const role of server.roles ?? []) {
    if (roleIds.includes(role.id)) role.permissions.forEach((permission) => permissions.add(permission));
  }
  return [...permissions];
}

function hasServerPermission(server: WorkspaceRecord, userId: string, permission: ServerPermission) {
  return server.ownerId === userId || getServerPermissions(server, userId).includes(permission);
}

function highestServerRolePosition(server: WorkspaceRecord, userId: string): number {
  if (server.ownerId === userId) return Number.POSITIVE_INFINITY;
  ensureServerRoles(server);
  const roleIds = server.memberRoleIds?.[userId] ?? [];
  return Math.max(0, ...(server.roles ?? []).filter((role) => roleIds.includes(role.id)).map((role) => role.position));
}

function canManageMemberRoleAssignments(server: WorkspaceRecord, actorId: string, targetId: string, roleIds: string[]): boolean {
  if (server.ownerId === actorId) return true;
  const actorPosition = highestServerRolePosition(server, actorId);
  const targetPosition = highestServerRolePosition(server, targetId);
  if (targetPosition > actorPosition) return false;
  return roleIds.every((roleId) => {
    const role = server.roles?.find((item) => item.id === roleId);
    return Boolean(role && role.position <= actorPosition);
  });
}

function canManageRoleDefinition(server: WorkspaceRecord, actorId: string, role: ServerRole): boolean {
  return server.ownerId === actorId || role.position <= highestServerRolePosition(server, actorId);
}

function findServerVoiceRoom(channelId: string): WorkspaceRecord | undefined {
  return database.servers.find((server) => server.channels.some((channel) => channel.id === channelId && channel.type === "voice"));
}

function canModerateVoiceMember(server: WorkspaceRecord, actorId: string, targetId: string): boolean {
  if (actorId === targetId || !server.memberIds.includes(actorId) || !server.memberIds.includes(targetId)) return false;
  if (server.ownerId === actorId) return true;
  if (server.ownerId === targetId || !hasServerPermission(server, actorId, "manage_voice_members")) return false;
  return highestServerRolePosition(server, actorId) > highestServerRolePosition(server, targetId);
}

function refreshCallParticipantMediaState(participant: CallParticipantState) {
  participant.microphoneMuted = participant.selfMicrophoneMuted || participant.serverMuted || participant.serverDeafened;
  participant.deafened = participant.selfDeafened || participant.serverDeafened;
}

function callParticipantSummary(peerId: string, participant: CallParticipantState) {
  const user = getUser(participant.userId);
  return {
    peerId,
    userId: participant.userId,
    displayName: participant.displayName,
    avatarData: participant.avatarData,
    username: user?.username,
    friendCode: user?.friendCode,
    microphoneMuted: participant.microphoneMuted,
    deafened: participant.deafened,
    serverMuted: participant.serverMuted,
    serverDeafened: participant.serverDeafened,
    handRaised: participant.handRaised === true,
    stageSpeaker: participant.stageSpeaker !== false
  };
}

function appendServerAuditLog(server: WorkspaceRecord, actorId: string, action: string, details: string, targetId?: string) {
  const logs = database.auditLogs ?? (database.auditLogs = []);
  logs.unshift({ id: randomUUID(), serverId: server.id, actorId, ...(targetId ? { targetId } : {}), action: cleanText(action, 60), details: cleanText(details, 240), createdAt: new Date().toISOString() });
  if (logs.length > 500) logs.length = 500;
}

function isStageVoiceChannel(channelId: string): boolean {
  return Boolean(findServerVoiceRoom(channelId)?.channels.find((channel) => channel.id === channelId)?.stageMode);
}

function cleanServerPermissions(value: unknown): ServerPermission[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is ServerPermission => typeof item === "string" && SERVER_PERMISSION_KEYS.includes(item as ServerPermission)))];
}

type PgRow = Record<string, any>;

function pgDate(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error("O Supabase retornou uma data inválida.");
  return date.toISOString();
}

function pgOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function pgJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return value as T;
}

async function loadDatabaseFromSupabase(): Promise<DatabaseState & { auditLogs: ModerationAuditRecord[] }> {
  if (!supabasePool) throw new Error("SUPABASE_DB_URL não está configurada.");

  const read = async (table: string): Promise<PgRow[]> => {
    const result = await supabasePool!.query(`select * from public.${table}`);
    return result.rows as PgRow[];
  };

  // Read the normalized tables in a fixed order. The Express process remains
  // the only writer in this first PostgreSQL-backed release.
  const userRows = await read("pc_users");
  const serverRows = await read("pc_servers");
  const memberRows = await read("pc_server_members");
  const categoryRows = await read("pc_server_categories");
  const channelRows = await read("pc_server_channels");
  const roleRows = await read("pc_server_roles");
  const memberRoleRows = await read("pc_server_member_roles");
  const groupRows = await read("pc_groups");
  const groupMemberRows = await read("pc_group_members");
  const friendRows = await read("pc_friend_relations");
  const blockRows = await read("pc_blocks");
  const messageRows = await read("pc_messages");
  const pinRows = await read("pc_pinned_messages");
  const sessionRows = await read("pc_sessions");
  const auditRows = await read("pc_moderation_audit_logs");

  const users: UserRecord[] = userRows.map((row) => ({
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    friendCode: String(row.friend_code),
    status: row.status === "idle" || row.status === "dnd" || row.status === "invisible" ? row.status : "online",
    ...(pgOptionalString(row.avatar_data) ? { avatarData: String(row.avatar_data) } : {}),
    ...(pgOptionalString(row.bio) ? { bio: String(row.bio) } : {}),
    ...(pgOptionalString(row.banner_data) ? { bannerData: String(row.banner_data) } : {}),
    passwordSalt: String(row.password_salt),
    passwordHash: String(row.password_hash),
    ...(pgOptionalString(row.email) ? { email: String(row.email) } : {}),
    ...(row.email_verified_at ? { emailVerifiedAt: pgDate(row.email_verified_at) } : {}),
    ...(pgOptionalString(row.email_verification_token_hash) ? { emailVerificationTokenHash: String(row.email_verification_token_hash) } : {}),
    ...(row.email_verification_expires_at ? { emailVerificationExpiresAt: pgDate(row.email_verification_expires_at) } : {}),
    ...(pgOptionalString(row.password_reset_token_hash) ? { passwordResetTokenHash: String(row.password_reset_token_hash) } : {}),
    ...(row.password_reset_expires_at ? { passwordResetExpiresAt: pgDate(row.password_reset_expires_at) } : {}),
    createdAt: pgDate(row.created_at)
  }));

  const servers: WorkspaceRecord[] = serverRows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    ...(pgOptionalString(row.icon_data) ? { iconData: String(row.icon_data) } : {}),
    ...(pgOptionalString(row.banner_data) ? { bannerData: String(row.banner_data) } : {}),
    ownerId: String(row.owner_id),
    inviteCode: String(row.invite_code),
    channelId: String(row.default_channel_id),
    categories: [],
    channels: [],
    memberIds: [],
    roles: [],
    memberRoleIds: {},
    voiceStatusPermissionMigrated: row.voice_status_permission_migrated === true,
    voiceMembersPermissionMigrated: row.voice_members_permission_migrated === true,
    createdAt: pgDate(row.created_at),
    template: row.template === "friends" ? "friends" : "community"
  }));
  const serverById = new Map(servers.map((server) => [server.id, server]));

  for (const row of memberRows) {
    const server = serverById.get(String(row.server_id));
    if (server && !server.memberIds.includes(String(row.user_id))) server.memberIds.push(String(row.user_id));
  }
  for (const row of categoryRows) {
    const server = serverById.get(String(row.server_id));
    if (server) server.categories.push({
      id: String(row.id), name: String(row.name), type: row.type === "voice" ? "voice" : "text", createdAt: pgDate(row.created_at)
    });
  }
  for (const row of channelRows) {
    const server = serverById.get(String(row.server_id));
    if (!server) continue;
    server.channels.push({
      id: String(row.id), name: String(row.name), type: row.type === "voice" ? "voice" : "text",
      ...(pgOptionalString(row.category_id) ? { categoryId: String(row.category_id) } : {}),
      ...(pgOptionalString(row.topic) ? { topic: String(row.topic) } : {}),
      ...(pgOptionalString(row.status) ? { status: String(row.status) } : {}),
      ...(typeof row.stage_mode === "boolean" ? { stageMode: row.stage_mode } : {}),
      ...(typeof row.temporary === "boolean" ? { temporary: row.temporary } : {}),
      createdAt: pgDate(row.created_at)
    });
  }
  for (const row of roleRows) {
    const server = serverById.get(String(row.server_id));
    if (!server) continue;
    server.roles!.push({
      id: String(row.id), name: String(row.name), color: String(row.color),
      permissions: Array.isArray(row.permissions) ? row.permissions.filter((value: unknown): value is ServerPermission => typeof value === "string" && SERVER_PERMISSION_KEYS.includes(value as ServerPermission)) : [],
      position: Number(row.position) || 0, createdAt: pgDate(row.created_at)
    });
  }
  for (const row of memberRoleRows) {
    const server = serverById.get(String(row.server_id));
    if (!server) continue;
    const memberId = String(row.user_id);
    const assigned = server.memberRoleIds![memberId] ?? (server.memberRoleIds![memberId] = []);
    const roleId = String(row.role_id);
    if (!assigned.includes(roleId)) assigned.push(roleId);
  }
  for (const server of servers) ensureServerRoles(server);

  const groups: GroupRecord[] = groupRows.map((row) => ({
    id: String(row.id), name: String(row.name), ownerId: String(row.owner_id),
    channelId: String(row.channel_id), voiceChannelId: String(row.voice_channel_id), memberIds: [], createdAt: pgDate(row.created_at)
  }));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  for (const row of groupMemberRows) {
    const group = groupById.get(String(row.group_id));
    if (group && !group.memberIds.includes(String(row.user_id))) group.memberIds.push(String(row.user_id));
  }

  const messages: ChatMessage[] = messageRows.map((row) => {
    const message: ChatMessage = {
      id: String(row.id), channelId: String(row.channel_id), content: String(row.content ?? ""),
      author: String(row.author), createdAt: pgDate(row.created_at),
      attachments: pgJson<ChatAttachment[]>(row.attachments, []),
      reactions: pgJson<NonNullable<ChatMessage["reactions"]>>(row.reactions, [])
    };
    if (row.sender_id) message.senderId = String(row.sender_id);
    if (row.edited_at) message.editedAt = pgDate(row.edited_at);
    if (row.reply_to) message.replyTo = pgJson<NonNullable<ChatMessage["replyTo"]>>(row.reply_to, { messageId: "", author: "", content: "" });
    return message;
  });

  return {
    users,
    friendRelations: friendRows.map((row) => ({
      id: String(row.id), fromUserId: String(row.from_user_id), toUserId: String(row.to_user_id),
      status: row.status === "accepted" || row.status === "declined" ? row.status : "pending", createdAt: pgDate(row.created_at)
    })),
    blocks: blockRows.map((row) => ({
      id: String(row.id), userId: String(row.user_id), blockedUserId: String(row.blocked_user_id), createdAt: pgDate(row.created_at)
    })),
    servers,
    groups,
    messages,
    pinnedMessages: pinRows.map((row) => ({
      channelId: String(row.channel_id), messageId: String(row.message_id), pinnedBy: String(row.pinned_by), pinnedAt: pgDate(row.pinned_at)
    })),
    sessions: sessionRows.map((row) => ({
      tokenHash: String(row.token_hash), userId: String(row.user_id), createdAt: pgDate(row.created_at), expiresAt: pgDate(row.expires_at)
    })),
    auditLogs: auditRows.map((row) => ({
      id: String(row.id), serverId: String(row.server_id), actorId: String(row.actor_id),
      ...(row.target_id ? { targetId: String(row.target_id) } : {}), action: String(row.action),
      details: String(row.details ?? ""), createdAt: pgDate(row.created_at)
    }))
  };
}

async function insertMany(
  client: PoolClient,
  table: string,
  columns: string[],
  rows: unknown[][],
  jsonColumns: string[] = [],
  conflictClause = ""
): Promise<void> {
  if (rows.length === 0) return;
  const jsonSet = new Set(jsonColumns);
  // Stay well below PostgreSQL's 65,535 bind-parameter limit even as message
  // history grows. The adapter is still intended for a single API instance.
  const chunkSize = Math.max(1, Math.floor(50_000 / columns.length));
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => `(${row.map((value, index) => {
      values.push(value);
      const placeholder = `$${values.length}`;
      return jsonSet.has(columns[index]) ? `${placeholder}::jsonb` : placeholder;
    }).join(", ")})`);
    await client.query(
      `insert into public.${table} (${columns.join(", ")}) values ${tuples.join(", ")} ${conflictClause}`,
      values
    );
  }
}

async function persistDatabaseToSupabase(snapshot: DatabaseState & { auditLogs?: ModerationAuditRecord[] }): Promise<void> {
  if (!supabasePool) throw new Error("Supabase não configurado para persistência PostgreSQL.");
  const client = await supabasePool.connect();
  try {
    await client.query("begin");

    // This first adapter rewrites the small application snapshot atomically.
    // The original JSON file is kept as a local recovery mirror. Keep one API
    // process only until row-level writes are introduced for horizontal scale.
    await client.query("delete from public.pc_pinned_messages");
    await client.query("delete from public.pc_server_member_roles");
    await client.query("delete from public.pc_server_members");
    await client.query("delete from public.pc_group_members");
    await client.query("delete from public.pc_friend_relations");
    await client.query("delete from public.pc_blocks");
    await client.query("delete from public.pc_sessions");
    await client.query("delete from public.pc_moderation_audit_logs");
    await client.query("delete from public.pc_server_roles");
    await client.query("delete from public.pc_server_channels");
    await client.query("delete from public.pc_server_categories");
    await client.query("delete from public.pc_groups");

    const users = snapshot.users.map((user) => [
      user.id, user.username, user.displayName, user.friendCode, user.status,
      user.avatarData ?? null, user.bio ?? null, user.bannerData ?? null,
      user.passwordSalt, user.passwordHash, user.email ?? null, user.emailVerifiedAt ?? null,
      user.emailVerificationTokenHash ?? null, user.emailVerificationExpiresAt ?? null,
      user.passwordResetTokenHash ?? null, user.passwordResetExpiresAt ?? null, user.createdAt
    ]);
    await insertMany(client, "pc_users",
      ["id", "username", "display_name", "friend_code", "status", "avatar_data", "bio", "banner_data", "password_salt", "password_hash", "email", "email_verified_at", "email_verification_token_hash", "email_verification_expires_at", "password_reset_token_hash", "password_reset_expires_at", "created_at"],
      users, [],
      `on conflict (id) do update set username = excluded.username, display_name = excluded.display_name, friend_code = excluded.friend_code, status = excluded.status, avatar_data = excluded.avatar_data, bio = excluded.bio, banner_data = excluded.banner_data, password_salt = excluded.password_salt, password_hash = excluded.password_hash, email = excluded.email, email_verified_at = excluded.email_verified_at, email_verification_token_hash = excluded.email_verification_token_hash, email_verification_expires_at = excluded.email_verification_expires_at, password_reset_token_hash = excluded.password_reset_token_hash, password_reset_expires_at = excluded.password_reset_expires_at, created_at = excluded.created_at`
    );

    const servers = snapshot.servers.map((server) => [
      server.id, server.name, server.description ?? "", server.iconData ?? null, server.bannerData ?? null,
      server.ownerId, server.inviteCode, server.channelId, server.template ?? "community", server.createdAt,
      server.voiceStatusPermissionMigrated === true, server.voiceMembersPermissionMigrated === true
    ]);
    await insertMany(client, "pc_servers",
      ["id", "name", "description", "icon_data", "banner_data", "owner_id", "invite_code", "default_channel_id", "template", "created_at", "voice_status_permission_migrated", "voice_members_permission_migrated"],
      servers, [],
      `on conflict (id) do update set name = excluded.name, description = excluded.description, icon_data = excluded.icon_data, banner_data = excluded.banner_data, owner_id = excluded.owner_id, invite_code = excluded.invite_code, default_channel_id = excluded.default_channel_id, template = excluded.template, created_at = excluded.created_at, voice_status_permission_migrated = excluded.voice_status_permission_migrated, voice_members_permission_migrated = excluded.voice_members_permission_migrated`
    );

    const serverMembers: unknown[][] = [];
    const categories: unknown[][] = [];
    const channels: unknown[][] = [];
    const roles: unknown[][] = [];
    const memberRoles: unknown[][] = [];
    const invites: unknown[][] = [];
    for (const server of snapshot.servers) {
      const joinedAt = server.createdAt;
      const memberIds = [...new Set([server.ownerId, ...(server.memberIds ?? [])])];
      for (const memberId of memberIds) serverMembers.push([server.id, memberId, joinedAt]);
      for (const category of server.categories ?? []) categories.push([category.id, server.id, category.name, category.type, category.createdAt || joinedAt]);
      for (const channel of server.channels ?? []) channels.push([
        channel.id, server.id, channel.name, channel.type, channel.categoryId ?? null,
        channel.topic ?? null, channel.status ?? null, typeof channel.stageMode === "boolean" ? channel.stageMode : null,
        typeof channel.temporary === "boolean" ? channel.temporary : null, channel.createdAt || joinedAt
      ]);
      for (const role of server.roles ?? []) roles.push([role.id, server.id, role.name, role.color, role.permissions, role.position, role.createdAt || joinedAt]);
      for (const [memberId, roleIds] of Object.entries(server.memberRoleIds ?? {})) {
        for (const roleId of roleIds) memberRoles.push([server.id, memberId, roleId, joinedAt]);
      }
      invites.push([server.inviteCode, server.id, server.ownerId, joinedAt, null, null, 0, null]);
    }
    await insertMany(client, "pc_server_members", ["server_id", "user_id", "joined_at"], serverMembers);
    await insertMany(client, "pc_server_categories", ["id", "server_id", "name", "type", "created_at"], categories);
    await insertMany(client, "pc_server_channels", ["id", "server_id", "name", "type", "category_id", "topic", "status", "stage_mode", "temporary", "created_at"], channels);
    await insertMany(client, "pc_server_roles", ["id", "server_id", "name", "color", "permissions", "position", "created_at"], roles);
    await insertMany(client, "pc_server_member_roles", ["server_id", "user_id", "role_id", "assigned_at"], memberRoles);

    await insertMany(client, "pc_groups",
      ["id", "name", "owner_id", "channel_id", "voice_channel_id", "created_at"],
      snapshot.groups.map((group) => [group.id, group.name, group.ownerId, group.channelId, group.voiceChannelId, group.createdAt])
    );
    await insertMany(client, "pc_group_members", ["group_id", "user_id", "joined_at"],
      snapshot.groups.flatMap((group) => [...new Set([group.ownerId, ...(group.memberIds ?? [])])].map((memberId) => [group.id, memberId, group.createdAt]))
    );
    await insertMany(client, "pc_friend_relations", ["id", "from_user_id", "to_user_id", "status", "created_at"],
      snapshot.friendRelations.map((relation) => [relation.id, relation.fromUserId, relation.toUserId, relation.status, relation.createdAt])
    );
    await insertMany(client, "pc_blocks", ["id", "user_id", "blocked_user_id", "created_at"],
      snapshot.blocks.map((block) => [block.id, block.userId, block.blockedUserId, block.createdAt])
    );
    await insertMany(client, "pc_messages",
      ["id", "channel_id", "content", "author", "sender_id", "created_at", "edited_at", "attachments", "reply_to", "reactions"],
      snapshot.messages.map((message) => [message.id, message.channelId, message.content, message.author, message.senderId ?? null, message.createdAt, message.editedAt ?? null, JSON.stringify(message.attachments ?? []), message.replyTo ? JSON.stringify(message.replyTo) : null, JSON.stringify(message.reactions ?? [])]),
      ["attachments", "reply_to", "reactions"],
      `on conflict (id) do update set channel_id = excluded.channel_id, content = excluded.content, author = excluded.author, sender_id = excluded.sender_id, created_at = excluded.created_at, edited_at = excluded.edited_at, attachments = excluded.attachments, reply_to = excluded.reply_to, reactions = excluded.reactions`
    );
    const retainedMessageIds = snapshot.messages.map((message) => message.id);
    if (retainedMessageIds.length > 0) {
      await client.query("delete from public.pc_messages where not (id = any($1::uuid[]))", [retainedMessageIds]);
    } else {
      await client.query("delete from public.pc_messages");
    }
    const retainedServerIds = snapshot.servers.map((server) => server.id);
    if (retainedServerIds.length > 0) {
      await client.query("delete from public.pc_servers where not (id = any($1::uuid[]))", [retainedServerIds]);
    } else {
      await client.query("delete from public.pc_servers");
    }
    await insertMany(client, "pc_pinned_messages", ["channel_id", "message_id", "pinned_by", "pinned_at"],
      snapshot.pinnedMessages.map((pin) => [pin.channelId, pin.messageId, pin.pinnedBy, pin.pinnedAt])
    );
    await insertMany(client, "pc_sessions", ["token_hash", "user_id", "created_at", "expires_at"],
      snapshot.sessions.map((session) => [session.tokenHash, session.userId, session.createdAt, session.expiresAt])
    );
    await insertMany(client, "pc_moderation_audit_logs", ["id", "server_id", "actor_id", "target_id", "action", "details", "created_at"],
      (snapshot.auditLogs ?? []).map((log) => [log.id, log.serverId, log.actorId, log.targetId ?? null, log.action, log.details, log.createdAt])
    );
    await insertMany(client, "pc_server_invites", ["code", "server_id", "created_by", "created_at", "expires_at", "max_uses", "uses", "revoked_at"], invites, [], "on conflict (code) do nothing");

    await client.query("commit");
  } catch (error) {
    try { await client.query("rollback"); } catch { /* preserve the original error */ }
    const message = error instanceof Error ? error.message : "erro desconhecido";
    throw new Error(`Falha ao salvar o estado no Supabase; a transação foi revertida. ${message}`);
  } finally {
    client.release();
  }
}

async function loadDatabase() {
  if (databaseProvider === "postgres") {
    if (!supabasePool) throw new Error("DATABASE_PROVIDER=postgres exige SUPABASE_DB_URL configurada.");
    database = await loadDatabaseFromSupabase();
    console.info(`[Supabase] Estado carregado: ${database.users.length} usuários, ${database.servers.length} servidores e ${database.messages.length} mensagens.`);
  } else {
    try {
      const raw = await readFile(databasePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DatabaseState>;
      const loadedServers = Array.isArray(parsed.servers) ? parsed.servers : [];
      const needsVoiceStatusRoleMigration = loadedServers.some((server) => !(server as WorkspaceRecord).voiceStatusPermissionMigrated);
      database = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        friendRelations: Array.isArray(parsed.friendRelations) ? parsed.friendRelations : [],
        blocks: Array.isArray((parsed as Partial<DatabaseState>).blocks) ? (parsed as Partial<DatabaseState>).blocks! : [],
        servers: loadedServers.filter((server) => {
          const legacy = server as WorkspaceRecord;
          return legacy.id !== "server-community" && !(legacy.ownerId === "system" && legacy.name === "Comunidade inicial");
        }).map((server) => {
          const legacy = server as WorkspaceRecord;
          const existingChannels = Array.isArray(legacy.channels) ? legacy.channels : [];
          const channels = existingChannels.length ? existingChannels : [
            { id: legacy.channelId, name: "geral", type: "text" as const, createdAt: legacy.createdAt },
            { id: `voice_${legacy.id.replace(/-/g, "")}`, name: "Sala de voz", type: "voice" as const, createdAt: legacy.createdAt }
          ];
          const categories = Array.isArray(legacy.categories) && legacy.categories.length ? legacy.categories : [
            { id: `category_text_${legacy.id.replace(/-/g, "")}`, name: "Canais de texto", type: "text" as const, createdAt: legacy.createdAt },
            { id: `category_voice_${legacy.id.replace(/-/g, "")}`, name: "Canais de voz", type: "voice" as const, createdAt: legacy.createdAt }
          ];
          const normalizedChannels = channels.map((channel) => ({
            ...channel,
            categoryId: channel.categoryId && categories.some((category) => category.id === channel.categoryId)
              ? channel.categoryId
              : categories.find((category) => category.type === channel.type)?.id
          }));
          const normalized: WorkspaceRecord = {
            ...legacy,
            description: legacy.description ?? "",
            iconData: legacy.iconData,
            bannerData: legacy.bannerData,
            categories,
            channels: normalizedChannels,
            roles: Array.isArray(legacy.roles) && legacy.roles.length ? legacy.roles : createDefaultServerRoles(legacy.id),
            memberRoleIds: legacy.memberRoleIds && typeof legacy.memberRoleIds === "object" ? legacy.memberRoleIds : {}
          };
          ensureServerRoles(normalized);
          return normalized;
        }),
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages.filter((message) => message.channelId !== "geral") : [],
        pinnedMessages: Array.isArray((parsed as Partial<DatabaseState>).pinnedMessages) ? (parsed as Partial<DatabaseState>).pinnedMessages! : [],
        sessions: Array.isArray((parsed as Partial<DatabaseState>).sessions) ? (parsed as Partial<DatabaseState>).sessions! : [],
        auditLogs: Array.isArray((parsed as { auditLogs?: ModerationAuditRecord[] }).auditLogs) ? (parsed as { auditLogs: ModerationAuditRecord[] }).auditLogs : []
      };
      if (needsVoiceStatusRoleMigration) console.info("[Database] Permissões antigas de voz serão normalizadas.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Banco JSON não pôde ser lido: ${error instanceof Error ? error.message : "erro desconhecido"}`);
      console.info("[Database] database.json ainda não existe; iniciando banco local vazio.");
    }
  }

  const now = Date.now();
  database.sessions = database.sessions.filter((session) => {
    const expiresAt = Date.parse(session.expiresAt);
    const valid = typeof session.tokenHash === "string" && /^[a-f0-9]{64}$/i.test(session.tokenHash)
      && typeof session.userId === "string" && Boolean(getUser(session.userId))
      && Number.isFinite(expiresAt) && expiresAt > now;
    if (valid) sessions.set(session.tokenHash, { userId: session.userId, expiresAt });
    return valid;
  });
  await persistDatabase();
}

function persistDatabase(): Promise<void> {
  const snapshot = JSON.stringify(database, null, 2);
  // Recover the queue after a transient failure so later requests can retry.
  saveQueue = saveQueue.catch(() => undefined).then(async () => {
    if (databaseProvider === "postgres") {
      // PostgreSQL is authoritative in this mode. If it fails, do not report a
      // successful write and do not fall back silently to the JSON file.
      await persistDatabaseToSupabase(database);
    }
    const temporaryPath = `${databasePath}.tmp`;
    try {
      await writeFile(temporaryPath, snapshot, "utf8");
      await rename(temporaryPath, databasePath);
    } catch (error) {
      if (databaseProvider !== "postgres") throw error;
      console.warn("[Supabase] Dados confirmados no PostgreSQL, mas o espelho JSON local não pôde ser atualizado.");
    }
  });
  return saveQueue;
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, maxLength) : "";
}

function getUser(userId: string | undefined) {
  return userId ? database.users.find((user) => user.id === userId) : undefined;
}

function isOnline(userId: string) {
  const user = getUser(userId);
  return Boolean(user && user.status !== "invisible" && (activeSockets.get(userId)?.size ?? 0) > 0);
}

function publicUser(user: UserRecord): PublicUser {
  const {
    passwordHash: _passwordHash,
    passwordSalt: _passwordSalt,
    email: _email,
    emailVerifiedAt: _emailVerifiedAt,
    emailVerificationTokenHash: _emailVerificationTokenHash,
    emailVerificationExpiresAt: _emailVerificationExpiresAt,
    passwordResetTokenHash: _passwordResetTokenHash,
    passwordResetExpiresAt: _passwordResetExpiresAt,
    ...safe
  } = user;
  return { ...safe, online: isOnline(user.id) };
}

function findServerChannel(channelId: string) {
  return database.servers.find((server) => server.channels.some((channel) => channel.id === channelId && channel.type === "text"));
}

function isMemberOfChannel(userId: string, channelId: string) {
  const server = findServerChannel(channelId);
  return Boolean(server && server.memberIds.includes(userId));
}

function getGroup(groupId: string | undefined) {
  return groupId ? database.groups.find((group) => group.id === groupId) : undefined;
}

function isGroupMember(userId: string, groupId: string) {
  return Boolean(getGroup(groupId)?.memberIds.includes(userId));
}

type ConversationAccess =
  | { kind: "server"; server: WorkspaceRecord }
  | { kind: "group"; group: GroupRecord }
  | { kind: "dm"; peerId: string };

function getConversationAccess(userId: string, channelId: string): ConversationAccess | null {
  const server = findServerChannel(channelId);
  if (server?.memberIds.includes(userId)) return { kind: "server", server };

  const group = database.groups.find((item) => item.channelId === channelId && item.memberIds.includes(userId));
  if (group) return { kind: "group", group };

  const relation = database.friendRelations.find((item) => {
    if (item.status !== "accepted") return false;
    if (item.fromUserId !== userId && item.toUserId !== userId) return false;
    return directMessageChannelId(item.fromUserId, item.toUserId) === channelId && areFriends(item.fromUserId, item.toUserId);
  });
  if (relation) return { kind: "dm", peerId: relation.fromUserId === userId ? relation.toUserId : relation.fromUserId };
  return null;
}

function canManagePinnedMessages(userId: string, access: ConversationAccess) {
  // Em DMs e grupos, participantes podem fixar. Em servidores, a permissão é configurável por cargo.
  return access.kind !== "server" || hasServerPermission(access.server, userId, "pin_messages");
}

function isSocketInConversation(socket: Socket, access: ConversationAccess, channelId: string) {
  if (access.kind === "server") return socket.data.textChannelId === channelId;
  if (access.kind === "group") return socket.data.groupRoom === `group:${access.group.id}`;
  return socket.data.dmRoom === `dm:${channelId}`;
}

function resolveReplyReference(channelId: string, messageId: unknown) {
  if (typeof messageId !== "string" || !messageId.trim()) return undefined;
  const original = database.messages.find((message) => message.id === messageId && message.channelId === channelId);
  if (!original) return undefined;
  return {
    messageId: original.id,
    author: original.author.slice(0, 80),
    content: (original.content || original.attachments?.map((item) => item.name).join(", ") || "Anexo").slice(0, 240)
  };
}

function emitConversationMessageEvent(channelId: string, event: string, payload: unknown) {
  const server = findServerChannel(channelId);
  if (server) {
    io.to(channelId).emit(event, payload);
    return;
  }
  const group = database.groups.find((item) => item.channelId === channelId);
  if (group) {
    io.to(`group:${group.id}`).emit(event, payload);
    return;
  }
  io.to(`dm:${channelId}`).emit(event, payload);
}

function emitPinnedMessagesUpdated(channelId: string) {
  const server = findServerChannel(channelId);
  if (server) {
    io.to(`server:${server.id}`).emit("pins:update", { channelId });
    return;
  }
  const group = database.groups.find((item) => item.channelId === channelId);
  if (group) {
    io.to(`group:${group.id}`).emit("pins:update", { channelId });
    return;
  }
  io.to(`dm:${channelId}`).emit("pins:update", { channelId });
}

function publicGroup(group: GroupRecord) {
  return {
    id: group.id,
    name: group.name,
    ownerId: group.ownerId,
    channelId: group.channelId,
    voiceChannelId: group.voiceChannelId,
    createdAt: group.createdAt,
    memberCount: group.memberIds.length,
    members: group.memberIds.map((id) => getUser(id)).filter((user): user is UserRecord => Boolean(user)).map(publicUser)
  };
}

function publicServer(server: WorkspaceRecord, userId: string) {
  return {
    id: server.id,
    name: server.name,
    description: server.description ?? "",
    iconData: server.iconData,
    bannerData: server.bannerData,
    inviteCode: server.inviteCode,
    channelId: server.channelId,
    categories: server.categories ?? [],
    channels: server.channels,
    ownerId: server.ownerId,
    roles: server.roles ?? [],
    currentUserRoleIds: server.memberRoleIds?.[userId] ?? [],
    currentUserPermissions: getServerPermissions(server, userId),
    isOwner: server.ownerId === userId,
    memberCount: server.memberIds.length,
    template: server.template ?? "community"
  };
}

function normalizeUsername(value: unknown) {
  return cleanText(value, 24).toLowerCase().replace(/[^a-z0-9_]/g, "");
}

function normalizeEmail(value: unknown) {
  return cleanText(value, 254).toLowerCase();
}

function isValidEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function accountEmailConfiguration() {
  const provider = process.env.EMAIL_PROVIDER?.trim().toLowerCase() || "resend";
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const gmailUser = process.env.GMAIL_SMTP_USER?.trim() ?? "";
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "") ?? "";
  const googleAppsScriptUrl = process.env.GOOGLE_APPS_SCRIPT_URL?.trim() ?? "";
  const googleAppsScriptKey = process.env.GOOGLE_APPS_SCRIPT_KEY?.trim() ?? "";
  const from = process.env.EMAIL_FROM?.trim() ?? "";
  const fromAddress = from.match(/<([^<>]+)>/)?.[1]?.trim() ?? from;
  const webAppUrl = process.env.WEB_APP_URL?.trim().replace(/\/+$/, "") ?? "";
  let secureWebAppUrl = false;
  try {
    const parsed = new URL(webAppUrl);
    secureWebAppUrl = parsed.protocol === "https:" || (process.env.NODE_ENV !== "production" && parsed.protocol === "http:");
  } catch {
    secureWebAppUrl = false;
  }
  let validGoogleAppsScriptUrl = false;
  try {
    const parsed = new URL(googleAppsScriptUrl);
    validGoogleAppsScriptUrl =
      parsed.protocol === "https:" &&
      parsed.hostname === "script.google.com" &&
      /^\/macros\/s\/[^/]+\/exec\/?$/.test(parsed.pathname);
  } catch {
    validGoogleAppsScriptUrl = false;
  }
  const providerReady = provider === "resend"
    ? Boolean(apiKey)
    : provider === "gmail"
      ? Boolean(gmailUser && gmailAppPassword && fromAddress.toLowerCase() === gmailUser.toLowerCase())
      : provider === "apps_script"
        ? Boolean(validGoogleAppsScriptUrl && googleAppsScriptKey)
        : false;
  return {
    provider,
    apiKey,
    gmailUser,
    gmailAppPassword,
    googleAppsScriptUrl,
    googleAppsScriptKey,
    from,
    webAppUrl,
    ready: Boolean(providerReady && (provider === "apps_script" || from) && webAppUrl && secureWebAppUrl)
  };
}

function accountActionUrl(pathname: string, token: string) {
  const config = accountEmailConfiguration();
  const baseUrl = config.webAppUrl || (process.env.NODE_ENV === "production" ? "" : "http://localhost:5180");
  if (!baseUrl) throw new Error("Configure WEB_APP_URL para gerar links de conta.");
  // Use a raiz do site e query params para funcionar em hospedagens estáticas
  // que não fazem fallback automático de /verify-email e /reset-password.
  const url = new URL("/", `${baseUrl}/`);
  url.searchParams.set("action", pathname.includes("reset-password") ? "reset-password" : "verify-email");
  url.searchParams.set("token", token);
  return url.toString();
}

async function sendAccountEmail(to: string, subject: string, text: string, html: string) {
  const config = accountEmailConfiguration();
  if (!config.ready) throw new Error("Serviço de e-mail não configurado.");

  if (config.provider === "gmail") {
    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 587,
      secure: false,
      requireTLS: true,
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 12_000,
      auth: { user: config.gmailUser, pass: config.gmailAppPassword }
    });
    try {
      await transporter.sendMail({ from: config.from, to, subject, text, html });
    } catch (error: unknown) {
      const smtpError = error as {
        code?: unknown;
        command?: unknown;
        responseCode?: unknown;
      };
      console.error("[email] Gmail SMTP recusou o envio:", {
        code: typeof smtpError.code === "string" ? smtpError.code : "UNKNOWN",
        command: typeof smtpError.command === "string" ? smtpError.command : "UNKNOWN",
        responseCode: typeof smtpError.responseCode === "number" ? smtpError.responseCode : null
      });
      throw new Error("Não foi possível enviar o e-mail agora.");
    } finally {
      transporter.close();
    }
    return;
  }

  if (config.provider === "apps_script") {
    let responseStatus = 0;
    let responseContentType = "";
    let responseText = "";

    try {
      const appsScriptResponse = await fetch(config.googleAppsScriptUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "follow",
        body: JSON.stringify({
          key: config.googleAppsScriptKey,
          to,
          subject,
          text,
          html
        }),
        signal: AbortSignal.timeout(30_000)
      });

      responseStatus = appsScriptResponse.status;
      responseContentType = appsScriptResponse.headers.get("content-type") ?? "";
      responseText = await appsScriptResponse.text();
    } catch (error: unknown) {
      const errorName = error instanceof Error ? error.name : "Unknown";
      console.error("[email] Falha de conexão com o Google Apps Script:", { error: errorName });
      throw new Error("Não foi possível enviar o e-mail agora.");
    }

    let result: { ok?: boolean; error?: string };
    try {
      result = JSON.parse(responseText) as { ok?: boolean; error?: string };
    } catch {
      console.error("[email] Resposta inválida do Google Apps Script:", {
        httpStatus: responseStatus,
        contentType: responseContentType
      });
      throw new Error("Não foi possível enviar o e-mail agora.");
    }

    if (responseStatus < 200 || responseStatus >= 300 || result.ok !== true) {
      console.error("[email] Google Apps Script recusou o envio:", {
        httpStatus: responseStatus,
        error: typeof result.error === "string" ? result.error.slice(0, 200) : "Unknown"
      });
      throw new Error("Não foi possível enviar o e-mail agora.");
    }

    console.info("[email] Google Apps Script confirmou o envio.", {
      recipientDomain: to.split("@")[1]?.toLowerCase() ?? "unknown"
    });
    return;
  }

  if (config.provider !== "resend") throw new Error("Provedor de e-mail inválido.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "projeto-chat/0.23.0"
    },
    body: JSON.stringify({ from: config.from, to: [to], subject, text, html }),
    signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) {
    console.error(`[email] Resend recusou o envio (HTTP ${response.status}).`);
    throw new Error("Não foi possível enviar o e-mail agora.");
  }
}

function createAccountEmailHtml(title: string, message: string, actionLabel: string, actionUrl: string) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeLabel = escapeHtml(actionLabel);
  const safeUrl = escapeHtml(actionUrl);
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;padding:32px 12px;background:#0b1020;color:#f3f5ff;font:16px Arial,sans-serif"><main style="max-width:520px;margin:auto;padding:32px;border:1px solid #27324b;border-radius:18px;background:#131b2d"><div style="font-size:13px;font-weight:700;letter-spacing:2px;color:#a89dff">PROJETO CHAT</div><h1 style="font-size:25px;margin:24px 0 12px">${safeTitle}</h1><p style="color:#b3bfd4;line-height:1.7">${safeMessage}</p><p style="margin:28px 0"><a href="${safeUrl}" style="display:inline-block;padding:14px 20px;border-radius:10px;background:#8176f5;color:#fff;text-decoration:none;font-weight:700">${safeLabel}</a></p><p style="font-size:12px;line-height:1.6;color:#8794aa">Se você não solicitou esta ação, ignore esta mensagem. Nunca compartilhe este link.</p></main></body></html>`;
}

function createFriendCode(username: string) {
  let code = "";
  do {
    code = `${username.toUpperCase()}#${Math.floor(1000 + Math.random() * 9000)}`;
  } while (database.users.some((user) => user.friendCode === code));
  return code;
}

function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString("hex");
}

function checkPassword(user: UserRecord, password: string) {
  const candidate = Buffer.from(hashPassword(password, user.passwordSalt), "hex");
  const expected = Buffer.from(user.passwordHash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function createSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(token);
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + SESSION_TTL_MS);
  const record: StoredSession = { tokenHash, userId, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
  database.sessions = (database.sessions ?? []).filter((item) => Date.parse(item.expiresAt) > Date.now());
  database.sessions.push(record);
  sessions.set(tokenHash, { userId, expiresAt: expiresAt.getTime() });
  return token;
}

function sessionUserId(token: string) {
  if (!token) return undefined;
  const tokenHash = hashSessionToken(token);
  const session = sessions.get(tokenHash);
  if (!session) return undefined;
  if (session.expiresAt <= Date.now() || !getUser(session.userId)) {
    sessions.delete(tokenHash);
    database.sessions = (database.sessions ?? []).filter((item) => item.tokenHash !== tokenHash);
    return undefined;
  }
  return session.userId;
}

function requireAuth(request: Request, response: Response, next: NextFunction) {
  const authorization = request.header("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const tokenHash = token ? hashSessionToken(token) : "";
  const userId = sessionUserId(token);
  if (!userId) {
    response.status(401).json({ error: "Sua sessão expirou. Entre novamente." });
    return;
  }
  (request as Request & { userId: string; sessionTokenHash: string }).userId = userId;
  (request as Request & { userId: string; sessionTokenHash: string }).sessionTokenHash = tokenHash;
  next();
}

function allowAuthAttempt(request: Request, response: Response) {
  const key = request.ip || request.socket.remoteAddress || "unknown";
  const now = Date.now();
  let bucket = authAttemptBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 15 * 60 * 1000 };
    authAttemptBuckets.set(key, bucket);
  }
  if (bucket.count >= 20) {
    response.setHeader("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
    response.status(429).json({ error: "Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente." });
    return false;
  }
  bucket.count += 1;
  if (authAttemptBuckets.size > 1000) {
    for (const [address, item] of authAttemptBuckets) if (item.resetAt <= now) authAttemptBuckets.delete(address);
  }
  return true;
}

function requestUser(request: Request) {
  return getUser((request as Request & { userId?: string }).userId);
}

function friendPairExists(firstId: string, secondId: string, status?: FriendRelation["status"]) {
  return database.friendRelations.find((relation) =>
    ((relation.fromUserId === firstId && relation.toUserId === secondId) || (relation.fromUserId === secondId && relation.toUserId === firstId))
    && (!status || relation.status === status)
  );
}

function directMessageChannelId(firstId: string, secondId: string) {
  const pair = [firstId, secondId].sort().join(":");
  return `dm_${pair.replace(":", "_")}`;
}

function isBlockedBetween(firstId: string, secondId: string) {
  return database.blocks.some((block) => (block.userId === firstId && block.blockedUserId === secondId) || (block.userId === secondId && block.blockedUserId === firstId));
}

function areFriends(firstId: string, secondId: string) {
  return firstId !== secondId && !isBlockedBetween(firstId, secondId) && friendPairExists(firstId, secondId, "accepted") !== undefined;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_request, _file, callback) => callback(null, uploadDir),
    filename: (_request, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase().slice(0, 12);
      callback(null, `${randomUUID()}${extension}`);
    }
  }),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: MAX_ATTACHMENTS },
  fileFilter: (_request, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const blocked = new Set([".exe", ".msi", ".msp", ".com", ".scr", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta", ".dll", ".sys", ".reg", ".lnk", ".jar", ".sh", ".app", ".dmg", ".html", ".htm", ".svg", ".url"]);
    if (blocked.has(extension)) return callback(new Error("Este tipo de arquivo não pode ser enviado por segurança."));
    callback(null, true);
  }
});

// O cliente pode rodar em Electron, Vite local ou em outro computador da rede privada.
// Em produção, CORS_ALLOWED_ORIGINS pode limitar o acesso web aos domínios
// publicados. O Electron empacotado usa origem "null", que permanece permitida.
const configuredCorsOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "")
  .split(",").map((origin) => origin.trim()).filter(Boolean);
const corsOrigin = (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
  const allowed = !origin || origin === "null" || configuredCorsOrigins.length === 0
    || configuredCorsOrigins.includes("*") || configuredCorsOrigins.includes(origin);
  callback(allowed ? null : new Error("Origem não autorizada pelo CORS."), allowed);
};
const corsOptions = {
  origin: corsOrigin,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept"],
  exposedHeaders: ["Content-Disposition", "Content-Length"],
  maxAge: 600,
  optionsSuccessStatus: 204
};
app.use(cors(corsOptions));
app.use(express.json({ limit: "4mb" }));
app.use("/uploads", express.static(uploadDir, {
  dotfiles: "deny", index: false, maxAge: "1h",
  setHeaders(response, filePath) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    const extension = path.extname(filePath).toLowerCase();
    const previewableExtensions = new Set([
      ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif",
      ".mp3", ".wav", ".ogg", ".oga", ".m4a", ".aac", ".weba",
      ".mp4", ".webm", ".ogv"
    ]);
    response.setHeader("Content-Disposition", previewableExtensions.has(extension) ? "inline" : "attachment");
  }
}));

app.get("/health", (_request, response) => response.json({ status: "ok", service: "projeto-chat-server", timestamp: new Date().toISOString() }));

app.post("/api/auth/register", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const username = normalizeUsername(request.body?.username);
  const email = normalizeEmail(request.body?.email);
  const displayName = cleanText(request.body?.displayName || request.body?.username, 32);
  const password = typeof request.body?.password === "string" ? request.body.password : "";

  if (username.length < 3 || username.length > 20) return response.status(400).json({ error: "O usuário precisa ter de 3 a 20 caracteres (letras, números ou _)." });
  if (!isValidEmail(email)) return response.status(400).json({ error: "Informe um endereço de e-mail válido." });
  if (password.length < 8 || password.length > 128) return response.status(400).json({ error: "A senha precisa ter entre 8 e 128 caracteres." });
  const emailConfig = accountEmailConfiguration();
  const developmentMode = process.env.NODE_ENV !== "production";

  // If a previous registration created this account but its email was never
  // confirmed, let the owner request a fresh verification link by retrying
  // registration instead of getting stuck on the duplicate-email error.
  const existingEmailUser = database.users.find((user) => user.email === email);
  if (existingEmailUser) {
    if (existingEmailUser.emailVerifiedAt) {
      return response.status(409).json({ error: "Esse endereço de e-mail já está cadastrado." });
    }
    if (!checkPassword(existingEmailUser, password)) {
      return response.status(401).json({ error: "Já existe uma conta aguardando confirmação para este e-mail. Use a senha original do cadastro para reenviar o link." });
    }
    if (!emailConfig.ready && !developmentMode) {
      return response.status(503).json({ error: "O serviço de confirmação de e-mail ainda não está configurado. Tente novamente mais tarde." });
    }

    const previousTokenHash = existingEmailUser.emailVerificationTokenHash;
    const previousTokenExpiry = existingEmailUser.emailVerificationExpiresAt;
    const verificationToken = randomBytes(32).toString("hex");
    const verificationTokenHash = hashSessionToken(verificationToken);
    const verificationUrl = accountActionUrl("/verify-email", verificationToken);
    existingEmailUser.emailVerificationTokenHash = verificationTokenHash;
    existingEmailUser.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await persistDatabase();

    if (emailConfig.ready) {
      try {
        await sendAccountEmail(
          email,
          "Novo link de confirmação — Projeto Chat",
          `Confirme seu e-mail acessando: ${verificationUrl}\n\nO link expira em 24 horas.`,
          createAccountEmailHtml("Confirme seu e-mail", "Solicitaram um novo link para confirmar seu endereço.", "Confirmar e-mail", verificationUrl)
        );
      } catch {
        if (existingEmailUser.emailVerificationTokenHash === verificationTokenHash) {
          if (previousTokenHash) existingEmailUser.emailVerificationTokenHash = previousTokenHash;
          else delete existingEmailUser.emailVerificationTokenHash;
          if (previousTokenExpiry) existingEmailUser.emailVerificationExpiresAt = previousTokenExpiry;
          else delete existingEmailUser.emailVerificationExpiresAt;
          await persistDatabase();
        }
        return response.status(502).json({ error: "Não foi possível enviar o e-mail de confirmação. Tente novamente em alguns minutos." });
      }
    }

    return response.status(200).json({
      requiresEmailVerification: true,
      message: "Já existe uma conta aguardando confirmação para este e-mail. Enviamos um novo link de confirmação.",
      ...(developmentMode && !emailConfig.ready ? { developmentVerificationUrl: verificationUrl } : {})
    });
  }

  if (database.users.some((user) => user.username === username)) return response.status(409).json({ error: "Esse nome de usuário já está em uso." });
  if (!emailConfig.ready && !developmentMode) {
    return response.status(503).json({ error: "O serviço de confirmação de e-mail ainda não está configurado. Tente novamente mais tarde." });
  }

  const verificationToken = randomBytes(32).toString("hex");
  const verificationUrl = accountActionUrl("/verify-email", verificationToken);
  const passwordSalt = randomBytes(16).toString("hex");
  const user: UserRecord = {
    id: randomUUID(), username, email, displayName: displayName || username,
    friendCode: createFriendCode(username), status: "online",
    passwordSalt, passwordHash: hashPassword(password, passwordSalt),
    emailVerificationTokenHash: hashSessionToken(verificationToken),
    emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString()
  };

  database.users.push(user);
  await persistDatabase();
  if (emailConfig.ready) {
    try {
      await sendAccountEmail(
        email,
        "Confirme seu e-mail — Projeto Chat",
        `Olá, ${user.displayName}!\n\nConfirme seu endereço de e-mail acessando: ${verificationUrl}\n\nO link expira em 24 horas.`,
        createAccountEmailHtml("Confirme seu e-mail", `Olá, ${user.displayName}! Confirme seu endereço para ativar sua conta.`, "Confirmar e-mail", verificationUrl)
      );
    } catch {
      database.users = database.users.filter((item) => item.id !== user.id);
      await persistDatabase();
      return response.status(502).json({ error: "Não foi possível enviar o e-mail de confirmação. Tente novamente em alguns minutos." });
    }
  }
  response.status(201).json({
    requiresEmailVerification: true,
    message: "Conta criada! Enviamos um link de confirmação para seu e-mail.",
    ...(developmentMode && !emailConfig.ready ? { developmentVerificationUrl: verificationUrl } : {})
  });
});

app.post("/api/auth/login", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const identifier = cleanText(request.body?.identifier ?? request.body?.username, 254).toLowerCase();
  const lookup = identifier.includes("@") ? normalizeEmail(identifier) : normalizeUsername(identifier);
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  const user = database.users.find((item) => identifier.includes("@") ? item.email === lookup : item.username === lookup);
  if (!user || !checkPassword(user, password)) return response.status(401).json({ error: "Usuário, e-mail ou senha incorretos." });
  if (user.email && !user.emailVerifiedAt) {
    return response.status(403).json({ code: "EMAIL_NOT_VERIFIED", error: "Seu e-mail ainda não foi confirmado. Confira sua caixa de entrada ou solicite outro link de confirmação." });
  }
  const token = createSession(user.id);
  await persistDatabase();
  response.json({ token, user: publicUser(user) });
});

app.post("/api/auth/verify-email", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const tokenValue = cleanText(request.body?.token, 128);
  if (!/^[a-f0-9]{64}$/i.test(tokenValue)) return response.status(400).json({ error: "Link de confirmação inválido ou incompleto." });
  const tokenHash = hashSessionToken(tokenValue);
  const user = database.users.find((item) => item.emailVerificationTokenHash === tokenHash);
  const verificationExpiry = user?.emailVerificationExpiresAt ? Date.parse(user.emailVerificationExpiresAt) : Number.NaN;
  if (!user || !Number.isFinite(verificationExpiry) || verificationExpiry <= Date.now()) {
    return response.status(400).json({ error: "Este link de confirmação expirou ou já foi utilizado. Solicite outro link." });
  }
  user.emailVerifiedAt = new Date().toISOString();
  delete user.emailVerificationTokenHash;
  delete user.emailVerificationExpiresAt;
  const sessionToken = createSession(user.id);
  await persistDatabase();
  response.json({ token: sessionToken, user: publicUser(user), message: "E-mail confirmado! Sua conta está pronta." });
});

app.post("/api/auth/resend-verification", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const email = normalizeEmail(request.body?.email);
  if (!isValidEmail(email)) return response.status(400).json({ error: "Informe um endereço de e-mail válido." });
  const emailConfig = accountEmailConfiguration();
  const developmentMode = process.env.NODE_ENV !== "production";
  if (!emailConfig.ready && !developmentMode) return response.status(503).json({ error: "O serviço de e-mail ainda não está configurado." });
  const genericMessage = "Se existir uma conta pendente para esse endereço, enviaremos um novo link de confirmação.";
  const user = database.users.find((item) => item.email === email && !item.emailVerifiedAt);
  console.info("[email] Reenvio de confirmação solicitado.", {
    recipientDomain: email.split("@")[1]?.toLowerCase() ?? "unknown",
    pendingAccountFound: Boolean(user)
  });
  if (!user) return response.json({ ok: true, message: genericMessage });

  const verificationToken = randomBytes(32).toString("hex");
  const verificationTokenHash = hashSessionToken(verificationToken);
  const verificationUrl = accountActionUrl("/verify-email", verificationToken);
  user.emailVerificationTokenHash = verificationTokenHash;
  user.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await persistDatabase();
  if (emailConfig.ready) {
    try {
      await sendAccountEmail(
        email,
        "Novo link de confirmação — Projeto Chat",
        `Confirme seu e-mail acessando: ${verificationUrl}\n\nO link expira em 24 horas.`,
        createAccountEmailHtml("Confirme seu e-mail", "Solicitaram um novo link para confirmar seu endereço.", "Confirmar e-mail", verificationUrl)
      );
    } catch {
      if (user.emailVerificationTokenHash === verificationTokenHash) {
        delete user.emailVerificationTokenHash;
        delete user.emailVerificationExpiresAt;
        await persistDatabase();
      }
      console.error("[email] Falha ao enviar link de confirmação.");
    }
  }
  response.json({ ok: true, message: genericMessage, ...(developmentMode && !emailConfig.ready ? { developmentVerificationUrl: verificationUrl } : {}) });
});

app.post("/api/auth/password/forgot", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const email = normalizeEmail(request.body?.email);
  if (!isValidEmail(email)) return response.status(400).json({ error: "Informe um endereço de e-mail válido." });
  const emailConfig = accountEmailConfiguration();
  const developmentMode = process.env.NODE_ENV !== "production";
  if (!emailConfig.ready && !developmentMode) return response.status(503).json({ error: "O serviço de e-mail ainda não está configurado." });

  const genericMessage = "Se existir uma conta confirmada para esse endereço, enviaremos instruções para redefinir a senha.";
  const user = database.users.find((item) => item.email === email && Boolean(item.emailVerifiedAt));
  if (!user) return response.json({ ok: true, message: genericMessage });

  const resetToken = randomBytes(32).toString("hex");
  const resetTokenHash = hashSessionToken(resetToken);
  const resetUrl = accountActionUrl("/reset-password", resetToken);
  user.passwordResetTokenHash = resetTokenHash;
  user.passwordResetExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await persistDatabase();
  if (emailConfig.ready) {
    try {
      await sendAccountEmail(
        email,
        "Redefinição de senha — Projeto Chat",
        `Recebemos uma solicitação para redefinir sua senha. Acesse: ${resetUrl}\n\nO link expira em 1 hora. Se não foi você, ignore este e-mail.`,
        createAccountEmailHtml("Redefina sua senha", "Recebemos uma solicitação para alterar a senha da sua conta.", "Criar nova senha", resetUrl)
      );
    } catch {
      if (user.passwordResetTokenHash === resetTokenHash) {
        delete user.passwordResetTokenHash;
        delete user.passwordResetExpiresAt;
        await persistDatabase();
      }
      console.error("[email] Falha ao enviar link de redefinição de senha.");
    }
  }
  response.json({ ok: true, message: genericMessage, ...(developmentMode && !emailConfig.ready ? { developmentResetUrl: resetUrl } : {}) });
});

app.post("/api/auth/password/reset", async (request, response) => {
  if (!allowAuthAttempt(request, response)) return;
  const resetToken = cleanText(request.body?.token, 128);
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (!/^[a-f0-9]{64}$/i.test(resetToken)) return response.status(400).json({ error: "Link de redefinição inválido ou incompleto." });
  if (password.length < 8 || password.length > 128) return response.status(400).json({ error: "A nova senha precisa ter entre 8 e 128 caracteres." });
  const resetHash = hashSessionToken(resetToken);
  const user = database.users.find((item) => item.passwordResetTokenHash === resetHash);
  const resetExpiry = user?.passwordResetExpiresAt ? Date.parse(user.passwordResetExpiresAt) : Number.NaN;
  if (!user || !Number.isFinite(resetExpiry) || resetExpiry <= Date.now()) {
    return response.status(400).json({ error: "Este link de redefinição expirou ou já foi utilizado. Solicite outro." });
  }

  const passwordSalt = randomBytes(16).toString("hex");
  user.passwordSalt = passwordSalt;
  user.passwordHash = hashPassword(password, passwordSalt);
  delete user.passwordResetTokenHash;
  delete user.passwordResetExpiresAt;
  for (const [tokenHash, session] of sessions.entries()) {
    if (session.userId === user.id) sessions.delete(tokenHash);
  }
  database.sessions = (database.sessions ?? []).filter((session) => session.userId !== user.id);
  const sessionToken = createSession(user.id);
  await persistDatabase();
  response.json({ token: sessionToken, user: publicUser(user), message: "Senha alterada com sucesso." });
});

app.get("/api/health", (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json({
    ok: true,
    service: "projeto-chat-central",
    version: "0.23.0",
    database: { provider: databaseProvider, connected: databaseProvider !== "postgres" || Boolean(supabasePool) },
    features: { accounts: true, emailVerification: true, passwordRecovery: true, persistentSessions: true, inviteLinks: true, webRtcSignaling: true },
    rtc: { stun: true, turn: Boolean(process.env.TURN_SHARED_SECRET && process.env.TURN_URLS) },
    timestamp: new Date().toISOString()
  });
});

app.get("/api/rtc/ice", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const turnixToken = process.env.TURNIX_API_TOKEN?.trim() ?? "";

  if (turnixToken) {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${turnixToken}`,
        "Content-Type": "application/json"
      };

      const clientIp = request.ip?.trim();
      if (clientIp) headers["X-TURN-CLIENT-IP"] = clientIp;

      const turnixResponse = await fetch("https://turnix.io/api/v1/credentials/ice", {
        method: "POST",
        headers,
        body: JSON.stringify({ ttl: 3600 }),
        signal: AbortSignal.timeout(10000)
      });

      if (!turnixResponse.ok) {
        const status = turnixResponse.status;
        console.error(`[rtc] Turnix retornou HTTP ${status}.`);
        return response.status(status === 429 ? 503 : 502).json({
          error: status === 429
            ? "Limite de uso TURN atingido."
            : "Não foi possível obter credenciais TURN."
        });
      }

      const payload = await turnixResponse.json() as { iceServers?: unknown };

      if (!Array.isArray(payload.iceServers)) {
        throw new Error("Resposta da Turnix sem iceServers.");
      }

      const iceServers = payload.iceServers as Array<Record<string, unknown>>;

      const turnConfigured = iceServers.some((server) => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.some((url: unknown) =>
          typeof url === "string" && /^(turn|turns):/i.test(url.trim())
        );
      });

      if (!turnConfigured) {
        throw new Error("A resposta da Turnix não contém servidor TURN.");
      }

      response.setHeader("Cache-Control", "no-store");
      return response.json({
        iceServers,
        turnConfigured: true,
        credentialTtlSeconds: 3600
      });
    } catch (error) {
      console.error(
        "[rtc] Falha ao obter credenciais Turnix:",
        error instanceof Error ? error.message : "erro desconhecido"
      );
      return response.status(503).json({
        error: "Serviço TURN temporariamente indisponível."
      });
    }
  }

  const stunUrls = (process.env.STUN_URLS || "stun:stun.l.google.com:19302")
    .split(",").map((url) => url.trim()).filter(Boolean);
  const turnUrls = (process.env.TURN_URLS || "").split(",").map((url) => url.trim()).filter(Boolean);
  const sharedSecret = process.env.TURN_SHARED_SECRET?.trim() ?? "";
  const ttlSeconds = Math.max(300, Math.min(24 * 60 * 60, Number(process.env.TURN_CREDENTIAL_TTL_SECONDS ?? 3600) || 3600));
  const iceServers: Array<Record<string, unknown>> = [];

  if (stunUrls.length) iceServers.push({ urls: stunUrls });

  if (turnUrls.length && sharedSecret.length >= 32) {
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    const username = `${expiresAt}:${user.id}`;
    const credential = createHmac("sha1", sharedSecret).update(username).digest("base64");
    iceServers.push({ urls: turnUrls, username, credential, credentialType: "password" });
  }

  response.setHeader("Cache-Control", "no-store");
  response.json({
    iceServers,
    turnConfigured: iceServers.some((server) =>
      Array.isArray(server.urls) &&
      (server.urls as string[]).some((url) => url.startsWith("turn:") || url.startsWith("turns:"))
    ),
    credentialTtlSeconds: ttlSeconds
  });
});
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character] ?? character));
}

app.get("/invite/:code", (request, response) => {
  const code = cleanText(request.params.code, 40).toUpperCase();
  const server = database.servers.find((item) => item.inviteCode.toUpperCase() === code);
  response.setHeader("Cache-Control", "no-store");
  if (!server) return response.status(404).type("html").send("<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><title>Convite inválido</title><body><h1>Convite inválido ou expirado</h1><p>Peça um novo convite ao administrador do servidor.</p></body></html>");
  const safeName = escapeHtml(server.name);
  const appLink = `projetochat://invite?code=${encodeURIComponent(code)}`;
  response.type("html").send(`<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"referrer\" content=\"no-referrer\"><title>Convite · ${safeName}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151820;color:#f2f4f8;font:16px system-ui}main{width:min(440px,calc(100% - 40px));box-sizing:border-box;padding:32px;border:1px solid #343b49;border-radius:20px;background:#202530;text-align:center}h1{font-size:26px;margin:12px 0}p{color:#aeb7c6;line-height:1.5}.code{font:700 24px ui-monospace,monospace;letter-spacing:3px;padding:14px;background:#151a23;border-radius:10px}.button{display:block;margin-top:14px;padding:13px;border-radius:10px;background:#6c7df5;color:white;text-decoration:none;font-weight:700;border:0;width:100%;box-sizing:border-box;cursor:pointer}.secondary{background:#343c4b}</style></head><body><main><div>PROJETO CHAT</div><h1>Você recebeu um convite</h1><p>Entre em <strong>${safeName}</strong> usando sua conta do Projeto Chat.</p><div class=\"code\" id=\"code\">${code}</div><a class=\"button\" href=\"${appLink}\">Abrir no Projeto Chat</a><button class=\"button secondary\" onclick=\"navigator.clipboard.writeText('${code}').then(()=>this.textContent='Código copiado!').catch(()=>{})\">Copiar código</button><p>Se o aplicativo não abrir, copie o código e use a opção “Entrar em um servidor”.</p></main></body></html>`);
});

app.get("/api/me", requireAuth, (request, response) => {
  const user = requestUser(request);
  if (!user) return response.status(404).json({ error: "Conta não encontrada." });
  response.json({ user: publicUser(user) });
});

app.get("/api/users/:userId", requireAuth, (request, response) => {
  const viewer = requestUser(request)!;
  const target = getUser(request.params.userId);
  if (!target) return response.status(404).json({ error: "Conta não encontrada." });
  const sharedServer = database.servers.some((server) => server.memberIds.includes(viewer.id) && server.memberIds.includes(target.id));
  const sharedGroup = database.groups.some((group) => group.memberIds.includes(viewer.id) && group.memberIds.includes(target.id));
  const sharedCall = Array.from(callParticipants.values()).some((participants) =>
    Array.from(participants.values()).some((participant) => participant.userId === viewer.id)
    && Array.from(participants.values()).some((participant) => participant.userId === target.id)
  );
  if (viewer.id !== target.id && !areFriends(viewer.id, target.id) && !sharedServer && !sharedGroup && !sharedCall) {
    return response.status(403).json({ error: "Você precisa compartilhar um servidor, grupo, amizade ou chamada com esta pessoa para ver o perfil." });
  }
  response.json({ user: publicUser(target) });
});

app.post("/api/auth/logout", requireAuth, async (request, response) => {
  const tokenHash = (request as Request & { sessionTokenHash: string }).sessionTokenHash;
  sessions.delete(tokenHash);
  database.sessions = (database.sessions ?? []).filter((item) => item.tokenHash !== tokenHash);
  await persistDatabase();
  response.json({ ok: true });
});

app.patch("/api/profile", requireAuth, async (request, response) => {
  const user = requestUser(request);
  if (!user) return response.status(404).json({ error: "Conta não encontrada." });
  const displayName = cleanText(request.body?.displayName, 32);
  const status = request.body?.status;
  const avatarData = request.body?.avatarData;
  const bio = request.body?.bio;
  const bannerData = request.body?.bannerData;
  if (!displayName) return response.status(400).json({ error: "Informe um nome de exibição." });
  if (!["online", "idle", "dnd", "invisible"].includes(status)) return response.status(400).json({ error: "Status inválido." });
  if (avatarData !== undefined && avatarData !== null && (typeof avatarData !== "string" || avatarData.length > 1_500_000 || !/^data:image\/(png|jpeg|webp);base64,/.test(avatarData))) {
    return response.status(400).json({ error: "A imagem de perfil precisa ser PNG, JPG ou WEBP e ter até aproximadamente 1 MB." });
  }
  if (bio !== undefined && (typeof bio !== "string" || bio.length > 240)) return response.status(400).json({ error: "A descrição pode ter no máximo 240 caracteres." });
  if (bannerData !== undefined && bannerData !== null && (typeof bannerData !== "string" || bannerData.length > 1_500_000 || !/^data:image\/(png|jpeg|webp);base64,/.test(bannerData))) {
    return response.status(400).json({ error: "O banner precisa ser PNG, JPG ou WEBP e ter até aproximadamente 1 MB." });
  }
  user.displayName = displayName;
  user.status = status;
  if (avatarData === null) delete user.avatarData;
  else if (typeof avatarData === "string") user.avatarData = avatarData;
  if (bio !== undefined) user.bio = cleanText(bio, 240);
  if (bannerData === null) delete user.bannerData;
  else if (typeof bannerData === "string") user.bannerData = bannerData;
  await persistDatabase();
  io.emit("profile:update", publicUser(user));
  io.emit("presence:update", { userId: user.id, online: isOnline(user.id) });
  response.json({ user: publicUser(user) });
});

app.get("/api/friends", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const accepted = database.friendRelations.filter((relation) => relation.status === "accepted" && (relation.fromUserId === user.id || relation.toUserId === user.id));
  const friends = accepted.map((relation) => getUser(relation.fromUserId === user.id ? relation.toUserId : relation.fromUserId)).filter((item): item is UserRecord => Boolean(item)).map(publicUser);
  const incoming = database.friendRelations.filter((relation) => relation.status === "pending" && relation.toUserId === user.id).map((relation) => ({ ...relation, user: getUser(relation.fromUserId) ? publicUser(getUser(relation.fromUserId)!) : null }));
  const outgoing = database.friendRelations.filter((relation) => relation.status === "pending" && relation.fromUserId === user.id).map((relation) => ({ ...relation, user: getUser(relation.toUserId) ? publicUser(getUser(relation.toUserId)!) : null }));
  response.json({ friends, incoming, outgoing });
});

app.post("/api/friends/request", requireAuth, async (request, response) => {
  const requester = requestUser(request)!;
  const lookup = cleanText(request.body?.friendCode, 40).toUpperCase();
  const target = database.users.find((user) => user.friendCode.toUpperCase() === lookup || user.username === normalizeUsername(lookup));
  if (!target) return response.status(404).json({ error: "Não encontramos essa conta. Confira o nome ou código." });
  if (target.id === requester.id) return response.status(400).json({ error: "Você não pode adicionar sua própria conta." });
  if (isBlockedBetween(requester.id, target.id)) return response.status(403).json({ error: "Não é possível enviar uma solicitação para esta conta." });
  const existing = friendPairExists(requester.id, target.id);
  if (existing?.status === "accepted") return response.status(409).json({ error: "Vocês já são amigos." });
  if (existing?.status === "pending") {
    if (existing.toUserId === requester.id) {
      existing.status = "accepted";
      await persistDatabase();
      io.to(`user:${target.id}`).emit("friends:update");
      return response.json({ message: "Solicitação recíproca aceita. Vocês agora são amigos." });
    }
    return response.status(409).json({ error: "Já existe uma solicitação pendente." });
  }
  database.friendRelations.push({ id: randomUUID(), fromUserId: requester.id, toUserId: target.id, status: "pending", createdAt: new Date().toISOString() });
  await persistDatabase();
  io.to(`user:${target.id}`).emit("friends:update");
  response.status(201).json({ message: `Solicitação enviada para ${target.displayName}.` });
});

app.post("/api/friends/:requestId/accept", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const relation = database.friendRelations.find((item) => item.id === request.params.requestId && item.toUserId === user.id && item.status === "pending");
  if (!relation) return response.status(404).json({ error: "Solicitação não encontrada." });
  relation.status = "accepted";
  await persistDatabase();
  io.to(`user:${relation.fromUserId}`).emit("friends:update");
  io.to(`user:${relation.toUserId}`).emit("friends:update");
  response.json({ ok: true });
});

app.post("/api/friends/:requestId/decline", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const relation = database.friendRelations.find((item) => item.id === request.params.requestId && item.toUserId === user.id && item.status === "pending");
  if (!relation) return response.status(404).json({ error: "Solicitação não encontrada." });
  relation.status = "declined";
  await persistDatabase();
  io.to(`user:${relation.fromUserId}`).emit("friends:update");
  response.json({ ok: true });
});

app.get("/api/blocks", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const blocked = database.blocks
    .filter((block) => block.userId === user.id)
    .map((block) => getUser(block.blockedUserId))
    .filter((item): item is UserRecord => Boolean(item))
    .map(publicUser);
  response.json({ blocked });
});

app.post("/api/blocks/:targetId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const targetId = cleanText(request.params.targetId, 80);
  const target = getUser(targetId);
  if (!target) return response.status(404).json({ error: "Conta não encontrada." });
  if (target.id === user.id) return response.status(400).json({ error: "Você não pode bloquear a própria conta." });
  if (!database.blocks.some((block) => block.userId === user.id && block.blockedUserId === target.id)) {
    database.blocks.push({ id: randomUUID(), userId: user.id, blockedUserId: target.id, createdAt: new Date().toISOString() });
  }
  // Blocking also removes existing friendship and pending requests in either direction.
  database.friendRelations = database.friendRelations.filter((relation) => !(
    (relation.fromUserId === user.id && relation.toUserId === target.id) ||
    (relation.fromUserId === target.id && relation.toUserId === user.id)
  ));
  // Close any existing private DM room so neither side can continue sending there.
  const dmRoom = `dm:${directMessageChannelId(user.id, target.id)}`;
  io.to(dmRoom).emit("privacy:blocked", { blockerId: user.id, blockedUserId: target.id });
  io.in(dmRoom).socketsLeave(dmRoom);
  // End a direct call that is currently active between these two users.
  for (const [callId, members] of activePrivateCallRooms.entries()) {
    if (members.has(user.id) && members.has(target.id)) {
      io.to(`user:${user.id}`).emit("call:blocked", { callId });
      io.to(`user:${target.id}`).emit("call:blocked", { callId });
      for (const peerId of callParticipants.get(callId)?.keys() ?? []) {
        const peerSocket = io.sockets.sockets.get(peerId);
        if (peerSocket) { delete peerSocket.data.callChannelId; peerSocket.leave(`call:${callId}`); }
      }
      callParticipants.delete(callId);
      activePrivateCallRooms.delete(callId);
      activePrivateCallSockets.delete(callId);
      io.in(`call:${callId}`).socketsLeave(`call:${callId}`);
    }
  }
  for (const [callId, invite] of callInvites.entries()) {
    if ((invite.fromUserId === user.id && invite.toUserId === target.id) || (invite.fromUserId === target.id && invite.toUserId === user.id)) {
      callInvites.delete(callId);
      io.to(invite.fromSocketId).emit("call:cancelled", { callId, reason: "blocked" });
      io.to(`user:${invite.toUserId}`).emit("call:cancelled", { callId, reason: "blocked" });
    }
  }
  await persistDatabase();
  io.to(`user:${user.id}`).emit("friends:update");
  io.to(`user:${target.id}`).emit("friends:update");
  io.to(`user:${user.id}`).emit("blocks:update");
  response.json({ ok: true, message: `${target.displayName} foi bloqueado.` });
});

app.delete("/api/blocks/:targetId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const targetId = cleanText(request.params.targetId, 80);
  const before = database.blocks.length;
  database.blocks = database.blocks.filter((block) => !(block.userId === user.id && block.blockedUserId === targetId));
  if (before !== database.blocks.length) await persistDatabase();
  io.to(`user:${user.id}`).emit("blocks:update");
  response.json({ ok: true });
});

app.get("/api/servers", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  response.json({ servers: database.servers.filter((server) => server.memberIds.includes(user.id)).map((server) => publicServer(server, user.id)) });
});

app.post("/api/servers", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const name = cleanText(request.body?.name, 48);
  if (name.length < 2) return response.status(400).json({ error: "O nome do servidor precisa ter pelo menos 2 caracteres." });
  const template = request.body?.template === "friends" ? "friends" : "community";
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const channelId = `channel_${id.replace(/-/g, "")}`;
  const voiceChannelId = `voice_${id.replace(/-/g, "")}`;
  const textCategoryId = `category_text_${id.replace(/-/g, "")}`;
  const voiceCategoryId = `category_voice_${id.replace(/-/g, "")}`;
  const categories: ServerCategory[] = [
    { id: textCategoryId, name: "Canais de texto", type: "text", createdAt },
    { id: voiceCategoryId, name: "Canais de voz", type: "voice", createdAt }
  ];
  const textChannels: ServerChannel[] = template === "friends"
    ? [{ id: channelId, name: "geral", type: "text", categoryId: textCategoryId, createdAt }]
    : [
        { id: channelId, name: "geral", type: "text", categoryId: textCategoryId, createdAt },
        { id: `channel_announcements_${id.replace(/-/g, "")}`, name: "anúncios", type: "text", categoryId: textCategoryId, createdAt },
        { id: `channel_media_${id.replace(/-/g, "")}`, name: "mídia", type: "text", categoryId: textCategoryId, createdAt }
      ];
  const server: WorkspaceRecord = {
    id, name, description: "", ownerId: user.id, inviteCode: randomBytes(4).toString("hex").toUpperCase(),
    channelId, template, categories,
    channels: [...textChannels, { id: voiceChannelId, name: template === "friends" ? "Voz dos amigos" : "Sala de voz", type: "voice", categoryId: voiceCategoryId, createdAt }],
    memberIds: [user.id], roles: createDefaultServerRoles(id), memberRoleIds: {}, createdAt
  };
  database.servers.push(server);
  await persistDatabase();
  response.status(201).json({ server: publicServer(server, user.id) });
});

app.post("/api/servers/join", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const code = cleanText(request.body?.inviteCode, 40).toUpperCase();
  const server = database.servers.find((item) => item.inviteCode.toUpperCase() === code);
  if (!server) return response.status(404).json({ error: "Convite inválido ou expirado." });
  ensureServerRoles(server);
  if (!server.memberIds.includes(user.id)) server.memberIds.push(user.id);
  const defaultMemberRole = server.roles?.find((role) => role.name.toLowerCase() === "membro") ?? server.roles?.[server.roles.length - 1];
  if (user.id !== server.ownerId && !server.memberRoleIds?.[user.id]) server.memberRoleIds![user.id] = defaultMemberRole ? [defaultMemberRole.id] : [];
  for (const socketId of activeSockets.get(user.id) ?? []) io.sockets.sockets.get(socketId)?.join(`server:${server.id}`);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:members-updated");
  response.json({ server: publicServer(server, user.id) });
});

app.delete("/api/servers/:serverId/leave", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (server.ownerId === user.id && server.memberIds.length > 1) {
    return response.status(409).json({ error: "Você é o dono deste servidor. Transfira a liderança para outra pessoa antes de sair." });
  }
  // Encerra a participação em voz antes de remover o membro do servidor.
  for (const socketId of activeSockets.get(user.id) ?? []) {
    const activeSocket = io.sockets.sockets.get(socketId);
    if (!activeSocket) continue;
    const callChannelId = activeSocket.data.callChannelId as string | undefined;
    if (callChannelId && server.channels.some((channel) => channel.id === callChannelId)) removeFromCall(activeSocket);
    activeSocket.leave(`server:${server.id}`);
  }
  appendServerAuditLog(server, user.id, "member-left", `${user.displayName} saiu do servidor.`);
  if (server.ownerId === user.id && server.memberIds.length === 1) {
    database.servers = database.servers.filter((item) => item.id !== server.id);
    database.messages = database.messages.filter((message) => !server.channels.some((channel) => channel.id === message.channelId));
    database.pinnedMessages = database.pinnedMessages.filter((pin) => !server.channels.some((channel) => channel.id === pin.channelId));
    if (database.auditLogs) database.auditLogs = database.auditLogs.filter((log) => log.serverId !== server.id);
    await persistDatabase();
    return response.json({ removed: true, deleted: true, serverId: server.id });
  }
  server.memberIds = server.memberIds.filter((id) => id !== user.id);
  if (server.memberRoleIds) delete server.memberRoleIds[user.id];
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:members-updated");
  return response.json({ removed: true, deleted: false, serverId: server.id });
});

app.get("/api/servers/:serverId/audit-logs", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (server.ownerId !== user.id && !hasServerPermission(server, user.id, "manage_voice_members") && !hasServerPermission(server, user.id, "manage_server")) {
    return response.status(403).json({ error: "Seu cargo não permite consultar o histórico de moderação." });
  }
  const logs = (database.auditLogs ?? []).filter((entry) => entry.serverId === server.id).slice(0, 100).map((entry) => ({
    ...entry,
    actorName: getUser(entry.actorId)?.displayName ?? "Membro removido",
    targetName: entry.targetId ? getUser(entry.targetId)?.displayName ?? "Membro removido" : undefined
  }));
  response.json({ logs });
});

app.post("/api/servers/:serverId/temp-voice-room", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  const voiceCategory = (server.categories ?? []).find((category) => category.type === "voice");
  if (!voiceCategory) return response.status(409).json({ error: "Este servidor ainda não possui uma categoria de voz." });
  const activeTemporaryRooms = server.channels.filter((channel) => channel.type === "voice" && channel.temporary).length;
  if (activeTemporaryRooms >= 20) return response.status(409).json({ error: "Este servidor já possui muitas salas temporárias abertas." });
  const name = cleanText(request.body?.name, 32) || `Sala de ${user.displayName}`.slice(0, 32);
  const channel: ServerChannel = { id: `voice_temp_${randomUUID().replace(/-/g, "")}`, name, type: "voice", categoryId: voiceCategory.id, temporary: true, createdAt: new Date().toISOString() };
  server.channels.push(channel);
  appendServerAuditLog(server, user.id, "temporary-room-created", `Sala temporária “${name}” criada.`);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.status(201).json({ channel, server: publicServer(server, user.id) });
});

app.patch("/api/servers/:serverId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_server")) return response.status(403).json({ error: "Seu cargo não permite gerenciar as configurações do servidor." });
  if (request.body?.name !== undefined) {
    const name = cleanText(request.body.name, 48);
    if (name.length < 2) return response.status(400).json({ error: "O nome precisa ter pelo menos 2 caracteres." });
    server.name = name;
  }
  if (request.body?.description !== undefined) server.description = cleanText(request.body.description, 240);
  const validateImage = (value: unknown, label: string, maximumLength: number) => {
    if (value === null || value === "") return undefined;
    if (typeof value !== "string" || value.length > maximumLength || !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(value)) {
      throw new Error(`A imagem de ${label} é inválida ou muito grande.`);
    }
    return value;
  };
  try {
    if (request.body?.iconData !== undefined) server.iconData = validateImage(request.body.iconData, "ícone", 900_000);
    if (request.body?.bannerData !== undefined) server.bannerData = validateImage(request.body.bannerData, "banner", 1_500_000);
  } catch (error) { return response.status(400).json({ error: error instanceof Error ? error.message : "Imagem inválida." }); }
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:settings-updated", { serverId: server.id });
  response.json({ server: publicServer(server, user.id) });
});

app.post("/api/servers/:serverId/categories", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite criar categorias." });
  const name = cleanText(request.body?.name, 40);
  const type = request.body?.type === "voice" ? "voice" : request.body?.type === "text" ? "text" : null;
  if (name.length < 2 || !type) return response.status(400).json({ error: "Informe um nome e o tipo da categoria." });
  const category: ServerCategory = { id: `category_${randomUUID().replace(/-/g, "")}`, name, type, createdAt: new Date().toISOString() };
  server.categories ??= [];
  server.categories.push(category);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.status(201).json({ category, server: publicServer(server, user.id) });
});

app.patch("/api/servers/:serverId/categories/:categoryId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite editar categorias." });
  const category = (server.categories ?? []).find((item) => item.id === request.params.categoryId);
  if (!category) return response.status(404).json({ error: "Categoria não encontrada." });
  const name = cleanText(request.body?.name, 40);
  if (name.length < 2) return response.status(400).json({ error: "O nome precisa ter pelo menos 2 caracteres." });
  category.name = name;
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.json({ category, server: publicServer(server, user.id) });
});

app.delete("/api/servers/:serverId/categories/:categoryId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite excluir categorias." });
  const category = (server.categories ?? []).find((item) => item.id === request.params.categoryId);
  if (!category) return response.status(404).json({ error: "Categoria não encontrada." });
  const fallback = (server.categories ?? []).find((item) => item.type === category.type && item.id !== category.id);
  if (!fallback && server.channels.some((channel) => channel.categoryId === category.id)) return response.status(409).json({ error: "Crie outra categoria do mesmo tipo antes de excluir esta." });
  server.channels.forEach((channel) => { if (channel.categoryId === category.id) channel.categoryId = fallback?.id; });
  server.categories = (server.categories ?? []).filter((item) => item.id !== category.id);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.json({ server: publicServer(server, user.id) });
});

app.post("/api/servers/:serverId/channels", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite criar canais." });
  const name = cleanText(request.body?.name, 32);
  const type = request.body?.type === "voice" ? "voice" : request.body?.type === "text" ? "text" : null;
  if (name.length < 2 || !type) return response.status(400).json({ error: "Informe um nome e o tipo do canal." });
  const categories = server.categories ?? [];
  const requestedCategoryId = cleanText(request.body?.categoryId, 100);
  const category = categories.find((item) => item.id === requestedCategoryId && item.type === type)
    ?? categories.find((item) => item.type === type);
  if (!category) return response.status(400).json({ error: "Crie uma categoria deste tipo antes de adicionar um canal." });
  if (server.channels.some((channel) => channel.name.toLowerCase() === name.toLowerCase() && channel.type === type)) {
    return response.status(409).json({ error: "Já existe um canal com esse nome e tipo." });
  }
  const channel: ServerChannel = {
    id: `${type === "voice" ? "voice" : "channel"}_${randomUUID().replace(/-/g, "")}`,
    name, type, categoryId: category.id, createdAt: new Date().toISOString()
  };
  server.channels.push(channel);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.status(201).json({ channel, server: publicServer(server, user.id) });
});

app.patch("/api/servers/:serverId/channels/:channelId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  const wantsToManageChannel = request.body?.name !== undefined || request.body?.topic !== undefined || request.body?.categoryId !== undefined;
  if (wantsToManageChannel && !hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite alterar as configurações deste canal." });
  const channel = server.channels.find((item) => item.id === request.params.channelId);
  if (!channel) return response.status(404).json({ error: "Canal não encontrado." });
  if (request.body?.stageMode !== undefined) {
    if (channel.type !== "voice") return response.status(400).json({ error: "O modo palco só pode ser ativado em canais de voz." });
    if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite alterar o modo desta sala." });
    channel.stageMode = request.body.stageMode === true;
    appendServerAuditLog(server, user.id, "stage-mode-updated", `Modo palco ${channel.stageMode ? "ativado" : "desativado"} em ${channel.name}.`);
  }
  if (request.body?.status !== undefined) {
    if (channel.type !== "voice") return response.status(400).json({ error: "Status só pode ser definido em canais de voz." });
    if (!hasServerPermission(server, user.id, "manage_voice_status")) return response.status(403).json({ error: "Seu cargo não permite definir o status das salas de voz." });
    channel.status = cleanText(request.body.status, 70);
  }
  if (request.body?.topic !== undefined) channel.topic = cleanText(request.body.topic, 160);
  if (request.body?.name !== undefined) {
    const name = cleanText(request.body.name, 32);
    if (name.length < 2) return response.status(400).json({ error: "O nome precisa ter pelo menos 2 caracteres." });
    if (server.channels.some((item) => item.id !== channel.id && item.type === channel.type && item.name.toLowerCase() === name.toLowerCase())) return response.status(409).json({ error: "Já existe um canal com esse nome." });
    channel.name = name;
  }
  if (request.body?.categoryId !== undefined) {
    const requestedCategoryId = typeof request.body.categoryId === "string" ? request.body.categoryId.trim() : "";
    if (!requestedCategoryId) {
      delete channel.categoryId;
    } else {
      const category = (server.categories ?? []).find((item) => item.id === requestedCategoryId && item.type === channel.type);
      if (!category) return response.status(400).json({ error: "Categoria inválida para este tipo de canal." });
      channel.categoryId = category.id;
    }
  }
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.json({ channel, server: publicServer(server, user.id) });
});

app.delete("/api/servers/:serverId/channels/:channelId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_channels")) return response.status(403).json({ error: "Seu cargo não permite excluir canais." });
  const channel = server.channels.find((item) => item.id === request.params.channelId);
  if (!channel) return response.status(404).json({ error: "Canal não encontrado." });
  if (channel.type === "text" && server.channels.filter((item) => item.type === "text").length <= 1) return response.status(409).json({ error: "O servidor precisa manter pelo menos um canal de texto." });
  if (channel.type === "voice") {
    const participants = Array.from(callParticipants.get(channel.id)?.keys() ?? []);
    for (const socketId of participants) {
      const activeSocket = io.sockets.sockets.get(socketId);
      if (activeSocket) removeFromCall(activeSocket);
    }
  } else {
    database.messages = database.messages.filter((message) => message.channelId !== channel.id);
    database.pinnedMessages = database.pinnedMessages.filter((item) => item.channelId !== channel.id);
    if (server.channelId === channel.id) server.channelId = server.channels.find((item) => item.id !== channel.id && item.type === "text")?.id ?? server.channelId;
  }
  server.channels = server.channels.filter((item) => item.id !== channel.id);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
  response.json({ server: publicServer(server, user.id) });
});

app.post("/api/servers/:serverId/roles", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_roles")) return response.status(403).json({ error: "Seu cargo não permite gerenciar cargos." });
  ensureServerRoles(server);
  if ((server.roles ?? []).length >= 25) return response.status(409).json({ error: "Este servidor já tem o limite de 25 cargos." });
  const name = cleanText(request.body?.name, 24);
  const color = /^#[0-9a-fA-F]{6}$/.test(request.body?.color) ? request.body.color : "#aab2c0";
  const requestedPermissions = cleanServerPermissions(request.body?.permissions);
  const privilegedPermissions: ServerPermission[] = ["manage_server", "manage_roles", "manage_members"];
  if (server.ownerId !== user.id && requestedPermissions.some((permission) => privilegedPermissions.includes(permission))) return response.status(403).json({ error: "Somente o dono pode criar cargos com permissões administrativas." });
  if (name.length < 2) return response.status(400).json({ error: "O nome do cargo precisa ter pelo menos 2 caracteres." });
  if (server.roles!.some((role) => role.name.toLowerCase() === name.toLowerCase())) return response.status(409).json({ error: "Já existe um cargo com esse nome." });
  const actorPosition = highestServerRolePosition(server, user.id);
  const nextPosition = server.ownerId === user.id
    ? Math.max(1, ...server.roles!.map((item) => item.position)) + 1
    : Math.max(1, actorPosition);
  const role: ServerRole = { id: `role_${randomUUID().replace(/-/g, "")}`, name, color, permissions: requestedPermissions, position: nextPosition, createdAt: new Date().toISOString() };
  server.roles!.push(role);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:roles-updated", { serverId: server.id });
  response.status(201).json({ role, server: publicServer(server, user.id) });
});

app.patch("/api/servers/:serverId/roles/:roleId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_roles")) return response.status(403).json({ error: "Seu cargo não permite gerenciar cargos." });
  ensureServerRoles(server);
  const role = server.roles!.find((item) => item.id === request.params.roleId);
  if (!role) return response.status(404).json({ error: "Cargo não encontrado." });
  if (!canManageRoleDefinition(server, user.id, role)) return response.status(403).json({ error: "Você só pode editar cargos iguais ou inferiores ao seu cargo mais alto." });
  if (request.body?.name !== undefined) {
    const name = cleanText(request.body.name, 24);
    if (name.length < 2) return response.status(400).json({ error: "O nome do cargo precisa ter pelo menos 2 caracteres." });
    if (server.roles!.some((item) => item.id !== role.id && item.name.toLowerCase() === name.toLowerCase())) return response.status(409).json({ error: "Já existe um cargo com esse nome." });
    role.name = name;
  }
  if (request.body?.color !== undefined) {
    if (typeof request.body.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(request.body.color)) return response.status(400).json({ error: "Cor inválida." });
    role.color = request.body.color;
  }
  if (request.body?.permissions !== undefined) {
    const nextPermissions = cleanServerPermissions(request.body.permissions);
    // Gerentes podem manter permissões administrativas já existentes, mas não ampliá-las.
    const privileged: ServerPermission[] = ["manage_server", "manage_roles", "manage_members"];
    if (server.ownerId !== user.id && nextPermissions.some((permission) => privileged.includes(permission) && !role.permissions.includes(permission))) return response.status(403).json({ error: "Somente o dono pode conceder novas permissões administrativas." });
    role.permissions = nextPermissions;
  }
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:roles-updated", { serverId: server.id });
  response.json({ role, server: publicServer(server, user.id) });
});

app.delete("/api/servers/:serverId/roles/:roleId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_roles")) return response.status(403).json({ error: "Seu cargo não permite gerenciar cargos." });
  ensureServerRoles(server);
  const role = server.roles!.find((item) => item.id === request.params.roleId);
  if (!role) return response.status(404).json({ error: "Cargo não encontrado." });
  if (!canManageRoleDefinition(server, user.id, role)) return response.status(403).json({ error: "Você só pode excluir cargos iguais ou inferiores ao seu cargo mais alto." });
  if (role.permissions.includes("manage_server") || role.permissions.includes("manage_roles")) {
    if (server.ownerId !== user.id) return response.status(403).json({ error: "Somente o dono pode excluir cargos administrativos." });
  }
  server.roles = server.roles!.filter((item) => item.id !== role.id);
  for (const memberId of Object.keys(server.memberRoleIds ?? {})) server.memberRoleIds![memberId] = (server.memberRoleIds![memberId] ?? []).filter((id) => id !== role.id);
  if (role.name.toLowerCase() === "membro" && !server.roles!.some((item) => item.name.toLowerCase() === "membro")) {
    const replacement: ServerRole = { id: `role_member_${server.id}`, name: "Membro", color: "#aab2c0", permissions: ["pin_messages", "manage_voice_status"], position: 1, createdAt: new Date().toISOString() };
    server.roles!.push(replacement);
    for (const memberId of server.memberIds) if (memberId !== server.ownerId && !(server.memberRoleIds![memberId] ?? []).length) server.memberRoleIds![memberId] = [replacement.id];
  }
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:roles-updated", { serverId: server.id });
  response.json({ server: publicServer(server, user.id) });
});

app.put("/api/servers/:serverId/members/:memberId/roles", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (!hasServerPermission(server, user.id, "manage_members")) return response.status(403).json({ error: "Seu cargo não permite gerenciar membros." });
  ensureServerRoles(server);
  const memberId = request.params.memberId;
  if (!server.memberIds.includes(memberId)) return response.status(404).json({ error: "Membro não encontrado." });
  // O proprietário também pode se atribuir cargos para testar sua aparência no servidor.
  // Suas permissões continuam totais e independentes dos cargos, via getServerPermissions().
  const suppliedRoleIds: unknown = request.body?.roleIds;
  const roleIds: string[] = Array.isArray(suppliedRoleIds) ? [...new Set((suppliedRoleIds as unknown[]).filter((id): id is string => typeof id === "string"))] : [];
  const roles = roleIds.map((id) => server.roles!.find((role) => role.id === id)).filter((role): role is ServerRole => Boolean(role));
  if (roles.length !== roleIds.length) return response.status(400).json({ error: "Um ou mais cargos não existem neste servidor." });
  if (!canManageMemberRoleAssignments(server, user.id, memberId, roleIds)) return response.status(403).json({ error: "Você só pode atribuir cargos iguais ou inferiores ao seu cargo mais alto e gerenciar membros abaixo do seu nível." });
  const privileged: ServerPermission[] = ["manage_server", "manage_roles"];
  if (server.ownerId !== user.id && roles.some((role) => role.permissions.some((permission) => privileged.includes(permission)))) return response.status(403).json({ error: "Somente o dono pode atribuir cargos de administração do servidor ou de cargos." });
  server.memberRoleIds![memberId] = roleIds;
  appendServerAuditLog(server, user.id, "member-roles-updated", `Cargos de ${getUser(memberId)?.displayName ?? "membro"} atualizados: ${roles.map((role) => role.name).join(", ") || "nenhum cargo"}.`, memberId);
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:roles-updated", { serverId: server.id });
  io.to(`server:${server.id}`).emit("server:members-updated");
  response.json({ memberId, roleIds, server: publicServer(server, user.id) });
});

app.post("/api/servers/:serverId/transfer-ownership", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  if (server.ownerId !== user.id) return response.status(403).json({ error: "Somente o dono atual pode transferir a liderança." });
  const nextOwnerId = cleanText(request.body?.newOwnerId, 100);
  if (!nextOwnerId || nextOwnerId === user.id || !server.memberIds.includes(nextOwnerId)) return response.status(400).json({ error: "Escolha outro membro deste servidor." });
  ensureServerRoles(server);
  const adminRole = server.roles!.find((role) => role.name.toLowerCase() === "administrador");
  server.ownerId = nextOwnerId;
  if (adminRole) server.memberRoleIds![user.id] = [adminRole.id];
  else server.memberRoleIds![user.id] = [];
  delete server.memberRoleIds![nextOwnerId];
  await persistDatabase();
  io.to(`server:${server.id}`).emit("server:settings-updated", { serverId: server.id });
  io.to(`server:${server.id}`).emit("server:roles-updated", { serverId: server.id });
  response.json({ server: publicServer(server, user.id) });
});

app.get("/api/servers/:serverId/members", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const server = database.servers.find((item) => item.id === request.params.serverId && item.memberIds.includes(user.id));
  if (!server) return response.status(404).json({ error: "Servidor não encontrado." });
  ensureServerRoles(server);
  response.json({ members: server.memberIds.map((id) => getUser(id)).filter((item): item is UserRecord => Boolean(item)).map((member) => ({
    ...publicUser(member),
    isOwner: member.id === server.ownerId,
    roleIds: server.memberRoleIds?.[member.id] ?? [],
    roleNames: (server.roles ?? []).filter((role) => (server.memberRoleIds?.[member.id] ?? []).includes(role.id)).map((role) => role.name)
  })) });
});

app.get("/api/groups", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  response.json({ groups: database.groups.filter((group) => group.memberIds.includes(user.id)).map(publicGroup) });
});

app.post("/api/groups", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const name = cleanText(request.body?.name, 48);
  const rawIds = Array.isArray(request.body?.memberIds) ? request.body.memberIds : [];
  const requestedIds: string[] = Array.from(new Set<string>(rawIds.filter((id: unknown): id is string => typeof id === "string" && id !== user.id))).slice(0, 19);
  if (name.length < 2) return response.status(400).json({ error: "O nome do grupo precisa ter pelo menos 2 caracteres." });
  if (requestedIds.length < 1) return response.status(400).json({ error: "Escolha pelo menos um amigo para criar o grupo." });
  const invalidFriend = requestedIds.find((id) => !areFriends(user.id, id));
  if (invalidFriend) return response.status(403).json({ error: "Só é possível adicionar amigos aceitos ao grupo." });
  const id = randomUUID();
  const group: GroupRecord = {
    id, name, ownerId: user.id, channelId: `group_${id.replace(/-/g, "")}`,
    voiceChannelId: `groupvoice_${id.replace(/-/g, "")}`,
    memberIds: [user.id, ...requestedIds], createdAt: new Date().toISOString()
  };
  database.groups.push(group);
  await persistDatabase();
  for (const memberId of group.memberIds) io.to(`user:${memberId}`).emit("groups:update");
  response.status(201).json({ group: publicGroup(group) });
});

app.post("/api/groups/:groupId/members", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const group = getGroup(request.params.groupId);
  if (!group || !group.memberIds.includes(user.id)) return response.status(404).json({ error: "Grupo não encontrado." });
  if (group.ownerId !== user.id) return response.status(403).json({ error: "Somente o criador pode adicionar pessoas nesta versão." });
  const friendId = cleanText(request.body?.friendId, 80);
  if (!areFriends(user.id, friendId)) return response.status(403).json({ error: "Só é possível adicionar amigos aceitos." });
  if (!group.memberIds.includes(friendId)) group.memberIds.push(friendId);
  await persistDatabase();
  for (const memberId of group.memberIds) io.to(`user:${memberId}`).emit("groups:update");
  response.json({ group: publicGroup(group) });
});

app.get("/api/groups/:groupId/messages", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const group = getGroup(request.params.groupId);
  if (!group || !group.memberIds.includes(user.id)) return response.status(403).json({ error: "Você não participa deste grupo." });
  response.json({ messages: database.messages.filter((message) => message.channelId === group.channelId).slice(-500) });
});

app.post("/api/groups/:groupId/leave", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const group = getGroup(request.params.groupId);
  if (!group || !group.memberIds.includes(user.id)) return response.status(404).json({ error: "Grupo não encontrado." });
  if (group.ownerId === user.id) return response.status(400).json({ error: "O criador deve excluir o grupo para encerrá-lo." });
  group.memberIds = group.memberIds.filter((id) => id !== user.id);
  for (const socketId of activeSockets.get(user.id) ?? []) {
    const activeSocket = io.sockets.sockets.get(socketId);
    if (!activeSocket) continue;
    if (activeSocket.data.groupId === group.id) {
      const room = activeSocket.data.groupRoom as string | undefined;
      if (room) activeSocket.leave(room);
      delete activeSocket.data.groupRoom;
      delete activeSocket.data.groupId;
    }
    if (activeSocket.data.callChannelId === group.voiceChannelId) removeFromCall(activeSocket);
  }
  await persistDatabase();
  for (const memberId of group.memberIds) io.to(`user:${memberId}`).emit("groups:update");
  response.json({ ok: true });
});

app.delete("/api/groups/:groupId", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const group = getGroup(request.params.groupId);
  if (!group || !group.memberIds.includes(user.id)) return response.status(404).json({ error: "Grupo não encontrado." });
  if (group.ownerId !== user.id) return response.status(403).json({ error: "Somente o criador pode excluir o grupo." });
  database.groups = database.groups.filter((item) => item.id !== group.id);
  database.messages = database.messages.filter((message) => message.channelId !== group.channelId);
  database.pinnedMessages = database.pinnedMessages.filter((item) => item.channelId !== group.channelId);
  for (const memberId of group.memberIds) {
    for (const socketId of activeSockets.get(memberId) ?? []) {
      const activeSocket = io.sockets.sockets.get(socketId);
      if (!activeSocket) continue;
      if (activeSocket.data.groupId === group.id) {
        const room = activeSocket.data.groupRoom as string | undefined;
        if (room) activeSocket.leave(room);
        delete activeSocket.data.groupRoom;
        delete activeSocket.data.groupId;
      }
      if (activeSocket.data.callChannelId === group.voiceChannelId) removeFromCall(activeSocket);
    }
    io.to(`user:${memberId}`).emit("group:deleted", { groupId: group.id, groupName: group.name });
    io.to(`user:${memberId}`).emit("groups:update");
  }
  await persistDatabase();
  response.json({ ok: true });
});

app.get("/api/messages", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const channelId = cleanText(request.query.channelId, 80);
  if (!isMemberOfChannel(user.id, channelId)) return response.status(403).json({ error: "Você não participa deste servidor." });
  response.json({ messages: database.messages.filter((message) => message.channelId === channelId).slice(-500) });
});

app.get("/api/dm/:friendId/messages", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const friendId = cleanText(request.params.friendId, 80);
  if (!getUser(friendId) || !areFriends(user.id, friendId)) {
    return response.status(403).json({ error: "Conversas privadas estão disponíveis apenas entre amigos." });
  }
  const channelId = directMessageChannelId(user.id, friendId);
  response.json({ messages: database.messages.filter((message) => message.channelId === channelId).slice(-500) });
});

app.get("/api/pins", requireAuth, (request, response) => {
  const user = requestUser(request)!;
  const channelId = cleanText(request.query.channelId, 120);
  const access = getConversationAccess(user.id, channelId);
  if (!access) return response.status(403).json({ error: "Você não tem acesso a esta conversa." });
  const pinned = database.pinnedMessages
    .filter((item) => item.channelId === channelId)
    .sort((a, b) => b.pinnedAt.localeCompare(a.pinnedAt))
    .map((item) => ({ ...item, message: database.messages.find((message) => message.id === item.messageId) }))
    .filter((item): item is PinnedMessageRecord & { message: ChatMessage } => Boolean(item.message));
  response.json({ pinned });
});

app.post("/api/pins", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const channelId = cleanText(request.body?.channelId, 120);
  const messageId = cleanText(request.body?.messageId, 80);
  const access = getConversationAccess(user.id, channelId);
  if (!access) return response.status(403).json({ error: "Você não tem acesso a esta conversa." });
  if (!canManagePinnedMessages(user.id, access)) return response.status(403).json({ error: "Seu cargo não permite fixar mensagens neste canal." });
  const message = database.messages.find((item) => item.id === messageId && item.channelId === channelId);
  if (!message) return response.status(404).json({ error: "Mensagem não encontrada nesta conversa." });
  if (database.pinnedMessages.some((item) => item.channelId === channelId && item.messageId === messageId)) {
    return response.json({ ok: true, alreadyPinned: true });
  }
  if (database.pinnedMessages.filter((item) => item.channelId === channelId).length >= 50) {
    return response.status(409).json({ error: "Esta conversa já possui 50 mensagens fixadas. Remova uma antes de fixar outra." });
  }
  database.pinnedMessages.push({ channelId, messageId, pinnedBy: user.id, pinnedAt: new Date().toISOString() });
  await persistDatabase();
  emitPinnedMessagesUpdated(channelId);
  response.status(201).json({ ok: true });
});

app.delete("/api/pins", requireAuth, async (request, response) => {
  const user = requestUser(request)!;
  const channelId = cleanText(request.body?.channelId, 120);
  const messageId = cleanText(request.body?.messageId, 80);
  const access = getConversationAccess(user.id, channelId);
  if (!access) return response.status(403).json({ error: "Você não tem acesso a esta conversa." });
  if (!canManagePinnedMessages(user.id, access)) return response.status(403).json({ error: "Seu cargo não permite desafixar mensagens neste canal." });
  const previousCount = database.pinnedMessages.length;
  database.pinnedMessages = database.pinnedMessages.filter((item) => !(item.channelId === channelId && item.messageId === messageId));
  if (database.pinnedMessages.length !== previousCount) {
    await persistDatabase();
    emitPinnedMessagesUpdated(channelId);
  }
  response.json({ ok: true });
});

app.post("/api/upload", requireAuth, upload.array("files", MAX_ATTACHMENTS), (request, response) => {
  const files = (request.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) return response.status(400).json({ error: "Selecione pelo menos um arquivo." });
  const attachments: ChatAttachment[] = files.map((file) => {
    const cleanName = path.basename(file.originalname).replace(/[\\/]/g, "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180) || "arquivo";
    return { id: path.basename(file.filename, path.extname(file.filename)), name: cleanName, url: `/uploads/${encodeURIComponent(file.filename)}`, size: file.size, mimeType: file.mimetype };
  });
  response.status(201).json({ files: attachments });
});

app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return response.status(status).json({ error: error.code === "LIMIT_FILE_SIZE" ? `Cada arquivo pode ter no máximo ${Math.round(MAX_FILE_SIZE_BYTES / 1024 / 1024)} MB.` : error.message });
  }
  if (error instanceof Error) return response.status(400).json({ error: error.message });
  response.status(500).json({ error: "Não foi possível processar o envio." });
});

interface SignalPayload { to?: unknown; description?: unknown; candidate?: unknown }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
function isValidChannelId(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value); }
function isValidAttachment(value: unknown): value is ChatAttachment {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.name === "string" && value.name.length > 0 && value.name.length <= 180
    && typeof value.url === "string" && /^\/uploads\/[a-f0-9-]+(?:\.[a-z0-9]{1,12})?$/i.test(value.url)
    && typeof value.size === "number" && value.size >= 0 && value.size <= MAX_FILE_SIZE_BYTES
    && typeof value.mimeType === "string" && value.mimeType.length <= 150;
}
function emitServerVoiceRoster(channelId: string) {
  const server = database.servers.find((item) => item.channels.some((channel) => channel.id === channelId && channel.type === "voice"));
  if (!server) return;
  const participants = Array.from(callParticipants.get(channelId)?.entries() ?? []).map(([peerId, participant]) => callParticipantSummary(peerId, participant));
  io.to(`server:${server.id}`).emit("server:voice-roster", { channelId, participants });
}

function activeCallChannelForUser(userId: string): string | null {
  for (const [channelId, participants] of callParticipants.entries()) {
    if (Array.from(participants.values()).some((participant) => participant.userId === userId)) return channelId;
  }
  for (const [callId, members] of activePrivateCallRooms.entries()) {
    if (members.has(userId)) return callId;
  }
  return null;
}

function pendingCallForUser(userId: string): CallInvite | null {
  for (const invite of callInvites.values()) {
    if (Date.now() - invite.createdAt <= 60_000 && (invite.fromUserId === userId || invite.toUserId === userId)) return invite;
  }
  return null;
}

function endPrivateCall(callId: string, endedByUserId: string, reason = "peer-left") {
  const members = activePrivateCallRooms.get(callId);
  if (!members) return;
  const roomId = `call:${callId}`;
  const socketIds = new Set([
    ...(activePrivateCallSockets.get(callId) ?? []),
    ...(callParticipants.get(callId)?.keys() ?? [])
  ]);
  for (const peerId of socketIds) {
    const peerSocket = io.sockets.sockets.get(peerId);
    if (peerSocket) {
      delete peerSocket.data.callChannelId;
      peerSocket.leave(roomId);
    }
  }
  for (const memberId of members) {
    if (memberId !== endedByUserId) io.to(`user:${memberId}`).emit("call:ended", { callId, reason });
  }
  io.in(roomId).socketsLeave(roomId);
  callParticipants.delete(callId);
  activePrivateCallRooms.delete(callId);
  activePrivateCallSockets.delete(callId);
}

function removeFromCall(socket: Socket, expectedChannelId?: string) {
  const channelId = socket.data.callChannelId as string | undefined;
  if (!channelId || (expectedChannelId && channelId !== expectedChannelId)) return;
  const userId = socket.data.userId as string;
  if (activePrivateCallRooms.has(channelId)) {
    delete socket.data.callChannelId;
    socket.leave(`call:${channelId}`);
    endPrivateCall(channelId, userId, "peer-left");
    return;
  }
  const roomId = `call:${channelId}`;
  const participants = callParticipants.get(channelId);
  participants?.delete(socket.id);
  socket.to(roomId).emit("call:peer-left", { peerId: socket.id });
  socket.leave(roomId);
  delete socket.data.callChannelId;
  if (participants?.size === 0) {
    callParticipants.delete(channelId);
    const server = findServerVoiceRoom(channelId);
    const temporaryChannel = server?.channels.find((channel) => channel.id === channelId && channel.temporary);
    if (server && temporaryChannel) {
      server.channels = server.channels.filter((channel) => channel.id !== channelId);
      appendServerAuditLog(server, userId, "temporary-room-deleted", `Sala temporária “${temporaryChannel.name}” foi removida por ficar vazia.`);
      void persistDatabase();
      io.to(`server:${server.id}`).emit("server:channels-updated", { serverId: server.id });
    }
  }
  emitServerVoiceRoster(channelId);
}

const io = new SocketServer(httpServer, {
  cors: { origin: corsOrigin, methods: ["GET", "POST"], allowedHeaders: ["Content-Type", "Authorization", "Accept"] },
  maxHttpBufferSize: 1e6
});
io.use((socket, next) => {
  const token = typeof socket.handshake.auth?.token === "string" ? socket.handshake.auth.token : "";
  const userId = sessionUserId(token);
  if (!userId || !getUser(userId)) return next(new Error("unauthorized"));
  socket.data.userId = userId;
  next();
});

io.on("connection", (socket) => {
  const userId = socket.data.userId as string;
  const user = getUser(userId)!;
  const userSockets = activeSockets.get(userId) ?? new Set<string>();
  userSockets.add(socket.id);
  activeSockets.set(userId, userSockets);
  socket.join(`user:${userId}`);
  database.servers.filter((server) => server.memberIds.includes(userId)).forEach((server) => {
    socket.join(`server:${server.id}`);
    for (const channel of server.channels.filter((item) => item.type === "voice")) {
      const participants = Array.from(callParticipants.get(channel.id)?.entries() ?? []).map(([peerId, participant]) => callParticipantSummary(peerId, participant));
      socket.emit("server:voice-roster", { channelId: channel.id, participants });
    }
  });
  io.emit("presence:update", { userId, online: isOnline(userId) });
  console.info(`[socket] ${user.username} conectado: ${socket.id}`);

  socket.on("channel:join", (channelId: unknown) => {
    if (!isValidChannelId(channelId) || !isMemberOfChannel(userId, channelId)) return;
    const previousDmRoom = socket.data.dmRoom as string | undefined;
    const previousGroupRoom = socket.data.groupRoom as string | undefined;
    const previousTextChannel = socket.data.textChannelId as string | undefined;
    if (previousDmRoom) { socket.leave(previousDmRoom); delete socket.data.dmRoom; }
    if (previousGroupRoom) { socket.leave(previousGroupRoom); delete socket.data.groupRoom; delete socket.data.groupId; }
    if (previousTextChannel && previousTextChannel !== channelId) socket.leave(previousTextChannel);
    socket.join(channelId);
    socket.data.textChannelId = channelId;
  });

  socket.on("dm:join", (payload: unknown) => {
    const friendId = isRecord(payload) && typeof payload.friendUserId === "string" ? payload.friendUserId : "";
    if (!friendId || !getUser(friendId) || !areFriends(userId, friendId)) return;
    const previousDmRoom = socket.data.dmRoom as string | undefined;
    const previousGroupRoom = socket.data.groupRoom as string | undefined;
    const previousTextChannel = socket.data.textChannelId as string | undefined;
    if (previousDmRoom) socket.leave(previousDmRoom);
    if (previousGroupRoom) { socket.leave(previousGroupRoom); delete socket.data.groupRoom; delete socket.data.groupId; }
    if (previousTextChannel) { socket.leave(previousTextChannel); delete socket.data.textChannelId; }
    const room = `dm:${directMessageChannelId(userId, friendId)}`;
    socket.join(room);
    socket.data.dmRoom = room;
  });

  socket.on("dm:leave", () => {
    const previousDmRoom = socket.data.dmRoom as string | undefined;
    if (previousDmRoom) socket.leave(previousDmRoom);
    delete socket.data.dmRoom;
  });

  socket.on("group:join", (payload: unknown) => {
    const groupId = isRecord(payload) && typeof payload.groupId === "string" ? payload.groupId : "";
    const group = getGroup(groupId);
    if (!group || !group.memberIds.includes(userId)) return;
    const previousGroupRoom = socket.data.groupRoom as string | undefined;
    const previousDmRoom = socket.data.dmRoom as string | undefined;
    const previousTextChannel = socket.data.textChannelId as string | undefined;
    if (previousGroupRoom) socket.leave(previousGroupRoom);
    if (previousDmRoom) { socket.leave(previousDmRoom); delete socket.data.dmRoom; }
    if (previousTextChannel) { socket.leave(previousTextChannel); delete socket.data.textChannelId; }
    const room = `group:${group.id}`;
    socket.join(room);
    socket.data.groupRoom = room;
    socket.data.groupId = group.id;
  });

  socket.on("group:leave", () => {
    const previousGroupRoom = socket.data.groupRoom as string | undefined;
    if (previousGroupRoom) socket.leave(previousGroupRoom);
    delete socket.data.groupRoom;
    delete socket.data.groupId;
  });

  socket.on("message:edit", async (payload: unknown) => {
    if (!isRecord(payload)) return;
    const channelId = cleanText(payload.channelId, 120);
    const messageId = cleanText(payload.messageId, 80);
    const content = typeof payload.content === "string" ? payload.content.trim() : "";
    const access = getConversationAccess(userId, channelId);
    if (!access || !isSocketInConversation(socket, access, channelId)) return;
    const message = database.messages.find((item) => item.id === messageId && item.channelId === channelId);
    if (!message) return;
    const canModerate = access.kind === "server" && hasServerPermission(access.server, userId, "manage_messages");
    if (message.senderId !== userId && !canModerate) {
      socket.emit("message:action-error", { message: "Você só pode editar suas próprias mensagens." });
      return;
    }
    if (content.length > MAX_MESSAGE_LENGTH || (!content && !(message.attachments?.length))) {
      socket.emit("message:action-error", { message: "A mensagem editada está vazia ou ultrapassa o limite permitido." });
      return;
    }
    message.content = content;
    message.editedAt = new Date().toISOString();
    await persistDatabase();
    emitConversationMessageEvent(channelId, "message:updated", message);
  });

  socket.on("message:delete", async (payload: unknown) => {
    if (!isRecord(payload)) return;
    const channelId = cleanText(payload.channelId, 120);
    const messageId = cleanText(payload.messageId, 80);
    const access = getConversationAccess(userId, channelId);
    if (!access || !isSocketInConversation(socket, access, channelId)) return;
    const message = database.messages.find((item) => item.id === messageId && item.channelId === channelId);
    if (!message) return;
    const canModerate = access.kind === "server" && hasServerPermission(access.server, userId, "manage_messages");
    if (message.senderId !== userId && !canModerate) {
      socket.emit("message:action-error", { message: "Você só pode excluir suas próprias mensagens." });
      return;
    }
    database.messages = database.messages.filter((item) => item.id !== messageId);
    const previousPinCount = database.pinnedMessages.length;
    database.pinnedMessages = database.pinnedMessages.filter((item) => !(item.channelId === channelId && item.messageId === messageId));
    await persistDatabase();
    emitConversationMessageEvent(channelId, "message:deleted", { channelId, messageId });
    if (database.pinnedMessages.length !== previousPinCount) emitPinnedMessagesUpdated(channelId);
  });

  socket.on("message:reaction", async (payload: unknown) => {
    if (!isRecord(payload)) return;
    const channelId = cleanText(payload.channelId, 120);
    const messageId = cleanText(payload.messageId, 80);
    const emoji = typeof payload.emoji === "string" ? payload.emoji.trim() : "";
    const access = getConversationAccess(userId, channelId);
    if (!access || !isSocketInConversation(socket, access, channelId) || !emoji || emoji.length > 24 || Array.from(emoji).length > 8 || /[\s\u0000-\u001f]/u.test(emoji)) return;
    const message = database.messages.find((item) => item.id === messageId && item.channelId === channelId);
    if (!message) return;
    const reactions = Array.isArray(message.reactions) ? message.reactions : [];
    let reaction = reactions.find((item) => item.emoji === emoji);
    if (!reaction) {
      if (reactions.length >= 12) return;
      reaction = { emoji, userIds: [] };
      reactions.push(reaction);
    }
    if (reaction.userIds.includes(userId)) reaction.userIds = reaction.userIds.filter((id) => id !== userId);
    else if (reaction.userIds.length < 1000) reaction.userIds.push(userId);
    message.reactions = reactions.filter((item) => item.userIds.length > 0);
    await persistDatabase();
    emitConversationMessageEvent(channelId, "message:updated", message);
  });

  socket.on("group:send", async (payload: unknown) => {
    if (!isRecord(payload) || typeof payload.groupId !== "string") return;
    const group = getGroup(payload.groupId);
    const room = group ? `group:${group.id}` : "";
    if (!group || !group.memberIds.includes(userId) || socket.data.groupRoom !== room) return;
    const content = typeof payload.content === "string" ? payload.content.trim() : "";
    const attachments = Array.isArray(payload.attachments) ? payload.attachments.filter(isValidAttachment).slice(0, MAX_ATTACHMENTS) : [];
    if (content.length > MAX_MESSAGE_LENGTH || (!content && attachments.length === 0)) return;
    const message: ChatMessage = {
      id: randomUUID(), channelId: group.channelId, content, author: user.displayName, senderId: userId,
      createdAt: new Date().toISOString(), ...(attachments.length ? { attachments } : {}),
      ...(resolveReplyReference(group.channelId, payload.replyToMessageId) ? { replyTo: resolveReplyReference(group.channelId, payload.replyToMessageId) } : {})
    };
    database.messages.push(message);
    if (database.messages.length > 10000) database.messages.splice(0, database.messages.length - 10000);
    await persistDatabase();
    io.to(room).emit("message:new", message);
    group.memberIds.filter((memberId) => memberId !== userId).forEach((memberId) => {
      io.to(`user:${memberId}`).emit("message:notification", message);
    });
  });

  socket.on("message:send", async (payload: SendMessagePayload) => {
    if (!payload || typeof payload !== "object") return;
    const channelId = isValidChannelId(payload.channelId) ? payload.channelId : "";
    const content = typeof payload.content === "string" ? payload.content.trim() : "";
    const attachments = Array.isArray(payload.attachments) ? payload.attachments.filter(isValidAttachment).slice(0, MAX_ATTACHMENTS) : [];
    if (!channelId || channelId !== socket.data.textChannelId || !isMemberOfChannel(userId, channelId) || content.length > MAX_MESSAGE_LENGTH || (!content && attachments.length === 0)) return;
    const message: ChatMessage = {
      id: randomUUID(), channelId, content, author: user.displayName, senderId: userId, createdAt: new Date().toISOString(),
      ...(attachments.length ? { attachments } : {}),
      ...(resolveReplyReference(channelId, payload.replyToMessageId) ? { replyTo: resolveReplyReference(channelId, payload.replyToMessageId) } : {})
    };
    database.messages.push(message);
    if (database.messages.length > 10000) database.messages.splice(0, database.messages.length - 10000);
    await persistDatabase();
    io.to(channelId).emit("message:new", message);
    const server = findServerChannel(channelId);
    server?.memberIds.filter((memberId) => memberId !== userId).forEach((memberId) => {
      io.to(`user:${memberId}`).emit("message:notification", message);
    });
  });

  socket.on("dm:send", async (payload: unknown) => {
    if (!isRecord(payload) || typeof payload.toUserId !== "string") return;
    const recipientId = payload.toUserId;
    if (!getUser(recipientId) || !areFriends(userId, recipientId)) return;
    const channelId = directMessageChannelId(userId, recipientId);
    const room = `dm:${channelId}`;
    if (socket.data.dmRoom !== room) return;
    const content = typeof payload.content === "string" ? payload.content.trim() : "";
    const attachments = Array.isArray(payload.attachments) ? payload.attachments.filter(isValidAttachment).slice(0, MAX_ATTACHMENTS) : [];
    if (content.length > MAX_MESSAGE_LENGTH || (!content && attachments.length === 0)) return;
    const message: ChatMessage = {
      id: randomUUID(), channelId, content, author: user.displayName, senderId: userId, createdAt: new Date().toISOString(),
      ...(attachments.length ? { attachments } : {}),
      ...(resolveReplyReference(channelId, payload.replyToMessageId) ? { replyTo: resolveReplyReference(channelId, payload.replyToMessageId) } : {})
    };
    database.messages.push(message);
    if (database.messages.length > 10000) database.messages.splice(0, database.messages.length - 10000);
    await persistDatabase();
    io.to(room).emit("message:new", message);
    io.to(`user:${recipientId}`).emit("message:notification", message);
  });

  socket.on("friends:refresh", () => socket.emit("friends:update"));

  socket.on("call:invite", (payload: unknown) => {
    if (!isRecord(payload) || typeof payload.targetUserId !== "string" || !["audio", "video"].includes(String(payload.mode))) return;
    const now = Date.now();
    for (const [staleId, staleInvite] of callInvites.entries()) {
      if (now - staleInvite.createdAt > 60_000) {
        callInvites.delete(staleId);
        io.to(staleInvite.fromSocketId).emit("call:timeout", { callId: staleId });
        io.to(`user:${staleInvite.toUserId}`).emit("call:cancelled", { callId: staleId });
      }
    }
    const target = getUser(payload.targetUserId);
    if (!target || isBlockedBetween(userId, target.id) || !isOnline(target.id) || !areFriends(userId, target.id)) {
      socket.emit("call:invite-error", { message: "Essa pessoa está offline ou ainda não é sua amiga." });
      return;
    }
    if (activeCallChannelForUser(userId)) {
      socket.emit("call:invite-error", { message: "Você já está conectado a uma chamada. Saia dela antes de ligar." });
      return;
    }
    if (activeCallChannelForUser(target.id)) {
      socket.emit("call:invite-error", { message: "Essa pessoa já está em uma chamada." });
      return;
    }
    if (pendingCallForUser(userId)) {
      socket.emit("call:invite-error", { message: "Você já tem uma chamada pendente. Aguarde ou cancele antes de ligar novamente." });
      return;
    }
    if (pendingCallForUser(target.id)) {
      socket.emit("call:invite-error", { message: "Essa pessoa já está em outra chamada ou recebendo um convite." });
      return;
    }
    const invite: CallInvite = { callId: randomUUID(), fromUserId: userId, fromSocketId: socket.id, toUserId: target.id, fromDisplayName: user.displayName, mode: payload.mode as "audio" | "video", createdAt: now, accepted: false };
    callInvites.set(invite.callId, invite);
    io.to(`user:${target.id}`).emit("call:incoming", { callId: invite.callId, fromUserId: userId, fromDisplayName: user.displayName, mode: invite.mode });
    // Confirma explicitamente ao cliente que iniciou a chamada. O cliente já
    // mostra um estado otimista local, e este evento o converte no convite real.
    socket.emit("call:outgoing", { callId: invite.callId, toUserId: target.id, toDisplayName: target.displayName, mode: invite.mode });
    const timeout = setTimeout(() => {
      if (callInvites.get(invite.callId) !== invite) return;
      callInvites.delete(invite.callId);
      io.to(invite.fromSocketId).emit("call:timeout", { callId: invite.callId });
      io.to(`user:${invite.toUserId}`).emit("call:cancelled", { callId: invite.callId });
    }, 60_000);
    timeout.unref?.();
  });

  socket.on("call:accept", (payload: unknown) => {
    const callId = isRecord(payload) && typeof payload.callId === "string" ? payload.callId : "";
    const invite = callInvites.get(callId);
    if (!invite || invite.toUserId !== userId) return;
    const callerSocket = io.sockets.sockets.get(invite.fromSocketId);
    if (Date.now() - invite.createdAt > 60_000 || !callerSocket || activeCallChannelForUser(userId) || activeCallChannelForUser(invite.fromUserId)) {
      callInvites.delete(callId);
      const message = Date.now() - invite.createdAt > 60_000 ? "O convite de chamada expirou." : !callerSocket ? "Quem iniciou a chamada se desconectou." : "Uma das pessoas já está em outra chamada.";
      if (callerSocket) callerSocket.emit("call:invite-error", { callId, message });
      io.to(`user:${invite.toUserId}`).emit("call:cancelled", { callId });
      return;
    }
    invite.accepted = true;
    activePrivateCallRooms.set(callId, new Set([invite.fromUserId, invite.toUserId]));
    activePrivateCallSockets.set(callId, new Set([invite.fromSocketId, socket.id]));
    callerSocket.emit("call:accepted", { callId, mode: invite.mode, peerUserId: userId, peerDisplayName: user.displayName });
    socket.emit("call:accepted-local", { callId, mode: invite.mode, peerUserId: invite.fromUserId, peerDisplayName: invite.fromDisplayName });
    callInvites.delete(callId);
  });

  socket.on("call:decline", (payload: unknown) => {
    const callId = isRecord(payload) && typeof payload.callId === "string" ? payload.callId : "";
    const invite = callInvites.get(callId);
    if (!invite || invite.toUserId !== userId) return;
    callInvites.delete(callId);
    io.to(invite.fromSocketId).emit("call:declined", { callId });
  });

  socket.on("call:cancel", (payload: unknown) => {
    const callId = isRecord(payload) && typeof payload.callId === "string" ? payload.callId : "";
    const invite = callInvites.get(callId);
    if (!invite || invite.fromUserId !== userId) return;
    callInvites.delete(callId);
    io.to(`user:${invite.toUserId}`).emit("call:cancelled", { callId });
  });

  socket.on("call:join", (payload: unknown) => {
    const requestId = isRecord(payload) && typeof payload.requestId === "string" ? payload.requestId.slice(0, 100) : undefined;
    if (!isRecord(payload) || !isValidChannelId(payload.channelId)) {
      socket.emit("call:join-error", { channelId: isRecord(payload) && typeof payload.channelId === "string" ? payload.channelId : undefined, requestId, message: "Identificador da sala de voz inválido. Atualize a lista de canais e tente novamente." });
      return;
    }
    const channelId = payload.channelId;
    // Repetir o mesmo pedido na mesma conexão é idempotente: confirma a sala
    // atual sem duplicar participante ou disparar um falso erro de entrada.
    if (socket.data.callChannelId === channelId) {
      const participants = callParticipants.get(channelId);
      socket.emit("call:joined", { channelId, participants: participants?.size ?? 1, requestId });
      return;
    }
    const privateMembers = activePrivateCallRooms.get(channelId);
    const isPrivateMember = privateMembers?.has(userId) ?? false;
    const isServerVoiceRoom = database.servers.some((server) => server.memberIds.includes(userId) && server.channels.some((channel) => channel.id === channelId && channel.type === "voice"));
    const isGroupVoiceRoom = database.groups.some((group) => group.voiceChannelId === channelId && group.memberIds.includes(userId));
    if (!isPrivateMember && !isServerVoiceRoom && !isGroupVoiceRoom) {
      socket.emit("call:join-error", { channelId, requestId, message: "Você não tem permissão para entrar nesta sala de voz." });
      return;
    }
    if (socket.data.callChannelId) {
      socket.emit("call:join-error", { channelId, requestId, message: "Esta janela já está conectada a uma chamada." });
      return;
    }
    const activeChannel = activeCallChannelForUser(userId);
    if (activeChannel && activeChannel !== channelId) {
      socket.emit("call:join-error", { channelId, requestId, message: "Sua conta já está conectada a outra chamada. Saia dela antes de entrar aqui." });
      return;
    }
    const pendingInvite = pendingCallForUser(userId);
    if (pendingInvite) {
      socket.emit("call:join-error", { channelId, requestId, message: "Você tem um convite de chamada pendente. Aceite ou recuse antes de entrar em outra sala." });
      return;
    }
    const participants = callParticipants.get(channelId) ?? new Map<string, CallParticipantState>();
    if (Array.from(participants.values()).some((participant) => participant.userId === userId)) {
      socket.emit("call:join-error", { channelId, requestId, message: "Esta conta já está conectada à chamada em outra janela." });
      return;
    }
    const displayName = user.displayName;
    const existingPeers = Array.from(participants.entries()).map(([peerId, participant]) => callParticipantSummary(peerId, participant));
    const microphoneMuted = isRecord(payload) && payload.microphoneMuted === true;
    const deafened = isRecord(payload) && payload.deafened === true;
    const serverVoice = findServerVoiceRoom(channelId);
    const stageMode = isStageVoiceChannel(channelId);
    const stageSpeaker = !stageMode || Boolean(serverVoice && (serverVoice.ownerId === userId || hasServerPermission(serverVoice, userId, "manage_voice_members")));
    const participant: CallParticipantState = {
      displayName,
      userId,
      avatarData: user.avatarData,
      selfMicrophoneMuted: microphoneMuted || deafened || (stageMode && !stageSpeaker),
      selfDeafened: deafened,
      serverMuted: false,
      serverDeafened: false,
      microphoneMuted: microphoneMuted || deafened || (stageMode && !stageSpeaker),
      deafened,
      handRaised: false,
      stageSpeaker
    };
    refreshCallParticipantMediaState(participant);
    participants.set(socket.id, participant);
    callParticipants.set(channelId, participants);
    socket.data.callChannelId = channelId;
    socket.join(`call:${channelId}`);
    socket.emit("call:joined", { channelId, participants: participants.size, requestId, stageMode, stageSpeaker, handRaised: false });
    socket.emit("call:peers", existingPeers);
    socket.to(`call:${channelId}`).emit("call:peer-joined", callParticipantSummary(socket.id, participant));
    emitServerVoiceRoster(channelId);
  });

  socket.on("call:abort", (payload: unknown) => {
    const callId = isRecord(payload) && typeof payload.callId === "string" ? payload.callId : "";
    if (!callId || !activePrivateCallRooms.get(callId)?.has(userId)) return;
    endPrivateCall(callId, userId, "setup-failed");
  });

  socket.on("call:leave", (payload: unknown) => {
    const expectedChannelId = isRecord(payload) && typeof payload.channelId === "string" ? payload.channelId : undefined;
    removeFromCall(socket, expectedChannelId);
  });

  socket.on("call:media-state", (payload: unknown) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || !isRecord(payload)) return;
    const participant = callParticipants.get(channelId)?.get(socket.id);
    if (!participant) return;
    participant.selfDeafened = payload.deafened === true;
    participant.selfMicrophoneMuted = payload.microphoneMuted === true || participant.selfDeafened;
    refreshCallParticipantMediaState(participant);
    socket.to(`call:${channelId}`).emit("call:media-state", {
      peerId: socket.id,
      userId,
      microphoneMuted: participant.microphoneMuted,
      deafened: participant.deafened,
      serverMuted: participant.serverMuted,
      serverDeafened: participant.serverDeafened
    });
    emitServerVoiceRoster(channelId);
  });

  socket.on("call:stage-raise-hand", (payload: unknown) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || !isStageVoiceChannel(channelId)) return;
    const participant = callParticipants.get(channelId)?.get(socket.id);
    if (!participant) return;
    participant.handRaised = isRecord(payload) && payload.raised === true;
    const state = Array.from(callParticipants.get(channelId)?.entries() ?? []).map(([peerId, item]) => ({ peerId, userId: item.userId, handRaised: item.handRaised === true, stageSpeaker: item.stageSpeaker !== false }));
    io.to(`call:${channelId}`).emit("call:stage-roster", { channelId, participants: state });
    emitServerVoiceRoster(channelId);
  });

  socket.on("call:stage-approve", (payload: unknown) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || !isStageVoiceChannel(channelId) || !isRecord(payload)) return;
    const targetUserId = typeof payload.targetUserId === "string" ? payload.targetUserId : "";
    const approved = payload.approved === true;
    const server = findServerVoiceRoom(channelId);
    const targetEntry = Array.from(callParticipants.get(channelId)?.entries() ?? []).find(([, item]) => item.userId === targetUserId);
    if (!server || !targetEntry || !canModerateVoiceMember(server, userId, targetUserId)) {
      socket.emit("call:moderation-error", { message: "Somente a liderança ou um moderador com hierarquia suficiente pode liberar participantes no palco." });
      return;
    }
    const [targetPeerId, target] = targetEntry;
    target.stageSpeaker = approved;
    target.handRaised = false;
    target.serverMuted = !approved;
    if (!approved) target.selfMicrophoneMuted = true;
    refreshCallParticipantMediaState(target);
    appendServerAuditLog(server, userId, approved ? "stage-speaker-approved" : "stage-speaker-removed", `${target.displayName} ${approved ? "foi liberado para falar" : "voltou à plateia"}.`, targetUserId);
    void persistDatabase();
    io.to(`call:${channelId}`).emit("call:stage-state", { peerId: targetPeerId, targetUserId, handRaised: false, stageSpeaker: approved, microphoneMuted: target.microphoneMuted, serverMuted: target.serverMuted });
    emitServerVoiceRoster(channelId);
    socket.emit("call:moderation-success", { message: approved ? `${target.displayName} agora pode falar no palco.` : `${target.displayName} voltou à plateia.` });
  });

  socket.on("call:moderate", (payload: unknown) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || !isRecord(payload)) return;
    const targetUserId = typeof payload.targetUserId === "string" ? payload.targetUserId : "";
    const action = payload.action;
    const enabled = payload.enabled === true;
    if (!targetUserId || targetUserId === userId || !["move", "set-server-muted", "set-server-deafened"].includes(String(action))) {
      socket.emit("call:moderation-error", { message: "Ação de moderação inválida." });
      return;
    }
    const participants = callParticipants.get(channelId);
    const targetEntry = Array.from(participants?.entries() ?? []).find(([, participant]) => participant.userId === targetUserId);
    if (!participants || !targetEntry) {
      socket.emit("call:moderation-error", { message: "Essa pessoa não está mais nesta chamada." });
      return;
    }
    const [targetPeerId, targetParticipant] = targetEntry;
    const server = findServerVoiceRoom(channelId);
    const group = database.groups.find((item) => item.voiceChannelId === channelId);
    if (server) {
      ensureServerRoles(server);
      if (!canModerateVoiceMember(server, userId, targetUserId)) {
        socket.emit("call:moderation-error", { message: "Seu cargo não permite moderar essa pessoa nesta sala." });
        return;
      }
    } else if (group) {
      if (group.ownerId !== userId || !group.memberIds.includes(targetUserId)) {
        socket.emit("call:moderation-error", { message: "Somente o líder do grupo pode moderar outros participantes." });
        return;
      }
    } else {
      socket.emit("call:moderation-error", { message: "Esta chamada não possui permissões de moderação." });
      return;
    }

    if (action === "move") {
      if (!server) {
        socket.emit("call:moderation-error", { message: "Mover participantes está disponível somente em servidores." });
        return;
      }
      const targetChannelId = typeof payload.targetChannelId === "string" ? payload.targetChannelId : "";
      const destination = server.channels.find((channel) => channel.id === targetChannelId && channel.type === "voice");
      if (!destination || targetChannelId === channelId || !server.memberIds.includes(targetUserId)) {
        socket.emit("call:moderation-error", { message: "Escolha outro canal de voz deste mesmo servidor." });
        return;
      }
      const targetSocket = io.sockets.sockets.get(targetPeerId);
      if (!targetSocket) {
        socket.emit("call:moderation-error", { message: "A conexão dessa pessoa não está mais ativa." });
        return;
      }
      participants.delete(targetPeerId);
      io.to(`call:${channelId}`).emit("call:peer-left", { peerId: targetPeerId });
      targetSocket.leave(`call:${channelId}`);
      delete targetSocket.data.callChannelId;
      if (participants.size === 0) callParticipants.delete(channelId);
      emitServerVoiceRoster(channelId);
      appendServerAuditLog(server, userId, "voice-member-moved", `${targetParticipant.displayName} foi movido para ${destination.name}.`, targetUserId);
      void persistDatabase();
      targetSocket.emit("call:force-move", { channelId: targetChannelId, channelName: destination.name });
      socket.emit("call:moderation-success", { message: `${targetParticipant.displayName} foi movido para ${destination.name}.` });
      return;
    }

    if (action === "set-server-muted") targetParticipant.serverMuted = enabled;
    if (action === "set-server-deafened") targetParticipant.serverDeafened = enabled;
    refreshCallParticipantMediaState(targetParticipant);
    if (server) {
      const auditAction = action === "set-server-muted" ? "voice-server-muted" : "voice-server-deafened";
      appendServerAuditLog(server, userId, auditAction, `${targetParticipant.displayName} ${enabled ? (action === "set-server-muted" ? "foi silenciado para todos" : "foi ensurdecido para todos") : "teve a moderação de áudio removida"}.`, targetUserId);
      void persistDatabase();
    }
    const state = {
      targetUserId,
      microphoneMuted: targetParticipant.microphoneMuted,
      deafened: targetParticipant.deafened,
      serverMuted: targetParticipant.serverMuted,
      serverDeafened: targetParticipant.serverDeafened
    };
    io.to(`call:${channelId}`).emit("call:moderation-state", state);
    emitServerVoiceRoster(channelId);
    socket.emit("call:moderation-success", {
      message: action === "set-server-muted"
        ? `${targetParticipant.displayName} ${enabled ? "foi silenciado para todos" : "teve o silenciamento global removido"}.`
        : `${targetParticipant.displayName} ${enabled ? "foi ensurdecido pelo moderador" : "teve o ensurdecimento global removido"}.`
    });
  });

  socket.on("webrtc:offer", (payload: SignalPayload) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || typeof payload?.to !== "string" || !callParticipants.get(channelId)?.has(payload.to) || !isRecord(payload.description)) return;
    io.to(payload.to).emit("webrtc:offer", { from: socket.id, description: payload.description });
  });
  socket.on("webrtc:answer", (payload: SignalPayload) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || typeof payload?.to !== "string" || !callParticipants.get(channelId)?.has(payload.to) || !isRecord(payload.description)) return;
    io.to(payload.to).emit("webrtc:answer", { from: socket.id, description: payload.description });
  });
  socket.on("webrtc:ice-candidate", (payload: SignalPayload) => {
    const channelId = socket.data.callChannelId as string | undefined;
    if (!channelId || typeof payload?.to !== "string" || !callParticipants.get(channelId)?.has(payload.to) || !isRecord(payload.candidate)) return;
    io.to(payload.to).emit("webrtc:ice-candidate", { from: socket.id, candidate: payload.candidate });
  });

  socket.on("disconnect", (reason) => {
    const sockets = activeSockets.get(userId);
    const isLastUserSocket = !sockets || sockets.size <= 1;

    // Convites ficam presos ao socket que iniciou a ligação. Se ele fechar,
    // removemos já o convite, em vez de bloquear novas chamadas por até 60s.
    for (const [callId, invite] of callInvites.entries()) {
      const callerSocketClosed = invite.fromSocketId === socket.id;
      const recipientFullyOffline = invite.toUserId === userId && isLastUserSocket;
      if (!callerSocketClosed && !recipientFullyOffline) continue;
      callInvites.delete(callId);
      if (callerSocketClosed) io.to(`user:${invite.toUserId}`).emit("call:cancelled", { callId, reason: "disconnected" });
      else io.to(invite.fromSocketId).emit("call:cancelled", { callId, reason: "disconnected" });
    }

    // Também encerra a chamada privada se alguém fechar a janela antes de
    // completar o join/handshake WebRTC, quando ainda não há callChannelId.
    for (const [callId, socketIds] of activePrivateCallSockets.entries()) {
      if (socketIds.has(socket.id)) endPrivateCall(callId, userId, "peer-disconnected");
    }
    removeFromCall(socket);
    sockets?.delete(socket.id);
    if (sockets?.size === 0) {
      activeSockets.delete(userId);
      io.emit("presence:update", { userId, online: false });
    }
    console.info(`[socket] ${user.username} desconectado: ${socket.id} (${reason})`);
  });
});

await verifySupabaseConnection();
await loadDatabase();
httpServer.listen(port, "0.0.0.0", () => {
  console.info(`Servidor central Projeto Chat 0.23.0 ativo na porta ${port} (0.0.0.0)`);
  console.info("CORS habilitado para cliente Electron/Vite em rede local ou VPN (rotas privadas exigem token).");
  console.info(databaseProvider === "postgres" ? "Dados principais: Supabase PostgreSQL (database.json mantido como espelho local)." : `Dados serão armazenados em: ${dataDir}`);
  console.info(`Arquivos enviados serão armazenados em: ${uploadDir}`);
});
