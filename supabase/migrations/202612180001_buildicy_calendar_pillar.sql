-- Buildicy Calendar (B Calendar) — Premium Pillar Migration
-- Forward-only, idempotent migration for workspace entitlements, usage tracking,
-- and persisted AI Daily Briefings. Never modifies or deletes existing appointments.

create table if not exists public.calendar_entitlements (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  enabled boolean not null default false,
  plan_tier text not null default 'none' check (plan_tier in ('none', 'pro', 'enterprise')),
  ai_enabled boolean not null default false,
  features jsonb not null default '{
    "smart_scheduling": true,
    "ai_assistant": true,
    "appointment_intelligence": true,
    "no_show_intelligence": true,
    "daily_briefing": true,
    "calendar_optimisation": true,
    "google_calendar_sync": false
  }'::jsonb,
  activated_at timestamptz,
  revoked_at timestamptz,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.calendar_usage_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  feature_key text not null,
  actor_user_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_calendar_usage_logs_workspace_created
  on public.calendar_usage_logs (workspace_id, created_at desc);

create table if not exists public.calendar_briefings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  briefing_date date not null,
  summary text not null,
  metrics jsonb not null default '{}'::jsonb,
  recommended_actions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (workspace_id, briefing_date)
);

alter table public.calendar_entitlements enable row level security;
alter table public.calendar_usage_logs enable row level security;
alter table public.calendar_briefings enable row level security;

drop policy if exists calendar_entitlements_tenant_select on public.calendar_entitlements;
create policy calendar_entitlements_tenant_select
  on public.calendar_entitlements for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists calendar_usage_logs_tenant_select on public.calendar_usage_logs;
create policy calendar_usage_logs_tenant_select
  on public.calendar_usage_logs for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists calendar_briefings_tenant_select on public.calendar_briefings;
create policy calendar_briefings_tenant_select
  on public.calendar_briefings for select to authenticated
  using (public.is_workspace_member(workspace_id));
