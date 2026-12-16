-- ==============================================================================
-- BUILDICY PRODUCTION FIX SCRIPT
-- Run this AFTER creating admin@buildicy.com manually in Supabase Auth dashboard
-- Replace ADMIN_UUID_HERE with the actual UUID of admin@buildicy.com from Auth
-- ==============================================================================

-- Step 1: Create tables if not already created (safe, idempotent)
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.service_packages (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  limits_config jsonb not null default '{}'::jsonb
);

insert into public.service_packages (code, name, limits_config) values
  ('starter', 'Starter Package', '{"funnels": 2, "leads_per_month": 500}'::jsonb),
  ('growth', 'Growth Package', '{"funnels": 10, "leads_per_month": 5000}'::jsonb),
  ('scale', 'Scale Package', '{"funnels": -1, "leads_per_month": -1}'::jsonb),
  ('custom', 'Custom Enterprise', '{"funnels": -1, "leads_per_month": -1}'::jsonb)
on conflict (code) do nothing;

create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  platform_role boolean not null default false
);

insert into public.roles(code, name, platform_role) values
  ('platform_admin', 'Buildicy Administrator', true),
  ('workspace_owner', 'Workspace Owner', false),
  ('workspace_admin', 'Workspace Administrator', false),
  ('workspace_operator', 'Workspace Operator', false),
  ('workspace_analyst', 'Read-only Analyst', false)
on conflict (code) do nothing;

create table if not exists public.permissions (
  code text primary key,
  description text not null
);

insert into public.permissions(code, description) values
  ('workspace.read', 'Read workspace details'),
  ('workspace.manage', 'Manage workspace settings'),
  ('funnels.read', 'View funnels'),
  ('funnels.manage', 'Create and edit funnels'),
  ('leads.read', 'View leads'),
  ('leads.manage', 'Manage lead status and details'),
  ('integrations.manage', 'Manage integrations'),
  ('workflows.read', 'View workflow executions'),
  ('workflows.manage', 'Manage follow-up workflows'),
  ('modules.manage', 'Configure enabled modules'),
  ('members.manage', 'Manage workspace memberships'),
  ('platform.workspaces.manage', 'Manage client workspaces'),
  ('platform.audit.read', 'View platform audit events')
on conflict (code) do nothing;

create table if not exists public.role_permissions (
  role_id uuid references public.roles(id) on delete cascade,
  permission_code text references public.permissions(code) on delete cascade,
  primary key(role_id, permission_code)
);

insert into public.role_permissions(role_id, permission_code)
select r.id, p.code from public.roles r cross join public.permissions p
where (r.code = 'platform_admin')
   or (r.code = 'workspace_owner')
   or (r.code = 'workspace_admin' and p.code not in ('platform.workspaces.manage','platform.audit.read','modules.manage'))
   or (r.code = 'workspace_operator' and p.code in ('workspace.read','funnels.read','funnels.manage','leads.read','leads.manage','workflows.read'))
   or (r.code = 'workspace_analyst' and p.code in ('workspace.read','funnels.read','leads.read','workflows.read'))
on conflict do nothing;

create table if not exists public.platform_admins (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.workspace_memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  role_id uuid not null references public.roles(id),
  status text not null default 'active' check(status in ('invited','active','suspended')),
  created_at timestamptz not null default now(),
  unique(workspace_id, profile_id)
);

create table if not exists public.module_catalog (
  code text primary key check(code in ('ai_funnel','lead_concierge','growth_engine')),
  name text not null,
  lifecycle text not null check(lifecycle in ('available','planned','retired'))
);

insert into public.module_catalog values
  ('ai_funnel', 'AI Funnel System', 'available'),
  ('lead_concierge', 'AI Lead Concierge', 'available'),
  ('growth_engine', 'Complete AI Growth Engine', 'available')
on conflict (code) do nothing;

create table if not exists public.workspace_modules (
  workspace_id uuid references public.workspaces(id) on delete cascade,
  module_code text references public.module_catalog(code),
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  primary key(workspace_id, module_code)
);

create table if not exists public.funnels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  slug text not null,
  status text not null default 'draft' check(status in ('draft','published','inactive')),
  published_version integer,
  headline text not null default '',
  description text not null default '',
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique(workspace_id, slug)
);

create table if not exists public.forms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  funnel_id uuid not null,
  name text not null,
  settings jsonb not null default '{}'::jsonb,
  foreign key(workspace_id, funnel_id) references public.funnels(workspace_id, id) on delete cascade
);

create table if not exists public.form_fields (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  form_id uuid not null,
  field_key text not null,
  label text not null,
  field_type text not null check(field_type in ('text','email','phone','select','textarea','checkbox')),
  required boolean not null default false,
  position integer not null default 0,
  validation jsonb not null default '{}'::jsonb,
  unique(workspace_id, form_id, field_key),
  foreign key(workspace_id, form_id) references public.forms(workspace_id, id) on delete cascade
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  email_normalized text,
  phone_normalized text,
  company text not null default '',
  service text not null default '',
  status text not null default 'new' check(status in ('new','qualified','unqualified','contacted','booked')),
  source text not null default 'unknown',
  consent boolean not null default true,
  communication_preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id, id)
);

create table if not exists public.knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  source_type text not null check(source_type in ('text','url','file')),
  status text not null default 'active',
  created_at timestamptz not null default now(),
  unique(workspace_id, id)
);

create table if not exists public.knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  source_id uuid not null,
  title text not null,
  content text not null,
  approved boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key(workspace_id, source_id) references public.knowledge_sources(workspace_id, id) on delete cascade,
  unique(workspace_id, id)
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  channel text not null default 'whatsapp',
  status text not null default 'open' check(status in ('open','waiting_human','closed')),
  handoff_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade,
  unique(workspace_id, id)
);

