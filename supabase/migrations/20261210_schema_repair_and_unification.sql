-- ==============================================================================
-- Buildicy AI Funnel Systems — Component 2: Schema Repair & Unification
-- Migration: 20261210_schema_repair_and_unification.sql
--
-- Purpose:
--   1. Add is_demo isolation flag to public.workspaces and update admin RPCs.
--   2. Unify public.appointments across 202611200001, 20261122, and 20261208
--      (drop legacy NOT NULLs, add canonical columns, backfill safely, add
--       composite indexes & transactional conflict-safe booking RPC).
--   3. Unify public.followup_sequences across 202611200001 and 20261122
--      (add missing trigger_event, channel, created_at, updated_at, default version).
--   4. Remove redundant duplicate index idx_leads_email (leads_workspace_email
--      already indexes (workspace_id, email_normalized) where non-null) and add
--      missing conversation/message composite indexes.
--   5. Harden record_funnel_view() to check ai_funnel module enablement.
--
-- Safety:
--   - Non-destructive: no tables dropped, no user data deleted/truncated.
--   - Idempotent: uses IF NOT EXISTS / IF EXISTS / CREATE OR REPLACE.
--   - Safe for both clean installs and existing production databases.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Workspaces: Demo vs Production Isolation
-- ------------------------------------------------------------------------------
alter table public.workspaces
  add column if not exists is_demo boolean not null default false;

-- Deterministic backfill for known seeded demo workspace slugs only
update public.workspaces
set is_demo = true
where slug in ('prestige-realty', 'apex-advisory', 'vanguard-edu')
  and is_demo = false;

create index if not exists idx_workspaces_is_demo
  on public.workspaces(is_demo, status);

create or replace function public.admin_list_workspaces()
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'platform administrator required' using errcode = '42501';
  end if;

  return query
  select jsonb_build_object(
    'id', w.id,
    'name', w.name,
    'slug', w.slug,
    'status', w.status,
    'is_demo', w.is_demo,
    'created_at', w.created_at,
    'package_code', sp.code,
    'package_name', sp.name,
    'member_count', (
      select count(*)
      from public.workspace_memberships m
      where m.workspace_id = w.id and m.status = 'active'
    ),
    'modules', coalesce(
      (
        select jsonb_object_agg(wm.module_code, wm.enabled)
        from public.workspace_modules wm
        where wm.workspace_id = w.id
      ),
      '{}'::jsonb
    )
  )
  from public.workspaces w
  left join public.service_packages sp on w.service_package_id = sp.id
  order by w.created_at desc;
end $$;

revoke all on function public.admin_list_workspaces() from public;
grant execute on function public.admin_list_workspaces() to authenticated;

create or replace function public.admin_operational_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  prod_ws_ids uuid[];
begin
  if not public.is_platform_admin() then
    raise exception 'platform administrator required' using errcode = '42501';
  end if;

  select coalesce(array_agg(id), '{}'::uuid[])
  into prod_ws_ids
  from public.workspaces
  where is_demo = false;

  return jsonb_build_object(
    'workspaces', (select count(*) from public.workspaces where is_demo = false),
    'active_workspaces', (select count(*) from public.workspaces where is_demo = false and status = 'active'),
    'demo_workspaces', (select count(*) from public.workspaces where is_demo = true),
    'leads', (select count(*) from public.leads where workspace_id = any(prod_ws_ids)),
    'pending_actions', (select count(*) from public.scheduled_actions where workspace_id = any(prod_ws_ids) and state in ('pending', 'retry')),
    'failed_actions', (select count(*) from public.scheduled_actions where workspace_id = any(prod_ws_ids) and state = 'failed'),
    'ai_calls_24h', (select count(*) from public.ai_usage_records where workspace_id = any(prod_ws_ids) and created_at >= now() - interval '24 hours')
  );
end $$;

revoke all on function public.admin_operational_overview() from public;
grant execute on function public.admin_operational_overview() to authenticated;

-- ------------------------------------------------------------------------------
-- 2. Canonical public.appointments Schema Repair
-- ------------------------------------------------------------------------------
-- Drop legacy NOT NULL constraints from 202611200001 so direct & manual
-- appointments can be inserted without a pre-existing booking_request_id.
alter table public.appointments
  alter column booking_request_id drop not null,
  alter column starts_at drop not null,
  alter column confirmation_source drop not null;

alter table public.appointments
  add column if not exists lead_id uuid references public.leads(id) on delete cascade,
  add column if not exists conversation_id uuid,
  add column if not exists agent_id uuid,
  add column if not exists property_id uuid,
  add column if not exists title text not null default 'Consultation',
  add column if not exists description text,
  add column if not exists appointment_type text not null default 'consultation',
  add column if not exists start_time timestamptz,
  add column if not exists end_time timestamptz,
  add column if not exists duration_minutes integer not null default 60,
  add column if not exists timezone text not null default 'UTC',
  add column if not exists status text not null default 'pending',
  add column if not exists booking_mode text not null default 'manual',
  add column if not exists booking_source text not null default 'manual',
  add column if not exists external_calendar_event_id text,
  add column if not exists external_calendar_provider text,
  add column if not exists rescheduled_from_id uuid references public.appointments(id) on delete set null,
  add column if not exists reschedule_count integer not null default 0,
  add column if not exists cancellation_reason text,
  add column if not exists cancelled_at timestamptz,
  add column if not exists attendance_outcome text,
  add column if not exists no_show_at timestamptz,
  add column if not exists location text,
  add column if not exists meeting_link text,
  add column if not exists notes text,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

