-- Phase 16: SharePoint NBI-Arc Folder Structure, Executive Assistant Role Auto-Assignment & Partner-EA Mapping
-- Preserves all existing non-recursive RLS policies, Ethical Walls, Audit Trail triggers, and MLRO isolation.

-- ---------------------------------------------------------------------------
-- 1. Sequential Immutable Archive Code on Parties & SharePoint Path Columns
-- ---------------------------------------------------------------------------

CREATE SEQUENCE IF NOT EXISTS public.nbi_archive_seq START WITH 1 INCREMENT BY 1 NO MAXVALUE CACHE 1;

ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS nbi_archive_code TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_folder_path TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_item_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_parties_nbi_archive_code_unique
  ON public.parties(nbi_archive_code)
  WHERE nbi_archive_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_format_nbi_archive_code(p_num BIGINT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT 'NBI-Arc ' || LPAD(p_num::text, GREATEST(3, length(p_num::text)), '0');
$$;

CREATE OR REPLACE FUNCTION public.fn_assign_nbi_archive_code(p_party_id TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing TEXT;
  v_next BIGINT;
  v_code TEXT;
BEGIN
  SELECT nbi_archive_code INTO v_existing
    FROM public.parties
   WHERE id = p_party_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Party % not found for NBI-Arc code assignment', p_party_id;
  END IF;

  IF v_existing IS NOT NULL AND btrim(v_existing) <> '' THEN
    RETURN v_existing;
  END IF;

  v_next := nextval('public.nbi_archive_seq');
  v_code := public.fn_format_nbi_archive_code(v_next);

  UPDATE public.parties
     SET nbi_archive_code = v_code
   WHERE id = p_party_id
     AND (nbi_archive_code IS NULL OR btrim(nbi_archive_code) = '');

  SELECT nbi_archive_code INTO v_existing FROM public.parties WHERE id = p_party_id;
  RETURN v_existing;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_parties_nbi_archive_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.nbi_archive_code IS NOT NULL
     AND btrim(OLD.nbi_archive_code) <> ''
     AND NEW.nbi_archive_code IS DISTINCT FROM OLD.nbi_archive_code THEN
    RAISE EXCEPTION 'nbi_archive_code is immutable once assigned (existing: %)', OLD.nbi_archive_code;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_parties_nbi_archive_immutable ON public.parties;
CREATE TRIGGER trg_parties_nbi_archive_immutable
  BEFORE UPDATE ON public.parties
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_parties_nbi_archive_immutable();

-- Advance sequence past any already-assigned codes, then idempotently backfill NULL parties
DO $$
DECLARE
  v_max BIGINT := 0;
  rec RECORD;
BEGIN
  SELECT COALESCE(MAX((regexp_match(nbi_archive_code, '^NBI-Arc\s+(\d+)$'))[1]::bigint), 0)
    INTO v_max
    FROM public.parties
   WHERE nbi_archive_code ~ '^NBI-Arc\s+\d+$';

  IF v_max > 0 THEN
    PERFORM setval('public.nbi_archive_seq', v_max, TRUE);
  END IF;

  FOR rec IN
    SELECT id FROM public.parties
     WHERE nbi_archive_code IS NULL OR btrim(nbi_archive_code) = ''
     ORDER BY id ASC
  LOOP
    PERFORM public.fn_assign_nbi_archive_code(rec.id);
  END LOOP;
END $$;

-- Track NBI-Arc & SharePoint folder metadata on requests
ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS nbi_archive_code TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_folder_path TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_item_id TEXT;

-- Extend kyc_document_reviews with NBI-Arc, SharePoint folder/item metadata, EA uploader & archive year
ALTER TABLE public.kyc_document_reviews
  ADD COLUMN IF NOT EXISTS nbi_archive_code TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_folder_path TEXT,
  ADD COLUMN IF NOT EXISTS sharepoint_item_id TEXT,
  ADD COLUMN IF NOT EXISTS uploaded_by_ea_id TEXT,
  ADD COLUMN IF NOT EXISTS archive_year INTEGER;

CREATE INDEX IF NOT EXISTS idx_kyc_doc_reviews_nbi_arc ON public.kyc_document_reviews(nbi_archive_code);
CREATE INDEX IF NOT EXISTS idx_kyc_doc_reviews_uploaded_ea ON public.kyc_document_reviews(uploaded_by_ea_id);

-- Expose canonical client_documents view backed by kyc_document_reviews (security invoker respects RLS)
CREATE OR REPLACE VIEW public.client_documents
WITH (security_invoker = true) AS
SELECT
  id,
  request_id,
  kyc_id,
  file_name,
  mime_type,
  size_bytes,
  sha256,
  source,
  nbi_archive_code,
  sharepoint_folder_path,
  sharepoint_item_id,
  sharepoint_url,
  sharepoint_drive_path,
  archive_year,
  uploaded_by_ea_id,
  doc_type,
  holder_name,
  document_number,
  issue_date,
  expiry_date,
  issuing_country,
  extraction_status,
  extraction_note,
  extracted_json,
  review_status,
  compliance_notes,
  uploaded_by,
  uploaded_at,
  reviewed_by,
  reviewed_at,
  updated_at
FROM public.kyc_document_reviews;

GRANT SELECT ON public.client_documents TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. executive_assistant Role, job_title, role_manually_overridden & Backfill
-- ---------------------------------------------------------------------------

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS job_title TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS role_manually_overridden BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.users'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%role%'
       AND pg_get_constraintdef(oid) NOT ILIKE '%''executive_assistant''%'
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', c.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.users'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%role%'
       AND pg_get_constraintdef(oid) ILIKE '%''executive_assistant''%'
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_role_check CHECK (role IN (
        'none',
        'requester',
        'fee_earner',
        'executive_assistant',
        'responsible_partner',
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'compliance_mlro',
        'finance',
        'general_counsel',
        'management_committee',
        'it_admin',
        'read_only_auditor'
      ));
  END IF;
END $$;

-- Backfill job_title from entra_synced_users where available
DO $$
BEGIN
  IF to_regclass('public.entra_synced_users') IS NOT NULL THEN
    UPDATE public.users u
       SET job_title = btrim(s.job_title)
      FROM public.entra_synced_users s
     WHERE (s.local_user_id = u.id OR lower(s.email) = lower(u.email))
       AND btrim(COALESCE(s.job_title, '')) <> ''
       AND btrim(COALESCE(u.job_title, '')) = '';
  END IF;
END $$;

-- Add delegate_for_user_id to audit_events BEFORE backfill audit logs (hash chain trigger preserved intact)
ALTER TABLE public.audit_events
  ADD COLUMN IF NOT EXISTS delegate_for_user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_audit_events_delegate_for_user ON public.audit_events(delegate_for_user_id)
  WHERE delegate_for_user_id IS NOT NULL;

-- Backfill existing synced users whose job_title matches "Executive Assistant" (case-insensitive, trimmed)
-- unless explicitly flagged role_manually_overridden = TRUE
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT u.id, u.email, u.role, u.job_title
      FROM public.users u
     WHERE lower(btrim(COALESCE(u.job_title, ''))) = 'executive assistant'
       AND u.role_manually_overridden = FALSE
       AND u.role <> 'executive_assistant'
  LOOP
    UPDATE public.users
       SET role = 'executive_assistant',
           roles = ARRAY['executive_assistant']::TEXT[] ||
             COALESCE(ARRAY(SELECT x FROM unnest(roles) AS x WHERE x <> 'executive_assistant' AND x <> 'none'), ARRAY[]::TEXT[])
     WHERE id = rec.id;

    INSERT INTO public.audit_events (
      id, actor_id, actor_name, actor_role, action, object_type, object_id,
      before_json, after_json, reason, ip_address, device_info, correlation_id, restricted_store
    ) VALUES (
      'aud-ea-bf-' || substring(md5(rec.id || clock_timestamp()::text) from 1 for 10),
      'system',
      'System Migration 0016',
      'it_admin',
      'USER_ROLE_AUTO_ASSIGNED',
      'User',
      rec.email,
      jsonb_build_object('role', rec.role, 'job_title', rec.job_title),
      jsonb_build_object('role', 'executive_assistant', 'job_title', rec.job_title, 'source', 'migration_backfill'),
      'Automatic backfill: job_title matched "Executive Assistant" and role_manually_overridden=false',
      '127.0.0.1',
      'Migration 0016',
      'corr-mig-0016-ea',
      FALSE
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Partner-EA Mappings Table (Many-to-Many with Scopes, Audit & RLS)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.partner_ea_mappings (
  id TEXT PRIMARY KEY,
  partner_user_id TEXT NOT NULL REFERENCES public.users(id),
  ea_user_id TEXT NOT NULL REFERENCES public.users(id),
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  task_scopes TEXT[] NOT NULL DEFAULT ARRAY['kyc_doc_upload', 'expiry_renewals']::TEXT[],
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  deactivation_reason TEXT,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  effective_to TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT partner_ea_distinct_users CHECK (partner_user_id <> ea_user_id),
  CONSTRAINT partner_ea_valid_scopes CHECK (
    task_scopes <@ ARRAY[
      'intake_drafting',
      'kyc_doc_upload',
      'expiry_renewals',
      'engagement_chasing',
      'client_info_followup'
    ]::TEXT[]
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_unique_active_pair
  ON public.partner_ea_mappings(partner_user_id, ea_user_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_one_active_primary
  ON public.partner_ea_mappings(partner_user_id)
  WHERE status = 'active' AND is_primary = TRUE;

CREATE INDEX IF NOT EXISTS idx_partner_ea_partner ON public.partner_ea_mappings(partner_user_id);
CREATE INDEX IF NOT EXISTS idx_partner_ea_ea ON public.partner_ea_mappings(ea_user_id);

REVOKE ALL ON TABLE public.partner_ea_mappings FROM PUBLIC, anon;
ALTER TABLE public.partner_ea_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_ea_mappings FORCE ROW LEVEL SECURITY;

-- Non-recursive RLS using session GUC settings + direct row columns
DROP POLICY IF EXISTS p_partner_ea_select ON public.partner_ea_mappings;
CREATE POLICY p_partner_ea_select ON public.partner_ea_mappings
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin', 'compliance_mlro', 'general_counsel', 'read_only_auditor',
      'kyc_analyst', 'conflicts_analyst', 'conflicts_counsel', 'management_committee'
    )
    OR partner_user_id = public.fn_current_user_id()
    OR ea_user_id = public.fn_current_user_id()
  );

DROP POLICY IF EXISTS p_partner_ea_manage ON public.partner_ea_mappings;
CREATE POLICY p_partner_ea_manage ON public.partner_ea_mappings
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'));

DROP POLICY IF EXISTS p_partner_ea_service ON public.partner_ea_mappings;
CREATE POLICY p_partner_ea_service ON public.partner_ea_mappings
  FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.partner_ea_mappings TO authenticated;

-- Append-only audit trigger for partner_ea_mappings changes
CREATE OR REPLACE FUNCTION public.fn_audit_partner_ea_mapping()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id TEXT := COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), 'system');
  v_actor_role TEXT := COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), 'it_admin');
  v_action TEXT;
  v_obj_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'PARTNER_EA_MAPPED_DB';
    v_obj_id := NEW.id;
    INSERT INTO public.audit_events (
      id, actor_id, actor_name, actor_role, delegate_for_user_id, action, object_type, object_id,
      before_json, after_json, reason, ip_address, device_info, correlation_id, restricted_store
    ) VALUES (
      'aud-pea-' || substring(md5(v_obj_id || clock_timestamp()::text) from 1 for 10),
      v_actor_id,
      NEW.created_by,
      v_actor_role,
      NEW.partner_user_id,
      v_action,
      'PartnerEaMapping',
      v_obj_id,
      NULL,
      jsonb_build_object(
        'partner_user_id', NEW.partner_user_id,
        'ea_user_id', NEW.ea_user_id,
        'is_primary', NEW.is_primary,
        'task_scopes', NEW.task_scopes,
        'status', NEW.status
      ),
      'Partner-EA mapping created',
      '127.0.0.1',
      'DB Trigger',
      'corr-pea-' || substring(md5(v_obj_id) from 1 for 8),
      FALSE
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    v_action := CASE
      WHEN OLD.status = 'active' AND NEW.status = 'inactive' THEN 'PARTNER_EA_DEACTIVATED_DB'
      ELSE 'PARTNER_EA_UPDATED_DB'
    END;
    v_obj_id := NEW.id;
    INSERT INTO public.audit_events (
      id, actor_id, actor_name, actor_role, delegate_for_user_id, action, object_type, object_id,
      before_json, after_json, reason, ip_address, device_info, correlation_id, restricted_store
    ) VALUES (
      'aud-pea-' || substring(md5(v_obj_id || clock_timestamp()::text) from 1 for 10),
      v_actor_id,
      NEW.updated_by,
      v_actor_role,
      NEW.partner_user_id,
      v_action,
      'PartnerEaMapping',
      v_obj_id,
      jsonb_build_object(
        'is_primary', OLD.is_primary,
        'task_scopes', OLD.task_scopes,
        'status', OLD.status
      ),
      jsonb_build_object(
        'is_primary', NEW.is_primary,
        'task_scopes', NEW.task_scopes,
        'status', NEW.status,
        'deactivation_reason', NEW.deactivation_reason
      ),
      COALESCE(NEW.deactivation_reason, 'Partner-EA mapping updated'),
      '127.0.0.1',
      'DB Trigger',
      'corr-pea-' || substring(md5(v_obj_id) from 1 for 8),
      FALSE
    );
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_partner_ea_mappings ON public.partner_ea_mappings;
CREATE TRIGGER trg_audit_partner_ea_mappings
  AFTER INSERT OR UPDATE ON public.partner_ea_mappings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_audit_partner_ea_mapping();

-- ---------------------------------------------------------------------------
-- 4. Document Renewal Requests Table (with Ethical Wall & EA Scope RLS)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.document_renewal_requests (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  party_id TEXT,
  client_name TEXT NOT NULL,
  matter_number TEXT,
  responsible_partner_id TEXT NOT NULL,
  assigned_ea_id TEXT REFERENCES public.users(id),
  uploaded_by_ea_id TEXT REFERENCES public.users(id),
  source_doc_id TEXT,
  doc_type TEXT NOT NULL DEFAULT 'other',
  document_name TEXT NOT NULL,
  expiry_date TEXT,
  due_date TEXT NOT NULL,
  archive_year INTEGER NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER,
  nbi_archive_code TEXT,
  sharepoint_folder_path TEXT,
  sharepoint_item_id TEXT,
  sharepoint_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending',
    'uploaded',
    'rejected_reupload',
    'verified',
    'cancelled'
  )),
  rejection_reason TEXT,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_doc_renewals_request ON public.document_renewal_requests(request_id);
