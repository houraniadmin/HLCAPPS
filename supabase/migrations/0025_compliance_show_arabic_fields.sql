-- Add global UI display toggle for Arabic data points (default OFF / hidden).
-- Existing Arabic values (nameAr, labelAr, aliases) remain preserved in the database
-- and continue to be used by backend matching/search and Elite 3E sync.

ALTER TABLE public.compliance_settings
  ADD COLUMN IF NOT EXISTS show_arabic_fields BOOLEAN NOT NULL DEFAULT FALSE;
