-- Ensure public.security_groups.default_role allows 'executive_assistant' and 'none'
-- (Migration 0016 updated public.users.role but missed public.security_groups.default_role)

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.security_groups'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%default_role%'
       AND pg_get_constraintdef(oid) NOT ILIKE '%''executive_assistant''%'
  LOOP
    EXECUTE format('ALTER TABLE public.security_groups DROP CONSTRAINT %I', c.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.security_groups'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%default_role%'
       AND pg_get_constraintdef(oid) ILIKE '%''executive_assistant''%'
  ) THEN
    ALTER TABLE public.security_groups
      ADD CONSTRAINT security_groups_default_role_check CHECK (
        default_role IS NULL OR default_role IN (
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
        )
      );
  END IF;
END $$;

INSERT INTO public.security_groups
  (id, name, description, group_type, default_role, entra_group_object_id, mfa_required, restricted_access, is_system, active, created_by)
VALUES (
  'grp-executive-assistants',
  'Executive Assistants',
  'Auto-assigned group for synced Executive Assistants performing scoped Partner support tasks.',
  'security',
  'executive_assistant',
  NULL,
  TRUE,
  FALSE,
  TRUE,
  TRUE,
  'system'
)
ON CONFLICT (id) DO UPDATE SET
  default_role = 'executive_assistant',
  active = TRUE,
  updated_at = timezone('utc', now());