CREATE INDEX IF NOT EXISTS idx_doc_renewals_assigned_ea ON public.document_renewal_requests(assigned_ea_id);
CREATE INDEX IF NOT EXISTS idx_doc_renewals_uploaded_ea ON public.document_renewal_requests(uploaded_by_ea_id);
CREATE INDEX IF NOT EXISTS idx_doc_renewals_status ON public.document_renewal_requests(status);

REVOKE ALL ON TABLE public.document_renewal_requests FROM PUBLIC, anon;
ALTER TABLE public.document_renewal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_renewal_requests FORCE ROW LEVEL SECURITY;

-- SECURITY DEFINER helper to check active Partner-EA scope without RLS recursion
CREATE OR REPLACE FUNCTION public.fn_ea_has_partner_scope(
  p_ea_user_id TEXT,
  p_partner_user_id TEXT,
  p_scope TEXT
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.partner_ea_mappings m
     WHERE m.ea_user_id = p_ea_user_id
       AND m.partner_user_id = p_partner_user_id
       AND m.status = 'active'
       AND (m.effective_to IS NULL OR m.effective_to >= timezone('utc', now()))
       AND (p_scope IS NULL OR p_scope = ANY(m.task_scopes))
  );
$$;

-- SECURITY DEFINER helper checking if EA has any active mapping or direct renewal assignment on a request
CREATE OR REPLACE FUNCTION public.fn_ea_can_access_request(
  p_ea_user_id TEXT,
  p_request_id TEXT,
  p_partner_user_id TEXT
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    NOT public.fn_is_walled_out(p_ea_user_id, p_request_id)
    AND (
      EXISTS (
        SELECT 1 FROM public.partner_ea_mappings m
         WHERE m.ea_user_id = p_ea_user_id
           AND m.partner_user_id = p_partner_user_id
           AND m.status = 'active'
           AND (m.effective_to IS NULL OR m.effective_to >= timezone('utc', now()))
           AND array_length(m.task_scopes, 1) > 0
      )
      OR EXISTS (
        SELECT 1 FROM public.document_renewal_requests dr
         WHERE dr.request_id = p_request_id
           AND (dr.assigned_ea_id = p_ea_user_id OR dr.uploaded_by_ea_id = p_ea_user_id)
           AND dr.status IN ('pending', 'rejected_reupload', 'uploaded')
      )
    )
  );
