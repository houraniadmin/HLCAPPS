-- Allow 'none' (unassigned / pending admin role assignment & activation) on public.users.role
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
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.users
  ADD CONSTRAINT users_role_check CHECK (role IN (
    'none',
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
  ));
