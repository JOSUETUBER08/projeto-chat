import dotenv from 'dotenv';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '../.env'), quiet: true });

const mode = process.argv[2];
const inputPath = process.argv[3];
const allowedModes = new Set(['--preview', '--apply']);

const tableNames = [
  'pc_users', 'pc_sessions', 'pc_friend_relations', 'pc_blocks',
  'pc_servers', 'pc_server_members', 'pc_server_categories', 'pc_server_channels',
  'pc_server_roles', 'pc_server_member_roles', 'pc_groups', 'pc_group_members',
  'pc_messages', 'pc_pinned_messages', 'pc_moderation_audit_logs',
  'pc_server_invites', 'pc_user_reports'
];

const permissionKeys = new Set([
  'manage_server', 'manage_channels', 'manage_roles', 'manage_members',
  'pin_messages', 'manage_messages', 'manage_voice_status', 'manage_voice_members'
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(message) {
  throw new Error(message);
}

function asArray(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`O campo '${field}' precisa ser uma lista.`);
  return value;
}

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`Campo obrigatório ausente ou inválido: ${field}.`);
  return value;
}

function optionalString(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function isoDate(value, field, fallback = null) {
  const candidate = value ?? fallback;
  if (typeof candidate !== 'string' || !Number.isFinite(Date.parse(candidate))) {
    fail(`Data inválida em ${field}.`);
  }
  return new Date(candidate).toISOString();
}

function requiredUuid(value, field) {
  const id = requiredString(value, field);
  if (!uuidPattern.test(id)) fail(`Identificador ${field} não é UUID válido. A importação foi interrompida sem gravar dados.`);
  return id;
}

function optionalUuid(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return requiredUuid(value, field);
}

function uniqueBy(items, key, field) {
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    const value = requiredString(item?.[key], `${field}[${index}].${key}`);
    if (seen.has(value)) fail(`Identificador duplicado em ${field}.${key}; importação cancelada.`);
    seen.add(value);
  }
  return seen;
}

