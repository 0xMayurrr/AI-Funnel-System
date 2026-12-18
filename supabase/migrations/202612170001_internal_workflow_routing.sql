-- Module 04: Internal Workflow Routing & Execution Infrastructure
-- Forward-only, idempotent migration extending workflow_executions and adding
-- centralized event ingestion, versioned workflow definitions, step-level
-- execution persistence, dead-letter tracking, and lease-based claiming.

-- 1. Centralized Event Ingestion
create table if not exists public.workflow_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  event_type text not null,
  entity_type text not null,
  entity_id text not null,
  payload jsonb not null default '{}'::jsonb,
  source text not null default 'platform',
  correlation_id text,
  idempotency_key text not null,
  schema_version text not null default '1.0',
  status text not null default 'ingested' check (status in ('ingested', 'routed', 'ignored', 'failed')),
  routed_execution_ids jsonb not null default '[]'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, idempotency_key),
  unique (workspace_id, id)
);

create index if not exists idx_workflow_events_workspace_created
  on public.workflow_events (workspace_id, created_at desc);

create index if not exists idx_workflow_events_type_entity
  on public.workflow_events (workspace_id, event_type, entity_id);

-- 2. Workflow Definitions & Immutable Versions
create table if not exists public.workflow_definitions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid,
  key text not null,
  name text not null,
  description text not null default '',
  trigger_event text not null,
  active_version integer not null default 1 check (active_version >= 1),
  enabled boolean not null default true,
  requires_approval boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_workflow_definitions_platform_key
  on public.workflow_definitions (key)
  where workspace_id is null;

create unique index if not exists uq_workflow_definitions_workspace_key
  on public.workflow_definitions (workspace_id, key)
  where workspace_id is not null;

create index if not exists idx_workflow_definitions_trigger
  on public.workflow_definitions (trigger_event, enabled);

create table if not exists public.workflow_definition_versions (
  id uuid primary key default gen_random_uuid(),
  definition_id uuid not null references public.workflow_definitions(id) on delete cascade,
  workspace_id uuid,
  version integer not null check (version >= 1),
  trigger_event text not null,
  steps jsonb not null default '[]'::jsonb,
  execution_config jsonb not null default '{}'::jsonb,
  retry_policy jsonb not null default '{"max_attempts":3,"base_delay_minutes":2,"max_delay_minutes":60}'::jsonb,
  timeout_policy jsonb not null default '{"step_timeout_ms":15000,"execution_timeout_ms":60000}'::jsonb,
  approval_required boolean not null default false,
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  unique (definition_id, version)
);

-- 3. Extend workflow_executions for Generalized Durable Execution
alter table public.workflow_executions
  alter column sequence_id drop not null;

alter table public.workflow_executions
  drop constraint if exists workflow_executions_state_check;

alter table public.workflow_executions
  add constraint workflow_executions_state_check
  check (
    state in (
      'pending',
      'queued',
      'running',
      'succeeded',
      'completed',
      'retry',
      'retrying',
      'failed',
      'waiting_for_approval',
      'cancelled',
      'timed_out',
      'partially_completed'
    )
  );

alter table public.workflow_executions
  add column if not exists event_id uuid,
  add column if not exists event_type text,
  add column if not exists definition_id uuid,
  add column if not exists definition_version integer,
  add column if not exists entity_type text,
  add column if not exists entity_id text,
  add column if not exists correlation_id text,
  add column if not exists max_attempts integer not null default 3,
  add column if not exists next_retry_at timestamptz,
  add column if not exists claimed_by text,
  add column if not exists locked_until timestamptz,
  add column if not exists approval_required boolean not null default false,
  add column if not exists approval_status text not null default 'not_required',
  add column if not exists approved_by uuid,
  add column if not exists approved_at timestamptz,
  add column if not exists dna_version integer,
  add column if not exists started_at timestamptz,
  add column if not exists completed_at timestamptz,
  add column if not exists last_error text,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table public.workflow_executions
  drop constraint if exists workflow_executions_approval_status_check;

alter table public.workflow_executions
  add constraint workflow_executions_approval_status_check
  check (approval_status in ('not_required', 'pending', 'approved', 'rejected'));

create index if not exists idx_workflow_executions_claimable
  on public.workflow_executions (state, next_retry_at, locked_until)
  where state in ('pending', 'queued', 'retry', 'retrying', 'running');

create index if not exists idx_workflow_executions_workspace_created
  on public.workflow_executions (workspace_id, created_at desc);

