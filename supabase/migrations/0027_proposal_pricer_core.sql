-- ============================================================================
-- Migration 0027: Proposal Pricer / Pricing Calculator Core Schema (RLS)
-- Reuses existing public.users, public.parties, public.elite3e_* and
-- public.requests — zero duplicate identity or client/matter tables.
-- ============================================================================

-- 1. Main Proposals table
CREATE TABLE IF NOT EXISTS public.proposals (
  id TEXT PRIMARY KEY,
  reference_number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_id TEXT,
  three_e_client_number TEXT,
  matter_number TEXT,
  intake_request_id TEXT,
  practice_area TEXT NOT NULL DEFAULT 'Corporate',
  office TEXT NOT NULL DEFAULT 'Dubai',
  jurisdiction TEXT NOT NULL DEFAULT 'UAE Onshore',
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD', 'AED', 'SAR', 'EUR', 'GBP')),
  exchange_rate_to_usd NUMERIC(12,6) NOT NULL DEFAULT 1,
  requesting_partner_id TEXT NOT NULL,
  requesting_partner_name TEXT NOT NULL,
  creator_user_id TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'won', 'lost')),
  approval_status TEXT NOT NULL DEFAULT 'not_required' CHECK (approval_status IN ('not_required', 'pending_committee', 'pending_partner', 'approved', 'rejected', 'invalidated')),
  executive_summary TEXT NOT NULL DEFAULT '',
  assumptions_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  risk_answers_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  risk_adjustment_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (risk_adjustment_pct >= 0 AND risk_adjustment_pct <= 12.5),
  pricing_version INTEGER NOT NULL DEFAULT 1,
  row_version INTEGER NOT NULL DEFAULT 1,
  sharepoint_folder_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 2. Proposal Phases (up to 10 per proposal)
CREATE TABLE IF NOT EXISTS public.proposal_phases (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  phase_order INTEGER NOT NULL CHECK (phase_order >= 1 AND phase_order <= 10),
  name TEXT NOT NULL,
  scope_description TEXT NOT NULL DEFAULT '',
  assumptions TEXT NOT NULL DEFAULT '',
  timeline TEXT NOT NULL DEFAULT '',
  fee_structure TEXT NOT NULL DEFAULT 'fixed_fee' CHECK (fee_structure IN ('fixed_fee', 'fee_estimate', 'standard_hourly', 'discounted_hourly', 'success_fee')),
  discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct IN (0, 5, 10, 15)),
  quoted_fee NUMERIC(14,2) NOT NULL DEFAULT 0,
  success_fee_description TEXT NOT NULL DEFAULT '',
  success_fee_trigger_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  UNIQUE (proposal_id, phase_order)
);

-- 3. Per-Phase Fee-Earner Allocations
CREATE TABLE IF NOT EXISTS public.proposal_allocations (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  phase_id TEXT NOT NULL REFERENCES public.proposal_phases(id) ON DELETE CASCADE,
  user_id TEXT,
  timekeeper_name TEXT NOT NULL,
  grade TEXT NOT NULL,
  hours NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (hours >= 0),
  hourly_rate NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (hourly_rate >= 0),
  actual_hourly_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (actual_hourly_cost >= 0)
);

-- 4. Proposal Contributors (shared editing; viewers keep their own visibility limits)
CREATE TABLE IF NOT EXISTS public.proposal_contributors (
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (proposal_id, user_id)
);

-- 5. Proposal Approvals (immutable decision log; invalidation recorded via flag)
CREATE TABLE IF NOT EXISTS public.proposal_approvals (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('pricing_committee', 'requesting_partner')),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'returned')),
  reviewer_user_id TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  pricing_version INTEGER NOT NULL,
  comments TEXT NOT NULL DEFAULT '',
  invalidated BOOLEAN NOT NULL DEFAULT FALSE,
  invalidated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 6. Immutable Negotiation & Pricing Revisions
