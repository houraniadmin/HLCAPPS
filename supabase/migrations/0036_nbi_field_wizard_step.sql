-- 0036_nbi_field_wizard_step.sql
-- Allows NBI Control Plane administrators to assign custom/dynamic intake fields
-- to any top-level New Request Wizard tab (step1, step2, step3, or step4).
-- NULL preserves default placement (core keys in their native tab, all others in step3).

ALTER TABLE public.nbi_category_fields
  ADD COLUMN IF NOT EXISTS wizard_step TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'nbi_category_fields'
       AND con.conname = 'chk_nbi_cat_field_wizard_step'
  ) THEN
    ALTER TABLE public.nbi_category_fields
      ADD CONSTRAINT chk_nbi_cat_field_wizard_step CHECK (
        wizard_step IS NULL
        OR wizard_step IN ('step1', 'step2', 'step3', 'step4')
      );
  END IF;
END $$;
