-- 0022: Durable integration settings (Bridger environment/controls + vendor toggles)
-- and Bridger Insight XG 12.1 screening run metadata (no raw watchlist profiles or secrets).

CREATE TABLE IF NOT EXISTS public.integration_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  bridger_environment TEXT NOT NULL DEFAULT 'test' CHECK (bridger_environment IN ('test', 'production')),
  vendor_status_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  bridger_test_search_name_override TEXT,
  bridger_prod_search_name_override TEXT,
  bridger_write_results_default BOOLEAN NOT NULL DEFAULT FALSE,
  bridger_preview_password_rotated_at TIMESTAMPTZ,
  bridger_preview_password_rotated_by TEXT,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.integration_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_settings_admin_read ON public.integration_settings;
CREATE POLICY integration_settings_admin_read ON public.integration_settings
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor', 'kyc_analyst'
    )
  );

DROP POLICY IF EXISTS integration_settings_admin_write ON public.integration_settings;
CREATE POLICY integration_settings_admin_write ON public.integration_settings
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'general_counsel'
    )
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'general_counsel'
    )
  );

-- Stores only non-sensitive run metadata, ResultIDs/RunIDs, and rate-limit telemetry.
-- Never stores Bridger passwords, outbound SOAP XML, or full third-party watchlist profiles.
CREATE TABLE IF NOT EXISTS public.bridger_screening_runs (
  id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('test', 'production')),
  operation TEXT NOT NULL,
  request_id TEXT,
  search_name TEXT,
  write_results_to_db BOOLEAN NOT NULL DEFAULT FALSE,
  records_processed INTEGER NOT NULL DEFAULT 0,
  match_count INTEGER NOT NULL DEFAULT 0,
  result_ids_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_ids_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  rate_limit_limit INTEGER,
  rate_limit_remaining INTEGER,
  rate_limit_reset TEXT,
  ok BOOLEAN NOT NULL DEFAULT FALSE,
  error_code TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bridger_runs_corr ON public.bridger_screening_runs (correlation_id);
CREATE INDEX IF NOT EXISTS idx_bridger_runs_req ON public.bridger_screening_runs (request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bridger_runs_env_dt ON public.bridger_screening_runs (environment, created_at DESC);

ALTER TABLE public.bridger_screening_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bridger_screening_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bridger_runs_compliance_read ON public.bridger_screening_runs;
CREATE POLICY bridger_runs_compliance_read ON public.bridger_screening_runs
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel', 'read_only_auditor'
    )
  );

DROP POLICY IF EXISTS bridger_runs_compliance_insert ON public.bridger_screening_runs;
CREATE POLICY bridger_runs_compliance_insert ON public.bridger_screening_runs
  FOR INSERT TO authenticated
  WITH CHECK (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'kyc_analyst', 'general_counsel'
    )
  );
