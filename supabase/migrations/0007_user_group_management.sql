-- Phase 9: User & Security Group Management with Strict RLS
-- Adds security_groups and user_group_memberships with least-privilege RBAC policies.

CREATE TABLE IF NOT EXISTS public.security_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  group_type TEXT NOT NULL CHECK (group_type IN (
    'security',
    'practice',
    'office',
    'committee',
    'compliance',
    'ethical_wall'
  )),
  default_role TEXT CHECK (default_role IS NULL OR default_role IN (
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
  entra_group_object_id TEXT,
  mfa_required BOOLEAN NOT NULL DEFAULT TRUE,
  restricted_access BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.user_group_memberships (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES public.security_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  member_role TEXT NOT NULL DEFAULT 'member' CHECK (member_role IN ('member', 'owner')),
  added_by TEXT NOT NULL DEFAULT 'system',
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_group_memberships_group ON public.user_group_memberships(group_id);
CREATE INDEX IF NOT EXISTS idx_user_group_memberships_user ON public.user_group_memberships(user_id);

-- Lock down direct anonymous / PUBLIC access
REVOKE ALL ON TABLE
  public.security_groups,
  public.user_group_memberships
FROM PUBLIC, anon;

ALTER TABLE public.security_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_group_memberships ENABLE ROW LEVEL SECURITY;

-- security_groups policies
DROP POLICY IF EXISTS p_sec_groups_read ON public.security_groups;
CREATE POLICY p_sec_groups_read ON public.security_groups
  FOR SELECT TO authenticated
  USING (current_setting('app.current_user_role', true) IN (
    'it_admin',
    'general_counsel',
    'compliance_mlro',
    'management_committee',
    'read_only_auditor'
  ));

DROP POLICY IF EXISTS p_sec_groups_write ON public.security_groups;
CREATE POLICY p_sec_groups_write ON public.security_groups
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'));

DROP POLICY IF EXISTS p_sec_groups_service ON public.security_groups;
CREATE POLICY p_sec_groups_service ON public.security_groups
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- user_group_memberships policies
DROP POLICY IF EXISTS p_ugm_read ON public.user_group_memberships;
CREATE POLICY p_ugm_read ON public.user_group_memberships
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN (
      'it_admin',
      'general_counsel',
      'compliance_mlro',
      'management_committee',
      'read_only_auditor'
    )
    OR user_id = current_setting('app.current_user_id', true)
  );

DROP POLICY IF EXISTS p_ugm_write ON public.user_group_memberships;
CREATE POLICY p_ugm_write ON public.user_group_memberships
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'));

DROP POLICY IF EXISTS p_ugm_service ON public.user_group_memberships;
CREATE POLICY p_ugm_service ON public.user_group_memberships
  FOR ALL TO service_role USING (true) WITH CHECK (true);