function normalizeDatabase(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('O backup não contém um objeto JSON válido.');

  const users = asArray(raw.users, 'users');
  const friendRelations = asArray(raw.friendRelations, 'friendRelations');
  const blocks = asArray(raw.blocks, 'blocks');
  const servers = asArray(raw.servers, 'servers').filter((server) => {
    return server?.id !== 'server-community' && !(server?.ownerId === 'system' && server?.name === 'Comunidade inicial');
  });
  const groups = asArray(raw.groups, 'groups');
  const messages = asArray(raw.messages, 'messages').filter((message) => message?.channelId !== 'geral');
  const pinnedMessages = asArray(raw.pinnedMessages, 'pinnedMessages');
  const sessions = asArray(raw.sessions, 'sessions');
  const auditLogs = asArray(raw.auditLogs, 'auditLogs');

  const userIds = uniqueBy(users, 'id', 'users');
  const serverIds = uniqueBy(servers, 'id', 'servers');
  const groupIds = uniqueBy(groups, 'id', 'groups');
  const messageIds = uniqueBy(messages, 'id', 'messages');

  const rows = Object.fromEntries(tableNames.map((name) => [name, []]));

  for (const [index, user] of users.entries()) {
    const id = requiredUuid(user.id, `users[${index}].id`);
    rows.pc_users.push([
      id,
      requiredString(user.username, `users[${index}].username`),
      requiredString(user.displayName, `users[${index}].displayName`),
      requiredString(user.friendCode, `users[${index}].friendCode`),
      ['online', 'idle', 'dnd', 'invisible'].includes(user.status) ? user.status : 'online',
      optionalString(user.avatarData), optionalString(user.bio), optionalString(user.bannerData),
      requiredString(user.passwordSalt, `users[${index}].passwordSalt`),
      requiredString(user.passwordHash, `users[${index}].passwordHash`),
      optionalString(user.email),
      user.emailVerifiedAt ? isoDate(user.emailVerifiedAt, `users[${index}].emailVerifiedAt`) : null,
      optionalString(user.emailVerificationTokenHash),
      user.emailVerificationExpiresAt ? isoDate(user.emailVerificationExpiresAt, `users[${index}].emailVerificationExpiresAt`) : null,
      optionalString(user.passwordResetTokenHash),
      user.passwordResetExpiresAt ? isoDate(user.passwordResetExpiresAt, `users[${index}].passwordResetExpiresAt`) : null,
      isoDate(user.createdAt, `users[${index}].createdAt`)
    ]);
  }

  for (const [index, relation] of friendRelations.entries()) {
    const from = requiredUuid(relation.fromUserId, `friendRelations[${index}].fromUserId`);
    const to = requiredUuid(relation.toUserId, `friendRelations[${index}].toUserId`);
    if (!userIds.has(from) || !userIds.has(to)) fail(`Amizade ${index} referencia usuário ausente.`);
    rows.pc_friend_relations.push([
      requiredUuid(relation.id, `friendRelations[${index}].id`), from, to,
      ['pending', 'accepted', 'declined'].includes(relation.status) ? relation.status : 'pending',
      isoDate(relation.createdAt, `friendRelations[${index}].createdAt`)
    ]);
  }

  for (const [index, block] of blocks.entries()) {
    const userId = requiredUuid(block.userId, `blocks[${index}].userId`);
    const blockedUserId = requiredUuid(block.blockedUserId, `blocks[${index}].blockedUserId`);
    if (!userIds.has(userId) || !userIds.has(blockedUserId)) fail(`Bloqueio ${index} referencia usuário ausente.`);
    rows.pc_blocks.push([
      requiredUuid(block.id, `blocks[${index}].id`), userId, blockedUserId,
      isoDate(block.createdAt, `blocks[${index}].createdAt`)
    ]);
  }

  for (const [index, server] of servers.entries()) {
    const serverId = requiredUuid(server.id, `servers[${index}].id`);
    const ownerId = requiredUuid(server.ownerId, `servers[${index}].ownerId`);
    if (!userIds.has(ownerId)) fail(`Servidor ${index} referencia proprietário ausente.`);
    const memberIds = [...new Set(asArray(server.memberIds, `servers[${index}].memberIds`).map((id, memberIndex) => {
      const uuid = requiredUuid(id, `servers[${index}].memberIds[${memberIndex}]`);
      if (!userIds.has(uuid)) fail(`Servidor ${index} referencia membro ausente.`);
      return uuid;
    }))];
    if (!memberIds.includes(ownerId)) memberIds.push(ownerId);
    const createdAt = isoDate(server.createdAt, `servers[${index}].createdAt`);

    rows.pc_servers.push([
      serverId,
      requiredString(server.name, `servers[${index}].name`),
      typeof server.description === 'string' ? server.description : '',
      optionalString(server.iconData), optionalString(server.bannerData), ownerId,
      requiredString(server.inviteCode, `servers[${index}].inviteCode`),
      requiredString(server.channelId, `servers[${index}].channelId`),
      server.template === 'friends' ? 'friends' : 'community', createdAt,
      server.voiceStatusPermissionMigrated === true,
      server.voiceMembersPermissionMigrated === true
    ]);

    for (const memberId of memberIds) rows.pc_server_members.push([serverId, memberId, createdAt]);

    const categories = asArray(server.categories, `servers[${index}].categories`);
    const categoryIds = uniqueBy(categories, 'id', `servers[${index}].categories`);
    for (const [catIndex, category] of categories.entries()) {
      if (!['text', 'voice'].includes(category.type)) fail(`Tipo de categoria inválido em servidor ${index}, categoria ${catIndex}.`);
      rows.pc_server_categories.push([
        requiredString(category.id, `servers[${index}].categories[${catIndex}].id`), serverId,
        requiredString(category.name, `servers[${index}].categories[${catIndex}].name`), category.type,
        isoDate(category.createdAt, `servers[${index}].categories[${catIndex}].createdAt`, createdAt)
      ]);
    }

    const channels = asArray(server.channels, `servers[${index}].channels`);
    uniqueBy(channels, 'id', `servers[${index}].channels`);
    for (const [channelIndex, channel] of channels.entries()) {
      if (!['text', 'voice'].includes(channel.type)) fail(`Tipo de canal inválido em servidor ${index}, canal ${channelIndex}.`);
      const categoryId = optionalString(channel.categoryId);
      if (categoryId && !categoryIds.has(categoryId)) fail(`Canal ${channelIndex} referencia categoria ausente no servidor ${index}.`);
      rows.pc_server_channels.push([
        requiredString(channel.id, `servers[${index}].channels[${channelIndex}].id`), serverId,
        requiredString(channel.name, `servers[${index}].channels[${channelIndex}].name`), channel.type,
        categoryId, optionalString(channel.topic), optionalString(channel.status),
        typeof channel.stageMode === 'boolean' ? channel.stageMode : null,
        typeof channel.temporary === 'boolean' ? channel.temporary : null,
        isoDate(channel.createdAt, `servers[${index}].channels[${channelIndex}].createdAt`, createdAt)
      ]);
    }

    const roles = asArray(server.roles, `servers[${index}].roles`);
    const roleIds = uniqueBy(roles, 'id', `servers[${index}].roles`);
    for (const [roleIndex, role] of roles.entries()) {
      const permissions = asArray(role.permissions, `servers[${index}].roles[${roleIndex}].permissions`);
      const invalid = permissions.filter((permission) => !permissionKeys.has(permission));
      if (invalid.length) fail(`Cargo ${roleIndex} do servidor ${index} possui permissões desconhecidas.`);
      const color = typeof role.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(role.color) ? role.color : '#aab2c0';
      rows.pc_server_roles.push([
        requiredString(role.id, `servers[${index}].roles[${roleIndex}].id`), serverId,
        requiredString(role.name, `servers[${index}].roles[${roleIndex}].name`), color,
        [...new Set(permissions)], Number.isInteger(role.position) ? role.position : 0,
        isoDate(role.createdAt, `servers[${index}].roles[${roleIndex}].createdAt`, createdAt)
      ]);
    }

    const memberRoleIds = server.memberRoleIds && typeof server.memberRoleIds === 'object' && !Array.isArray(server.memberRoleIds)
      ? server.memberRoleIds : {};
    for (const [memberIdRaw, roleListRaw] of Object.entries(memberRoleIds)) {
      const memberId = requiredUuid(memberIdRaw, `servers[${index}].memberRoleIds key`);
      if (!memberIds.includes(memberId)) fail(`Atribuição de cargo referencia membro ausente no servidor ${index}.`);
      const roleList = asArray(roleListRaw, `servers[${index}].memberRoleIds[memberId]`);
      for (const roleId of roleList) {
        if (!roleIds.has(roleId)) fail(`Atribuição de cargo referencia cargo ausente no servidor ${index}.`);
        rows.pc_server_member_roles.push([serverId, memberId, requiredString(roleId, 'memberRoleIds.roleId'), createdAt]);
      }
    }

    rows.pc_server_invites.push([
      requiredString(server.inviteCode, `servers[${index}].inviteCode`), serverId, ownerId,
      createdAt, null, null, 0, null
    ]);
  }

  for (const [index, group] of groups.entries()) {
    const groupId = requiredUuid(group.id, `groups[${index}].id`);
    const ownerId = requiredUuid(group.ownerId, `groups[${index}].ownerId`);
    if (!userIds.has(ownerId)) fail(`Grupo ${index} referencia proprietário ausente.`);
    const createdAt = isoDate(group.createdAt, `groups[${index}].createdAt`);
    rows.pc_groups.push([
      groupId, requiredString(group.name, `groups[${index}].name`), ownerId,
      requiredString(group.channelId, `groups[${index}].channelId`),
      requiredString(group.voiceChannelId, `groups[${index}].voiceChannelId`), createdAt
    ]);
    const memberIds = [...new Set(asArray(group.memberIds, `groups[${index}].memberIds`).map((id, memberIndex) => {
      const uuid = requiredUuid(id, `groups[${index}].memberIds[${memberIndex}]`);
      if (!userIds.has(uuid)) fail(`Grupo ${index} referencia membro ausente.`);
      return uuid;
    }))];
    if (!memberIds.includes(ownerId)) memberIds.push(ownerId);
    for (const memberId of memberIds) rows.pc_group_members.push([groupId, memberId, createdAt]);
  }

  for (const [index, message] of messages.entries()) {
    const senderId = optionalUuid(message.senderId, `messages[${index}].senderId`);
    if (senderId && !userIds.has(senderId)) fail(`Mensagem ${index} referencia remetente ausente.`);
    const attachments = asArray(message.attachments, `messages[${index}].attachments`);
    const reactions = asArray(message.reactions, `messages[${index}].reactions`);
    rows.pc_messages.push([
      requiredUuid(message.id, `messages[${index}].id`),
      requiredString(message.channelId, `messages[${index}].channelId`),
      typeof message.content === 'string' ? message.content : '',
      requiredString(message.author, `messages[${index}].author`), senderId,
      isoDate(message.createdAt, `messages[${index}].createdAt`),
      message.editedAt ? isoDate(message.editedAt, `messages[${index}].editedAt`) : null,
      JSON.stringify(attachments), message.replyTo ? JSON.stringify(message.replyTo) : null,
      JSON.stringify(reactions)
    ]);
  }

  for (const [index, pin] of pinnedMessages.entries()) {
    const messageId = requiredUuid(pin.messageId, `pinnedMessages[${index}].messageId`);
    const pinnedBy = requiredUuid(pin.pinnedBy, `pinnedMessages[${index}].pinnedBy`);
    if (!messageIds.has(messageId) || !userIds.has(pinnedBy)) fail(`Mensagem fixada ${index} referencia mensagem ou usuário ausente.`);
    rows.pc_pinned_messages.push([
      requiredString(pin.channelId, `pinnedMessages[${index}].channelId`), messageId, pinnedBy,
      isoDate(pin.pinnedAt, `pinnedMessages[${index}].pinnedAt`)
    ]);
  }

  for (const [index, session] of sessions.entries()) {
    const userId = requiredUuid(session.userId, `sessions[${index}].userId`);
    if (!userIds.has(userId)) fail(`Sessão ${index} referencia usuário ausente.`);
    const tokenHash = requiredString(session.tokenHash, `sessions[${index}].tokenHash`);
    if (!/^[a-f0-9]{64}$/i.test(tokenHash)) fail(`Hash de sessão inválido no registro ${index}.`);
    const createdAt = isoDate(session.createdAt, `sessions[${index}].createdAt`);
    const expiresAt = isoDate(session.expiresAt, `sessions[${index}].expiresAt`);
    if (Date.parse(expiresAt) <= Date.parse(createdAt)) fail(`Expiração inválida na sessão ${index}.`);
    rows.pc_sessions.push([tokenHash, userId, createdAt, expiresAt]);
  }

  for (const [index, log] of auditLogs.entries()) {
    const serverId = requiredUuid(log.serverId, `auditLogs[${index}].serverId`);
    const actorId = requiredUuid(log.actorId, `auditLogs[${index}].actorId`);
    const targetId = optionalUuid(log.targetId, `auditLogs[${index}].targetId`);
    if (!serverIds.has(serverId) || !userIds.has(actorId) || (targetId && !userIds.has(targetId))) {
      fail(`Registro de auditoria ${index} referencia servidor ou usuário ausente.`);
    }
    rows.pc_moderation_audit_logs.push([
      requiredUuid(log.id, `auditLogs[${index}].id`), serverId, actorId, targetId,
      requiredString(log.action, `auditLogs[${index}].action`),
      typeof log.details === 'string' ? log.details : '',
      isoDate(log.createdAt, `auditLogs[${index}].createdAt`)
    ]);
  }

  return rows;
}

