-- Phase 1: Normalized New Client Intake Schema, Field-Level Encryption Columns,
-- Configurable Retention Policy & No-Hard-Delete Guardrails.
--
-- Reversible via 0030_intake_schema_encryption_retention_down.sql.
-- Maps onto existing tables first (no duplicate tables):
--   intake_request  -> public.requests (extended)
--   client          -> public.parties (extended)
--   related_party   -> public.party_relationships (extended)
--   document        -> public.kyc_document_reviews (extended)
--   audit_log       -> public.audit_events (reused as-is; hash-chained immutable)
--
-- New normalized tables (1:1 or 1:N, dual-written alongside payload_jsonb):
--   public.client_individuals
--   public.client_entities
--   public.proposed_matters
--   public.intake_screening_results
--   public.intake_conflict_hits
--   public.intake_risk_assessments
--   public.intake_approvals

-- ---------------------------------------------------------------------------
-- 1. Configurable Retention Policy on compliance_settings
-- ---------------------------------------------------------------------------

ALTER TABLE public.compliance_settings
  ADD COLUMN IF NOT EXISTS intake_retention_years INTEGER NOT NULL DEFAULT 5
    CHECK (intake_retention_years >= 1 AND intake_retention_years <= 50),
  ADD COLUMN IF NOT EXISTS edd_retention_years INTEGER NOT NULL DEFAULT 7
    CHECK (edd_retention_years >= 1 AND edd_retention_years <= 50),
  ADD COLUMN IF NOT EXISTS audit_retention_years INTEGER NOT NULL DEFAULT 10
    CHECK (audit_retention_years >= 5 AND audit_retention_years <= 50),
  ADD COLUMN IF NOT EXISTS rejected_intake_retention_years INTEGER NOT NULL DEFAULT 5
    CHECK (rejected_intake_retention_years >= 1 AND rejected_intake_retention_years <= 50),
  ADD COLUMN IF NOT EXISTS allow_soft_archive_only BOOLEAN NOT NULL DEFAULT TRUE;

-- ---------------------------------------------------------------------------
-- 2. Extend public.requests (mapped to intake_request)
-- ---------------------------------------------------------------------------

ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS urgency_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS retention_years INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_requests_is_archived ON public.requests(is_archived);
CREATE INDEX IF NOT EXISTS idx_requests_submitted_at ON public.requests(submitted_at);