-- Safe deterministic backfill from legacy 202611200001 columns
update public.appointments
set start_time = starts_at
where start_time is null and starts_at is not null;

update public.appointments
set end_time = starts_at + interval '60 minutes'
where end_time is null and starts_at is not null;

update public.appointments
set external_calendar_event_id = external_reference
where external_calendar_event_id is null and external_reference is not null;

update public.appointments
set status = 'confirmed',
    booking_mode = 'connected_calendar'
where booking_request_id is not null
  and confirmation_source is not null
  and status = 'pending';

-- Normalize check constraints on public.appointments
alter table public.appointments drop constraint if exists appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check
  check (status in ('pending', 'confirmed', 'reminded', 'rescheduled', 'completed', 'visited', 'no_show', 'cancelled'));

alter table public.appointments drop constraint if exists appointments_booking_mode_check;
alter table public.appointments
  add constraint appointments_booking_mode_check
  check (booking_mode in ('connected_calendar', 'manual'));

alter table public.appointments drop constraint if exists appointments_duration_check;
alter table public.appointments
  add constraint appointments_duration_check
  check (duration_minutes > 0 and duration_minutes <= 1440);

alter table public.appointments drop constraint if exists appointments_time_order_check;
alter table public.appointments
  add constraint appointments_time_order_check
  check (end_time is null or start_time is null or end_time > start_time);

alter table public.appointments drop constraint if exists appointments_attendance_outcome_check;
alter table public.appointments
  add constraint appointments_attendance_outcome_check
  check (attendance_outcome is null or attendance_outcome in ('attended', 'no_show', 'cancelled', 'rescheduled'));

-- Composite tenant-safe FK to conversations when conversation_id is provided
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'appointments_workspace_conversation_fkey'
  ) then
    alter table public.appointments
      add constraint appointments_workspace_conversation_fkey
      foreign key (workspace_id, conversation_id)
      references public.conversations(workspace_id, id)
      on delete set null;
  end if;
end $$;

-- Keep legacy starts_at and canonical start_time/updated_at synchronized
create or replace function public.sync_appointment_timestamps()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.start_time is null and new.starts_at is not null then
    new.start_time := new.starts_at;
  elsif new.starts_at is null and new.start_time is not null then
    new.starts_at := new.start_time;
  end if;

  if new.start_time is not null and new.end_time is null then
    new.end_time := new.start_time + make_interval(mins => greatest(1, coalesce(new.duration_minutes, 60)));
  end if;

  if new.start_time is not null and new.end_time is not null then
    new.duration_minutes := greatest(1, round(extract(epoch from (new.end_time - new.start_time)) / 60.0)::integer);
  end if;

  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_appointments_sync_timestamps on public.appointments;
create trigger trg_appointments_sync_timestamps
  before insert or update on public.appointments
  for each row
  execute function public.sync_appointment_timestamps();

create index if not exists idx_appointments_workspace_time
  on public.appointments(workspace_id, start_time);

create index if not exists idx_appointments_workspace_lead
  on public.appointments(workspace_id, lead_id, start_time desc);

create index if not exists idx_appointments_agent_conflict
  on public.appointments(workspace_id, agent_id, start_time, end_time)
  where agent_id is not null and status in ('pending', 'confirmed', 'reminded', 'rescheduled');

-- Transactional conflict-safe appointment creation RPC
create or replace function public.create_appointment_safe(
  selected_workspace uuid,
  p_lead_id uuid,
  p_agent_id uuid default null,
  p_conversation_id uuid default null,
  p_title text default 'Consultation',
  p_appointment_type text default 'consultation',
  p_start_time timestamptz default now(),
  p_end_time timestamptz default null,
  p_timezone text default 'UTC',
  p_booking_mode text default 'manual',
  p_booking_source text default 'manual',
  p_external_calendar_event_id text default null,
  p_external_calendar_provider text default null,
  p_location text default null,
  p_notes text default null
)
returns public.appointments
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_end timestamptz;
  resolved_status text;
  conflict_id uuid;
  created public.appointments%rowtype;
