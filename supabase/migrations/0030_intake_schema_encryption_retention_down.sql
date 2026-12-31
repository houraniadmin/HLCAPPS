-- Rollback for 0030_intake_schema_encryption_retention.sql
-- WARNING: Review before running in production if normalized tables contain live records.

-- 1. Drop no-hard-delete triggers
DROP TRIGGER IF EXISTS trg_requests_no_hard_delete ON public.requests;
DROP TRIGGER IF EXISTS trg_kyc_docs_no_hard_delete ON public.kyc_document_reviews;
DROP TRIGGER IF EXISTS trg_intake_screening_no_hard_delete ON public.intake_screening_results;
DROP TRIGGER IF EXISTS trg_intake_conflicts_no_hard_delete ON public.intake_conflict_hits;
DROP TRIGGER IF EXISTS trg_intake_risk_no_hard_delete ON public.intake_risk_assessments;
DROP TRIGGER IF EXISTS trg_intake_approvals_no_hard_delete ON public.intake_approvals;
DROP FUNCTION IF EXISTS public.fn_prevent_intake_hard_delete();

-- 2. Drop new normalized tables (reverse FK order)
DROP TABLE IF EXISTS public.intake_approvals;
DROP TABLE IF EXISTS public.intake_risk_assessments;
DROP TABLE IF EXISTS public.intake_conflict_hits;
DROP TABLE IF EXISTS public.intake_screening_results;
DROP TABLE IF EXISTS public.proposed_matters;
DROP TABLE IF EXISTS public.client_entities;
DROP TABLE IF EXISTS public.client_individuals;

-- 3. Drop added columns on kyc_document_reviews
ALTER TABLE public.kyc_document_reviews
  DROP COLUMN IF EXISTS document_number_enc,
  DROP COLUMN IF EXISTS document_number_last4,
  DROP COLUMN IF EXISTS document_number_hash,
  DROP COLUMN IF EXISTS version,
  DROP COLUMN IF EXISTS is_archived,
  DROP COLUMN IF EXISTS archived_at,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS archive_reason,
  DROP COLUMN IF EXISTS retention_until;

-- 4. Revert party_relationships extensions
ALTER TABLE public.party_relationships
  DROP COLUMN IF EXISTS request_id,
  DROP COLUMN IF EXISTS party_type,
  DROP COLUMN IF EXISTS control_basis,
  DROP COLUMN IF EXISTS is_active,
  DROP COLUMN IF EXISTS superseded_at;

-- 5. Drop added columns on parties
DROP INDEX IF EXISTS public.idx_parties_emirates_id_hash;
DROP INDEX IF EXISTS public.idx_parties_passport_hash;
DROP INDEX IF EXISTS public.idx_parties_trade_license_hash;

ALTER TABLE public.parties
  DROP COLUMN IF EXISTS registered_address,
  DROP COLUMN IF EXISTS email,
  DROP COLUMN IF EXISTS phone,
  DROP COLUMN IF EXISTS billing_address,
  DROP COLUMN IF EXISTS billing_contact,
  DROP COLUMN IF EXISTS group_parent_name,
  DROP COLUMN IF EXISTS group_parent_party_id,
  DROP COLUMN IF EXISTS referral_source,
  DROP COLUMN IF EXISTS emirates_id_enc,
  DROP COLUMN IF EXISTS emirates_id_last4,
  DROP COLUMN IF EXISTS emirates_id_hash,
  DROP COLUMN IF EXISTS passport_number_enc,
  DROP COLUMN IF EXISTS passport_number_last4,
  DROP COLUMN IF EXISTS passport_number_hash,
  DROP COLUMN IF EXISTS trade_license_enc,
  DROP COLUMN IF EXISTS trade_license_last4,
  DROP COLUMN IF EXISTS trade_license_hash;

-- 6. Drop added columns on requests
DROP INDEX IF EXISTS public.idx_requests_is_archived;
DROP INDEX IF EXISTS public.idx_requests_submitted_at;

ALTER TABLE public.requests
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS urgency_reason,
  DROP COLUMN IF EXISTS is_archived,
  DROP COLUMN IF EXISTS archived_at,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS archive_reason,
  DROP COLUMN IF EXISTS legal_hold,
  DROP COLUMN IF EXISTS retention_years,
  DROP COLUMN IF EXISTS retention_until;

-- 7. Drop configurable retention policy columns from compliance_settings
ALTER TABLE public.compliance_settings
  DROP COLUMN IF EXISTS intake_retention_years,
  DROP COLUMN IF EXISTS edd_retention_years,
  DROP COLUMN IF EXISTS audit_retention_years,
  DROP COLUMN IF EXISTS rejected_intake_retention_years,
  DROP COLUMN IF EXISTS allow_soft_archive_only;