CREATE TABLE IF NOT EXISTS public.proposal_revisions (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  pricing_version INTEGER NOT NULL,
  change_summary TEXT NOT NULL,
  snapshot_jsonb JSONB NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 7. Export History (PowerPoint & SharePoint)
CREATE TABLE IF NOT EXISTS public.proposal_exports (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('short', 'mid', 'long')),
  file_name TEXT NOT NULL,
  currency TEXT NOT NULL,
  pricing_version INTEGER NOT NULL,
  destination TEXT NOT NULL CHECK (destination IN ('sharepoint', 'local_download')),
  sharepoint_item_id TEXT,
  sharepoint_web_url TEXT,
  sharepoint_folder_path TEXT,
  validation_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 8. Confidential Individual Rate Cards & Grade-Average Costs
CREATE TABLE IF NOT EXISTS public.proposal_rate_cards (
  id TEXT PRIMARY KEY,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('grade_default', 'individual')),
  user_id TEXT,
  display_name TEXT NOT NULL,
  grade TEXT NOT NULL,
  office TEXT NOT NULL DEFAULT 'All',
  currency TEXT NOT NULL DEFAULT 'USD',
  standard_hourly_rate NUMERIC(12,2) NOT NULL DEFAULT 0,
  grade_avg_hourly_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  actual_hourly_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  bio_summary TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  is_baseline_placeholder BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 9. Experience & Credentials Library
CREATE TABLE IF NOT EXISTS public.experience_credentials (
  id TEXT PRIMARY KEY,
  format TEXT NOT NULL CHECK (format IN ('named_case_study', 'anonymized_case_study', 'named_short_form', 'anonymized_short_form')),
  title TEXT NOT NULL,
  client_name TEXT,
  client_disclosure_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  practice_area TEXT NOT NULL,
  jurisdiction TEXT NOT NULL DEFAULT 'UAE',
  matter_value TEXT,
  year_completed INTEGER,
  content_body TEXT NOT NULL,
  internal_team_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'approved', 'returned')),
  ai_assisted BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_user_id TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  approved_by_user_id TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 10. Immutable Experience & Credentials Review Snapshots
CREATE TABLE IF NOT EXISTS public.experience_credential_reviews (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL REFERENCES public.experience_credentials(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'returned')),
  reviewer_user_id TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  comments TEXT NOT NULL DEFAULT '',
  snapshot_jsonb JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 11. Precedent References linked to Proposals
CREATE TABLE IF NOT EXISTS public.proposal_precedent_refs (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('proposal', 'sharepoint')),
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  practice_area TEXT,
  web_url TEXT,
  added_by TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Indexes for fast filtering
CREATE INDEX IF NOT EXISTS idx_proposals_partner ON public.proposals(requesting_partner_id);
CREATE INDEX IF NOT EXISTS idx_proposals_creator ON public.proposals(creator_user_id);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON public.proposals(status, approval_status);
CREATE INDEX IF NOT EXISTS idx_proposal_phases_prop ON public.proposal_phases(proposal_id);
CREATE INDEX IF NOT EXISTS idx_proposal_allocs_phase ON public.proposal_allocations(phase_id);
CREATE INDEX IF NOT EXISTS idx_proposal_approvals_prop ON public.proposal_approvals(proposal_id);
CREATE INDEX IF NOT EXISTS idx_proposal_revisions_prop ON public.proposal_revisions(proposal_id);
CREATE INDEX IF NOT EXISTS idx_credentials_status ON public.experience_credentials(status, practice_area);

-- Append-only immutability triggers for historical snapshots
CREATE OR REPLACE FUNCTION public.fn_block_proposal_revision_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Proposal revision snapshots are immutable and append-only.';
END;
$$;

DROP TRIGGER IF EXISTS trg_proposal_revisions_immutable ON public.proposal_revisions;
CREATE TRIGGER trg_proposal_revisions_immutable
  BEFORE UPDATE OR DELETE ON public.proposal_revisions
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_proposal_revision_mutation();

DROP TRIGGER IF EXISTS trg_credential_reviews_immutable ON public.experience_credential_reviews;
CREATE TRIGGER trg_credential_reviews_immutable
  BEFORE UPDATE OR DELETE ON public.experience_credential_reviews
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_proposal_revision_mutation();

-- Protect approval history (only allow marking invalidated = true)
CREATE OR REPLACE FUNCTION public.fn_protect_proposal_approval()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Proposal approval records are immutable and cannot be deleted.';
  END IF;
  IF OLD.stage IS DISTINCT FROM NEW.stage
     OR OLD.decision IS DISTINCT FROM NEW.decision
     OR OLD.reviewer_user_id IS DISTINCT FROM NEW.reviewer_user_id
     OR OLD.pricing_version IS DISTINCT FROM NEW.pricing_version
     OR OLD.comments IS DISTINCT FROM NEW.comments THEN
    RAISE EXCEPTION 'Proposal approval decisions are immutable; only invalidation state may change.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_proposal_approvals_protect ON public.proposal_approvals;
CREATE TRIGGER trg_proposal_approvals_protect
  BEFORE UPDATE OR DELETE ON public.proposal_approvals
  FOR EACH ROW EXECUTE FUNCTION public.fn_protect_proposal_approval();