begin
  if selected_workspace is null or not public.has_workspace_permission(selected_workspace, 'leads.manage') then
    raise exception 'lead management permission required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.leads l where l.id = p_lead_id and l.workspace_id = selected_workspace
  ) then
    raise exception 'lead not found in workspace' using errcode = 'P0002';
  end if;

  if p_booking_mode not in ('connected_calendar', 'manual') then
    raise exception 'invalid booking_mode' using errcode = '22023';
  end if;

  resolved_end := coalesce(p_end_time, p_start_time + interval '60 minutes');
  if resolved_end <= p_start_time then
    raise exception 'end_time must be after start_time' using errcode = '22023';
  end if;

  -- Lock potentially overlapping active appointments for the same agent in this workspace
  if p_agent_id is not null then
    select a.id into conflict_id
    from public.appointments a
    where a.workspace_id = selected_workspace
      and a.agent_id = p_agent_id
      and a.status in ('pending', 'confirmed', 'reminded', 'rescheduled')
      and a.start_time < resolved_end
      and coalesce(a.end_time, a.start_time + interval '60 minutes') > p_start_time
    for update
    limit 1;

    if conflict_id is not null then
      raise exception 'appointment slot conflict for assigned agent' using errcode = '23P01';
    end if;
  end if;

  -- Mode B (manual) is always 'pending' until human confirmation;
  -- Mode A (connected_calendar) is 'confirmed' only with an external calendar event reference.
  resolved_status := case
    when p_booking_mode = 'connected_calendar' and nullif(trim(coalesce(p_external_calendar_event_id, '')), '') is not null
      then 'confirmed'
    else 'pending'
  end;

  insert into public.appointments (
    workspace_id, lead_id, agent_id, conversation_id, title, appointment_type,
    start_time, end_time, timezone, status, booking_mode, booking_source,
    external_calendar_event_id, external_calendar_provider, location, notes
  ) values (
    selected_workspace, p_lead_id, p_agent_id, p_conversation_id,
    coalesce(nullif(trim(p_title), ''), 'Consultation'),
    coalesce(nullif(trim(p_appointment_type), ''), 'consultation'),
    p_start_time, resolved_end, coalesce(nullif(trim(p_timezone), ''), 'UTC'),
    resolved_status, p_booking_mode, coalesce(nullif(trim(p_booking_source), ''), 'manual'),
    p_external_calendar_event_id, p_external_calendar_provider, p_location, p_notes
  )
  returning * into created;

  return created;
end $$;

revoke all on function public.create_appointment_safe(uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, text, text) from public;
grant execute on function public.create_appointment_safe(uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, text, text) to authenticated;

-- ------------------------------------------------------------------------------
-- 3. Canonical public.followup_sequences Schema Repair
-- ------------------------------------------------------------------------------
alter table public.followup_sequences
  alter column version set default 1;

alter table public.followup_sequences
  add column if not exists trigger_event text not null default 'form_submitted',
  add column if not exists channel text not null default 'email',
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

-- Expand status check constraint safely to support both legacy ('draft','active','inactive') and 'paused'
do $$
declare
  c_name text;
begin
  for c_name in
    select conname
    from pg_constraint
    where conrelid = 'public.followup_sequences'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%status%'
  loop
    execute format('alter table public.followup_sequences drop constraint %I', c_name);
  end loop;
end $$;

alter table public.followup_sequences
  add constraint followup_sequences_status_check
  check (status in ('draft', 'active', 'paused', 'inactive'));

alter table public.followup_sequences drop constraint if exists followup_sequences_channel_check;
alter table public.followup_sequences
  add constraint followup_sequences_channel_check
  check (channel in ('email', 'whatsapp', 'multi'));

create index if not exists idx_followup_sequences_workspace_status
  on public.followup_sequences(workspace_id, status, created_at desc);

-- ------------------------------------------------------------------------------
-- 4. Index Cleanup & Composite Query Indexes
-- ------------------------------------------------------------------------------
-- Remove redundant non-partial duplicate of leads_workspace_email (202611200001)
drop index if exists public.idx_leads_email;

create index if not exists idx_conversations_workspace_lead
  on public.conversations(workspace_id, lead_id);

create index if not exists idx_conversation_messages_conv_created
  on public.conversation_messages(workspace_id, conversation_id, created_at asc);

-- ------------------------------------------------------------------------------
-- 5. Harden record_funnel_view() with ai_funnel module check
-- ------------------------------------------------------------------------------
create or replace function public.record_funnel_view(requested_slug text, request_fingerprint text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_funnel record;
begin
  select f.id, f.workspace_id, f.status into target_funnel
  from public.funnels f
  where f.slug = requested_slug and f.status = 'published'
  limit 1;

  if target_funnel.id is null then
    return jsonb_build_object('recorded', false, 'reason', 'funnel_not_found');
  end if;

  if not exists (
    select 1
    from public.workspace_modules wm
    where wm.workspace_id = target_funnel.workspace_id
      and wm.module_code = 'ai_funnel'
      and wm.enabled = true
  ) then
    return jsonb_build_object('recorded', false, 'reason', 'module_disabled');
  end if;

  insert into public.funnel_views (workspace_id, funnel_id, fingerprint)
  values (target_funnel.workspace_id, target_funnel.id, request_fingerprint);

  return jsonb_build_object('recorded', true, 'funnel_id', target_funnel.id);
end $$;

revoke all on function public.record_funnel_view(text, text) from public;
grant execute on function public.record_funnel_view(text, text) to anon, authenticated;
