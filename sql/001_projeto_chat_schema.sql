-- Projeto Chat — esquema inicial PostgreSQL / Supabase
-- Compatível com os modelos usados pelo servidor 0.22.0.
-- IMPORTANTE: esta migração cria tabelas vazias. Ela NÃO importa database.json
-- e NÃO conecta o servidor ao Supabase por si só.

begin;

-- ---------------------------------------------------------------------------
-- 1. Usuários e sessões (autenticação continua sendo validada pelo servidor
--    Express nesta primeira fase; nunca expor hashes ou sessões ao navegador).
-- ---------------------------------------------------------------------------
create table if not exists public.pc_users (
  id uuid primary key,
  username text not null,
  display_name text not null,
  friend_code text not null,
  status text not null default 'online'
    check (status in ('online', 'idle', 'dnd', 'invisible')),
  avatar_data text,
  bio text,
  banner_data text,
  password_salt text not null,
  password_hash text not null,
  email text,
  email_verified_at timestamptz,
  email_verification_token_hash text,
  email_verification_expires_at timestamptz,
  password_reset_token_hash text,
  password_reset_expires_at timestamptz,
  created_at timestamptz not null default now(),
  constraint pc_users_username_length check (char_length(username) between 3 and 20),
  constraint pc_users_display_name_length check (char_length(display_name) between 1 and 32)
);

create unique index if not exists pc_users_username_lower_uq
  on public.pc_users (lower(username));
create unique index if not exists pc_users_email_lower_uq
  on public.pc_users (lower(email)) where email is not null;
create unique index if not exists pc_users_friend_code_uq
  on public.pc_users (friend_code);
create unique index if not exists pc_users_email_verification_token_uq
  on public.pc_users (email_verification_token_hash)
  where email_verification_token_hash is not null;
create unique index if not exists pc_users_password_reset_token_uq
  on public.pc_users (password_reset_token_hash)
  where password_reset_token_hash is not null;

create table if not exists public.pc_sessions (
  token_hash char(64) primary key,
  user_id uuid not null references public.pc_users(id) on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  constraint pc_sessions_token_hash_format check (token_hash ~ '^[a-fA-F0-9]{64}$'),
  constraint pc_sessions_expiry_after_creation check (expires_at > created_at)
);
create index if not exists pc_sessions_user_expiry_idx
  on public.pc_sessions (user_id, expires_at desc);

-- ---------------------------------------------------------------------------
-- 2. Amigos e bloqueios.
-- ---------------------------------------------------------------------------
create table if not exists public.pc_friend_relations (
  id uuid primary key,
  from_user_id uuid not null references public.pc_users(id) on delete cascade,
  to_user_id uuid not null references public.pc_users(id) on delete cascade,
  status text not null check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  constraint pc_friend_relations_no_self check (from_user_id <> to_user_id),
  constraint pc_friend_relations_pair_uq unique (from_user_id, to_user_id)
);
create index if not exists pc_friend_relations_incoming_idx
  on public.pc_friend_relations (to_user_id, status, created_at desc);
create index if not exists pc_friend_relations_outgoing_idx
  on public.pc_friend_relations (from_user_id, status, created_at desc);

create table if not exists public.pc_blocks (
  id uuid primary key,
  user_id uuid not null references public.pc_users(id) on delete cascade,
  blocked_user_id uuid not null references public.pc_users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint pc_blocks_no_self check (user_id <> blocked_user_id),
  constraint pc_blocks_pair_uq unique (user_id, blocked_user_id)
);
create index if not exists pc_blocks_blocked_user_idx
  on public.pc_blocks (blocked_user_id);

-- ---------------------------------------------------------------------------
-- 3. Servidores, membros, categorias, canais e cargos.
-- ---------------------------------------------------------------------------
create table if not exists public.pc_servers (
  id uuid primary key,
  name text not null check (char_length(name) between 2 and 48),
  description text not null default '',
  icon_data text,
  banner_data text,
  owner_id uuid not null references public.pc_users(id) on delete restrict,
  invite_code text not null unique,
  default_channel_id text not null,
  template text not null default 'community' check (template in ('friends', 'community')),
  created_at timestamptz not null default now(),
  voice_status_permission_migrated boolean not null default false,
  voice_members_permission_migrated boolean not null default false
);
create index if not exists pc_servers_owner_idx on public.pc_servers (owner_id);

create table if not exists public.pc_server_members (
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  user_id uuid not null references public.pc_users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (server_id, user_id)
);
create index if not exists pc_server_members_user_idx
  on public.pc_server_members (user_id, joined_at desc);

create table if not exists public.pc_server_categories (
  id text primary key,
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  name text not null,
  type text not null check (type in ('text', 'voice')),
  created_at timestamptz not null default now(),
  unique (server_id, id)
);
create index if not exists pc_server_categories_server_idx
  on public.pc_server_categories (server_id);

create table if not exists public.pc_server_channels (
  id text primary key,
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  name text not null,
  type text not null check (type in ('text', 'voice')),
  category_id text references public.pc_server_categories(id) on delete set null,
  topic text,
  status text,
  stage_mode boolean,
  temporary boolean,
  created_at timestamptz not null default now(),
  unique (server_id, id)
);
create index if not exists pc_server_channels_server_idx
  on public.pc_server_channels (server_id, type);
create index if not exists pc_server_channels_category_idx
  on public.pc_server_channels (category_id);

