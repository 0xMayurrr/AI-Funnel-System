-- ==============================================================================
-- Buildicy AI Funnel Systems — Phase 2: Business DNA Versioning & Lead Qualification
-- Migration: 202612150002_phase2_dna_qualification_history.sql
--
-- Safety:
--   - Non-destructive: preserves all existing records and constraints.
--   - Idempotent: uses IF NOT EXISTS.
-- ==============================================================================

-- 1. Track approved Business DNA version on business_dna_profiles
ALTER TABLE public.business_dna_profiles
  ADD COLUMN IF NOT EXISTS approved_version integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_business_dna_versions_lookup
  ON public.business_dna_versions(workspace_id, status, version DESC);

-- 2. Enrich qualification_results with Business DNA version, breakdown, and status
ALTER TABLE public.qualification_results
  ADD COLUMN IF NOT EXISTS dna_version integer,
  ADD COLUMN IF NOT EXISTS qualification_status text,
  ADD COLUMN IF NOT EXISTS score_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS missing_information jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reasoning_summary text;

CREATE INDEX IF NOT EXISTS idx_qualification_results_lead_history
  ON public.qualification_results(workspace_id, lead_id, created_at DESC);