$$;

DROP POLICY IF EXISTS p_doc_renewals_select ON public.document_renewal_requests;
CREATE POLICY p_doc_renewals_select ON public.document_renewal_requests
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND (
      current_setting('app.current_user_role', true) IN (
        'kyc_analyst', 'compliance_mlro', 'general_counsel',
        'conflicts_counsel', 'conflicts_analyst', 'management_committee', 'read_only_auditor'
      )
      OR responsible_partner_id = public.fn_current_user_id()
      OR assigned_ea_id = public.fn_current_user_id()
      OR uploaded_by_ea_id = public.fn_current_user_id()
      OR (
        current_setting('app.current_user_role', true) = 'executive_assistant'
        AND public.fn_ea_has_partner_scope(public.fn_current_user_id(), responsible_partner_id, 'expiry_renewals')
      )
    )
  );

DROP POLICY IF EXISTS p_doc_renewals_manage ON public.document_renewal_requests;
CREATE POLICY p_doc_renewals_manage ON public.document_renewal_requests
  FOR ALL TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND (
      current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel')
      OR responsible_partner_id = public.fn_current_user_id()
      OR assigned_ea_id = public.fn_current_user_id()
      OR uploaded_by_ea_id = public.fn_current_user_id()
    )
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND current_setting('app.current_user_role', true) <> 'read_only_auditor'
  );