create table if not exists public.pc_server_roles (
  id text primary key,
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  name text not null,
  color text not null default '#aab2c0' check (color ~ '^#[0-9a-fA-F]{6}$'),
  permissions text[] not null default '{}'::text[],
  position integer not null default 0,
  created_at timestamptz not null default now(),
  constraint pc_server_roles_permissions_valid check (
    permissions <@ array[
      'manage_server', 'manage_channels', 'manage_roles', 'manage_members',
      'pin_messages', 'manage_messages', 'manage_voice_status', 'manage_voice_members'
    ]::text[]
  ),
  unique (server_id, id)
);
create index if not exists pc_server_roles_server_position_idx
  on public.pc_server_roles (server_id, position desc);

create table if not exists public.pc_server_member_roles (
  server_id uuid not null,
  user_id uuid not null,
  role_id text not null references public.pc_server_roles(id) on delete cascade,
  assigned_at timestamptz not null default now(),
  primary key (server_id, user_id, role_id),
  foreign key (server_id, user_id)
    references public.pc_server_members(server_id, user_id) on delete cascade
);
create index if not exists pc_server_member_roles_user_idx
  on public.pc_server_member_roles (server_id, user_id);

-- ---------------------------------------------------------------------------
-- 4. Grupos de mensagens diretas.
-- ---------------------------------------------------------------------------
create table if not exists public.pc_groups (
  id uuid primary key,
  name text not null check (char_length(name) between 2 and 48),
  owner_id uuid not null references public.pc_users(id) on delete restrict,
  channel_id text not null unique,
  voice_channel_id text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.pc_group_members (
  group_id uuid not null references public.pc_groups(id) on delete cascade,
  user_id uuid not null references public.pc_users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists pc_group_members_user_idx
  on public.pc_group_members (user_id, group_id);

-- ---------------------------------------------------------------------------
-- 5. Mensagens, anexos, respostas, reações e mensagens fixadas.
--    channel_id permanece TEXT porque canais de servidor, grupos e DMs usam
--    identificadores de formatos diferentes no aplicativo atual.
-- ---------------------------------------------------------------------------
create table if not exists public.pc_messages (
  id uuid primary key,
  channel_id text not null,
  content text not null default '',
  author text not null,
  sender_id uuid references public.pc_users(id) on delete set null,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  attachments jsonb not null default '[]'::jsonb,
  reply_to jsonb,
  reactions jsonb not null default '[]'::jsonb,
  constraint pc_messages_attachments_array check (jsonb_typeof(attachments) = 'array'),
  constraint pc_messages_reactions_array check (jsonb_typeof(reactions) = 'array')
);
create index if not exists pc_messages_channel_created_idx
  on public.pc_messages (channel_id, created_at desc);
create index if not exists pc_messages_sender_created_idx
  on public.pc_messages (sender_id, created_at desc);

create table if not exists public.pc_pinned_messages (
  channel_id text not null,
  message_id uuid not null references public.pc_messages(id) on delete cascade,
  pinned_by uuid not null references public.pc_users(id) on delete restrict,
  pinned_at timestamptz not null default now(),
  primary key (channel_id, message_id)
);
create index if not exists pc_pinned_messages_channel_date_idx
  on public.pc_pinned_messages (channel_id, pinned_at desc);

-- ---------------------------------------------------------------------------
-- 6. Auditoria, convites avançados e denúncias.
--    pc_server_invites amplia o convite permanente atual com expiração, limite
--    de usos e revogação; a API será adaptada em uma etapa posterior.
-- ---------------------------------------------------------------------------
create table if not exists public.pc_moderation_audit_logs (
  id uuid primary key,
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  actor_id uuid not null references public.pc_users(id) on delete restrict,
  target_id uuid references public.pc_users(id) on delete set null,
  action text not null,
  details text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists pc_moderation_audit_server_date_idx
  on public.pc_moderation_audit_logs (server_id, created_at desc);

create table if not exists public.pc_server_invites (
  code text primary key,
  server_id uuid not null references public.pc_servers(id) on delete cascade,
  created_by uuid not null references public.pc_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  max_uses integer check (max_uses is null or max_uses > 0),
  uses integer not null default 0 check (uses >= 0),
  revoked_at timestamptz
);
create index if not exists pc_server_invites_server_idx
  on public.pc_server_invites (server_id, created_at desc);

create table if not exists public.pc_user_reports (
  id uuid primary key,
  reporter_id uuid not null references public.pc_users(id) on delete restrict,
  target_user_id uuid references public.pc_users(id) on delete set null,
  target_message_id uuid references public.pc_messages(id) on delete set null,
  server_id uuid references public.pc_servers(id) on delete set null,
  reason text not null,
  details text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'reviewing', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.pc_users(id) on delete set null
);
create index if not exists pc_user_reports_status_date_idx
  on public.pc_user_reports (status, created_at desc);
create index if not exists pc_user_reports_target_idx
  on public.pc_user_reports (target_user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 7. Segurança: o navegador não acessa estas tabelas diretamente.
--    O servidor Express fará as operações com a chave service_role privada.
--    Não criar políticas públicas para estas tabelas nesta primeira fase.
-- ---------------------------------------------------------------------------
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'pc_users', 'pc_sessions', 'pc_friend_relations', 'pc_blocks',
    'pc_servers', 'pc_server_members', 'pc_server_categories',
    'pc_server_channels', 'pc_server_roles', 'pc_server_member_roles',
    'pc_groups', 'pc_group_members', 'pc_messages', 'pc_pinned_messages',
    'pc_moderation_audit_logs', 'pc_server_invites', 'pc_user_reports'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on table public.%I from anon, authenticated', table_name);
    execute format('grant all on table public.%I to service_role', table_name);
  end loop;
end $$;

grant usage on schema public to service_role;

commit;

-- Verificação rápida após executar:
-- select table_name from information_schema.tables
-- where table_schema = 'public' and table_name like 'pc_%'
-- order by table_name;
