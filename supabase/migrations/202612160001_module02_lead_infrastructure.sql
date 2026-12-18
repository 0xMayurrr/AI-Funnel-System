-- ==============================================================================
-- Buildicy AI Funnel Systems — Module 02: Production Database & Lead Infrastructure
-- Migration: 202612160001_module02_lead_infrastructure.sql
--
-- Safety:
--   - Non-destructive: no tables dropped, no existing lead/activity data deleted.
--   - Idempotent: uses IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Strengthen public.leads with Identity, Business, Operational & Lifecycle Fields
-- ------------------------------------------------------------------------------
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS external_source_id text,
  ADD COLUMN IF NOT EXISTS preferred_channel text NOT NULL DEFAULT 'web'
    CHECK (preferred_channel IN ('web', 'whatsapp', 'email', 'phone', 'sms')),
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS requirements text,
  ADD COLUMN IF NOT EXISTS qualification_status text NOT NULL DEFAULT 'pending'
    CHECK (qualification_status IN ('pending', 'qualified', 'disqualified', 'needs_more_info', 'needs_human_review')),
  ADD COLUMN IF NOT EXISTS booking_status text NOT NULL DEFAULT 'none'
    CHECK (booking_status IN ('none', 'pending', 'confirmed', 'attended', 'no_show', 'cancelled')),
  ADD COLUMN IF NOT EXISTS closure_reason text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- ------------------------------------------------------------------------------
-- 2. Authoritative Append-Only Activity History (public.lead_activities)
-- ------------------------------------------------------------------------------
ALTER TABLE public.lead_activities
  ADD COLUMN IF NOT EXISTS actor_type text NOT NULL DEFAULT 'system'
    CHECK (actor_type IN ('system', 'user', 'ai_agent', 'webhook', 'admin')),
  ADD COLUMN IF NOT EXISTS actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Non-destructively reconcile any legacy rows from lead_activity_logs into lead_activities
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'lead_activity_logs'
  ) THEN
    INSERT INTO public.lead_activities (id, workspace_id, lead_id, activity_type, details, actor_type, created_at)
    SELECT
      l.id,
      l.workspace_id,
      l.lead_id,
      lower(replace(l.action, '_', '.')),
      jsonb_build_object(
        'summary', l.details,
        'legacy_actor', l.actor,
        'metadata', COALESCE(l.metadata, '{}'::jsonb)
      ),
      'system',
      l.created_at
    FROM public.lead_activity_logs l
    WHERE NOT EXISTS (
      SELECT 1 FROM public.lead_activities a WHERE a.id = l.id
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

-- Enforce append-only RLS on public.lead_activities (SELECT + INSERT only; no UPDATE/DELETE)
DROP POLICY IF EXISTS "tenant_select_lead_activities" ON public.lead_activities;
CREATE POLICY "tenant_select_lead_activities"
ON public.lead_activities FOR SELECT TO authenticated
USING (public.is_workspace_member(workspace_id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "tenant_insert_lead_activities" ON public.lead_activities;
CREATE POLICY "tenant_insert_lead_activities"
ON public.lead_activities FOR INSERT TO authenticated
WITH CHECK (public.has_workspace_permission(workspace_id, 'leads.manage') OR public.is_platform_admin());

-- ------------------------------------------------------------------------------
-- 3. Performance & Deduplication Indexes
-- ------------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_workspace_external_source
  ON public.leads (workspace_id, source, external_source_id)
  WHERE external_source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leads_workspace_created_at
  ON public.leads (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_leads_workspace_status_created
  ON public.leads (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_leads_workspace_archived
  ON public.leads (workspace_id, archived_at)
  WHERE archived_at IS NULL;