create table if not exists public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  conversation_id uuid not null,
  sender_type text not null check(sender_type in ('lead','assistant','human','system')),
  content text not null,
  review_state text not null default 'approved' check(review_state in ('draft','approved','sent','rejected')),
  created_at timestamptz not null default now(),
  foreign key(workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete cascade
);

create table if not exists public.client_change_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  requester_id uuid references public.profiles(id) on delete set null,
  category text not null check (category in ('landing_page','funnel_questions','ai_channels','qualification_criteria','other')),
  title text not null,
  description text not null,
  target_funnel_id uuid references public.funnels(id) on delete set null,
  priority text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  status text not null default 'pending' check (status in ('pending','in_progress','completed','declined')),
  admin_notes text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.followup_sequences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  status text not null default 'active' check(status in ('draft','active','inactive')),
  version integer not null default 1,
  steps jsonb not null default '[]'::jsonb,
  unique(workspace_id, id)
);

create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete set null,
  actor_profile_id uuid references public.profiles(id) on delete set null,
  event_type text not null,
  target_type text,
  target_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ==============================================================================
-- Step 2: Wire up REAL existing users (using actual UUIDs from Supabase Auth)
-- ==============================================================================
do $$
declare
  -- REAL UUID of client@buildicy.com (already exists in auth.users)
  client_uid uuid := '46d48bf6-a086-4d54-bba5-8b3cdbd00e07';

  -- REAL UUID of admin@buildicy.com
  -- !! REPLACE THIS with the actual UUID after creating admin in Supabase Auth dashboard !!
  admin_uid uuid := (select id from auth.users where email = 'admin@buildicy.com' limit 1);

  -- REAL production workspace ID (already exists)
  prod_ws_id uuid := 'eb501727-893c-4564-ac3e-fbdd5ee50afe';

  pkg_growth uuid;
  role_admin uuid;
  role_owner uuid;
begin
  select id into pkg_growth from public.service_packages where code = 'growth';
  select id into role_admin from public.roles where code = 'platform_admin';
  select id into role_owner from public.roles where code = 'workspace_owner';

  -- Upsert profiles for both real users
  insert into public.profiles (id, display_name) values
    (client_uid, 'Live Client Owner')
  on conflict (id) do update set display_name = excluded.display_name;

  if admin_uid is not null then
    insert into public.profiles (id, display_name) values
      (admin_uid, 'Buildicy SuperAdmin')
    on conflict (id) do update set display_name = excluded.display_name;

    -- Grant platform_admin
    insert into public.platform_admins (profile_id) values (admin_uid)
    on conflict (profile_id) do nothing;
  end if;

  -- Fix production workspace name & mark as non-demo
  update public.workspaces
  set name = 'Buildicy Live', slug = 'buildicy-live', is_demo = false,
      service_package_id = pkg_growth, status = 'active'
  where id = prod_ws_id;

  -- Enable all modules for production workspace
  insert into public.workspace_modules (workspace_id, module_code, enabled) values
    (prod_ws_id, 'ai_funnel', true),
    (prod_ws_id, 'lead_concierge', true),
    (prod_ws_id, 'growth_engine', true)
  on conflict (workspace_id, module_code) do update set enabled = true;

  -- Ensure client membership exists
  insert into public.workspace_memberships (workspace_id, profile_id, role_id, status)
  values (prod_ws_id, client_uid, role_owner, 'active')
  on conflict (workspace_id, profile_id) do nothing;

end $$;

-- ==============================================================================
-- Step 3: RLS Policies (safe, idempotent)
-- ==============================================================================
alter table public.workspaces enable row level security;
alter table public.leads enable row level security;
alter table public.funnels enable row level security;
alter table public.knowledge_documents enable row level security;
alter table public.client_change_requests enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where tablename='funnels' and policyname='Allow public funnel read') then
    create policy "Allow public funnel read" on public.funnels for select using (status = 'published');
  end if;
  if not exists (select 1 from pg_policies where tablename='leads' and policyname='Allow public lead insert') then
    create policy "Allow public lead insert" on public.leads for insert with check (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='workspaces' and policyname='Allow authenticated read on workspaces') then
    create policy "Allow authenticated read on workspaces" on public.workspaces for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='leads' and policyname='Allow authenticated read on leads') then
    create policy "Allow authenticated read on leads" on public.leads for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='client_change_requests' and policyname='Allow authenticated read on change_requests') then
    create policy "Allow authenticated read on change_requests" on public.client_change_requests for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='client_change_requests' and policyname='Allow authenticated insert on change_requests') then
    create policy "Allow authenticated insert on change_requests" on public.client_change_requests for insert to authenticated with check (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='client_change_requests' and policyname='Allow authenticated update on change_requests') then
    create policy "Allow authenticated update on change_requests" on public.client_change_requests for update to authenticated using (true);
  end if;
end $$;

-- ==============================================================================
-- Step 4: admin_list_workspaces RPC (used by admin panel)
-- ==============================================================================
create or replace function public.admin_list_workspaces()
returns table (
  id uuid, name text, slug text, status text, is_demo boolean,
  service_package_id uuid, created_at timestamptz
)
language plpgsql security definer
as $$
begin
  if not exists (
    select 1 from public.platform_admins where profile_id = auth.uid()
  ) then
    raise exception 'platform administrator required';
  end if;
  return query select w.id, w.name, w.slug, w.status, w.is_demo, w.service_package_id, w.created_at
               from public.workspaces w order by w.created_at asc;
end;
$$;