DROP POLICY IF EXISTS p_doc_renewals_service ON public.document_renewal_requests;
CREATE POLICY p_doc_renewals_service ON public.document_renewal_requests
  FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_renewal_requests TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Update fn_can_access_request & Non-Recursive p_requests_select for Scoped EA Access
--    Hard Guardrails:
--      - Ethical Wall ALWAYS wins (NOT fn_is_walled_out checked FIRST)
--      - NO approval inheritance (fn_is_mlro_or_delegate & p_kyc_doc_reviews_update unchanged!)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_can_access_request(p_user_id TEXT, p_request_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.requests r
    WHERE r.id = p_request_id
      AND NOT public.fn_is_walled_out(p_user_id, r.id)
      AND (
        public.fn_current_user_role() IN (
          'conflicts_analyst',
          'conflicts_counsel',
          'kyc_analyst',
          'compliance_mlro',
          'general_counsel',
          'management_committee',
          'read_only_auditor'
        )
        OR (
          public.fn_current_user_role() = 'finance'
          AND r.state IN ('Engagement letter', 'Opening', 'Open')
        )
        OR (
          public.fn_current_user_role() = 'it_admin'
          AND r.confidentiality_level <> 'highly_confidential'
        )
        OR (
          public.fn_current_user_role() = 'executive_assistant'
          AND public.fn_ea_can_access_request(p_user_id, r.id, r.responsible_partner_id)
        )
        OR r.requester_id = p_user_id
        OR r.responsible_partner_id = p_user_id
        OR p_user_id = ANY(r.fee_earner_ids)
        OR (
          r.confidentiality_level = 'standard'
          AND r.practice = public.fn_current_user_practice()
        )
        OR public.fn_has_active_break_glass(p_user_id, r.id, FALSE)
      )
  );
