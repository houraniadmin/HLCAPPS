-- ============================================================================
-- Migration 0034: Consolidate G1 (Triage), G2 (Conflicts), and G3 (Screening &
--                 KYC) owner labels under 'Compliance' across existing rows.
-- Preserves G0-G8 internal gate IDs and MLRO/STR isolation.
-- Does NOT modify historical migrations 0001-0033.
-- ============================================================================

UPDATE public.nbi_category_gates
   SET owner_role = 'Compliance'
 WHERE gate_id IN ('G1', 'G2', 'G3')
   AND lower(btrim(owner_role)) IN (
     'intake team',
     'conflicts analyst / counsel',
     'conflicts analyst',
     'conflicts counsel',
     'kyc analyst'
   );
