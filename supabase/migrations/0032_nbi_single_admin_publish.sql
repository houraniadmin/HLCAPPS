-- 0032_nbi_single_admin_publish.sql
-- Temporarily allow a single NBI Control Plane administrator to approve and publish
-- intake category versions while Maker-Checker governance is toggled off at the
-- application layer (NBI_REQUIRE_MAKER_CHECKER != 'true').
--
-- Keeps full auditability: drafted_by, drafted_by_name, approved_by, approved_by_name,
-- and published_at remain populated on every version and audit_events continues logging
-- every publication event.
--
-- To re-enable strict database-level Maker-Checker enforcement later, set
-- NBI_REQUIRE_MAKER_CHECKER=true and re-add chk_nbi_ver_maker_checker.

ALTER TABLE public.nbi_category_versions
  DROP CONSTRAINT IF EXISTS chk_nbi_ver_maker_checker;

ALTER TABLE public.nbi_category_versions
  ADD CONSTRAINT chk_nbi_ver_publish_actors CHECK (
    status <> 'published'
    OR (
      approved_by IS NOT NULL
      AND btrim(approved_by) <> ''
      AND drafted_by IS NOT NULL
      AND btrim(drafted_by) <> ''
    )
  );