-- Enable Row-Level Security (fail-closed) on every new table
ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_phases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_contributors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_rate_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experience_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experience_credential_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_precedent_refs ENABLE ROW LEVEL SECURITY;

-- Service-role / server-side access policies (never expose directly to anon/client JWT)
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'proposals',
    'proposal_phases',
    'proposal_allocations',
    'proposal_contributors',
    'proposal_approvals',
    'proposal_revisions',
    'proposal_exports',
    'proposal_rate_cards',
    'experience_credentials',
    'experience_credential_reviews',
    'proposal_precedent_refs'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS p_%s_service_only ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY p_%s_service_only ON public.%I FOR ALL USING (auth.role() = ''service_role'' OR current_user IN (''postgres'', ''neondb_owner'')) WITH CHECK (auth.role() = ''service_role'' OR current_user IN (''postgres'', ''neondb_owner''))',
      t, t
    );
  END LOOP;
END $$;

-- Extend integration_settings with Proposal Pricer SharePoint & AI controls
ALTER TABLE public.integration_settings
  ADD COLUMN IF NOT EXISTS proposal_sharepoint_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS proposal_sharepoint_retrieve_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS proposal_sharepoint_save_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS proposal_sharepoint_base_folder TEXT,
  ADD COLUMN IF NOT EXISTS proposal_sharepoint_approved_folders_jsonb JSONB NOT NULL DEFAULT '["Corporate","Disputes","Banking & Finance","Real Estate","Regulatory","Employment","Tax"]'::jsonb,
  ADD COLUMN IF NOT EXISTS proposal_ai_enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- Seed baseline placeholder grade-average rate table (USD — configurable in Proposal Admin)
INSERT INTO public.proposal_rate_cards (
  id, entry_kind, user_id, display_name, grade, office, currency,
  standard_hourly_rate, grade_avg_hourly_cost, actual_hourly_cost, bio_summary, active, is_baseline_placeholder, updated_by
)
VALUES
  ('rc-grade-partner', 'grade_default', NULL, 'Partner (Baseline Grade Avg)', 'Partner', 'All', 'USD', 950, 410, 410, '', TRUE, TRUE, 'system'),
  ('rc-grade-counsel', 'grade_default', NULL, 'Counsel (Baseline Grade Avg)', 'Counsel', 'All', 'USD', 775, 315, 315, '', TRUE, TRUE, 'system'),
  ('rc-grade-sa', 'grade_default', NULL, 'Senior Associate (Baseline Grade Avg)', 'Senior Associate', 'All', 'USD', 625, 240, 240, '', TRUE, TRUE, 'system'),
  ('rc-grade-assoc', 'grade_default', NULL, 'Associate (Baseline Grade Avg)', 'Associate', 'All', 'USD', 475, 175, 175, '', TRUE, TRUE, 'system'),
  ('rc-grade-jr', 'grade_default', NULL, 'Junior Associate (Baseline Grade Avg)', 'Junior Associate', 'All', 'USD', 350, 125, 125, '', TRUE, TRUE, 'system'),
  ('rc-grade-paralegal', 'grade_default', NULL, 'Paralegal / Trainee (Baseline Grade Avg)', 'Paralegal', 'All', 'USD', 225, 85, 85, '', TRUE, TRUE, 'system')
ON CONFLICT (id) DO NOTHING;

-- Apply approved primary-directory role grants for named Proposal Pricer exceptions
-- (Strictly targets verified @houranipartners.com IDs; never touches xx* 3E stubs or guests.)
UPDATE public.users
   SET role = CASE WHEN role = 'requester' OR role = 'none' THEN 'it_admin' ELSE role END,
       roles = (
         SELECT ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(roles, ARRAY[role]) || ARRAY['it_admin']) AS x WHERE x <> 'none')
       ),
       role_manually_overridden = TRUE
 WHERE id IN ('usr-7ca4abe2', 'usr-8308b7c5', 'usr-c84bc9dc')
   AND LOWER(email) IN ('jsniard@houranipartners.com', 'rkaissar@houranipartners.com', 'nnubani@houranipartners.com');

UPDATE public.users
   SET role = CASE WHEN role = 'requester' OR role = 'none' THEN 'responsible_partner' ELSE role END,
       roles = (
         SELECT ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(roles, ARRAY[role]) || ARRAY['responsible_partner']) AS x WHERE x <> 'none')
       ),
       role_manually_overridden = TRUE
 WHERE id = 'usr-8b401099'
   AND LOWER(email) = 'fhourani@houranipartners.com';
