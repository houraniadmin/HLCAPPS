-- Phase 10: Local Microsoft 365 / Entra ID Sync Mirror & Run History with Strict RLS
-- Stores deterministic SHA-256 content hashes of synced Entra profiles so subsequent
-- sync runs insert only new users and update only amended attributes (skipping unchanged rows).

CREATE TABLE IF NOT EXISTS public.entra_synced_users (
  entra_object_id TEXT PRIMARY KEY,
  local_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  job_title TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  office_location TEXT NOT NULL DEFAULT '',
  account_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  content_hash TEXT NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'synced' CHECK (sync_status IN (
    'synced',
    'updated',
    'unchanged',
    'blocked'
  )),
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  first_synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_modified_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_entra_synced_users_local_user ON public.entra_synced_users(local_user_id);
CREATE INDEX IF NOT EXISTS idx_entra_synced_users_email ON public.entra_synced_users(lower(email));

CREATE TABLE IF NOT EXISTS public.entra_sync_runs (
  id TEXT PRIMARY KEY,
  triggered_by_user_id TEXT,
  triggered_by_email TEXT,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  source_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  unchanged_count INTEGER NOT NULL DEFAULT 0,
  skipped_inactive INTEGER NOT NULL DEFAULT 0,
  skipped_guests INTEGER NOT NULL DEFAULT 0,
  skipped_outside_domain INTEGER NOT NULL DEFAULT 0,
  default_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_entra_sync_runs_created_at ON public.entra_sync_runs(created_at DESC);

-- Lock down direct anonymous / PUBLIC access
REVOKE ALL ON TABLE
  public.entra_synced_users,
  public.entra_sync_runs
FROM PUBLIC, anon;

ALTER TABLE public.entra_synced_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entra_synced_users FORCE ROW LEVEL SECURITY;

ALTER TABLE public.entra_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entra_sync_runs FORCE ROW LEVEL SECURITY;

-- entra_synced_users policies
DROP POLICY IF EXISTS p_entra_synced_users_read ON public.entra_synced_users;
CREATE POLICY p_entra_synced_users_read ON public.entra_synced_users
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin',
      'general_counsel',
      'compliance_mlro',
      'management_committee',
      'read_only_auditor'
    )
    OR local_user_id = current_setting('app.current_user_id', true)
  );

DROP POLICY IF EXISTS p_entra_synced_users_write ON public.entra_synced_users;
CREATE POLICY p_entra_synced_users_write ON public.entra_synced_users
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'));

DROP POLICY IF EXISTS p_entra_synced_users_service ON public.entra_synced_users;
CREATE POLICY p_entra_synced_users_service ON public.entra_synced_users
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- entra_sync_runs policies
DROP POLICY IF EXISTS p_entra_sync_runs_read ON public.entra_sync_runs;
CREATE POLICY p_entra_sync_runs_read ON public.entra_sync_runs
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin',
      'general_counsel',
      'compliance_mlro',
      'management_committee',
      'read_only_auditor'
    )
  );

DROP POLICY IF EXISTS p_entra_sync_runs_write ON public.entra_sync_runs;
CREATE POLICY p_entra_sync_runs_write ON public.entra_sync_runs
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'));

DROP POLICY IF EXISTS p_entra_sync_runs_service ON public.entra_sync_runs;
CREATE POLICY p_entra_sync_runs_service ON public.entra_sync_runs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Align public.users admin write policy with general_counsel + service_role defense-in-depth
DROP POLICY IF EXISTS p_users_admin_write ON public.users;
CREATE POLICY p_users_admin_write ON public.users
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() IN ('it_admin', 'general_counsel'))
  WITH CHECK (public.fn_current_user_role() IN ('it_admin', 'general_counsel'));

DROP POLICY IF EXISTS p_users_service ON public.users;
CREATE POLICY p_users_service ON public.users
  FOR ALL TO service_role USING (true) WITH CHECK (true);
