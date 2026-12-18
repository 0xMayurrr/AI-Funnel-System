-- ==============================================================================
-- Buildicy AI Funnel Systems — Module 05: Appointment & Booking Backend
-- Migration: 202612160004_booking_backend_infrastructure.sql
-- ==============================================================================

-- 1. Extend public.appointments with canonical booking metadata & lifecycle timestamps
alter table public.appointments
  add column if not exists booking_reference text,
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmed_by uuid references public.profiles(id) on delete set null,
  add column if not exists attended_at timestamptz,
  add column if not exists created_by uuid references public.profiles(id) on delete set null,
  add column if not exists updated_by uuid references public.profiles(id) on delete set null,
  add column if not exists customer_contact_ref text,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

-- Backfill booking_reference for existing rows deterministically
update public.appointments
set booking_reference = 'BK-' || upper(substr(replace(id::text, '-', ''), 1, 8))
where booking_reference is null;

create unique index if not exists idx_appointments_ws_booking_ref
  on public.appointments(workspace_id, booking_reference)
  where booking_reference is not null;

create index if not exists idx_appointments_ws_status_start
  on public.appointments(workspace_id, status, start_time asc);

create index if not exists idx_appointments_ws_active_window
  on public.appointments(workspace_id, start_time, end_time)
  where status in ('pending', 'confirmed', 'reminded', 'rescheduled');

-- 2. Extend public.booking_configs with full workspace booking settings
alter table public.booking_configs
  add column if not exists timezone text not null default 'UTC',
  add column if not exists booking_settings jsonb not null default '{
    "available_days": [1, 2, 3, 4, 5],
    "opening_hours": {
      "0": { "enabled": false, "start": "09:00", "end": "17:00" },
      "1": { "enabled": true, "start": "09:00", "end": "17:00" },
      "2": { "enabled": true, "start": "09:00", "end": "17:00" },
      "3": { "enabled": true, "start": "09:00", "end": "17:00" },
      "4": { "enabled": true, "start": "09:00", "end": "17:00" },
      "5": { "enabled": true, "start": "09:00", "end": "17:00" },
      "6": { "enabled": false, "start": "09:00", "end": "17:00" }
    },
    "appointment_duration_minutes": 30,
    "buffer_minutes": 10,
    "min_advance_minutes": 60,
    "max_advance_days": 60,
    "break_periods": [],
    "blocked_dates": [],
    "require_confirmation": true,
    "allow_cancellation": true,
    "cancellation_cutoff_minutes": 120,
    "allow_rescheduling": true,
    "reschedule_cutoff_minutes": 120,
    "max_bookings_per_slot": 1,
    "appointment_types": [
      { "code": "consultation", "label": "Consultation", "duration_minutes": 30 },
      { "code": "site_visit", "label": "Site Visit", "duration_minutes": 60 },
      { "code": "virtual_meeting", "label": "Virtual Meeting", "duration_minutes": 30 }
    ]
  }'::jsonb;

-- 3. Append-only Appointment History & Audit Trail
create table if not exists public.appointment_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  event_type text not null check (event_type in (
    'created',
    'updated',
    'confirmed',
    'rescheduled',
    'cancelled',
    'attended',
    'no_show',
    'admin_override'
  )),
  previous_status text,
  new_status text,
  actor_type text not null default 'user' check (actor_type in ('user', 'admin', 'system', 'ai_agent')),
  actor_id uuid references public.profiles(id) on delete set null,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_appointment_history_ws_apt
  on public.appointment_history(workspace_id, appointment_id, created_at desc);

create index if not exists idx_appointment_history_ws_created
  on public.appointment_history(workspace_id, created_at desc);

alter table public.appointment_history enable row level security;

drop policy if exists "Workspace members read appointment history" on public.appointment_history;
create policy "Workspace members read appointment history"
  on public.appointment_history
  for select
  to authenticated
  using (public.has_workspace_permission(workspace_id, 'leads.read'));

drop policy if exists "Workspace operators insert appointment history" on public.appointment_history;
create policy "Workspace operators insert appointment history"
  on public.appointment_history
  for insert
  to authenticated
  with check (public.has_workspace_permission(workspace_id, 'leads.manage'));

