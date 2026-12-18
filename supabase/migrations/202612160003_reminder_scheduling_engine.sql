-- ==============================================================================
-- Buildicy AI Funnel Systems — Production Reminder & Scheduling Engine
-- Migration: 202612160003_reminder_scheduling_engine.sql
--
-- Safety:
--   - Non-destructive: preserves all existing scheduled_actions and booking_configs.
--   - Idempotent: uses IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Extend scheduled_actions for Multi-Entity Scheduling, Leases & Retries
-- ------------------------------------------------------------------------------
ALTER TABLE public.scheduled_actions
  ALTER COLUMN execution_id DROP NOT NULL;

ALTER TABLE public.scheduled_actions
  ADD COLUMN IF NOT EXISTS action_type text NOT NULL DEFAULT 'followup_step'
    CHECK (action_type IN ('followup_step', 'appointment_reminder', 'in_app_notification', 'email_dispatch', 'whatsapp_dispatch')),
  ADD COLUMN IF NOT EXISTS entity_type text,
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_executed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_by text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ------------------------------------------------------------------------------
-- 2. Configurable Workspace Reminder Settings on booking_configs
-- ------------------------------------------------------------------------------
ALTER TABLE public.booking_configs
  ADD COLUMN IF NOT EXISTS reminder_config jsonb NOT NULL DEFAULT jsonb_build_object(
    'send_confirmation', true,
    'reminder_offsets_minutes', jsonb_build_array(1440, 60),
    'send_on_unconfirmed', false,
    'default_channel', 'in_app'
  );

-- ------------------------------------------------------------------------------
-- 3. Scheduler Performance & Lease Recovery Indexes
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_scheduled_actions_due_claim
  ON public.scheduled_actions (run_at)
  WHERE state IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS idx_scheduled_actions_locked_recovery
  ON public.scheduled_actions (locked_until)
  WHERE state = 'running';

CREATE INDEX IF NOT EXISTS idx_scheduled_actions_ws_entity
  ON public.scheduled_actions (workspace_id, entity_type, entity_id, state);

CREATE INDEX IF NOT EXISTS idx_scheduled_actions_ws_state_run
  ON public.scheduled_actions (workspace_id, state, run_at DESC);

-- ------------------------------------------------------------------------------
-- 4. Atomic Claim & Abandoned Lease Recovery RPC (service_role only)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_actions(
  batch_size integer DEFAULT 25,
  worker_id text DEFAULT 'worker',
  lease_seconds integer DEFAULT 300
)
RETURNS SETOF public.scheduled_actions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(batch_size, 25), 100));
  v_lease interval := make_interval(secs => GREATEST(30, LEAST(COALESCE(lease_seconds, 300), 3600)));
  v_worker text := COALESCE(NULLIF(trim(worker_id), ''), 'worker');
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'scheduler credential required' USING errcode = '42501';
  END IF;

  -- Fail permanently any abandoned running jobs that have already exhausted max_attempts
  UPDATE public.scheduled_actions
  SET
    state = 'failed',
    locked_until = NULL,
    last_error = COALESCE(last_error, 'Worker lease expired after max attempts'),
    updated_at = now()
  WHERE state = 'running'
    AND locked_until IS NOT NULL
    AND locked_until < now()
    AND attempts >= max_attempts;

  -- Atomically claim due pending/retry jobs OR recoverable expired-lease running jobs
  RETURN QUERY
  WITH due AS (
    SELECT id
    FROM public.scheduled_actions
    WHERE (
      (state IN ('pending', 'retry') AND run_at <= now())
      OR (state = 'running' AND locked_until IS NOT NULL AND locked_until < now() AND attempts < max_attempts)
    )
    ORDER BY run_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limit
  )
  UPDATE public.scheduled_actions a
  SET
    state = 'running',
    attempts = a.attempts + 1,
    locked_until = now() + v_lease,
    claimed_by = v_worker,
    updated_at = now()
  FROM due
  WHERE a.id = due.id
  RETURNING a.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_actions(integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_actions(integer, text, integer) TO service_role;
