-- Migration 0020: Elite 3E Durable Compound-Cursor Invoice Sync, Tests 65A-65H Pilot Runs,
-- TimeStamp Mutation Observations, and Token Hygiene Readiness (IT / Governance Only)
-- Source: Elite 3E Preview | Master Integration Reference v1.0 (26 Dec 2026)

CREATE TABLE IF NOT EXISTS public.elite3e_invoices (
  instance_id TEXT NOT NULL,
  inv_index INTEGER NOT NULL,
  inv_master_id TEXT,
  inv_number TEXT,
  e3_timestamp TIMESTAMPTZ,
  inv_date TIMESTAMPTZ,
  currency TEXT,
  bal_amt NUMERIC(18, 4),
  lead_matter_index INTEGER,
  def_payor_index INTEGER,
  resolved_client_index INTEGER,
  resolved_client_number TEXT,
  resolved_payor_client_index INTEGER,
  is_third_party_payor BOOLEAN NOT NULL DEFAULT FALSE,
  is_paid BOOLEAN,
  is_reversed BOOLEAN,
  sync_status TEXT NOT NULL DEFAULT 'active' CHECK (sync_status IN ('active', 'reversed', 'missing_on_reconcile')),
  raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, inv_index)
);

CREATE INDEX IF NOT EXISTS idx_elite3e_invoices_cursor
  ON public.elite3e_invoices (instance_id, e3_timestamp, inv_index);

CREATE INDEX IF NOT EXISTS idx_elite3e_invoices_inv_number
  ON public.elite3e_invoices (instance_id, inv_number);

CREATE TABLE IF NOT EXISTS public.elite3e_sync_checkpoints (
  entity_name TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  last_timestamp TIMESTAMPTZ,
  last_index INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_rate_remaining INTEGER,
  total_rows_synced INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (entity_name, instance_id)
);

CREATE TABLE IF NOT EXISTS public.elite3e_timestamp_observations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  inv_index INTEGER NOT NULL,
  inv_number TEXT,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  prev_timestamp TIMESTAMPTZ,
  new_timestamp TIMESTAMPTZ,
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  silent_advance BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_changed BOOLEAN NOT NULL DEFAULT FALSE,
  missing_on_reconcile BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'preview_sync',
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_elite3e_ts_obs_inv
  ON public.elite3e_timestamp_observations (instance_id, inv_index, observed_at DESC);

CREATE TABLE IF NOT EXISTS public.elite3e_pilot_runs (
  id TEXT PRIMARY KEY,
  run_type TEXT NOT NULL CHECK (run_type IN ('tests_65a_65h', 'live_batch', 'reconciliation')),
  storage_mode TEXT NOT NULL CHECK (storage_mode IN ('postgresql', 'local_atomic_fallback')),
  all_passed BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  actor_name TEXT,
  rate_limit_remaining INTEGER,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE public.elite3e_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_sync_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_timestamp_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_pilot_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS elite3e_invoices_admin_only ON public.elite3e_invoices;
CREATE POLICY elite3e_invoices_admin_only ON public.elite3e_invoices
  FOR ALL
  USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_sync_checkpoints_admin_only ON public.elite3e_sync_checkpoints;
CREATE POLICY elite3e_sync_checkpoints_admin_only ON public.elite3e_sync_checkpoints
  FOR ALL
  USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_ts_obs_admin_only ON public.elite3e_timestamp_observations;
CREATE POLICY elite3e_ts_obs_admin_only ON public.elite3e_timestamp_observations
  FOR ALL
  USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_pilot_runs_admin_only ON public.elite3e_pilot_runs;
CREATE POLICY elite3e_pilot_runs_admin_only ON public.elite3e_pilot_runs
  FOR ALL
  USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