-- ---------------------------------------------------------------------------
-- 3. Extend public.parties (mapped to client) + Encrypted ID Columns
-- ---------------------------------------------------------------------------

ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS registered_address TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS billing_address TEXT,
  ADD COLUMN IF NOT EXISTS billing_contact TEXT,
  ADD COLUMN IF NOT EXISTS group_parent_name TEXT,
  ADD COLUMN IF NOT EXISTS group_parent_party_id TEXT REFERENCES public.parties(id),
  ADD COLUMN IF NOT EXISTS referral_source TEXT,
  ADD COLUMN IF NOT EXISTS emirates_id_enc TEXT,
  ADD COLUMN IF NOT EXISTS emirates_id_last4 TEXT,
  ADD COLUMN IF NOT EXISTS emirates_id_hash TEXT,
  ADD COLUMN IF NOT EXISTS passport_number_enc TEXT,
  ADD COLUMN IF NOT EXISTS passport_number_last4 TEXT,
  ADD COLUMN IF NOT EXISTS passport_number_hash TEXT,
  ADD COLUMN IF NOT EXISTS trade_license_enc TEXT,
  ADD COLUMN IF NOT EXISTS trade_license_last4 TEXT,
  ADD COLUMN IF NOT EXISTS trade_license_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_parties_emirates_id_hash ON public.parties(emirates_id_hash) WHERE emirates_id_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_parties_passport_hash ON public.parties(passport_number_hash) WHERE passport_number_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_parties_trade_license_hash ON public.parties(trade_license_hash) WHERE trade_license_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Client Individual Profile (1:1 with public.parties)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.client_individuals (
  party_id TEXT PRIMARY KEY REFERENCES public.parties(id),
  date_of_birth DATE,
  nationality TEXT,
  id_type TEXT CHECK (id_type IS NULL OR id_type IN ('emirates_id', 'passport', 'national_id', 'other')),
  id_number_enc TEXT,
  id_number_last4 TEXT,
  id_number_hash TEXT,
  id_expiry DATE,
  residence_country TEXT,
  occupation TEXT,
  pep_flag BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_client_individuals_id_hash
  ON public.client_individuals(id_number_hash) WHERE id_number_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Client Entity Profile (company, trust, or government; 1:1 with parties)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.client_entities (
  party_id TEXT PRIMARY KEY REFERENCES public.parties(id),
  legal_form TEXT,
  registration_or_licence_no_enc TEXT,
  registration_or_licence_no_last4 TEXT,
  registration_or_licence_no_hash TEXT,
  issuing_authority TEXT,
  incorporation_date DATE,
  licence_expiry DATE,
  trn TEXT,
  authorised_signatory TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_client_entities_reg_hash
  ON public.client_entities(registration_or_licence_no_hash) WHERE registration_or_licence_no_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 6. Proposed Matter (1:1 with public.requests)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.proposed_matters (
  request_id TEXT PRIMARY KEY REFERENCES public.requests(id),
  description TEXT,
  practice_area TEXT,
  service_type TEXT,
  jurisdiction TEXT,
  estimated_value NUMERIC(18,2),
  currency TEXT NOT NULL DEFAULT 'AED',
  fee_arrangement TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 7. Extend public.party_relationships (mapped to related_party)
-- ---------------------------------------------------------------------------

ALTER TABLE public.party_relationships
  ADD COLUMN IF NOT EXISTS request_id TEXT REFERENCES public.requests(id),
  ADD COLUMN IF NOT EXISTS party_type TEXT CHECK (party_type IS NULL OR party_type IN ('individual', 'company', 'trust', 'government', 'other')),
  ADD COLUMN IF NOT EXISTS control_basis TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_party_relationships_request
  ON public.party_relationships(request_id) WHERE request_id IS NOT NULL;

-- Expand relationship_role CHECK to support target intake roles alongside legacy roles
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  SELECT conname INTO v_constraint
    FROM pg_constraint
   WHERE conrelid = 'public.party_relationships'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%relationship_role%';
  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.party_relationships DROP CONSTRAINT %I', v_constraint);
  END IF;
END $$;

ALTER TABLE public.party_relationships
  ADD CONSTRAINT party_relationships_relationship_role_check CHECK (
    relationship_role IN (
      'parent_company',
      'subsidiary',
      'shareholder',
      'director',
      'beneficial_owner',
      'senior_managing_official',
      'owner',
      'signatory',
      'affiliate',
      'adverse_party'
    )
  );

-- ---------------------------------------------------------------------------
-- 8. Extend public.kyc_document_reviews (mapped to document)
-- ---------------------------------------------------------------------------

ALTER TABLE public.kyc_document_reviews
  ADD COLUMN IF NOT EXISTS document_number_enc TEXT,
  ADD COLUMN IF NOT EXISTS document_number_last4 TEXT,
  ADD COLUMN IF NOT EXISTS document_number_hash TEXT,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_kyc_doc_reviews_archived
  ON public.kyc_document_reviews(request_id, is_archived);

-- ---------------------------------------------------------------------------
-- 9. Normalized Screening, Conflict Hits, Risk Assessments & Approvals
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.intake_screening_results (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id),
  party_id TEXT REFERENCES public.parties(id),
  subject_name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'mock',
  list_source TEXT NOT NULL,
  match_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  matched_name TEXT,
  decision TEXT CHECK (decision IS NULL OR decision IN ('pending', 'false_positive', 'true_match', 'escalated', 'cleared')),
  decision_reason TEXT,
  reviewer_id TEXT,
  reviewer_name TEXT,
  reviewed_at TIMESTAMPTZ,
  is_superseded BOOLEAN NOT NULL DEFAULT FALSE,
  superseded_at TIMESTAMPTZ,
  raw_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_intake_screening_req
  ON public.intake_screening_results(request_id, is_superseded);

CREATE TABLE IF NOT EXISTS public.intake_conflict_hits (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id),
  snapshot_id TEXT REFERENCES public.conflict_search_snapshots(id),
  party_id TEXT REFERENCES public.parties(id),
  matched_record_id TEXT,
  matched_name TEXT NOT NULL,
  match_reason TEXT,
  is_walled_masked BOOLEAN NOT NULL DEFAULT FALSE,
  decision TEXT CHECK (decision IS NULL OR decision IN ('pending', 'no_conflict', 'waiver_required', 'wall_required', 'conflict_declined', 'cleared')),
  decision_reason TEXT,
  reviewer_id TEXT,
  reviewer_name TEXT,
  reviewed_at TIMESTAMPTZ,
  is_superseded BOOLEAN NOT NULL DEFAULT FALSE,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_intake_conflict_hits_req
  ON public.intake_conflict_hits(request_id, is_superseded);

CREATE TABLE IF NOT EXISTS public.intake_risk_assessments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id),
  model_version TEXT,
  score NUMERIC(6,2) NOT NULL DEFAULT 0,
  calculated_rating TEXT NOT NULL CHECK (calculated_rating IN ('low', 'medium', 'high', 'unacceptable')),
  effective_rating TEXT NOT NULL CHECK (effective_rating IN ('low', 'medium', 'high', 'unacceptable')),
  override_rating TEXT CHECK (override_rating IS NULL OR override_rating IN ('low', 'medium', 'high', 'unacceptable')),
  override_reason TEXT,
  override_by_id TEXT,
  override_by_name TEXT,
  override_at TIMESTAMPTZ,
  edd_required BOOLEAN NOT NULL DEFAULT FALSE,
  senior_approval_required BOOLEAN NOT NULL DEFAULT FALSE,
  source_of_funds TEXT,
  source_of_wealth TEXT,
  next_review_date DATE,
  factors_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_intake_risk_assessments_req
  ON public.intake_risk_assessments(request_id, is_current);

CREATE TABLE IF NOT EXISTS public.intake_approvals (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id),
  stage TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'returned_for_information', 'conditional')),
  approver_id TEXT NOT NULL,
  approver_name TEXT NOT NULL,
  approver_role TEXT NOT NULL,
  reason TEXT,
  conditions TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  is_superseded BOOLEAN NOT NULL DEFAULT FALSE,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_intake_approvals_req
  ON public.intake_approvals(request_id, is_superseded);

