-- ==============================================================================
-- Buildicy AI Funnel Systems — Production Notification Infrastructure
-- Migration: 202612160002_notification_infrastructure.sql
--
-- Safety:
--   - Non-destructive: preserves all existing workspace_notifications rows.
--   - Idempotent: uses ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT EXISTS.
-- ==============================================================================

ALTER TABLE public.workspace_notifications
  ADD COLUMN IF NOT EXISTS recipient_scope text NOT NULL DEFAULT 'workspace'
    CHECK (recipient_scope IN ('workspace', 'admin', 'all')),
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS entity_type text,
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

-- Backfill category from notification_type for existing rows where category is still 'system'
UPDATE public.workspace_notifications
SET category = notification_type
WHERE category = 'system' AND notification_type IS NOT NULL AND notification_type <> '';

-- Idempotency protection per workspace
CREATE UNIQUE INDEX IF NOT EXISTS uq_workspace_notifications_idempotency
  ON public.workspace_notifications (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Query performance indexes for client & admin notification feeds and unread counts
CREATE INDEX IF NOT EXISTS idx_workspace_notifications_ws_read_created
  ON public.workspace_notifications (workspace_id, read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_workspace_notifications_scope_read_created
  ON public.workspace_notifications (recipient_scope, read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_workspace_notifications_category
  ON public.workspace_notifications (workspace_id, category, created_at DESC);

-- Strengthen SELECT RLS: workspace members see only workspace/all-scoped notifications in their workspace
DROP POLICY IF EXISTS "tenant_select_notifications" ON public.workspace_notifications;
CREATE POLICY "tenant_select_notifications"
ON public.workspace_notifications FOR SELECT TO authenticated
USING (
  public.is_platform_admin()
  OR (
    public.is_workspace_member(workspace_id)
    AND recipient_scope IN ('workspace', 'all')
  )
);
