-- Phase 13: Extend Local Sanctions Lists to include U.S. Treasury OFAC SDN (SDN.CSV + ALT.CSV + ADD.CSV)
-- Preserves all existing UN Consolidated & UAE Local EOCN data and RLS policies.

ALTER TABLE public.sanctions_sync_runs
  DROP CONSTRAINT IF EXISTS sanctions_sync_runs_source_check;
ALTER TABLE public.sanctions_sync_runs
  ADD CONSTRAINT sanctions_sync_runs_source_check
  CHECK (source IN ('un_consolidated', 'uae_local', 'ofac_sdn'));

ALTER TABLE public.sanctions_entries
  DROP CONSTRAINT IF EXISTS sanctions_entries_source_check;
ALTER TABLE public.sanctions_entries
  ADD CONSTRAINT sanctions_entries_source_check
  CHECK (source IN ('un_consolidated', 'uae_local', 'ofac_sdn'));

ALTER TABLE public.sanctions_entries
  ADD COLUMN IF NOT EXISTS addresses JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.sanctions_aliases
  DROP CONSTRAINT IF EXISTS sanctions_aliases_source_check;
ALTER TABLE public.sanctions_aliases
  ADD CONSTRAINT sanctions_aliases_source_check
  CHECK (source IN ('un_consolidated', 'uae_local', 'ofac_sdn'));
