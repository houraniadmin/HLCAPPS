-- Add 'country_picker' to public.nbi_field_definitions.field_type CHECK constraint
-- Does NOT alter historical migrations 0001-0037.
-- Supports live synced Elite 3E client countries + complete ISO 3166-1 country picker.

DO $$
DECLARE
  r RECORD;
BEGIN
  IF to_regclass('public.nbi_field_definitions') IS NULL THEN
    RETURN;
  END IF;

  FOR r IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'nbi_field_definitions'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%field_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.nbi_field_definitions DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  ALTER TABLE public.nbi_field_definitions
    ADD CONSTRAINT nbi_field_definitions_field_type_check
    CHECK (field_type IN (
      'text', 'textarea', 'number', 'currency', 'date', 'select', 'multiselect',
      'checkbox', 'toggle', 'email', 'phone', 'url', 'file', 'party_picker',
      'partner_picker', 'timekeeper_picker', 'office_picker', 'practice_picker',
      'country_picker', 'client_picker', 'json'
    ));
END $$;
