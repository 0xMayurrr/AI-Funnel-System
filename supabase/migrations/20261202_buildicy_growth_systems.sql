-- Migration: Buildicy AI Growth Systems (3 Packages, Business DNA, Notifications, Webhook Logs)

-- 1. Update Service Packages to Starter, Growth, and Scale
insert into public.service_packages (code, name, limits_config) values
  ('starter', 'Starter — AI Funnel & Booking System', '{"funnels": 3, "leads_per_month": 500, "ai_calls_per_month": 1500, "team_seats": 3}'::jsonb),
  ('growth', 'Growth — AI Funnel + AI Receptionist', '{"funnels": 10, "leads_per_month": 2500, "ai_calls_per_month": 7500, "team_seats": 10}'::jsonb),
  ('scale', 'Scale — AI Growth Intelligence', '{"funnels": -1, "leads_per_month": 10000, "ai_calls_per_month": 30000, "team_seats": 25}'::jsonb)
on conflict (code) do update set
  name = excluded.name,
  limits_config = excluded.limits_config;

-- 2. Business DNA Profiles & Approval Workflow
create table if not exists public.business_dna_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'submitted_for_review', 'changes_requested', 'approved')),
  dna_payload jsonb not null default '{}'::jsonb,
  conflicts jsonb not null default '[]'::jsonb,
  completeness_score integer not null default 0 check (completeness_score between 0 and 100),
  client_approved_at timestamptz,
  admin_approved_at timestamptz,
  admin_review_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.business_dna_profiles enable row level security;
create policy tenant_select_dna on public.business_dna_profiles for select to authenticated using (public.is_workspace_member(workspace_id) or public.is_platform_admin());
create policy tenant_upsert_dna on public.business_dna_profiles for all to authenticated using (public.is_workspace_member(workspace_id) or public.is_platform_admin());

-- 3. Admin-Controlled AI Growth Engine Configuration
create table if not exists public.ai_growth_configs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  model text not null default 'gpt-4o-mini',
  orchestration_mode text not null default 'langgraph_state_graph' check (orchestration_mode in ('langgraph_state_graph', 'single_pass')),
  qualification_threshold integer not null default 65,
  auto_book_threshold integer not null default 80,
  confidence_threshold numeric not null default 0.72,
  system_instructions text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.ai_growth_configs enable row level security;
create policy admin_only_growth_config on public.ai_growth_configs for all to authenticated using (public.is_platform_admin());

-- 4. Client Notifications
create table if not exists public.workspace_notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  notification_type text not null,
  title text not null,
  body text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.workspace_notifications enable row level security;
create policy tenant_select_notifications on public.workspace_notifications for select to authenticated using (public.is_workspace_member(workspace_id));
create policy tenant_update_notifications on public.workspace_notifications for update to authenticated using (public.is_workspace_member(workspace_id));

-- 5. Integration & Webhook Logs
create table if not exists public.webhook_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  integration text not null,
  event text not null,
  status text not null check (status in ('live_connected', 'demo_simulation', 'failed')),
  http_status integer,
  latency_ms integer,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.webhook_logs enable row level security;
create policy admin_select_webhook_logs on public.webhook_logs for select to authenticated using (public.is_platform_admin());