$$;

DROP POLICY IF EXISTS p_requests_select ON public.requests;
CREATE POLICY p_requests_select ON public.requests
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND (
      current_setting('app.current_user_role', true) IN (
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'compliance_mlro',
        'general_counsel',
        'management_committee',
        'read_only_auditor'
      )
      OR (
        current_setting('app.current_user_role', true) = 'finance'
        AND state IN ('Engagement letter', 'Opening', 'Open')
      )
      OR (
        current_setting('app.current_user_role', true) = 'it_admin'
        AND confidentiality_level <> 'highly_confidential'
      )
      OR (
        current_setting('app.current_user_role', true) = 'executive_assistant'
        AND public.fn_ea_can_access_request(public.fn_current_user_id(), id, responsible_partner_id)
      )
      OR requester_id = public.fn_current_user_id()
      OR responsible_partner_id = public.fn_current_user_id()
      OR public.fn_current_user_id() = ANY(fee_earner_ids)
      OR (
        confidentiality_level = 'standard'
        AND practice = public.fn_current_user_practice()
      )
      OR public.fn_has_active_break_glass(public.fn_current_user_id(), id, FALSE)
    )
  );

-- Explicit grant for new functions/sequence
GRANT USAGE, SELECT ON SEQUENCE public.nbi_archive_seq TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_format_nbi_archive_code(BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_assign_nbi_archive_code(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ea_has_partner_scope(TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ea_can_access_request(TEXT, TEXT, TEXT) TO authenticated;
