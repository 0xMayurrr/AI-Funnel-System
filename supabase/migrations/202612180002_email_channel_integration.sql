-- Core Email Channel Integration Migration
-- Forward-only, idempotent migration for workspace email configuration,
-- templates/signatures, threaded inbound/outbound message tracking, and suppressions.

create table if not exists public.email_channel_configs (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  provider text not null default 'resend' check (provider in ('resend', 'gmail_oauth', 'smtp_relay')),
  sender_name text not null default 'Buildicy Concierge',
  sender_email text not null default '',
  reply_to_email text not null default '',
  inbound_address text not null default '',
  signature_text text not null default '',
  signature_html text not null default '',
  auto_reply_enabled boolean not null default true,
  ai_personalisation_enabled boolean not null default true,
  verified boolean not null default false,
  status text not null default 'configured' check (status in ('disconnected', 'configured', 'verified', 'error')),
  daily_limit integer not null default 500 check (daily_limit >= 1 and daily_limit <= 50000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_email_channel_configs_inbound
  on public.email_channel_configs (inbound_address)
  where inbound_address <> '';

create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  category text not null default 'follow_up' check (category in ('welcome', 'qualification', 'follow_up', 'booking', 'reminder', 'custom')),
  subject_template text not null,
  body_template text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_email_templates_workspace
  on public.email_templates (workspace_id, active, created_at desc);

create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  direction text not null check (direction in ('inbound', 'outbound')),
  provider text not null default 'resend',
  provider_message_id text,
  rfc_message_id text,
  in_reply_to text,
  thread_id text,
  from_email text not null,
  to_email text not null,
  subject text not null default '',
  body_text text not null default '',
  body_html text not null default '',
  delivery_status text not null default 'queued' check (
    delivery_status in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'received')
  ),
  bounce_reason text,
  idempotency_key text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, idempotency_key)
);

create index if not exists idx_email_messages_workspace_created
  on public.email_messages (workspace_id, created_at desc);

create index if not exists idx_email_messages_lead_thread
  on public.email_messages (workspace_id, lead_id, thread_id);

create index if not exists idx_email_messages_provider_ref
  on public.email_messages (provider_message_id)
  where provider_message_id is not null;

create table if not exists public.email_suppressions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email_normalized text not null,
  reason text not null default 'unsubscribe' check (reason in ('unsubscribe', 'hard_bounce', 'complaint', 'manual')),
  source text not null default 'link',
  created_at timestamptz not null default now(),
  unique (workspace_id, email_normalized)
);

create index if not exists idx_email_suppressions_workspace
  on public.email_suppressions (workspace_id, created_at desc);

alter table public.email_channel_configs enable row level security;
alter table public.email_templates enable row level security;
alter table public.email_messages enable row level security;
alter table public.email_suppressions enable row level security;

drop policy if exists email_channel_configs_tenant_select on public.email_channel_configs;
create policy email_channel_configs_tenant_select
  on public.email_channel_configs for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists email_templates_tenant_select on public.email_templates;
create policy email_templates_tenant_select
  on public.email_templates for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists email_messages_tenant_select on public.email_messages;
create policy email_messages_tenant_select
  on public.email_messages for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists email_suppressions_tenant_select on public.email_suppressions;
create policy email_suppressions_tenant_select
  on public.email_suppressions for select to authenticated
  using (public.is_workspace_member(workspace_id));