-- 4. Upgrade create_appointment_safe with workspace-level advisory locking,
--    buffer/capacity conflict checks, booking_reference generation, and atomic history insert.
drop function if exists public.create_appointment_safe(
  uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, text, text
);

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
  p_notes text default null,
  p_description text default null,
  p_buffer_minutes integer default 0,
  p_max_bookings_per_slot integer default 1,
  p_require_confirmation boolean default true,
  p_customer_contact_ref text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.appointments
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_end timestamptz;
  resolved_status text;
  resolved_duration integer;
  resolved_ref text;
  buffer_iv interval;
  overlap_count integer;
  created public.appointments%rowtype;
  caller_id uuid;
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

  resolved_end := coalesce(p_end_time, p_start_time + interval '30 minutes');
  if resolved_end <= p_start_time then
    raise exception 'end_time must be after start_time' using errcode = '22023';
  end if;

  resolved_duration := greatest(1, least(1440, round(extract(epoch from (resolved_end - p_start_time)) / 60.0)::integer));
  buffer_iv := make_interval(mins => greatest(0, coalesce(p_buffer_minutes, 0)));

  -- Serialize concurrent booking attempts per workspace to eliminate empty-slot race conditions
  perform pg_advisory_xact_lock(hashtext('apt:' || selected_workspace::text));

  select count(*) into overlap_count
  from public.appointments a
  where a.workspace_id = selected_workspace
    and a.status in ('pending', 'confirmed', 'reminded', 'rescheduled')
    and (a.start_time - buffer_iv) < resolved_end
    and (coalesce(a.end_time, a.start_time + interval '30 minutes') + buffer_iv) > p_start_time;

  if overlap_count >= greatest(1, coalesce(p_max_bookings_per_slot, 1)) then
    raise exception 'appointment slot conflict: capacity reached' using errcode = '23P01';
  end if;

  resolved_status := case
    when p_booking_mode = 'connected_calendar' and nullif(trim(coalesce(p_external_calendar_event_id, '')), '') is not null
      then 'confirmed'
    when coalesce(p_require_confirmation, true) = false
      then 'confirmed'
    else 'pending'
  end;

  resolved_ref := 'BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  caller_id := auth.uid();

  insert into public.appointments (
    workspace_id, lead_id, agent_id, conversation_id, title, description, appointment_type,
    start_time, end_time, duration_minutes, timezone, status, booking_mode, booking_source,
    external_calendar_event_id, external_calendar_provider, location, notes,
    booking_reference, confirmed_at, confirmed_by, created_by, customer_contact_ref, metadata
  ) values (
    selected_workspace, p_lead_id, p_agent_id, p_conversation_id,
    coalesce(nullif(trim(p_title), ''), 'Consultation'),
    p_description,
    coalesce(nullif(trim(p_appointment_type), ''), 'consultation'),
    p_start_time, resolved_end, resolved_duration,
    coalesce(nullif(trim(p_timezone), ''), 'UTC'),
    resolved_status, p_booking_mode, coalesce(nullif(trim(p_booking_source), ''), 'manual'),
    p_external_calendar_event_id, p_external_calendar_provider, p_location, p_notes,
    resolved_ref,
    case when resolved_status = 'confirmed' then now() else null end,
    case when resolved_status = 'confirmed' then caller_id else null end,
    caller_id,
    p_customer_contact_ref,
    coalesce(p_metadata, '{}'::jsonb)
  )
  returning * into created;

  insert into public.appointment_history (
    workspace_id, appointment_id, event_type, previous_status, new_status,
    actor_type, actor_id, reason, metadata
  ) values (
    selected_workspace, created.id, 'created', null, resolved_status,
    'user', caller_id, 'Appointment created',
    jsonb_build_object(
      'booking_reference', resolved_ref,
      'start_time', p_start_time,
      'end_time', resolved_end,
      'timezone', coalesce(nullif(trim(p_timezone), ''), 'UTC'),
      'booking_source', coalesce(nullif(trim(p_booking_source), ''), 'manual')
    )
  );

  return created;