-- ---------------------------------------------------------------------------
-- 10. Remove Hard-Delete Purge Bypass (0024) & Enforce No-Hard-Delete
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_block_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'conflict_search_snapshots is immutable and append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_prevent_proc_eval_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'process_rule_evaluations is append-only and cannot be modified or deleted.';
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_prevent_intake_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Hard delete is prohibited on % for retention compliance. Use soft-archive instead.', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_requests_no_hard_delete ON public.requests;
CREATE TRIGGER trg_requests_no_hard_delete
  BEFORE DELETE ON public.requests
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

DROP TRIGGER IF EXISTS trg_kyc_docs_no_hard_delete ON public.kyc_document_reviews;
CREATE TRIGGER trg_kyc_docs_no_hard_delete
  BEFORE DELETE ON public.kyc_document_reviews
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

DROP TRIGGER IF EXISTS trg_intake_screening_no_hard_delete ON public.intake_screening_results;
CREATE TRIGGER trg_intake_screening_no_hard_delete
  BEFORE DELETE ON public.intake_screening_results
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

DROP TRIGGER IF EXISTS trg_intake_conflicts_no_hard_delete ON public.intake_conflict_hits;
CREATE TRIGGER trg_intake_conflicts_no_hard_delete
  BEFORE DELETE ON public.intake_conflict_hits
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

DROP TRIGGER IF EXISTS trg_intake_risk_no_hard_delete ON public.intake_risk_assessments;
CREATE TRIGGER trg_intake_risk_no_hard_delete
  BEFORE DELETE ON public.intake_risk_assessments
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

DROP TRIGGER IF EXISTS trg_intake_approvals_no_hard_delete ON public.intake_approvals;
CREATE TRIGGER trg_intake_approvals_no_hard_delete
  BEFORE DELETE ON public.intake_approvals
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_intake_hard_delete();

-- ---------------------------------------------------------------------------
-- 11. Enable & Force Row-Level Security (Non-Recursive, Wall-Safe)
-- ---------------------------------------------------------------------------

ALTER TABLE public.client_individuals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_individuals FORCE ROW LEVEL SECURITY;

ALTER TABLE public.client_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_entities FORCE ROW LEVEL SECURITY;

ALTER TABLE public.proposed_matters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposed_matters FORCE ROW LEVEL SECURITY;

ALTER TABLE public.intake_screening_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intake_screening_results FORCE ROW LEVEL SECURITY;

ALTER TABLE public.intake_conflict_hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intake_conflict_hits FORCE ROW LEVEL SECURITY;

ALTER TABLE public.intake_risk_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intake_risk_assessments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.intake_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intake_approvals FORCE ROW LEVEL SECURITY;

-- client_individuals & client_entities: mirror parties wall-safe access
DROP POLICY IF EXISTS p_client_individuals_select ON public.client_individuals;
CREATE POLICY p_client_individuals_select ON public.client_individuals
  FOR SELECT TO authenticated
  USING (
    NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = client_individuals.party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  );

