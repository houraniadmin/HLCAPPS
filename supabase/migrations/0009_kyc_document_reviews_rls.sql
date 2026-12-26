-- Phase 11: KYC Document Preview, Automated Field Extraction & Compliance Review Table (with Strict RLS)
-- Also allows requester / fee_earner roles to create client upload portal sessions for their own requests.

CREATE TABLE IF NOT EXISTS public.kyc_document_reviews (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  kyc_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'internal' CHECK (source IN ('internal', 'client_portal')),
  private_storage_key TEXT,
  sharepoint_url TEXT,
  sharepoint_drive_path TEXT,
  doc_type TEXT NOT NULL DEFAULT 'other' CHECK (doc_type IN (
    'emirates_id',
    'passport',
    'trade_license_cr',
    'visa',
    'sof_statement',
    'moa_aoa',
    'ubo_chart',
    'other'
  )),
  holder_name TEXT,
  document_number TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  issuing_country TEXT,
  extraction_status TEXT NOT NULL DEFAULT 'manual' CHECK (extraction_status IN (
    'extracted',
    'partial',
    'failed',
    'manual',
    'skipped'
  )),
  extraction_note TEXT,
  extracted_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  review_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (review_status IN (
    'pending_review',
    'verified',
    'rejected'
  )),
  compliance_notes TEXT,
  uploaded_by TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_kyc_doc_reviews_request ON public.kyc_document_reviews(request_id);
CREATE INDEX IF NOT EXISTS idx_kyc_doc_reviews_status ON public.kyc_document_reviews(review_status);

-- Lock down direct anonymous / PUBLIC access
REVOKE ALL ON TABLE public.kyc_document_reviews FROM PUBLIC, anon;

ALTER TABLE public.kyc_document_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_document_reviews FORCE ROW LEVEL SECURITY;

-- Ethical-wall aware SELECT: authorized users who can access the parent request
DROP POLICY IF EXISTS p_kyc_doc_reviews_select ON public.kyc_document_reviews;
CREATE POLICY p_kyc_doc_reviews_select ON public.kyc_document_reviews
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  );

-- INSERT: any non-auditor who can access the request (requester, fee earner, partner, compliance)
DROP POLICY IF EXISTS p_kyc_doc_reviews_insert ON public.kyc_document_reviews;
CREATE POLICY p_kyc_doc_reviews_insert ON public.kyc_document_reviews
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

-- UPDATE: compliance / KYC / MLRO / GC / Conflicts Counsel only (or re-extract metadata on non-committed docs via service role)
DROP POLICY IF EXISTS p_kyc_doc_reviews_update ON public.kyc_document_reviews;
CREATE POLICY p_kyc_doc_reviews_update ON public.kyc_document_reviews
  FOR UPDATE TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel')
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel')
  );

DROP POLICY IF EXISTS p_kyc_doc_reviews_service ON public.kyc_document_reviews;
CREATE POLICY p_kyc_doc_reviews_service ON public.kyc_document_reviews
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Expand client_portal_sessions INSERT policy so requesters & fee earners can generate upload links for their own requests
DROP POLICY IF EXISTS p_portal_write_restricted ON public.client_portal_sessions;
CREATE POLICY p_portal_write_restricted ON public.client_portal_sessions
  FOR INSERT TO authenticated
  WITH CHECK (
    current_setting('app.current_user_role', true) IN (
      'kyc_analyst',
      'compliance_mlro',
      'general_counsel',
      'conflicts_counsel',
      'responsible_partner',
      'requester',
      'fee_earner'
    )
    AND EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = client_portal_sessions.request_id
    )
  );
