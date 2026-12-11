-- ==============================================================================
-- Buildicy AI Funnel Systems — Platform Agents, Campaigns, Tasks & Recovery
-- Migration: 20261211_platform_agents_automations_bookings.sql
-- ==============================================================================

-- 1. AI Agent Execution Traces (Observability & Cost Metering)
create table if not exists public.ai_agent_executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent_name text not null,
  agent_version text not null default '1.0.0',
  prompt_version text not null default 'v1',
  model text not null default 'gpt-4o-mini',
  lead_id uuid references public.leads(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  input_summary jsonb not null default '{}'::jsonb,
  output_payload jsonb not null default '{}'::jsonb,
  confidence numeric check (confidence is null or (confidence >= 0 and confidence <= 1)),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  latency_ms integer not null default 0,
  validation_status text not null default 'validated' check (validation_status in ('validated', 'failed', 'fallback')),
  error_message text,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_agent_exec_workspace_time on public.ai_agent_executions(workspace_id, created_at desc);
create index if not exists idx_ai_agent_exec_agent_name on public.ai_agent_executions(workspace_id, agent_name, created_at desc);

-- 2. Inbound & Outbound Campaigns
create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  objective text not null default '',
  direction text not null check (direction in ('inbound', 'outbound')),
  channel text not null default 'whatsapp' check (channel in ('web_form', 'web_chat', 'whatsapp', 'instagram', 'messenger', 'meta_lead_ads', 'email', 'multi')),
  funnel_id uuid references public.funnels(id) on delete set null,
  audience_filter jsonb not null default '{}'::jsonb,
  message_template text not null default '',
  ai_instructions text not null default '',
  client_approved boolean not null default false,
  approved_at timestamptz,
  approved_by uuid references public.profiles(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'stopped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_campaigns_workspace_dir on public.campaigns(workspace_id, direction, status);

create table if not exists public.campaign_enrollments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  state text not null default 'enrolled' check (state in ('enrolled', 'active', 'responded', 'booked', 'opted_out', 'completed', 'stopped')),
  last_message_at timestamptz,
  messages_sent_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id, campaign_id, lead_id)
);
create index if not exists idx_campaign_enrollments_lookup on public.campaign_enrollments(workspace_id, campaign_id, state);

-- 3. Anonymous Website Visitor Tracking & Consented Identity Linkage
create table if not exists public.visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_key text not null,
  visitor_fingerprint text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  referrer_url text,
  landing_url text,
  consent_granted boolean not null default false,
  linked_lead_id uuid references public.leads(id) on delete set null,
  linked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id, session_key)
);
create index if not exists idx_visitor_sessions_ws on public.visitor_sessions(workspace_id, created_at desc);

create table if not exists public.visitor_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id uuid not null references public.visitor_sessions(id) on delete cascade,
  event_type text not null,
  page_url text,
  event_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_visitor_events_session on public.visitor_events(workspace_id, session_id, created_at desc);

-- 4. Follow-Up Tasks & Human Handover Queue
create table if not exists public.follow_up_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  assigned_agent_id uuid references public.agents(id) on delete set null,
  task_type text not null default 'follow_up' check (task_type in ('handover', 'manual_booking_confirm', 'callback', 'follow_up')),
  title text not null,
  description text not null default '',
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high', 'urgent')),
  due_at timestamptz,
  status text not null default 'open' check (status in ('open', 'in_progress', 'completed', 'cancelled')),
  outcome text,
  outcome_notes text,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_follow_up_tasks_ws on public.follow_up_tasks(workspace_id, status, due_at);

-- 5. Optional Calendar Connections (Mode A)
create table if not exists public.calendar_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider in ('google_calendar', 'outlook_calendar')),
  account_email text,
  credentials_encrypted text,
  calendar_id text default 'primary',
  working_hours jsonb not null default '{}'::jsonb,
  buffer_minutes integer not null default 15,
  status text not null default 'disconnected' check (status in ('connected', 'disconnected', 'error')),
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  unique(workspace_id, provider)
);

-- 6. AI No-Show Recovery Lifecycle
create table if not exists public.no_show_recovery_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  recovery_status text not null default 'eligible' check (recovery_status in (
    'eligible', 'pending', 'scheduled', 'sent', 'responded',
    'reschedule_requested', 'recovered', 'unsuccessful', 'suppressed', 'cancelled'
  )),
  channel text not null default 'whatsapp',
  message_content text,
  attempt_number integer not null default 1,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_noshow_recovery_ws on public.no_show_recovery_attempts(workspace_id, recovery_status, created_at desc);

-- 7. Suppression / Opt-Out Registry
create table if not exists public.suppression_list (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (channel in ('email', 'whatsapp', 'instagram', 'messenger', 'all')),
  contact_identifier text not null,
  reason text not null default 'user_opted_out',
  suppressed_at timestamptz not null default now(),
  unique(workspace_id, channel, contact_identifier)
);

-- 8. Business DNA Version History
create table if not exists public.business_dna_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  version integer not null,
  dna_payload jsonb not null,
  status text not null default 'approved',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(workspace_id, version)
);

-- 9. Enable RLS & Tenant Isolation Policies on All New Tables
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'ai_agent_executions',
    'campaigns',
    'campaign_enrollments',
    'visitor_sessions',
    'visitor_events',
    'follow_up_tasks',
    'calendar_connections',
    'no_show_recovery_attempts',
    'suppression_list',
    'business_dna_versions'
  ]
  loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('drop policy if exists tenant_select on public.%I;', tbl);
    execute format('drop policy if exists tenant_insert on public.%I;', tbl);
    execute format('drop policy if exists tenant_update on public.%I;', tbl);
    execute format('drop policy if exists tenant_delete on public.%I;', tbl);

    execute format(
      'create policy tenant_select on public.%I for select to authenticated using (public.is_workspace_member(workspace_id) or public.is_platform_admin());',
      tbl
    );
    execute format(
      'create policy tenant_insert on public.%I for insert to authenticated with check (public.has_workspace_permission(workspace_id, ''leads.manage'') or public.is_platform_admin());',
      tbl
    );
    execute format(
      'create policy tenant_update on public.%I for update to authenticated using (public.has_workspace_permission(workspace_id, ''leads.manage'') or public.is_platform_admin()) with check (public.has_workspace_permission(workspace_id, ''leads.manage'') or public.is_platform_admin());',
      tbl
    );
    execute format(
      'create policy tenant_delete on public.%I for delete to authenticated using (public.has_workspace_permission(workspace_id, ''workspace.manage'') or public.is_platform_admin());',
      tbl
    );
  end loop;
end $$;