end $$;

revoke all on function public.create_appointment_safe(
  uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, text, text, text, integer, integer, boolean, text, jsonb
) from public;
grant execute on function public.create_appointment_safe(
  uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, text, text, text, integer, integer, boolean, text, jsonb
) to authenticated;

-- 5. Transactional, race-safe reschedule RPC
create or replace function public.reschedule_appointment_safe(
  selected_workspace uuid,
  p_appointment_id uuid,
  p_new_start_time timestamptz,
  p_new_end_time timestamptz default null,
  p_timezone text default null,
  p_reason text default null,
  p_buffer_minutes integer default 0,
  p_max_bookings_per_slot integer default 1
)
returns public.appointments
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.appointments%rowtype;
  resolved_end timestamptz;
  resolved_duration integer;
  buffer_iv interval;
  overlap_count integer;
  updated public.appointments%rowtype;
  caller_id uuid;
begin
  if selected_workspace is null or not public.has_workspace_permission(selected_workspace, 'leads.manage') then
    raise exception 'lead management permission required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('apt:' || selected_workspace::text));

  select * into existing
  from public.appointments a
  where a.id = p_appointment_id and a.workspace_id = selected_workspace
  for update;

  if existing.id is null then
    raise exception 'appointment not found' using errcode = 'P0002';
  end if;

  if existing.status in ('cancelled', 'completed', 'visited', 'no_show') then
    raise exception 'cannot reschedule appointment in terminal status %', existing.status using errcode = '22023';
  end if;

  resolved_duration := coalesce(
    case when p_new_end_time is not null then greatest(1, least(1440, round(extract(epoch from (p_new_end_time - p_new_start_time)) / 60.0)::integer)) else null end,
    existing.duration_minutes,
    30
  );
  resolved_end := coalesce(p_new_end_time, p_new_start_time + make_interval(mins => resolved_duration));

  if resolved_end <= p_new_start_time then
    raise exception 'end_time must be after start_time' using errcode = '22023';
  end if;

  buffer_iv := make_interval(mins => greatest(0, coalesce(p_buffer_minutes, 0)));

  select count(*) into overlap_count
  from public.appointments a
  where a.workspace_id = selected_workspace
    and a.id <> p_appointment_id
    and a.status in ('pending', 'confirmed', 'reminded', 'rescheduled')
    and (a.start_time - buffer_iv) < resolved_end
    and (coalesce(a.end_time, a.start_time + interval '30 minutes') + buffer_iv) > p_new_start_time;

  if overlap_count >= greatest(1, coalesce(p_max_bookings_per_slot, 1)) then
    raise exception 'appointment slot conflict: capacity reached' using errcode = '23P01';
  end if;

  caller_id := auth.uid();

  update public.appointments
  set start_time = p_new_start_time,
      end_time = resolved_end,
      duration_minutes = resolved_duration,
      timezone = coalesce(nullif(trim(p_timezone), ''), existing.timezone, 'UTC'),
      status = 'rescheduled',
      reschedule_count = coalesce(existing.reschedule_count, 0) + 1,
      updated_at = now(),
      updated_by = caller_id
  where id = p_appointment_id and workspace_id = selected_workspace
  returning * into updated;

  insert into public.appointment_history (
    workspace_id, appointment_id, event_type, previous_status, new_status,
    actor_type, actor_id, reason, metadata
  ) values (
    selected_workspace, p_appointment_id, 'rescheduled', existing.status, 'rescheduled',
    'user', caller_id, coalesce(nullif(trim(p_reason), ''), 'Appointment rescheduled'),
    jsonb_build_object(
      'previous_start_time', existing.start_time,
      'previous_end_time', existing.end_time,
      'new_start_time', p_new_start_time,
      'new_end_time', resolved_end,
      'timezone', updated.timezone
    )
  );

  return updated;
end $$;

revoke all on function public.reschedule_appointment_safe(
  uuid, uuid, timestamptz, timestamptz, text, text, integer, integer
) from public;
grant execute on function public.reschedule_appointment_safe(
  uuid, uuid, timestamptz, timestamptz, text, text, integer, integer
) to authenticated;
