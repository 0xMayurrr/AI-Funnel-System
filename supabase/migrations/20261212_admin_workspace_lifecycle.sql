-- ==============================================================================
-- Buildicy — Admin Workspace Lifecycle (Production vs Demo Creation & Deletion)
-- Migration: 20261212_admin_workspace_lifecycle.sql
-- ==============================================================================

create or replace function public.admin_create_workspace(
  workspace_name text,
  workspace_slug text,
  is_demo_ws boolean default false
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  made public.workspaces%rowtype;
  growth_pkg_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'platform administrator required' using errcode = '42501';
  end if;

  if length(trim(workspace_name)) < 2 or length(workspace_name) > 120 then
    raise exception 'invalid workspace name' using errcode = '22023';
  end if;

  if workspace_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(workspace_slug) > 80 then
    raise exception 'invalid workspace slug' using errcode = '22023';
  end if;

  select id into growth_pkg_id from public.service_packages where code = 'growth' limit 1;

  insert into public.workspaces(name, slug, is_demo, service_package_id)
  values (trim(workspace_name), workspace_slug, coalesce(is_demo_ws, false), growth_pkg_id)
  returning * into made;

  insert into public.workspace_modules(workspace_id, module_code, enabled)
  values
    (made.id, 'ai_funnel', true),
    (made.id, 'lead_concierge', true),
    (made.id, 'growth_engine', false)
  on conflict (workspace_id, module_code) do nothing;

  insert into public.activity_logs(workspace_id, actor_profile_id, event_type, target_type, target_id, metadata)
  values (made.id, auth.uid(), 'admin.workspace_created', 'workspace', made.id, jsonb_build_object('is_demo', made.is_demo));

  return made;
end $$;

revoke all on function public.admin_create_workspace(text, text, boolean) from public;
grant execute on function public.admin_create_workspace(text, text, boolean) to authenticated;

create or replace function public.admin_delete_workspace(selected_workspace uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_slug text;
begin
  if not public.is_platform_admin() then
    raise exception 'platform administrator required' using errcode = '42501';
  end if;

  select slug into target_slug from public.workspaces where id = selected_workspace;
  if target_slug is null then
    raise exception 'workspace not found' using errcode = 'P0002';
  end if;

  delete from public.workspaces where id = selected_workspace;

  return jsonb_build_object('deleted', true, 'id', selected_workspace, 'slug', target_slug);
end $$;

revoke all on function public.admin_delete_workspace(uuid) from public;
grant execute on function public.admin_delete_workspace(uuid) to authenticated;
