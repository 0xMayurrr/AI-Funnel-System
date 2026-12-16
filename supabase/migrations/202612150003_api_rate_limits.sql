-- ==============================================================================
-- Buildicy AI Funnel Systems — Durable Multi-Tier API Rate Limiting
-- Migration: 202612150003_api_rate_limits.sql
--
-- Safety:
--   - Non-destructive, idempotent.
--   - Compatible with both Node.js and Cloudflare Workers via Supabase RPC.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_window_start
  ON public.api_rate_limits (window_start);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_requests integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window_seconds integer := GREATEST(1, LEAST(86400, COALESCE(p_window_seconds, 60)));
  v_max_requests integer := GREATEST(1, COALESCE(p_max_requests, 60));
  v_now_epoch double precision := EXTRACT(EPOCH FROM now());
  v_window_epoch double precision := floor(v_now_epoch / v_window_seconds) * v_window_seconds;
  v_window_start timestamptz := to_timestamp(v_window_epoch);
  v_reset_epoch integer := (v_window_epoch + v_window_seconds)::integer;
  v_count integer;
  v_allowed boolean;
  v_remaining integer;
  v_retry_after integer;
BEGIN
  IF p_bucket_key IS NULL OR length(trim(p_bucket_key)) = 0 THEN
    RAISE EXCEPTION 'bucket key is required' USING errcode = '22023';
  END IF;

  INSERT INTO public.api_rate_limits (bucket_key, window_start, requests)
  VALUES (p_bucket_key, v_window_start, 1)
  ON CONFLICT (bucket_key, window_start)
  DO UPDATE SET requests = public.api_rate_limits.requests + 1
  RETURNING requests INTO v_count;

  v_allowed := v_count <= v_max_requests;
  v_remaining := GREATEST(0, v_max_requests - v_count);
  v_retry_after := CASE
    WHEN v_allowed THEN 0
    ELSE GREATEST(1, v_reset_epoch - floor(v_now_epoch)::integer)
  END;

  RETURN jsonb_build_object(
    'allowed', v_allowed,
    'limit', v_max_requests,
    'remaining', v_remaining,
    'reset_at', v_reset_epoch,
    'retry_after_seconds', v_retry_after
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;
