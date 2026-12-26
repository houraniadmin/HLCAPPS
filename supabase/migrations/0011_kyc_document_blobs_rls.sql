-- Phase 13: Durable PostgreSQL storage for uploaded KYC document binaries (with Strict RLS)
-- Prevents uploaded document files from being lost across container restarts when SharePoint is not configured.

CREATE TABLE IF NOT EXISTS public.kyc_document_blobs (
  doc_id TEXT PRIMARY KEY REFERENCES public.kyc_document_reviews(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content_bytes BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_kyc_doc_blobs_request ON public.kyc_document_blobs(request_id);

-- Lock down direct anonymous / PUBLIC access
REVOKE ALL ON TABLE public.kyc_document_blobs FROM PUBLIC, anon;

ALTER TABLE public.kyc_document_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_document_blobs FORCE ROW LEVEL SECURITY;

-- Ethical-wall aware SELECT: authorized users who can access the parent request
DROP POLICY IF EXISTS p_kyc_doc_blobs_select ON public.kyc_document_blobs;
CREATE POLICY p_kyc_doc_blobs_select ON public.kyc_document_blobs
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  );

-- INSERT: any non-auditor who can access the parent request
DROP POLICY IF EXISTS p_kyc_doc_blobs_insert ON public.kyc_document_blobs;
CREATE POLICY p_kyc_doc_blobs_insert ON public.kyc_document_blobs
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

-- UPDATE: compliance reviewers or original uploader who can access the request
DROP POLICY IF EXISTS p_kyc_doc_blobs_update ON public.kyc_document_blobs;
CREATE POLICY p_kyc_doc_blobs_update ON public.kyc_document_blobs
  FOR UPDATE TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

DROP POLICY IF EXISTS p_kyc_doc_blobs_service ON public.kyc_document_blobs;
CREATE POLICY p_kyc_doc_blobs_service ON public.kyc_document_blobs
  FOR ALL TO service_role USING (true) WITH CHECK (true);
