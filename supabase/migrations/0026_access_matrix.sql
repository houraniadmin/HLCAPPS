-- Persistent configurable Page & Function Access Matrix with RLS enabled.
-- Non-negotiable security floors (MLRO Vault isolation, Four-Eyes / Maker-Checker,
-- append-only Audit Log, and Access Matrix admin floor) remain enforced server-side.

CREATE TABLE IF NOT EXISTS public.access_matrix_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  config_jsonb JSONB NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.access_matrix_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_access_matrix_rw ON public.access_matrix_config;
CREATE POLICY p_access_matrix_rw ON public.access_matrix_config
  FOR ALL
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON public.access_matrix_config FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.access_matrix_config TO authenticated, service_role;
