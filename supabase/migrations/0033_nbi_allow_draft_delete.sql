-- ============================================================================
-- Migration 0033: Allow deleting unused draft versions & unpublished custom
--                 categories while keeping published/system records immutable.
-- Does NOT modify historical migration 0031_nbi_control_plane.sql.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_prevent_nbi_cp_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Allow deleting draft versions that have never been published
  IF TG_TABLE_NAME = 'nbi_category_versions' AND OLD.status = 'draft' THEN
    RETURN OLD;
  END IF;

  -- Allow deleting custom categories that have never been published
  IF TG_TABLE_NAME = 'nbi_intake_categories'
     AND OLD.is_system = FALSE
     AND OLD.active_version_id IS NULL THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Hard delete is prohibited on %. Archive categories or retire versions instead.', TG_TABLE_NAME;
END;
$$;