const insertDefinitions = {
  pc_users: ['id','username','display_name','friend_code','status','avatar_data','bio','banner_data','password_salt','password_hash','email','email_verified_at','email_verification_token_hash','email_verification_expires_at','password_reset_token_hash','password_reset_expires_at','created_at'],
  pc_sessions: ['token_hash','user_id','created_at','expires_at'],
  pc_friend_relations: ['id','from_user_id','to_user_id','status','created_at'],
  pc_blocks: ['id','user_id','blocked_user_id','created_at'],
  pc_servers: ['id','name','description','icon_data','banner_data','owner_id','invite_code','default_channel_id','template','created_at','voice_status_permission_migrated','voice_members_permission_migrated'],
  pc_server_members: ['server_id','user_id','joined_at'],
  pc_server_categories: ['id','server_id','name','type','created_at'],
  pc_server_channels: ['id','server_id','name','type','category_id','topic','status','stage_mode','temporary','created_at'],
  pc_server_roles: ['id','server_id','name','color','permissions','position','created_at'],
  pc_server_member_roles: ['server_id','user_id','role_id','assigned_at'],
  pc_groups: ['id','name','owner_id','channel_id','voice_channel_id','created_at'],
  pc_group_members: ['group_id','user_id','joined_at'],
  pc_messages: ['id','channel_id','content','author','sender_id','created_at','edited_at','attachments','reply_to','reactions'],
  pc_pinned_messages: ['channel_id','message_id','pinned_by','pinned_at'],
  pc_moderation_audit_logs: ['id','server_id','actor_id','target_id','action','details','created_at'],
  pc_server_invites: ['code','server_id','created_by','created_at','expires_at','max_uses','uses','revoked_at'],
  pc_user_reports: ['id','reporter_id','target_user_id','target_message_id','server_id','reason','details','status','created_at','reviewed_at','reviewed_by']
};

