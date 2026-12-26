-- Phase 12: Local Sanctions Lists (UN Consolidated XML & UAE Local EOCN) with Nightly Sync Ledger & Fuzzy Trigram Matching
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS public.sanctions_sync_runs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('un_consolidated', 'uae_local')),
  source_url TEXT,
  file_name TEXT,
  sha256_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('success', 'no_change', 'failed')),
  added_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  removed_count INTEGER NOT NULL DEFAULT 0,
  active_total INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  trigger_mode TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_mode IN ('nightly', 'manual', 'upload')),
  triggered_by TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.sanctions_entries (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('un_consolidated', 'uae_local')),
  external_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('individual', 'entity')),
  primary_name_en TEXT NOT NULL,
  primary_name_ar TEXT,
  reference_number TEXT,
  list_type TEXT,
  listed_on TEXT,
  nationality TEXT,
  dob_or_incorporation TEXT,
  id_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  delisted_at TIMESTAMPTZ,
  CONSTRAINT uq_sanctions_source_external UNIQUE (source, external_id)
);

CREATE TABLE IF NOT EXISTS public.sanctions_aliases (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES public.sanctions_entries(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('un_consolidated', 'uae_local')),
  alias_name TEXT NOT NULL,
  alias_name_normalized TEXT NOT NULL,
  script TEXT NOT NULL DEFAULT 'latin' CHECK (script IN ('latin', 'arabic')),
  quality TEXT
);

CREATE INDEX IF NOT EXISTS idx_sanctions_entries_source_active ON public.sanctions_entries(source, is_active);
CREATE INDEX IF NOT EXISTS idx_sanctions_aliases_entry ON public.sanctions_aliases(entry_id);
CREATE INDEX IF NOT EXISTS idx_sanctions_aliases_trgm ON public.sanctions_aliases USING gin (alias_name_normalized gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_sanctions_sync_runs_source_time ON public.sanctions_sync_runs(source, completed_at DESC);

-- Strict Row-Level Security (deny anonymous/PUBLIC direct access)
REVOKE ALL ON TABLE public.sanctions_sync_runs FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.sanctions_entries FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.sanctions_aliases FROM PUBLIC, anon;

ALTER TABLE public.sanctions_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sanctions_sync_runs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sanctions_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sanctions_entries FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sanctions_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sanctions_aliases FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_sanctions_runs_select ON public.sanctions_sync_runs;
CREATE POLICY p_sanctions_runs_select ON public.sanctions_sync_runs
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS p_sanctions_runs_service ON public.sanctions_sync_runs;
CREATE POLICY p_sanctions_runs_service ON public.sanctions_sync_runs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_sanctions_entries_select ON public.sanctions_entries;
CREATE POLICY p_sanctions_entries_select ON public.sanctions_entries
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS p_sanctions_entries_service ON public.sanctions_entries;
CREATE POLICY p_sanctions_entries_service ON public.sanctions_entries
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_sanctions_aliases_select ON public.sanctions_aliases;
CREATE POLICY p_sanctions_aliases_select ON public.sanctions_aliases
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS p_sanctions_aliases_service ON public.sanctions_aliases;
CREATE POLICY p_sanctions_aliases_service ON public.sanctions_aliases
  FOR ALL TO service_role USING (true) WITH CHECK (true);
