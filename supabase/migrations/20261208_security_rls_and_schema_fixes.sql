-- Buildicy AI Funnel Systems — Security, RLS & Schema Hardening Migration
-- Fixes:
-- 1. Undefined auth_workspace_id() in client_change_requests policies + missing WITH CHECK / TO authenticated
-- 2. Missing RLS policies on 20261122_ai_lead_recovery_platform.sql tables
-- 3. Missing WITH CHECK clauses on 20261202_buildicy_growth_systems.sql policies
-- 4. Aligns appointments table columns for scheduling API

-- 1. Fix client_change_requests RLS policies
DROP POLICY IF EXISTS "Workspaces view own change requests" ON public.client_change_requests;
DROP POLICY IF EXISTS "Workspaces create change requests" ON public.client_change_requests;
DROP POLICY IF EXISTS "Admins update change requests" ON public.client_change_requests;

CREATE POLICY "Workspaces view own change requests"
ON public.client_change_requests FOR SELECT TO authenticated
USING (public.is_workspace_member(workspace_id) OR public.is_platform_admin());

CREATE POLICY "Workspaces create change requests"
ON public.client_change_requests FOR INSERT TO authenticated
WITH CHECK (public.is_workspace_member(workspace_id) OR public.is_platform_admin());

CREATE POLICY "Admins update change requests"
ON public.client_change_requests FOR UPDATE TO authenticated
USING (public.is_platform_admin())
WITH CHECK (public.is_platform_admin());

-- 2. Add missing RLS policies for 20261122_ai_lead_recovery_platform.sql tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'lead_notes',
    'lead_activity_logs',
    'agents',
    'routing_rules',
    'inventory_properties',
    'crm_connections',
    'crm_sync_logs',
    'whatsapp_templates',
    'missed_call_events'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_select ON public.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_insert ON public.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_update ON public.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_delete ON public.%I;', tbl);

    EXECUTE format(
      'CREATE POLICY tenant_select ON public.%I FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id) OR public.is_platform_admin());',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_workspace_permission(workspace_id, ''leads.manage'') OR public.is_platform_admin());',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_update ON public.%I FOR UPDATE TO authenticated USING (public.has_workspace_permission(workspace_id, ''leads.manage'') OR public.is_platform_admin()) WITH CHECK (public.has_workspace_permission(workspace_id, ''leads.manage'') OR public.is_platform_admin());',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_delete ON public.%I FOR DELETE TO authenticated USING (public.has_workspace_permission(workspace_id, ''workspace.manage'') OR public.is_platform_admin());',
      tbl
    );
  END LOOP;
END $$;

-- 3. Harden 20261202_buildicy_growth_systems.sql policies with WITH CHECK & role checks
DROP POLICY IF EXISTS "tenant_upsert_dna" ON public.business_dna_profiles;
CREATE POLICY "tenant_upsert_dna"
ON public.business_dna_profiles FOR ALL TO authenticated
USING (public.has_workspace_permission(workspace_id, 'workspace.manage') OR public.is_platform_admin())
WITH CHECK (public.has_workspace_permission(workspace_id, 'workspace.manage') OR public.is_platform_admin());

DROP POLICY IF EXISTS "admin_only_growth_config" ON public.ai_growth_configs;
CREATE POLICY "admin_only_growth_config"
ON public.ai_growth_configs FOR ALL TO authenticated
USING (public.is_platform_admin())
WITH CHECK (public.is_platform_admin());

DROP POLICY IF EXISTS "tenant_update_notifications" ON public.workspace_notifications;
CREATE POLICY "tenant_update_notifications"
ON public.workspace_notifications FOR UPDATE TO authenticated
USING (public.is_workspace_member(workspace_id) OR public.is_platform_admin())
WITH CHECK (public.is_workspace_member(workspace_id) OR public.is_platform_admin());

-- 4. Ensure appointments table supports scheduling columns
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES public.leads(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS agent_id uuid,
  ADD COLUMN IF NOT EXISTS appointment_type text DEFAULT 'site_visit',
  ADD COLUMN IF NOT EXISTS start_time timestamptz,
  ADD COLUMN IF NOT EXISTS end_time timestamptz,
  ADD COLUMN IF NOT EXISTS timezone text DEFAULT 'America/New_York',
  ADD COLUMN IF NOT EXISTS location text,
  ADD COLUMN IF NOT EXISTS notes text;
