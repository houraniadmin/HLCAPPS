-- 0037_nbi_wizard_steps.sql
-- Enables customizable New Intake Wizard steps (rename, reorder, add custom steps)
-- per category version, and allows custom step keys on nbi_category_fields.wizard_step.

ALTER TABLE public.nbi_category_versions
  ADD COLUMN IF NOT EXISTS wizard_steps_jsonb JSONB;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'nbi_category_fields'
       AND con.conname = 'chk_nbi_cat_field_wizard_step'
  ) THEN
    ALTER TABLE public.nbi_category_fields
      DROP CONSTRAINT chk_nbi_cat_field_wizard_step;
  END IF;

  ALTER TABLE public.nbi_category_fields
    ADD CONSTRAINT chk_nbi_cat_field_wizard_step CHECK (
      wizard_step IS NULL
      OR wizard_step ~ '^[a-z0-9][a-z0-9_]{1,39}$'
    );
END $$;
