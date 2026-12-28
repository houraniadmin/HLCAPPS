-- Migration 0021: NEXL CRM & BD Intelligence (Read-Only Sync, Multi-Currency Safe, Power BI-Ready)
-- Leaves all existing tables untouched. All IDs & tracking numbers stored as opaque TEXT.
-- Monetary amounts stored as exact integer-string cents + ISO currency code + exponent.
-- Source timestamps stored strictly in UTC (TIMESTAMPTZ).

CREATE TABLE IF NOT EXISTS public.nexl_companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT,
  open_opportunity_count INTEGER,
  website TEXT,
  description TEXT,
  number_of_employees INTEGER,
  linkedin_url TEXT,
  meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  sync_status TEXT NOT NULL DEFAULT 'active' CHECK (sync_status IN ('active', 'archived')),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nexl_companies_domain
  ON public.nexl_companies (lower(domain));

CREATE TABLE IF NOT EXISTS public.nexl_employees (
  id TEXT PRIMARY KEY,
  email TEXT,
  display_name TEXT,
  first_name TEXT,
  last_name TEXT,
  job_title TEXT,
  department_name TEXT,
  office_name TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.nexl_contacts (
  id TEXT PRIMARY KEY,
  person_id TEXT,
  primary_email TEXT,
  display_name TEXT,
  first_name TEXT,
  last_name TEXT,
  job_title TEXT,
  department TEXT,
  office TEXT,
  linkedin_url TEXT,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  is_key_contact BOOLEAN NOT NULL DEFAULT FALSE,
  company_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_created_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nexl_contacts_email
  ON public.nexl_contacts (lower(primary_email));

CREATE TABLE IF NOT EXISTS public.nexl_opportunities (
  id TEXT PRIMARY KEY,
  tracking_number TEXT,
  title TEXT,
  opp_date TIMESTAMPTZ,
  source_created_at TIMESTAMPTZ,
  source_updated_at TIMESTAMPTZ,
  company_id TEXT,
  company_name TEXT,
  company_domain TEXT,
  assigned_to_id TEXT,
  assigned_to_name TEXT,
  assigned_to_email TEXT,
  proposed_fee_cents TEXT,
  proposed_fee_formatted TEXT,
  currency_code TEXT,
  currency_name TEXT,
  currency_symbol TEXT,
  currency_exponent INTEGER,
  proposed_fee_amount NUMERIC(20, 6),
  status_id TEXT,
  status_name TEXT,
  status_outcome TEXT,
  status_position INTEGER,
  status_starting BOOLEAN,
  extra_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sync_status TEXT NOT NULL DEFAULT 'active' CHECK (sync_status IN ('active', 'archived')),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nexl_opportunities_currency
  ON public.nexl_opportunities (currency_code, status_outcome);

CREATE INDEX IF NOT EXISTS idx_nexl_opportunities_company
  ON public.nexl_opportunities (company_id);

CREATE TABLE IF NOT EXISTS public.nexl_activities (
  id TEXT PRIMARY KEY,
  activity_title TEXT,
  category TEXT,
  description TEXT,
  interaction_on TIMESTAMPTZ,
  contacts_involved_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  companies_involved_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  staff_involved_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  data_quality_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nexl_activities_on
  ON public.nexl_activities (interaction_on DESC);

CREATE TABLE IF NOT EXISTS public.nexl_projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  workspace_type_label TEXT,
  team_members_count INTEGER,
  named_member_count INTEGER,
  firm_wide BOOLEAN,
  api_enabled BOOLEAN,
  read_only BOOLEAN,
  nexl_apps BOOLEAN,
  primary_owner_id TEXT,
  primary_owner_name TEXT,
  created_by_id TEXT,
  created_by_email TEXT,
  created_by_name TEXT,
  created_by_title TEXT,
  source_created_at TIMESTAMPTZ,
  source_updated_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.nexl_meetings (
  id TEXT PRIMARY KEY,
  title TEXT,
  display_title TEXT,
  start_time TIMESTAMPTZ,
  end_time TIMESTAMPTZ,
  is_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  source_event_ref_enc TEXT,
  organizer_id TEXT,
  organizer_email TEXT,
  organizer_name TEXT,
  organizer_title TEXT,
  associated_contacts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  associated_companies_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nexl_meetings_start
  ON public.nexl_meetings (start_time DESC);

CREATE TABLE IF NOT EXISTS public.nexl_sync_checkpoints (
  entity_name TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'syncing', 'completed', 'partial', 'error', 'blocked')),
  last_page_synced INTEGER NOT NULL DEFAULT 0,
  total_pages INTEGER,
  total_entries INTEGER,
  rows_stored INTEGER NOT NULL DEFAULT 0,
  last_request_id TEXT,
  last_error TEXT,
  last_synced_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.nexl_party_links (
  id TEXT PRIMARY KEY,
  nexl_company_id TEXT NOT NULL,
  party_id TEXT,
  elite3e_client_index INTEGER,
  elite3e_client_number TEXT,
  match_basis TEXT NOT NULL CHECK (match_basis IN ('domain', 'name_exact')),
  confidence NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
  verified_by_user BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Power BI-ready read-only view (per-currency pipeline; never mixes currencies)
CREATE OR REPLACE VIEW public.v_nexl_pipeline_by_currency AS
SELECT
  COALESCE(currency_code, 'No Currency') AS currency_code,
  COALESCE(status_name, 'Unspecified') AS status_name,
  COALESCE(status_outcome, 'unspecified') AS status_outcome,
  COUNT(*) AS opportunity_count,
  SUM(COALESCE(proposed_fee_amount, 0)) AS total_proposed_fee
FROM public.nexl_opportunities
WHERE sync_status = 'active'
GROUP BY COALESCE(currency_code, 'No Currency'), COALESCE(status_name, 'Unspecified'), COALESCE(status_outcome, 'unspecified');

-- Strict RLS: deny direct anonymous/client reads; backend service role mediates RBAC + Ethical Walls
ALTER TABLE public.nexl_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_sync_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexl_party_links ENABLE ROW LEVEL SECURITY;
