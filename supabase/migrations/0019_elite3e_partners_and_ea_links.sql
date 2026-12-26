-- =============================================================================
-- Migration 0019: Internal Elite 3E Partners Table & Unlinked Partner-EA Support
-- - Stores all partners fetched from Elite 3E timekeepers endpoint + synced 3E clients
-- - Tracks email-based matching to public.users (responsible_partner RBAC)
-- - Extends public.partner_ea_mappings so EAs can be mapped to unlinked 3E partners
--   before a matching internal user account exists, then automatically promoted on link
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.elite3e_partners (
  id TEXT PRIMARY KEY,
  timekeeper_id TEXT,
  display_name TEXT NOT NULL,
  email TEXT,
  title TEXT,
  office_code TEXT,
  practice_code TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'timekeeper_api'
    CHECK (source IN ('timekeeper_api', 'synced_clients', 'both')),
  linked_user_id TEXT REFERENCES public.users(id),
  link_method TEXT NOT NULL DEFAULT 'unlinked'
    CHECK (link_method IN ('auto_email', 'manual_admin', 'unlinked')),
  manually_linked BOOLEAN NOT NULL DEFAULT FALSE,
  e3_changed_at TIMESTAMPTZ,
  raw_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_elite3e_partners_tkpr_id
  ON public.elite3e_partners(LOWER(timekeeper_id))
  WHERE timekeeper_id IS NOT NULL AND BTRIM(timekeeper_id) <> '';

CREATE INDEX IF NOT EXISTS idx_elite3e_partners_email
  ON public.elite3e_partners(LOWER(email))
  WHERE email IS NOT NULL AND BTRIM(email) <> '';

CREATE INDEX IF NOT EXISTS idx_elite3e_partners_linked_user
  ON public.elite3e_partners(linked_user_id)
  WHERE linked_user_id IS NOT NULL;

REVOKE ALL ON TABLE public.elite3e_partners FROM PUBLIC, anon;
ALTER TABLE public.elite3e_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.elite3e_partners FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_elite3e_partners_select ON public.elite3e_partners;
CREATE POLICY p_elite3e_partners_select ON public.elite3e_partners
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS p_elite3e_partners_manage ON public.elite3e_partners;
CREATE POLICY p_elite3e_partners_manage ON public.elite3e_partners
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
       WHERE u.id = auth.uid()::text
         AND (
           u.role IN ('it_admin', 'compliance_mlro', 'general_counsel')
           OR 'it_admin' = ANY(u.roles)
           OR 'compliance_mlro' = ANY(u.roles)
           OR 'general_counsel' = ANY(u.roles)
         )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.users u
       WHERE u.id = auth.uid()::text
         AND (
           u.role IN ('it_admin', 'compliance_mlro', 'general_counsel')
           OR 'it_admin' = ANY(u.roles)
           OR 'compliance_mlro' = ANY(u.roles)
           OR 'general_counsel' = ANY(u.roles)
         )
    )
  );

DROP POLICY IF EXISTS p_elite3e_partners_service ON public.elite3e_partners;
CREATE POLICY p_elite3e_partners_service ON public.elite3e_partners
  FOR ALL TO service_role
  USING (TRUE)
  WITH CHECK (TRUE);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.elite3e_partners TO authenticated;

-- ---------------------------------------------------------------------------
-- Extend public.partner_ea_mappings for unlinked 3E partners
-- ---------------------------------------------------------------------------
ALTER TABLE public.partner_ea_mappings
  ADD COLUMN IF NOT EXISTS elite3e_partner_id TEXT REFERENCES public.elite3e_partners(id);

ALTER TABLE public.partner_ea_mappings
  ALTER COLUMN partner_user_id DROP NOT NULL;

ALTER TABLE public.partner_ea_mappings
  DROP CONSTRAINT IF EXISTS partner_ea_distinct_users;

ALTER TABLE public.partner_ea_mappings
  ADD CONSTRAINT partner_ea_distinct_users
  CHECK (partner_user_id IS NULL OR partner_user_id <> ea_user_id);

ALTER TABLE public.partner_ea_mappings
  DROP CONSTRAINT IF EXISTS partner_ea_has_target;

ALTER TABLE public.partner_ea_mappings
  ADD CONSTRAINT partner_ea_has_target
  CHECK (partner_user_id IS NOT NULL OR elite3e_partner_id IS NOT NULL);

DROP INDEX IF EXISTS public.idx_partner_ea_unique_active_pair;
CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_unique_active_pair
  ON public.partner_ea_mappings(partner_user_id, ea_user_id)
  WHERE status = 'active' AND partner_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_unique_active_3e_pair
  ON public.partner_ea_mappings(elite3e_partner_id, ea_user_id)
  WHERE status = 'active' AND elite3e_partner_id IS NOT NULL AND partner_user_id IS NULL;

DROP INDEX IF EXISTS public.idx_partner_ea_one_active_primary;
CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_one_active_primary
  ON public.partner_ea_mappings(partner_user_id)
  WHERE status = 'active' AND is_primary = TRUE AND partner_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_ea_one_active_3e_primary
  ON public.partner_ea_mappings(elite3e_partner_id)
  WHERE status = 'active' AND is_primary = TRUE AND elite3e_partner_id IS NOT NULL AND partner_user_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_partner_ea_3e_partner
  ON public.partner_ea_mappings(elite3e_partner_id)
  WHERE elite3e_partner_id IS NOT NULL;
