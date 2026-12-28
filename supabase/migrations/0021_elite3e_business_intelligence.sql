-- Migration 0021: Elite 3E Verified Business Intelligence Tables
-- Supports: Credit-Hold & AR Risk Gate (InvMaster/RcptMaster), Third-Party Payor AML Detection (Matter/Payor),
-- Client Dossier Addresses (Site/Address), Conflicts Affiliations, and Active Working Partners (TimeCard).
-- Source: Elite 3E Preview | Master Integration Reference v1.0 (26 Dec 2026)

CREATE TABLE IF NOT EXISTS public.elite3e_matters_index (
  instance_id TEXT NOT NULL,
  matt_index INTEGER NOT NULL,
  matter_id TEXT,
  matter_number TEXT,
  client_index INTEGER,
  display_name TEXT,
  is_open BOOLEAN,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, matt_index)
);

CREATE INDEX IF NOT EXISTS idx_elite3e_matters_client
  ON public.elite3e_matters_index (instance_id, client_index);

CREATE TABLE IF NOT EXISTS public.elite3e_payors (
  instance_id TEXT NOT NULL,
  payor_index INTEGER NOT NULL,
  client_index INTEGER,
  entity_index INTEGER,
  site_index INTEGER,
  display_name TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, payor_index)
);

CREATE INDEX IF NOT EXISTS idx_elite3e_payors_client
  ON public.elite3e_payors (instance_id, client_index);

CREATE TABLE IF NOT EXISTS public.elite3e_addresses (
  instance_id TEXT NOT NULL,
  addr_index INTEGER NOT NULL,
  street TEXT,
  city TEXT,
  state TEXT,
  zip_code TEXT,
  country TEXT,
  email TEXT,
  formatted TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, addr_index)
);

CREATE TABLE IF NOT EXISTS public.elite3e_sites (
  instance_id TEXT NOT NULL,
  site_index INTEGER NOT NULL,
  entity_index INTEGER,
  address_index INTEGER,
  description TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, site_index)
);

CREATE INDEX IF NOT EXISTS idx_elite3e_sites_entity
  ON public.elite3e_sites (instance_id, entity_index);

CREATE INDEX IF NOT EXISTS idx_elite3e_sites_address
  ON public.elite3e_sites (instance_id, address_index);

CREATE TABLE IF NOT EXISTS public.elite3e_receipts (
  instance_id TEXT NOT NULL,
  rcpt_index INTEGER NOT NULL,
  rcpt_date TIMESTAMPTZ,
  rcpt_amt NUMERIC(18, 4),
  currency TEXT,
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, rcpt_index)
);

CREATE TABLE IF NOT EXISTS public.elite3e_timecards (
  instance_id TEXT NOT NULL,
  time_index INTEGER NOT NULL,
  matter_index INTEGER,
  timekeeper_index INTEGER,
  work_date TIMESTAMPTZ,
  work_hrs NUMERIC(10, 2),
  e3_changed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (instance_id, time_index)
);

CREATE INDEX IF NOT EXISTS idx_elite3e_timecards_matter
  ON public.elite3e_timecards (instance_id, matter_index);

CREATE INDEX IF NOT EXISTS idx_elite3e_timecards_tkpr
  ON public.elite3e_timecards (instance_id, timekeeper_index);

ALTER TABLE public.elite3e_matters_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_payors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_timecards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS elite3e_matters_read ON public.elite3e_matters_index;
CREATE POLICY elite3e_matters_read ON public.elite3e_matters_index
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_matters_write ON public.elite3e_matters_index;
CREATE POLICY elite3e_matters_write ON public.elite3e_matters_index
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_payors_read ON public.elite3e_payors;
CREATE POLICY elite3e_payors_read ON public.elite3e_payors
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel', 'finance', 'conflicts_analyst', 'conflicts_counsel']));
DROP POLICY IF EXISTS elite3e_payors_write ON public.elite3e_payors;
CREATE POLICY elite3e_payors_write ON public.elite3e_payors
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_addresses_read ON public.elite3e_addresses;
CREATE POLICY elite3e_addresses_read ON public.elite3e_addresses
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_addresses_write ON public.elite3e_addresses;
CREATE POLICY elite3e_addresses_write ON public.elite3e_addresses
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_sites_read ON public.elite3e_sites;
CREATE POLICY elite3e_sites_read ON public.elite3e_sites
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_sites_write ON public.elite3e_sites;
CREATE POLICY elite3e_sites_write ON public.elite3e_sites
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_receipts_read ON public.elite3e_receipts;
CREATE POLICY elite3e_receipts_read ON public.elite3e_receipts
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel', 'finance']));
DROP POLICY IF EXISTS elite3e_receipts_write ON public.elite3e_receipts;
CREATE POLICY elite3e_receipts_write ON public.elite3e_receipts
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));

DROP POLICY IF EXISTS elite3e_timecards_read ON public.elite3e_timecards;
CREATE POLICY elite3e_timecards_read ON public.elite3e_timecards
  FOR SELECT USING (COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), '') <> '');
DROP POLICY IF EXISTS elite3e_timecards_write ON public.elite3e_timecards;
CREATE POLICY elite3e_timecards_write ON public.elite3e_timecards
  FOR ALL USING (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']))
  WITH CHECK (COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), '') = ANY (ARRAY['it_admin', 'compliance_mlro', 'general_counsel']));