async function getCounts(client) {
  const counts = {};
  for (const table of tableNames) {
    const result = await client.query(`select count(*)::int as count from public.${table}`);
    counts[table] = result.rows[0].count;
  }
  return counts;
}

function printCounts(title, counts) {
  console.log(`\n${title}`);
  for (const table of tableNames) console.log(`  ${table}: ${counts[table]}`);
}

async function insertRows(client, table, rows) {
  const columns = insertDefinitions[table];
  for (const row of rows) {
    const placeholders = row.map((_, index) => `$${index + 1}`).join(', ');
    await client.query(
      `insert into public.${table} (${columns.join(', ')}) values (${placeholders})`,
      row
    );
  }
}

async function main() {
  if (!allowedModes.has(mode) || !inputPath) {
    console.log('Uso: node apps/server/scripts/migrate-json-to-supabase.mjs --preview "CAMINHO\\database.json"');
    console.log('     node apps/server/scripts/migrate-json-to-supabase.mjs --apply "CAMINHO\\database.json"');
    process.exitCode = 2;
    return;
  }

  const connectionString = process.env.SUPABASE_DB_URL?.trim();
  if (!connectionString) fail('SUPABASE_DB_URL não está configurada em apps/server/.env.');

  const resolvedInput = path.resolve(inputPath);
  const rawText = await readFile(resolvedInput, 'utf8');
  const rawDatabase = JSON.parse(rawText);
  const rows = normalizeDatabase(rawDatabase);
  const expectedCounts = Object.fromEntries(tableNames.map((table) => [table, rows[table].length]));

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
  const client = await pool.connect();
  try {
    const missingTables = [];
    for (const table of tableNames) {
      const result = await client.query('select to_regclass($1) as relation', [`public.${table}`]);
      if (!result.rows[0].relation) missingTables.push(table);
    }
    if (missingTables.length) fail(`Tabelas ausentes no Supabase: ${missingTables.join(', ')}. Execute primeiro o SQL 001.`);

    const beforeCounts = await getCounts(client);
    printCounts('REGISTROS PREPARADOS A PARTIR DO BACKUP (nenhum dado foi exibido)', expectedCounts);
    printCounts('REGISTROS JÁ EXISTENTES NO SUPABASE', beforeCounts);

    if (mode === '--preview') {
      const nonEmpty = Object.entries(beforeCounts).filter(([, count]) => count > 0).map(([table]) => table);
      if (nonEmpty.length) {
        console.log(`\nPRÉVIA CONCLUÍDA. Para preservar dados existentes, a importação não poderá prosseguir enquanto estas tabelas tiverem dados: ${nonEmpty.join(', ')}`);
      } else {
        console.log('\nPRÉVIA CONCLUÍDA. As 17 tabelas estão vazias e a validação do backup passou. Nenhum dado foi gravado.');
      }
      return;
    }

    const nonEmpty = Object.entries(beforeCounts).filter(([, count]) => count > 0).map(([table]) => table);
    if (nonEmpty.length) fail(`Importação bloqueada: existem dados nas tabelas ${nonEmpty.join(', ')}. Nenhuma linha foi inserida.`);

    await client.query('begin');
    try {
      const insideCounts = await getCounts(client);
      const changed = Object.entries(insideCounts).filter(([, count]) => count > 0).map(([table]) => table);
      if (changed.length) fail(`Importação bloqueada por alteração concorrente nas tabelas: ${changed.join(', ')}.`);

      const order = [
        'pc_users', 'pc_servers', 'pc_server_categories', 'pc_server_channels', 'pc_server_roles',
        'pc_server_members', 'pc_server_member_roles', 'pc_groups', 'pc_group_members',
        'pc_friend_relations', 'pc_blocks', 'pc_messages', 'pc_pinned_messages', 'pc_sessions',
        'pc_moderation_audit_logs', 'pc_server_invites'
      ];
      for (const table of order) await insertRows(client, table, rows[table]);

      const afterCounts = await getCounts(client);
      for (const table of tableNames) {
        if (afterCounts[table] !== expectedCounts[table]) {
          fail(`Conferência falhou na tabela ${table}: esperado ${expectedCounts[table]}, encontrado ${afterCounts[table]}.`);
        }
      }
      await client.query('commit');
      printCounts('IMPORTAÇÃO CONCLUÍDA — CONTAGEM VALIDADA', afterCounts);
      console.log('\nImportação concluída. O banco JSON original não foi alterado.');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : 'Erro desconhecido';
  console.error(`\n[Supabase Migration] ${message}`);
  console.error('Nenhum arquivo local foi alterado. Se a importação estava em andamento, a transação foi revertida.');
  process.exitCode = 1;
});
