-- Phase 1: Hourani Partners NBI, Conflicts & AML Compliance Platform
-- Identity, 12-Role RBAC, Ethical Walls + RLS, Isolated MLRO Vault,
-- Break-Glass Access, Delegations, Queue Claiming, Four-Eyes Settings & Hash-Chained Audit Trail

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Core Identity, Settings & Governance Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN (
    'requester',
    'fee_earner',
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
  )),
  role_label TEXT NOT NULL,
  office TEXT NOT NULL,
  practice TEXT NOT NULL,
  department TEXT NOT NULL,
  manager_id TEXT REFERENCES public.users(id),
  entra_object_id TEXT NOT NULL,
  mfa_verified BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.compliance_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  four_eyes_review_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  personal_task_claiming_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  urgent_opening_hours_cap INTEGER NOT NULL DEFAULT 72,
  strict_mlro_isolation BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.delegations (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES public.users(id),
  from_user_name TEXT NOT NULL,
  to_user_id TEXT NOT NULL REFERENCES public.users(id),
  to_user_name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'Approvals & Reviews',
  reason TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  expires_at TIMESTAMPTZ NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- 2. Parties, Requests, Documents, Comments & Ethical Walls
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.parties (
  id TEXT PRIMARY KEY,
  three_e_party_id TEXT,
  name_en TEXT NOT NULL,
  name_ar TEXT,
  party_type TEXT NOT NULL,
  country TEXT NOT NULL,
  payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.requests (
  id TEXT PRIMARY KEY,
  reference_number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  request_type TEXT NOT NULL,
  jurisdiction TEXT NOT NULL,
  office TEXT NOT NULL,
  practice TEXT NOT NULL,
  state TEXT NOT NULL,
  side_state TEXT,
  requester_id TEXT NOT NULL,
  responsible_partner_id TEXT NOT NULL,
  fee_earner_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  confidentiality_level TEXT NOT NULL DEFAULT 'standard',
  claimed_by_user_id TEXT,
  claimed_by_name TEXT,
  claimed_at TIMESTAMPTZ,
  payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.request_parties (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES public.parties(id),
  relationship TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.documents (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES public.parties(id),
  category TEXT NOT NULL,
  file_name TEXT NOT NULL,
  storage_bucket TEXT NOT NULL DEFAULT 'nbi-private-docs',
  storage_key TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.comments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'standard',
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.ethical_walls (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  matter_number TEXT,
  title TEXT NOT NULL,
  wall_type TEXT NOT NULL CHECK (wall_type IN ('inclusionary', 'exclusionary')),
  reason TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'lifted')),
  enforcement_verified_at TIMESTAMPTZ,
  imanage_enforced BOOLEAN NOT NULL DEFAULT FALSE,
  imanage_verification_receipt TEXT,
  approved_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.ethical_wall_members (
  id TEXT PRIMARY KEY,
  wall_id TEXT NOT NULL REFERENCES public.ethical_walls(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id),
  member_role TEXT NOT NULL CHECK (member_role IN ('excluded', 'included')),
  acknowledged_at TIMESTAMPTZ,
  acknowledgement_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (wall_id, user_id, member_role)
);

-- ---------------------------------------------------------------------------
-- 3. Break-Glass Access, Isolated MLRO Store & Quarterly Recertification
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.break_glass_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES public.users(id),
  requester_name TEXT NOT NULL,
  requester_role TEXT NOT NULL,
  target_request_id TEXT NOT NULL,
  target_reference TEXT NOT NULL,
  reason TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 120,
  status TEXT NOT NULL CHECK (status IN ('pending_second_approval', 'approved_active', 'rejected', 'expired', 'revoked')),
  requires_gc_for_wall BOOLEAN NOT NULL DEFAULT FALSE,
  gc_approved BOOLEAN NOT NULL DEFAULT FALSE,
  approver_id TEXT REFERENCES public.users(id),
  approver_name TEXT,
  approver_role TEXT,
  approved_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  high_priority_alert_sent BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.mlro_restricted_cases (
  id TEXT PRIMARY KEY,
  linked_request_id TEXT NOT NULL,
  linked_request_ref TEXT NOT NULL,
  subject_party_name TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  legal_professional_secrecy_assessment TEXT NOT NULL,
  goaml_draft_summary TEXT NOT NULL,
  freezing_order_notes TEXT NOT NULL,
  assigned_mlro_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.access_recertifications (
  id TEXT PRIMARY KEY,
  quarter TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES public.users(id),
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL,
  office TEXT NOT NULL,
  practice TEXT NOT NULL,
  entra_object_id TEXT NOT NULL,
  mfa_verified BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'certified', 'revoked_flagged')),
  reviewer_id TEXT,
  reviewer_name TEXT,
  notes TEXT,
  reviewed_at TIMESTAMPTZ,
  UNIQUE (quarter, user_id)
);

-- ---------------------------------------------------------------------------
-- 4. Append-Only Hash-Chained Audit Trail
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.audit_events (
  id TEXT PRIMARY KEY,
  sequence BIGSERIAL NOT NULL UNIQUE,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  delegate_id TEXT,
  delegate_name TEXT,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  ip_address TEXT NOT NULL,
  device_info TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  restricted_store BOOLEAN NOT NULL DEFAULT FALSE,
  prev_hash TEXT NOT NULL DEFAULT '',
  event_hash TEXT NOT NULL DEFAULT ''
);

-- ---------------------------------------------------------------------------
-- 5. SECURITY DEFINER RLS Context & Policy Functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_current_user_id()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_user_id', true), ''),
    auth.uid()::text,
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_current_user_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_user_role', true), ''),
    (SELECT u.role FROM public.users u WHERE u.id = public.fn_current_user_id() LIMIT 1),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_current_user_practice()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_user_practice', true), ''),
    (SELECT u.practice FROM public.users u WHERE u.id = public.fn_current_user_id() LIMIT 1),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_is_mlro_or_delegate(p_user_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = p_user_id AND u.role = 'compliance_mlro' AND u.active = TRUE
  )
  OR EXISTS (
    SELECT 1
    FROM public.delegations d
    JOIN public.users fu ON fu.id = d.from_user_id
    WHERE d.to_user_id = p_user_id
      AND fu.role = 'compliance_mlro'
      AND d.active = TRUE
      AND d.starts_at <= timezone('utc', now())
      AND d.expires_at >= timezone('utc', now())
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_has_active_break_glass(p_user_id TEXT, p_request_id TEXT, p_wall_exists BOOLEAN)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.break_glass_requests bg
    WHERE bg.requester_id = p_user_id
      AND bg.target_request_id = p_request_id
      AND bg.status = 'approved_active'
      AND bg.expires_at > timezone('utc', now())
      AND (p_wall_exists = FALSE OR bg.gc_approved = TRUE)
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_is_walled_out(p_user_id TEXT, p_request_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.ethical_walls w
    WHERE w.request_id = p_request_id
      AND w.status = 'active'
      AND w.start_date <= CURRENT_DATE
      AND (w.end_date IS NULL OR w.end_date >= CURRENT_DATE)
      AND (
        (
          w.wall_type = 'exclusionary'
          AND EXISTS (
            SELECT 1 FROM public.ethical_wall_members m
            WHERE m.wall_id = w.id AND m.user_id = p_user_id AND m.member_role = 'excluded'
          )
        )
        OR (
          w.wall_type = 'inclusionary'
          AND NOT EXISTS (
            SELECT 1 FROM public.ethical_wall_members m
            WHERE m.wall_id = w.id AND m.user_id = p_user_id AND m.member_role = 'included'
          )
        )
      )
      AND NOT public.fn_has_active_break_glass(p_user_id, p_request_id, TRUE)
  );
$$;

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

-- ---------------------------------------------------------------------------
-- 6. Audit SHA-256 Hash-Chaining & Immutability Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_compute_audit_hash(
  p_sequence BIGINT,
  p_created_at_utc TIMESTAMPTZ,
  p_actor_id TEXT,
  p_delegate_id TEXT,
  p_action TEXT,
  p_object_type TEXT,
  p_object_id TEXT,
  p_before_json JSONB,
  p_after_json JSONB,
  p_reason TEXT,
  p_correlation_id TEXT,
  p_prev_hash TEXT
)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT encode(
    extensions.digest(
      concat_ws(
        '|',
        p_sequence::text,
        to_char(p_created_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        COALESCE(p_actor_id, ''),
        COALESCE(p_delegate_id, ''),
        COALESCE(p_action, ''),
        COALESCE(p_object_type, ''),
        COALESCE(p_object_id, ''),
        COALESCE(p_before_json::text, ''),
        COALESCE(p_after_json::text, ''),
        COALESCE(p_reason, ''),
        COALESCE(p_correlation_id, ''),
        COALESCE(p_prev_hash, '')
      ),
      'sha256'
    ),
    'hex'
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_audit_events_chain_hash()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_prev_hash TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(918273645);

  SELECT COALESCE(
    (SELECT a.event_hash FROM public.audit_events a ORDER BY a.sequence DESC LIMIT 1),
    repeat('0', 64)
  ) INTO v_prev_hash;

  IF NEW.created_at_utc IS NULL THEN
    NEW.created_at_utc := timezone('utc', now());
  END IF;

  NEW.prev_hash := v_prev_hash;
  NEW.event_hash := public.fn_compute_audit_hash(
    NEW.sequence,
    NEW.created_at_utc,
    NEW.actor_id,
    NEW.delegate_id,
    NEW.action,
    NEW.object_type,
    NEW.object_id,
    NEW.before_json,
    NEW.after_json,
    NEW.reason,
    NEW.correlation_id,
    NEW.prev_hash
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_events_chain_hash ON public.audit_events;
CREATE TRIGGER trg_audit_events_chain_hash
  BEFORE INSERT ON public.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_audit_events_chain_hash();

CREATE OR REPLACE FUNCTION public.fn_audit_events_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: UPDATE and DELETE are prohibited';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_events_no_update ON public.audit_events;
CREATE TRIGGER trg_audit_events_no_update
  BEFORE UPDATE OR DELETE ON public.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_audit_events_immutable();

CREATE OR REPLACE FUNCTION public.fn_verify_audit_chain()
RETURNS TABLE (
  valid BOOLEAN,
  checked_count BIGINT,
  broken_at_sequence BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  rec RECORD;
  v_expected_prev TEXT := repeat('0', 64);
  v_recomputed TEXT;
  v_count BIGINT := 0;
BEGIN
  FOR rec IN
    SELECT * FROM public.audit_events ORDER BY sequence ASC
  LOOP
    v_count := v_count + 1;
    IF rec.prev_hash <> v_expected_prev THEN
      valid := FALSE;
      checked_count := v_count;
      broken_at_sequence := rec.sequence;
      RETURN NEXT;
      RETURN;
    END IF;
    v_recomputed := public.fn_compute_audit_hash(
      rec.sequence,
      rec.created_at_utc,
      rec.actor_id,
      rec.delegate_id,
      rec.action,
      rec.object_type,
      rec.object_id,
      rec.before_json,
      rec.after_json,
      rec.reason,
      rec.correlation_id,
      rec.prev_hash
    );
    IF v_recomputed <> rec.event_hash THEN
      valid := FALSE;
      checked_count := v_count;
      broken_at_sequence := rec.sequence;
      RETURN NEXT;
      RETURN;
    END IF;
    v_expected_prev := rec.event_hash;
  END LOOP;

  valid := TRUE;
  checked_count := v_count;
  broken_at_sequence := NULL;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Enable & Force Row-Level Security (Deny by Default)
-- ---------------------------------------------------------------------------

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

ALTER TABLE public.compliance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delegations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parties FORCE ROW LEVEL SECURITY;

ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.requests FORCE ROW LEVEL SECURITY;

ALTER TABLE public.request_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_parties FORCE ROW LEVEL SECURITY;

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents FORCE ROW LEVEL SECURITY;

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.ethical_walls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ethical_walls FORCE ROW LEVEL SECURITY;

ALTER TABLE public.ethical_wall_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ethical_wall_members FORCE ROW LEVEL SECURITY;

ALTER TABLE public.break_glass_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.break_glass_requests FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mlro_restricted_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mlro_restricted_cases FORCE ROW LEVEL SECURITY;

ALTER TABLE public.access_recertifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_recertifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events FORCE ROW LEVEL SECURITY;

-- Policy: Users directory
DROP POLICY IF EXISTS p_users_select ON public.users;
CREATE POLICY p_users_select ON public.users
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_users_admin_write ON public.users;
CREATE POLICY p_users_admin_write ON public.users
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() = 'it_admin')
  WITH CHECK (public.fn_current_user_role() = 'it_admin');

-- Policy: Compliance settings
DROP POLICY IF EXISTS p_settings_select ON public.compliance_settings;
CREATE POLICY p_settings_select ON public.compliance_settings
  FOR SELECT TO authenticated
  USING (public.fn_current_user_id() <> '');

DROP POLICY IF EXISTS p_settings_update ON public.compliance_settings;
CREATE POLICY p_settings_update ON public.compliance_settings
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin'))
  WITH CHECK (public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin'));

-- Policy: Delegations
DROP POLICY IF EXISTS p_delegations_select ON public.delegations;
CREATE POLICY p_delegations_select ON public.delegations
  FOR SELECT TO authenticated
  USING (
    from_user_id = public.fn_current_user_id()
    OR to_user_id = public.fn_current_user_id()
    OR public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor')
  );

DROP POLICY IF EXISTS p_delegations_insert ON public.delegations;
CREATE POLICY p_delegations_insert ON public.delegations
  FOR INSERT TO authenticated
  WITH CHECK (from_user_id = public.fn_current_user_id() OR public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin'));

-- Policy: Requests (Ethical Wall exclusion overrides ALL roles)
DROP POLICY IF EXISTS p_requests_select ON public.requests;
CREATE POLICY p_requests_select ON public.requests
  FOR SELECT TO authenticated
  USING (public.fn_can_access_request(public.fn_current_user_id(), id));

DROP POLICY IF EXISTS p_requests_insert ON public.requests;
CREATE POLICY p_requests_insert ON public.requests
  FOR INSERT TO authenticated
  WITH CHECK (
    requester_id = public.fn_current_user_id()
    AND public.fn_current_user_role() NOT IN ('it_admin', 'finance', 'read_only_auditor')
  );

DROP POLICY IF EXISTS p_requests_update ON public.requests;
CREATE POLICY p_requests_update ON public.requests
  FOR UPDATE TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND public.fn_can_access_request(public.fn_current_user_id(), id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

-- Policy: Parties (Deny read if party is linked solely to a request where user is walled out)
DROP POLICY IF EXISTS p_parties_select ON public.parties;
CREATE POLICY p_parties_select ON public.parties
  FOR SELECT TO authenticated
  USING (
    NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = parties.id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  );

DROP POLICY IF EXISTS p_parties_write ON public.parties;
CREATE POLICY p_parties_write ON public.parties
  FOR ALL TO authenticated
  USING (
    public.fn_current_user_role() <> 'read_only_auditor'
    AND NOT EXISTS (
      SELECT 1 FROM public.request_parties rp
      WHERE rp.party_id = parties.id
        AND public.fn_is_walled_out(public.fn_current_user_id(), rp.request_id)
    )
  )
  WITH CHECK (public.fn_current_user_role() <> 'read_only_auditor');

-- Policy: Request Parties, Documents & Comments inherit Ethical Wall + Request access
DROP POLICY IF EXISTS p_request_parties_all ON public.request_parties;
CREATE POLICY p_request_parties_all ON public.request_parties
  FOR ALL TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

DROP POLICY IF EXISTS p_documents_select ON public.documents;
CREATE POLICY p_documents_select ON public.documents
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
  );

DROP POLICY IF EXISTS p_documents_write ON public.documents;
CREATE POLICY p_documents_write ON public.documents
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

DROP POLICY IF EXISTS p_documents_update ON public.documents;
CREATE POLICY p_documents_update ON public.documents
  FOR UPDATE TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

DROP POLICY IF EXISTS p_comments_select ON public.comments;
CREATE POLICY p_comments_select ON public.comments
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND (
      visibility = 'standard'
      OR (visibility = 'conflicts_only' AND public.fn_current_user_role() IN ('conflicts_analyst', 'conflicts_counsel', 'general_counsel', 'compliance_mlro', 'read_only_auditor'))
      OR (visibility = 'compliance_only' AND public.fn_current_user_role() IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'read_only_auditor'))
    )
  );

DROP POLICY IF EXISTS p_comments_write ON public.comments;
CREATE POLICY p_comments_write ON public.comments
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id)
    AND public.fn_can_access_request(public.fn_current_user_id(), request_id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

-- Policy: Ethical Walls & Members
DROP POLICY IF EXISTS p_walls_select ON public.ethical_walls;
CREATE POLICY p_walls_select ON public.ethical_walls
  FOR SELECT TO authenticated
  USING (NOT public.fn_is_walled_out(public.fn_current_user_id(), request_id));

DROP POLICY IF EXISTS p_walls_manage ON public.ethical_walls;
CREATE POLICY p_walls_manage ON public.ethical_walls
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel'));

DROP POLICY IF EXISTS p_wall_members_select ON public.ethical_wall_members;
CREATE POLICY p_wall_members_select ON public.ethical_wall_members
  FOR SELECT TO authenticated
  USING (
    user_id = public.fn_current_user_id()
    OR public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel', 'read_only_auditor')
  );

DROP POLICY IF EXISTS p_wall_members_ack ON public.ethical_wall_members;
CREATE POLICY p_wall_members_ack ON public.ethical_wall_members
  FOR UPDATE TO authenticated
  USING (user_id = public.fn_current_user_id() OR public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (user_id = public.fn_current_user_id() OR public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel'));

DROP POLICY IF EXISTS p_wall_members_insert ON public.ethical_wall_members;
CREATE POLICY p_wall_members_insert ON public.ethical_wall_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.fn_current_user_role() IN ('conflicts_counsel', 'compliance_mlro', 'general_counsel')
    OR (
      user_id = public.fn_current_user_id()
      AND member_role = 'included'
      AND NOT public.fn_is_walled_out(
        public.fn_current_user_id(),
        (SELECT w.request_id FROM public.ethical_walls w WHERE w.id = wall_id LIMIT 1)
      )
    )
  );

-- Policy: Break-Glass Access (Peer + GC required for walls)
DROP POLICY IF EXISTS p_break_glass_select ON public.break_glass_requests;
CREATE POLICY p_break_glass_select ON public.break_glass_requests
  FOR SELECT TO authenticated
  USING (
    requester_id = public.fn_current_user_id()
    OR public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor')
  );

DROP POLICY IF EXISTS p_break_glass_insert ON public.break_glass_requests;
CREATE POLICY p_break_glass_insert ON public.break_glass_requests
  FOR INSERT TO authenticated
  WITH CHECK (requester_id = public.fn_current_user_id());

DROP POLICY IF EXISTS p_break_glass_approve ON public.break_glass_requests;
CREATE POLICY p_break_glass_approve ON public.break_glass_requests
  FOR UPDATE TO authenticated
  USING (
    requester_id <> public.fn_current_user_id()
    AND (
      (requires_gc_for_wall = TRUE AND public.fn_current_user_role() = 'general_counsel')
      OR (requires_gc_for_wall = FALSE AND public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel'))
    )
  )
  WITH CHECK (
    requester_id <> public.fn_current_user_id()
    AND (
      (requires_gc_for_wall = TRUE AND public.fn_current_user_role() = 'general_counsel')
      OR (requires_gc_for_wall = FALSE AND public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel'))
    )
  );

-- Policy: Isolated MLRO Restricted Store (Strictly compliance_mlro & active MLRO delegates)
DROP POLICY IF EXISTS p_mlro_strict ON public.mlro_restricted_cases;
CREATE POLICY p_mlro_strict ON public.mlro_restricted_cases
  FOR ALL TO authenticated
  USING (public.fn_is_mlro_or_delegate(public.fn_current_user_id()))
  WITH CHECK (public.fn_is_mlro_or_delegate(public.fn_current_user_id()));

-- Policy: Quarterly Access Recertification
DROP POLICY IF EXISTS p_recert_select ON public.access_recertifications;
CREATE POLICY p_recert_select ON public.access_recertifications
  FOR SELECT TO authenticated
  USING (
    user_id = public.fn_current_user_id()
    OR public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin', 'read_only_auditor', 'responsible_partner')
  );

DROP POLICY IF EXISTS p_recert_write ON public.access_recertifications;
CREATE POLICY p_recert_write ON public.access_recertifications
  FOR ALL TO authenticated
  USING (public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin'))
  WITH CHECK (public.fn_current_user_role() IN ('compliance_mlro', 'general_counsel', 'it_admin'));

-- Policy: Append-Only Audit Events (Restricted tipping-off events hidden from non-MLRO)
DROP POLICY IF EXISTS p_audit_select ON public.audit_events;
CREATE POLICY p_audit_select ON public.audit_events
  FOR SELECT TO authenticated
  USING (
    restricted_store = FALSE
    OR public.fn_is_mlro_or_delegate(public.fn_current_user_id())
  );

DROP POLICY IF EXISTS p_audit_insert ON public.audit_events;
CREATE POLICY p_audit_insert ON public.audit_events
  FOR INSERT TO authenticated
  WITH CHECK (public.fn_current_user_id() <> '');

-- Hard Privilege Revocation: No UPDATE or DELETE allowed on audit_events
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
REVOKE UPDATE, DELETE ON public.audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.audit_events TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.audit_events_sequence_seq TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_verify_audit_chain() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_is_walled_out(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_can_access_request(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_is_mlro_or_delegate(TEXT) TO authenticated;
