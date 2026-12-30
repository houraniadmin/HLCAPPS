-- Migration 0029: Configurable Proposal Risk Assessment Matrix (stored in integration_settings)
-- Preserves existing RLS on public.integration_settings.

ALTER TABLE public.integration_settings
  ADD COLUMN IF NOT EXISTS proposal_risk_matrix_jsonb jsonb;

COMMENT ON COLUMN public.integration_settings.proposal_risk_matrix_jsonb IS
  'Configurable proposal risk assessment matrix: { maxCapPct, questions: [{ id, title, question, description, kind, defaultOptionId, active, options: [{ id, label, pct }] }], updatedAt, updatedBy }.';
