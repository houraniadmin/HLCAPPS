-- Phase A: Backend-Driven NBI Control Plane (wf-v2.2) & Integration Column Mapper
-- Reversible via 0031_nbi_control_plane_down.sql.
--
-- Non-collision note:
--   0030_intake_schema_encryption_retention.sql already occupies 0030.
--   Canonical request table is public.requests (altered below; no duplicate intake_requests table).
--   All RLS policies use the non-recursive 0010/0016 GUC pattern with FORCE ROW LEVEL SECURITY.
--   No hard deletes on categories or versions (archive/retire only).

-- ---------------------------------------------------------------------------
-- 1. Intake Category Registry
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.nbi_intake_categories (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'file-text',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled_new_only', 'archived')),
  display_order INTEGER NOT NULL DEFAULT 100,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  active_version_id TEXT,
  disabled_reason TEXT,
  status_changed_by TEXT,
  status_changed_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system-seed',
  updated_by TEXT NOT NULL DEFAULT 'system-seed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_nbi_categories_status ON public.nbi_intake_categories(status, display_order);

-- ---------------------------------------------------------------------------
-- 2. Immutable Category Versions with DB-Level Maker-Checker Enforcement
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.nbi_category_versions (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES public.nbi_intake_categories(id),
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  version_label TEXT NOT NULL,
  workflow_version TEXT NOT NULL DEFAULT 'wf-v2.2',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'published', 'retired')),
  notes TEXT NOT NULL DEFAULT '',
  schema_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  drafted_by TEXT NOT NULL,
  drafted_by_name TEXT NOT NULL DEFAULT '',
  submitted_by TEXT,
  submitted_by_name TEXT,
  submitted_at TIMESTAMPTZ,
  approved_by TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  published_at TIMESTAMPTZ,
  retired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_nbi_cat_ver_num UNIQUE (category_id, version_number),
  CONSTRAINT chk_nbi_ver_maker_checker CHECK (
    status <> 'published'
    OR (
      approved_by IS NOT NULL
      AND btrim(approved_by) <> ''
      AND drafted_by IS NOT NULL
      AND btrim(drafted_by) <> ''
      AND approved_by <> drafted_by
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nbi_cat_one_published
  ON public.nbi_category_versions(category_id)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_nbi_cat_ver_lookup
  ON public.nbi_category_versions(category_id, status, version_number DESC);

-- ---------------------------------------------------------------------------
-- 3. Reusable Master Field Catalog & Per-Version Field Placement
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.nbi_field_definitions (
  id TEXT PRIMARY KEY,
  field_key TEXT NOT NULL UNIQUE,
  label_en TEXT NOT NULL,
  label_ar TEXT,
  field_type TEXT NOT NULL
    CHECK (field_type IN (
      'text', 'textarea', 'number', 'currency', 'date', 'select', 'multiselect',
      'checkbox', 'toggle', 'email', 'phone', 'url', 'file', 'party_picker',
      'partner_picker', 'office_picker', 'practice_picker', 'client_picker', 'json'
    )),
  options_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  placeholder TEXT,
  help_text TEXT,
  is_sensitive_pii BOOLEAN NOT NULL DEFAULT FALSE,
  is_arabic_field BOOLEAN NOT NULL DEFAULT FALSE,
  source_hint TEXT,
  default_three_e_column TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.nbi_category_fields (
  id TEXT PRIMARY KEY,
  category_version_id TEXT NOT NULL REFERENCES public.nbi_category_versions(id),
  field_id TEXT NOT NULL REFERENCES public.nbi_field_definitions(id),
  section_key TEXT NOT NULL DEFAULT 'general',
  section_title TEXT NOT NULL DEFAULT 'General Details',
  display_order INTEGER NOT NULL DEFAULT 100,
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  is_readonly_synced BOOLEAN NOT NULL DEFAULT FALSE,
  allow_propose_update BOOLEAN NOT NULL DEFAULT FALSE,
  default_value_jsonb JSONB,
  override_label_en TEXT,
  override_label_ar TEXT,
  override_help_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_nbi_cat_field UNIQUE (category_version_id, field_id)
);

CREATE INDEX IF NOT EXISTS idx_nbi_cat_fields_ver
  ON public.nbi_category_fields(category_version_id, section_key, display_order);

-- ---------------------------------------------------------------------------
-- 4. Declarative Rules, Gates (G0-G8) & Approval Routing
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.nbi_category_rules (
  id TEXT PRIMARY KEY,
  category_version_id TEXT NOT NULL REFERENCES public.nbi_category_versions(id),
  rule_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rule_type TEXT NOT NULL
    CHECK (rule_type IN (
      'field_visibility',
      'field_mandatory',
      'gate_skip',
      'fast_track',
      'edd_trigger',
      'approval_routing',
      'hard_block'
    )),
  priority INTEGER NOT NULL DEFAULT 100,
  conditions_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  actions_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_nbi_cat_rule_key UNIQUE (category_version_id, rule_key)
);

CREATE INDEX IF NOT EXISTS idx_nbi_cat_rules_ver
  ON public.nbi_category_rules(category_version_id, is_active, priority);

CREATE TABLE IF NOT EXISTS public.nbi_category_gates (
  id TEXT PRIMARY KEY,
  category_version_id TEXT NOT NULL REFERENCES public.nbi_category_versions(id),
  gate_id TEXT NOT NULL CHECK (gate_id IN ('G0','G1','G2','G3','G4','G5','G6','G7','G8')),
  name TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_skippable BOOLEAN NOT NULL DEFAULT FALSE,
  default_hours INTEGER NOT NULL DEFAULT 8 CHECK (default_hours >= 1),
  high_risk_hours INTEGER NOT NULL DEFAULT 6 CHECK (high_risk_hours >= 1),
  urgent_hours INTEGER NOT NULL DEFAULT 2 CHECK (urgent_hours >= 1),
  exit_condition TEXT NOT NULL DEFAULT '',
  display_order INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT uq_nbi_cat_gate UNIQUE (category_version_id, gate_id)
);

CREATE TABLE IF NOT EXISTS public.nbi_category_approvals (
  id TEXT PRIMARY KEY,
  category_version_id TEXT NOT NULL REFERENCES public.nbi_category_versions(id),
  stage_code TEXT NOT NULL,
  label TEXT NOT NULL,
  approver_role TEXT NOT NULL,
  risk_band_filter TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  min_approvals INTEGER NOT NULL DEFAULT 1 CHECK (min_approvals >= 1),
  disallow_self_approval BOOLEAN NOT NULL DEFAULT TRUE,
  require_reason BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  display_order INTEGER NOT NULL DEFAULT 100,
  CONSTRAINT uq_nbi_cat_approval_stage UNIQUE (category_version_id, stage_code)
);

-- ---------------------------------------------------------------------------
-- 5. External System Column Registry & Integration Column Mapper
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.external_system_columns (
  id TEXT PRIMARY KEY,
  system_name TEXT NOT NULL
    CHECK (system_name IN ('elite_3e', 'bridger', 'sharepoint', 'imanage', 'nexl')),
  object_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'string',
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  is_read_only BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT NOT NULL DEFAULT '',
  mapped_hint TEXT,
  sample_values_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_ext_sys_col UNIQUE (system_name, object_name, column_name)
);

CREATE INDEX IF NOT EXISTS idx_ext_sys_cols_lookup
  ON public.external_system_columns(system_name, object_name);

CREATE TABLE IF NOT EXISTS public.nbi_category_mappings (
  id TEXT PRIMARY KEY,
  category_version_id TEXT NOT NULL REFERENCES public.nbi_category_versions(id),
  field_key TEXT NOT NULL,
  system_name TEXT NOT NULL
    CHECK (system_name IN ('elite_3e', 'bridger', 'sharepoint', 'imanage', 'nexl')),
  object_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'outbound_write'
    CHECK (direction IN ('inbound_prefill', 'outbound_write', 'bidirectional')),
  transform_rule TEXT,
  is_locked_3e_sync BOOLEAN NOT NULL DEFAULT FALSE,
  allow_propose_update BOOLEAN NOT NULL DEFAULT FALSE,
  is_required_by_target BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_nbi_cat_mapping UNIQUE (category_version_id, field_key, system_name, object_name, column_name)
);

CREATE INDEX IF NOT EXISTS idx_nbi_cat_mappings_ver
  ON public.nbi_category_mappings(category_version_id, system_name);

-- ---------------------------------------------------------------------------
-- 6. Per-Category Role Access Permissions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.nbi_category_permissions (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES public.nbi_intake_categories(id),
  role TEXT NOT NULL,
  can_initiate BOOLEAN NOT NULL DEFAULT FALSE,
  can_view BOOLEAN NOT NULL DEFAULT FALSE,
  can_edit_draft BOOLEAN NOT NULL DEFAULT FALSE,
  can_submit BOOLEAN NOT NULL DEFAULT FALSE,
  can_approve BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_config BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT NOT NULL DEFAULT 'system-seed',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_nbi_cat_perm_role UNIQUE (category_id, role)
);

CREATE INDEX IF NOT EXISTS idx_nbi_cat_perms_role
  ON public.nbi_category_permissions(role, can_initiate);

-- ---------------------------------------------------------------------------
-- 7. Extend Canonical public.requests Table (Pin Version + Dynamic Values)
-- ---------------------------------------------------------------------------

ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS category_id TEXT REFERENCES public.nbi_intake_categories(id),
  ADD COLUMN IF NOT EXISTS category_version_id TEXT REFERENCES public.nbi_category_versions(id),
  ADD COLUMN IF NOT EXISTS dynamic_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS evaluated_rules_log JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_requests_category_id ON public.requests(category_id) WHERE category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_requests_category_version ON public.requests(category_version_id) WHERE category_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_requests_dynamic_values_gin ON public.requests USING GIN (dynamic_values);

-- ---------------------------------------------------------------------------
-- 8. No-Hard-Delete & Append-Only Audit Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_prevent_nbi_cp_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Hard delete is prohibited on %. Archive categories or retire versions instead.', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_nbi_categories_no_delete ON public.nbi_intake_categories;
CREATE TRIGGER trg_nbi_categories_no_delete
  BEFORE DELETE ON public.nbi_intake_categories
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_nbi_cp_hard_delete();

DROP TRIGGER IF EXISTS trg_nbi_versions_no_delete ON public.nbi_category_versions;
CREATE TRIGGER trg_nbi_versions_no_delete
  BEFORE DELETE ON public.nbi_category_versions
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_nbi_cp_hard_delete();

CREATE OR REPLACE FUNCTION public.fn_audit_nbi_control_plane()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id TEXT := COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), 'system');
  v_actor_role TEXT := COALESCE(NULLIF(current_setting('app.current_user_role', true), ''), 'it_admin');
  v_obj_id TEXT;
  v_action TEXT;
  v_reason TEXT;
  v_before JSONB;
  v_after JSONB;
BEGIN
  IF TG_TABLE_NAME = 'nbi_intake_categories' THEN
    v_obj_id := COALESCE(NEW.id, OLD.id);
    v_action := CASE
      WHEN TG_OP = 'INSERT' THEN 'NBI_CATEGORY_CREATED_DB'
      WHEN OLD.status IS DISTINCT FROM NEW.status THEN 'NBI_CATEGORY_STATUS_CHANGED_DB'
      ELSE 'NBI_CATEGORY_UPDATED_DB'
    END;
    v_reason := COALESCE(NEW.disabled_reason, 'NBI Control Plane category change');
    v_before := CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('status', OLD.status, 'active_version_id', OLD.active_version_id) ELSE NULL END;
    v_after := jsonb_build_object('code', NEW.code, 'status', NEW.status, 'active_version_id', NEW.active_version_id);
  ELSIF TG_TABLE_NAME = 'nbi_category_versions' THEN
    v_obj_id := COALESCE(NEW.id, OLD.id);
    v_action := CASE
      WHEN TG_OP = 'INSERT' THEN 'NBI_VERSION_DRAFTED_DB'
      WHEN OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'published' THEN 'NBI_VERSION_PUBLISHED_DB'
      WHEN OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'pending_approval' THEN 'NBI_VERSION_SUBMITTED_DB'
      WHEN OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'retired' THEN 'NBI_VERSION_RETIRED_DB'
      ELSE 'NBI_VERSION_UPDATED_DB'
    END;
    v_reason := COALESCE(NEW.rejection_reason, NULLIF(NEW.notes, ''), 'NBI Control Plane version change');
    v_before := CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('status', OLD.status, 'approved_by', OLD.approved_by) ELSE NULL END;
    v_after := jsonb_build_object('category_id', NEW.category_id, 'version_label', NEW.version_label, 'status', NEW.status, 'drafted_by', NEW.drafted_by, 'approved_by', NEW.approved_by);
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.audit_events (
    id, actor_id, actor_name, actor_role, action, object_type, object_id,
    before_json, after_json, reason, ip_address, device_info, correlation_id, restricted_store
  ) VALUES (
    'aud-ncp-' || substring(md5(v_obj_id || clock_timestamp()::text || random()::text) from 1 for 10),
    v_actor_id,
    v_actor_id,
    v_actor_role,
    v_action,
    TG_TABLE_NAME,
    v_obj_id,
    v_before,
    v_after,
    v_reason,
    '127.0.0.1',
    'DB Trigger',
    'corr-ncp-' || substring(md5(v_obj_id) from 1 for 8),
    FALSE
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_nbi_categories ON public.nbi_intake_categories;
CREATE TRIGGER trg_audit_nbi_categories
  AFTER INSERT OR UPDATE ON public.nbi_intake_categories
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_nbi_control_plane();

DROP TRIGGER IF EXISTS trg_audit_nbi_versions ON public.nbi_category_versions;
CREATE TRIGGER trg_audit_nbi_versions
  AFTER INSERT OR UPDATE ON public.nbi_category_versions
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_nbi_control_plane();

-- ---------------------------------------------------------------------------
-- 9. Enable & Force Non-Recursive RLS (0010/0016 Pattern)
-- ---------------------------------------------------------------------------

ALTER TABLE public.nbi_intake_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_intake_categories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_field_definitions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_fields FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_gates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_approvals FORCE ROW LEVEL SECURITY;

ALTER TABLE public.external_system_columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_system_columns FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_mappings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.nbi_category_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nbi_category_permissions FORCE ROW LEVEL SECURITY;

-- Helper loop to attach non-recursive read-authenticated / write-admin / service_role policies
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'nbi_intake_categories',
    'nbi_category_versions',
    'nbi_field_definitions',
    'nbi_category_fields',
    'nbi_category_rules',
    'nbi_category_gates',
    'nbi_category_approvals',
    'external_system_columns',
    'nbi_category_mappings',
    'nbi_category_permissions'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', v_tbl);

    EXECUTE format('DROP POLICY IF EXISTS p_%s_select ON public.%I', v_tbl, v_tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_select ON public.%I FOR SELECT TO authenticated USING (current_setting(''app.current_user_role'', true) IS NOT NULL AND current_setting(''app.current_user_role'', true) <> ''none'')',
      v_tbl, v_tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS p_%s_manage ON public.%I', v_tbl, v_tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_manage ON public.%I FOR ALL TO authenticated USING (current_setting(''app.current_user_role'', true) IN (''it_admin'', ''general_counsel'', ''compliance_mlro'', ''conflicts_counsel'')) WITH CHECK (current_setting(''app.current_user_role'', true) IN (''it_admin'', ''general_counsel'', ''compliance_mlro'', ''conflicts_counsel''))',
      v_tbl, v_tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS p_%s_service ON public.%I', v_tbl, v_tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_service ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
      v_tbl, v_tbl
    );

    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated', v_tbl);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', v_tbl);
  END LOOP;
END $$;

-- Explicitly revoke DELETE on immutable/history tables from authenticated role
REVOKE DELETE ON public.nbi_intake_categories, public.nbi_category_versions FROM PUBLIC, anon, authenticated;
