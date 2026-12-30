-- 0028: Proposal Pricer Existing/New Client Intake, Initial Risk Assessment, and Correct Precedent Proposals SharePoint Path
-- Additive & idempotent migration.

ALTER TABLE public.proposals
  ADD COLUMN IF NOT EXISTS client_type TEXT NOT NULL DEFAULT 'new'
    CHECK (client_type IN ('existing', 'new')),
  ADD COLUMN IF NOT EXISTS client_details_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS initial_risk_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS initial_risk_rating TEXT NOT NULL DEFAULT 'Low'
    CHECK (initial_risk_rating IN ('Low', 'Medium', 'High', 'Critical')),
  ADD COLUMN IF NOT EXISTS initial_risk_score NUMERIC(6,2) NOT NULL DEFAULT 0
    CHECK (initial_risk_score >= 0 AND initial_risk_score <= 100);

-- Update legacy placeholder SharePoint base folders to the verified HP-VOL Documents root-relative path
UPDATE public.integration_settings
   SET proposal_sharepoint_base_folder = 'Proposal Templates & Toolkit/Precedent Proposals',
       updated_at = timezone('utc', now())
 WHERE id = 'default'
   AND (
     proposal_sharepoint_base_folder IS NULL
     OR TRIM(proposal_sharepoint_base_folder) IN ('', 'Proposals', 'Precedent Proposals')
   );

ALTER TABLE public.integration_settings
  ALTER COLUMN proposal_sharepoint_base_folder
  SET DEFAULT 'Proposal Templates & Toolkit/Precedent Proposals';