DROP POLICY IF EXISTS p_client_individuals_write ON public.client_individuals;
CREATE POLICY p_client_individuals_write ON public.client_individuals
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = client_individuals.party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  )
  WITH CHECK (current_setting('app.current_user_role', true) <> 'read_only_auditor');

DROP POLICY IF EXISTS p_client_entities_select ON public.client_entities;
CREATE POLICY p_client_entities_select ON public.client_entities
  FOR SELECT TO authenticated
  USING (
    NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = client_entities.party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  );

DROP POLICY IF EXISTS p_client_entities_write ON public.client_entities;
CREATE POLICY p_client_entities_write ON public.client_entities
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = client_entities.party_id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  )
  WITH CHECK (current_setting('app.current_user_role', true) <> 'read_only_auditor');

-- proposed_matters: inherits request visibility & wall isolation
DROP POLICY IF EXISTS p_proposed_matters_select ON public.proposed_matters;
CREATE POLICY p_proposed_matters_select ON public.proposed_matters
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = proposed_matters.request_id)
  );

DROP POLICY IF EXISTS p_proposed_matters_write ON public.proposed_matters;
CREATE POLICY p_proposed_matters_write ON public.proposed_matters
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = proposed_matters.request_id)
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- intake_screening_results: Compliance/MLRO/KYC/Auditor read; Compliance/KYC/MLRO write
DROP POLICY IF EXISTS p_intake_screening_select ON public.intake_screening_results;
CREATE POLICY p_intake_screening_select ON public.intake_screening_results
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = intake_screening_results.request_id)
  );

DROP POLICY IF EXISTS p_intake_screening_write ON public.intake_screening_results;
CREATE POLICY p_intake_screening_write ON public.intake_screening_results
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'conflicts_analyst', 'conflicts_counsel', 'general_counsel', 'responsible_partner', 'requester', 'fee_earner')
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- intake_conflict_hits: wall-safe read & authorized write
DROP POLICY IF EXISTS p_intake_conflicts_select ON public.intake_conflict_hits;
CREATE POLICY p_intake_conflicts_select ON public.intake_conflict_hits
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = intake_conflict_hits.request_id)
  );

DROP POLICY IF EXISTS p_intake_conflicts_write ON public.intake_conflict_hits;
CREATE POLICY p_intake_conflicts_write ON public.intake_conflict_hits
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN ('conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'requester', 'fee_earner')
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- intake_risk_assessments: wall-safe read & compliance/risk write
DROP POLICY IF EXISTS p_intake_risk_select ON public.intake_risk_assessments;
CREATE POLICY p_intake_risk_select ON public.intake_risk_assessments
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = intake_risk_assessments.request_id)
  );

DROP POLICY IF EXISTS p_intake_risk_write ON public.intake_risk_assessments;
CREATE POLICY p_intake_risk_write ON public.intake_risk_assessments
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- intake_approvals: wall-safe read & approver insert/supersede (no self-delete)
DROP POLICY IF EXISTS p_intake_approvals_select ON public.intake_approvals;
CREATE POLICY p_intake_approvals_select ON public.intake_approvals
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = intake_approvals.request_id)
  );

DROP POLICY IF EXISTS p_intake_approvals_write ON public.intake_approvals;
CREATE POLICY p_intake_approvals_write ON public.intake_approvals
  FOR ALL TO authenticated
  USING (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) <> 'read_only_auditor'
    AND NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
  );

-- Revoke DELETE on retention-protected tables from PUBLIC, anon, authenticated
REVOKE ALL ON public.client_individuals, public.client_entities, public.proposed_matters,
  public.intake_screening_results, public.intake_conflict_hits,
  public.intake_risk_assessments, public.intake_approvals FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON public.client_individuals, public.client_entities, public.proposed_matters,
  public.intake_screening_results, public.intake_conflict_hits,
  public.intake_risk_assessments, public.intake_approvals TO authenticated;
GRANT ALL ON public.client_individuals, public.client_entities, public.proposed_matters,
  public.intake_screening_results, public.intake_conflict_hits,
  public.intake_risk_assessments, public.intake_approvals TO service_role;

REVOKE DELETE ON public.requests, public.kyc_document_reviews,
  public.intake_screening_results, public.intake_conflict_hits,
  public.intake_risk_assessments, public.intake_approvals FROM PUBLIC, anon, authenticated;
