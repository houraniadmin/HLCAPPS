-- Exact Elite 3E listing tables for Clients, Persons, and Organizations
-- supporting bounded index-range full re-checks, TimeStamp delta refreshes,
-- exact Client.Entity = Entity.EntIndex joins, and Dubai calendar expiry status.

CREATE TABLE IF NOT EXISTS public.elite3e_listing_clients (
  client_index BIGINT PRIMARY KEY,
  number TEXT,
  entity_no BIGINT,
  display_name TEXT NOT NULL,
  open_date DATE,
  cli_status_type TEXT,
  cli_type TEXT,
  partner_name TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  e3_changed_at TIMESTAMPTZ,
  raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_e3_listing_clients_entity ON public.elite3e_listing_clients (entity_no);
CREATE INDEX IF NOT EXISTS idx_e3_listing_clients_changed ON public.elite3e_listing_clients (e3_changed_at DESC);

CREATE TABLE IF NOT EXISTS public.elite3e_listing_entities (
  ent_index BIGINT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('Person', 'Organization')),
  display_name TEXT,
  expiry_date DATE,
  ss_number TEXT,
  cr_number TEXT,
  nationality TEXT,
  pep TEXT NOT NULL DEFAULT 'Unknown' CHECK (pep IN ('Yes', 'No', 'Unknown')),
  place_of_birth TEXT,
  org_type TEXT,
  tax1 TEXT,
  e3_changed_at TIMESTAMPTZ,
  raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_e3_listing_entities_kind ON public.elite3e_listing_entities (kind);
CREATE INDEX IF NOT EXISTS idx_e3_listing_entities_expiry ON public.elite3e_listing_entities (expiry_date);
CREATE INDEX IF NOT EXISTS idx_e3_listing_entities_changed ON public.elite3e_listing_entities (e3_changed_at DESC);

ALTER TABLE public.elite3e_listing_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_listing_clients FORCE ROW LEVEL SECURITY;

ALTER TABLE public.elite3e_listing_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_listing_entities FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_e3_listing_clients_select ON public.elite3e_listing_clients;
CREATE POLICY p_e3_listing_clients_select ON public.elite3e_listing_clients
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_e3_listing_clients_write ON public.elite3e_listing_clients;
CREATE POLICY p_e3_listing_clients_write ON public.elite3e_listing_clients
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() <> 'read_only_auditor')
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

DROP POLICY IF EXISTS p_e3_listing_entities_select ON public.elite3e_listing_entities;
CREATE POLICY p_e3_listing_entities_select ON public.elite3e_listing_entities
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_e3_listing_entities_write ON public.elite3e_listing_entities;
CREATE POLICY p_e3_listing_entities_write ON public.elite3e_listing_entities
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() <> 'read_only_auditor')
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

GRANT SELECT, INSERT, UPDATE, DELETE ON public.elite3e_listing_clients TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.elite3e_listing_entities TO authenticated;
