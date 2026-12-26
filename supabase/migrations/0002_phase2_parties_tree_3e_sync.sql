-- Phase 2: Canonical Parties, Corporate Family & UBO Ownership Graph,
-- Matter Role Linking, De-duplication Review Queue & Elite 3E Sync Log
-- Leaves all Phase 1 tables, triggers, and RLS policies untouched.

-- ---------------------------------------------------------------------------
-- 1. Extend Canonical `parties` Table
-- ---------------------------------------------------------------------------

ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS trading_names TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS former_names TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS aliases TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS transliteration_variants TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS emirates_id TEXT,
  ADD COLUMN IF NOT EXISTS passport_number TEXT,
  ADD COLUMN IF NOT EXISTS trade_license TEXT,
  ADD COLUMN IF NOT EXISTS lei TEXT,
  ADD COLUMN IF NOT EXISTS duns TEXT,
  ADD COLUMN IF NOT EXISTS issuing_jurisdiction TEXT,
  ADD COLUMN IF NOT EXISTS nationality_or_incorporation TEXT,
  ADD COLUMN IF NOT EXISTS client_type TEXT NOT NULL DEFAULT 'private_company'
    CHECK (client_type IN ('individual', 'listed', 'government', 'private_company', 'trust_foundation_layered')),
  ADD COLUMN IF NOT EXISTS industry TEXT NOT NULL DEFAULT 'Unspecified',
  ADD COLUMN IF NOT EXISTS is_merged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS merged_into_party_id TEXT REFERENCES public.parties(id),
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'Intake Form',
  ADD COLUMN IF NOT EXISTS last_updated_by TEXT NOT NULL DEFAULT 'System';

-- ---------------------------------------------------------------------------
-- 2. Corporate Family & UBO Ownership Graph (`party_relationships`)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.party_relationships (
  id TEXT PRIMARY KEY,
  subject_party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  related_party_id TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  related_name_en TEXT NOT NULL,
  related_name_ar TEXT,
  relationship_role TEXT NOT NULL CHECK (relationship_role IN (
    'parent_company',
    'subsidiary',
    'shareholder',
    'director',
    'beneficial_owner',
    'senior_managing_official'
  )),
  ownership_pct NUMERIC(5,2),
  is_ubo_25 BOOLEAN NOT NULL DEFAULT FALSE,
  is_senior_official_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  nationality_or_jurisdiction TEXT NOT NULL DEFAULT 'UAE',
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE,
  version INTEGER NOT NULL DEFAULT 1,
  is_historical BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('verified', 'unverified', 'gap')),
  verification_source TEXT NOT NULL DEFAULT 'Intake_Form' CHECK (verification_source IN (
    'DED',
    'DIFC',
    'ADGM',
    'MOJ',
    'Moody_Diligencia_Placeholder',
    'Intake_Form',
    'Elite_3E'
  )),
  reviewer_id TEXT,
  reviewer_name TEXT,
  reviewed_at TIMESTAMPTZ,
  pep_status TEXT NOT NULL DEFAULT 'none' CHECK (pep_status IN ('none', 'former_or_associate_low', 'current_pep_or_family')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_party_relationships_subject ON public.party_relationships(subject_party_id);
CREATE INDEX IF NOT EXISTS idx_party_relationships_related ON public.party_relationships(related_party_id);

-- ---------------------------------------------------------------------------
-- 3. Matter Party Role Linking (`matter_parties`)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.matter_parties (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  matter_number TEXT,
  relationship TEXT NOT NULL CHECK (relationship IN (
    'client',
    'joint_client',
    'adverse',
    'related',
    'witness',
    'intermediary',
    'other'
  )),
  added_by TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (request_id, party_id, relationship)
);

-- ---------------------------------------------------------------------------
-- 4. Party De-duplication Review Queue (`party_dedup_reviews`)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.party_dedup_reviews (
  id TEXT PRIMARY KEY,
  party_a_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  party_b_id TEXT NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
  match_score INTEGER NOT NULL,
  match_reasons TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'merged', 'dismissed')),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (party_a_id, party_b_id)
);

