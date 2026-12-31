-- Rollback for 0031_nbi_control_plane.sql

DROP TRIGGER IF EXISTS trg_audit_nbi_versions ON public.nbi_category_versions;
DROP TRIGGER IF EXISTS trg_audit_nbi_categories ON public.nbi_intake_categories;
DROP TRIGGER IF EXISTS trg_nbi_versions_no_delete ON public.nbi_category_versions;
DROP TRIGGER IF EXISTS trg_nbi_categories_no_delete ON public.nbi_intake_categories;

DROP INDEX IF EXISTS public.idx_requests_dynamic_values_gin;
DROP INDEX IF EXISTS public.idx_requests_category_version;
DROP INDEX IF EXISTS public.idx_requests_category_id;

ALTER TABLE public.requests
  DROP COLUMN IF EXISTS evaluated_rules_log,
  DROP COLUMN IF EXISTS dynamic_values,
  DROP COLUMN IF EXISTS category_version_id,
  DROP COLUMN IF EXISTS category_id;

DROP TABLE IF EXISTS public.nbi_category_permissions;
DROP TABLE IF EXISTS public.nbi_category_mappings;
DROP TABLE IF EXISTS public.external_system_columns;
DROP TABLE IF EXISTS public.nbi_category_approvals;
DROP TABLE IF EXISTS public.nbi_category_gates;
DROP TABLE IF EXISTS public.nbi_category_rules;
DROP TABLE IF EXISTS public.nbi_category_fields;
DROP TABLE IF EXISTS public.nbi_field_definitions;
DROP TABLE IF EXISTS public.nbi_category_versions;
DROP TABLE IF EXISTS public.nbi_intake_categories;

DROP FUNCTION IF EXISTS public.fn_audit_nbi_control_plane();
DROP FUNCTION IF EXISTS public.fn_prevent_nbi_cp_hard_delete();
