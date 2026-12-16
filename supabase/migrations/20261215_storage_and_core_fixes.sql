-- ==============================================================================
-- Buildicy AI Funnel Systems — Phase 1 Core Platform, Storage & RLS Fixes
-- Migration: 20261215_storage_and_core_fixes.sql
--
-- Safety:
--   - Non-destructive: no tables dropped, no existing data deleted/truncated.
--   - Idempotent: uses IF NOT EXISTS / DROP POLICY IF EXISTS / CREATE OR REPLACE.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Knowledge Documents: Real Storage Metadata & Category Association
-- ------------------------------------------------------------------------------
ALTER TABLE public.knowledge_documents
  ADD COLUMN IF NOT EXISTS storage_bucket text,
  ADD COLUMN IF NOT EXISTS storage_path text,
  ADD COLUMN IF NOT EXISTS mime_type text,
  ADD COLUMN IF NOT EXISTS file_size bigint,
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'pdf';

CREATE INDEX IF NOT EXISTS idx_knowledge_documents_storage_path
  ON public.knowledge_documents(workspace_id, storage_path)
  WHERE storage_path IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. Private Supabase Storage Bucket & Workspace-Isolated RLS Policies
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('workspace-documents', 'workspace-documents', false, 10485760)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 10485760;

DROP POLICY IF EXISTS "workspace_docs_select" ON storage.objects;
CREATE POLICY "workspace_docs_select"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'workspace-documents'
  AND (
    public.is_platform_admin()
    OR (
      (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
      AND public.is_workspace_member(((storage.foldername(name))[1])::uuid)
    )
  )
);

DROP POLICY IF EXISTS "workspace_docs_insert" ON storage.objects;
CREATE POLICY "workspace_docs_insert"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'workspace-documents'
  AND (
    public.is_platform_admin()
    OR (
      (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
      AND public.has_workspace_permission(((storage.foldername(name))[1])::uuid, 'workspace.manage')
    )
  )
);

DROP POLICY IF EXISTS "workspace_docs_delete" ON storage.objects;
CREATE POLICY "workspace_docs_delete"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'workspace-documents'
  AND (
    public.is_platform_admin()
    OR (
      (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
      AND public.has_workspace_permission(((storage.foldername(name))[1])::uuid, 'workspace.manage')
    )
  )
);

-- ------------------------------------------------------------------------------
-- 3. Workspace Notifications: Allow Admin & Workspace Leads Managers to Insert
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "tenant_insert_notifications" ON public.workspace_notifications;
CREATE POLICY "tenant_insert_notifications"
ON public.workspace_notifications FOR INSERT TO authenticated
WITH CHECK (
  public.is_platform_admin()
  OR public.has_workspace_permission(workspace_id, 'leads.manage')
);

DROP POLICY IF EXISTS "tenant_select_notifications" ON public.workspace_notifications;
CREATE POLICY "tenant_select_notifications"
ON public.workspace_notifications FOR SELECT TO authenticated
USING (public.is_workspace_member(workspace_id) OR public.is_platform_admin());

-- ------------------------------------------------------------------------------
-- 4. Admin Workspace Update RPC & Package-Module Sync
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_workspace(
  selected_workspace uuid,
  workspace_name text DEFAULT NULL,
  workspace_slug text DEFAULT NULL,
  is_demo_ws boolean DEFAULT NULL
)
RETURNS public.workspaces
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  updated_ws public.workspaces%rowtype;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform administrator required' USING errcode = '42501';
  END IF;

  IF workspace_name IS NOT NULL AND (length(trim(workspace_name)) < 2 OR length(workspace_name) > 120) THEN
    RAISE EXCEPTION 'invalid workspace name' USING errcode = '22023';
  END IF;

  IF workspace_slug IS NOT NULL AND (workspace_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(workspace_slug) > 80) THEN
    RAISE EXCEPTION 'invalid workspace slug' USING errcode = '22023';
  END IF;

  UPDATE public.workspaces
  SET
    name = COALESCE(NULLIF(trim(workspace_name), ''), name),
    slug = COALESCE(NULLIF(trim(workspace_slug), ''), slug),
    is_demo = COALESCE(is_demo_ws, is_demo)
  WHERE id = selected_workspace
  RETURNING * INTO updated_ws;

  IF updated_ws.id IS NULL THEN
    RAISE EXCEPTION 'workspace not found' USING errcode = 'P0002';
  END IF;

  INSERT INTO public.activity_logs(workspace_id, actor_profile_id, event_type, target_type, target_id, metadata)
  VALUES (
    updated_ws.id,
    auth.uid(),
    'admin.workspace_updated',
    'workspace',
    updated_ws.id,
    jsonb_build_object('name', updated_ws.name, 'slug', updated_ws.slug, 'is_demo', updated_ws.is_demo)
  );

  RETURN updated_ws;
END $$;

REVOKE ALL ON FUNCTION public.admin_update_workspace(uuid, text, text, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_update_workspace(uuid, text, text, boolean) TO authenticated;

-- Sync workspace_modules when package changes so Starter/Growth/Scale entitlements stay consistent
CREATE OR REPLACE FUNCTION public.admin_set_workspace_package(selected_workspace uuid, package_code text)
RETURNS public.workspaces
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  changed public.workspaces%rowtype;
  selected_package uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform administrator required' USING errcode = '42501';
  END IF;

  SELECT id INTO selected_package FROM public.service_packages WHERE code = package_code;
  IF selected_package IS NULL THEN
    RAISE EXCEPTION 'service package not found' USING errcode = 'P0002';
  END IF;

  UPDATE public.workspaces
  SET service_package_id = selected_package
  WHERE id = selected_workspace
  RETURNING * INTO changed;

  IF changed.id IS NULL THEN
    RAISE EXCEPTION 'workspace not found' USING errcode = 'P0002';
  END IF;

  INSERT INTO public.workspace_modules(workspace_id, module_code, enabled)
  VALUES
    (selected_workspace, 'ai_funnel', true),
    (selected_workspace, 'lead_concierge', package_code IN ('growth', 'scale', 'custom')),
    (selected_workspace, 'growth_engine', package_code IN ('scale', 'custom'))
  ON CONFLICT (workspace_id, module_code) DO UPDATE
    SET enabled = excluded.enabled;

  INSERT INTO public.activity_logs(workspace_id, actor_profile_id, event_type, target_type, target_id, metadata)
  VALUES (
    selected_workspace,
    auth.uid(),
    'workspace.package_changed',
    'workspace',
    selected_workspace,
    jsonb_build_object('package_code', package_code)
  );

  RETURN changed;
END $$;

REVOKE ALL ON FUNCTION public.admin_set_workspace_package(uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_set_workspace_package(uuid, text) TO authenticated;