-- ---------------------------------------------------------------------------
-- 5. Elite 3E Read/Sync Ledger (`three_e_sync_runs`)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.three_e_sync_runs (
  id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  resource_scope TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'held_vendor_unavailable', 'failed')),
  records_synced INTEGER NOT NULL DEFAULT 0,
  payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 6. Enable & Force Row-Level Security (Deny by Default + Wall Inheritance)
-- ---------------------------------------------------------------------------

ALTER TABLE public.party_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_relationships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.matter_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matter_parties FORCE ROW LEVEL SECURITY;

ALTER TABLE public.party_dedup_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_dedup_reviews FORCE ROW LEVEL SECURITY;

ALTER TABLE public.three_e_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.three_e_sync_runs FORCE ROW LEVEL SECURITY;

-- Party Relationships: deny if user is ethically walled out of any matter linked to subject_party_id
DROP POLICY IF EXISTS p_party_relationships_select ON public.party_relationships;
CREATE POLICY p_party_relationships_select ON public.party_relationships
  FOR SELECT TO authenticated
  USING (
    NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = party_relationships.subject_party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  );

DROP POLICY IF EXISTS p_party_relationships_write ON public.party_relationships;
CREATE POLICY p_party_relationships_write ON public.party_relationships
  FOR ALL TO authenticated
  USING (
    public.fn_current_user_role() <> 'read_only_auditor'
    AND NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = party_relationships.subject_party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  )
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

-- Matter Parties: inherits Ethical Wall + Request access
DROP POLICY IF EXISTS p_matter_parties_select ON public.matter_parties;
CREATE POLICY p_matter_parties_select ON public.matter_parties
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  );

DROP POLICY IF EXISTS p_matter_parties_write ON public.matter_parties;
CREATE POLICY p_matter_parties_write ON public.matter_parties
  FOR ALL TO authenticated
  USING (
    public.fn_current_user_role() <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    public.fn_current_user_role() <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- Party De-duplication Queue: deny if either party sits behind an active Ethical Wall
DROP POLICY IF EXISTS p_party_dedup_select ON public.party_dedup_reviews;
CREATE POLICY p_party_dedup_select ON public.party_dedup_reviews
  FOR SELECT TO authenticated
  USING (
    NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id IN (party_dedup_reviews.party_a_id, party_dedup_reviews.party_b_id)
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  );

DROP POLICY IF EXISTS p_party_dedup_write ON public.party_dedup_reviews;
CREATE POLICY p_party_dedup_write ON public.party_dedup_reviews
  FOR ALL TO authenticated
  USING (
    public.fn_current_user_role() IN ('conflicts_analyst', 'conflicts_counsel', 'kyc_analyst', 'compliance_mlro', 'general_counsel', 'it_admin')
    AND NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id IN (party_dedup_reviews.party_a_id, party_dedup_reviews.party_b_id)
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  )
  WITH CHECK (
    public.fn_current_user_role() IN ('conflicts_analyst', 'conflicts_counsel', 'kyc_analyst', 'compliance_mlro', 'general_counsel', 'it_admin')
  );

-- Elite 3E Sync Runs: readable by authenticated governance/intake roles, writable by authorized operational roles
DROP POLICY IF EXISTS p_three_e_sync_select ON public.three_e_sync_runs;
CREATE POLICY p_three_e_sync_select ON public.three_e_sync_runs
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_three_e_sync_write ON public.three_e_sync_runs;
CREATE POLICY p_three_e_sync_write ON public.three_e_sync_runs
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() <> 'read_only_auditor')
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

GRANT SELECT, INSERT, UPDATE, DELETE ON public.party_relationships TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.matter_parties TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.party_dedup_reviews TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.three_e_sync_runs TO authenticated;
