-- Persist the full locally synced Elite 3E catalog snapshot in PostgreSQL
-- so synced clients/matters/parties/timekeepers/AR survive container restarts and deploys.

CREATE TABLE IF NOT EXISTS public.three_e_catalog_snapshot (
  id TEXT PRIMARY KEY DEFAULT 'primary',
  catalog_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  meta_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  index_maps_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT NOT NULL DEFAULT 'System',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE public.three_e_catalog_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.three_e_catalog_snapshot FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_three_e_catalog_snapshot_select ON public.three_e_catalog_snapshot;
CREATE POLICY p_three_e_catalog_snapshot_select ON public.three_e_catalog_snapshot
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_three_e_catalog_snapshot_write ON public.three_e_catalog_snapshot;
CREATE POLICY p_three_e_catalog_snapshot_write ON public.three_e_catalog_snapshot
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() <> 'read_only_auditor')
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

GRANT SELECT, INSERT, UPDATE, DELETE ON public.three_e_catalog_snapshot TO authenticated;