create index if not exists idx_workflow_executions_entity
  on public.workflow_executions (workspace_id, entity_type, entity_id);

-- 4. Step-Level Execution Persistence
create table if not exists public.workflow_step_executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  execution_id uuid not null,
  step_index integer not null check (step_index >= 0),
  step_key text not null,
  step_name text not null,
  step_type text not null,
  status text not null default 'pending' check (
    status in (
      'pending',
      'running',
      'completed',
      'retrying',
      'failed',
      'skipped',
      'waiting_for_approval',
      'cancelled',
      'timed_out'
    )
  ),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 3 check (max_attempts >= 1),
  input_ref jsonb not null default '{}'::jsonb,
  output_ref jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  idempotency_key text not null,
  retry_config jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id)
    references public.workflow_executions (workspace_id, id) on delete cascade,
  unique (execution_id, step_key),
  unique (workspace_id, idempotency_key)
);

create index if not exists idx_workflow_step_executions_execution
  on public.workflow_step_executions (execution_id, step_index asc);

-- 5. Dead-Letter Queue for Permanently Failed Workflows
create table if not exists public.workflow_dead_letters (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  execution_id uuid not null,
  event_id uuid,
  event_type text,
  failed_step_key text,
  error_code text,
  error_message text,
  payload jsonb not null default '{}'::jsonb,
  resolved boolean not null default false,
  resolved_at timestamptz,
  resolved_by uuid,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id)
    references public.workflow_executions (workspace_id, id) on delete cascade
);

create index if not exists idx_workflow_dead_letters_workspace
  on public.workflow_dead_letters (workspace_id, resolved, created_at desc);

-- 6. Row-Level Security (Tenant Isolation)
alter table public.workflow_events enable row level security;
alter table public.workflow_definitions enable row level security;
alter table public.workflow_definition_versions enable row level security;
alter table public.workflow_step_executions enable row level security;
alter table public.workflow_dead_letters enable row level security;

drop policy if exists workflow_events_tenant_select on public.workflow_events;
create policy workflow_events_tenant_select
  on public.workflow_events for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists workflow_definitions_tenant_select on public.workflow_definitions;
create policy workflow_definitions_tenant_select
  on public.workflow_definitions for select to authenticated
  using (workspace_id is null or public.is_workspace_member(workspace_id));

drop policy if exists workflow_definition_versions_tenant_select on public.workflow_definition_versions;
create policy workflow_definition_versions_tenant_select
  on public.workflow_definition_versions for select to authenticated
  using (workspace_id is null or public.is_workspace_member(workspace_id));

drop policy if exists workflow_step_executions_tenant_select on public.workflow_step_executions;
create policy workflow_step_executions_tenant_select
  on public.workflow_step_executions for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists workflow_dead_letters_tenant_select on public.workflow_dead_letters;
create policy workflow_dead_letters_tenant_select
  on public.workflow_dead_letters for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- 7. Atomic PostgreSQL Workflow Claiming & Crash-Lease Recovery RPC
create or replace function public.claim_due_workflows(
  batch_size integer default 25,
  worker_id text default 'node-worker',
  lease_seconds integer default 300
)
returns setof public.workflow_executions
language plpgsql
security definer
set search_path = public
as $$
declare
  now_ts timestamptz := now();
  lease_until timestamptz := now_ts + make_interval(secs => greatest(30, least(3600, coalesce(lease_seconds, 300))));
  safe_batch integer := greatest(1, least(100, coalesce(batch_size, 25)));
begin
  return query
  with due as (
    select we.id
    from public.workflow_executions we
    where (
      (we.state in ('pending', 'queued', 'retry', 'retrying')
       and (we.next_retry_at is null or we.next_retry_at <= now_ts))
      or
      (we.state = 'running'
       and we.locked_until is not null
       and we.locked_until <= now_ts)
    )
    order by we.created_at asc
    limit safe_batch
    for update skip locked
  )
  update public.workflow_executions we
  set
    state = 'running',
    claimed_by = coalesce(nullif(worker_id, ''), 'node-worker'),
    locked_until = lease_until,
    started_at = coalesce(we.started_at, now_ts),
    attempt = we.attempt + 1,
    updated_at = now_ts
  from due
  where we.id = due.id
  returning we.*;
end;
$$;

revoke all on function public.claim_due_workflows(integer, text, integer) from public, anon, authenticated;
grant execute on function public.claim_due_workflows(integer, text, integer) to service_role;
