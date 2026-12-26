-- ============================================================================
-- PHASE 4: Conflicts Search, Versioned Synonyms, Immutable Snapshots & Waivers
-- Preserves all Phase 1 (RBAC, Walls, Audit), Phase 2 (Parties), Phase 3 (Forms/Gates)
-- ============================================================================

-- 1. Versioned Synonym, Abbreviation & Arabic Transliteration Library
CREATE TABLE IF NOT EXISTS public.conflict_synonyms (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  term TEXT NOT NULL,
  variants_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  category TEXT NOT NULL CHECK (category IN ('abbreviation', 'arabic_transliteration', 'legal_suffix', 'entity_alias')),
  approved_by TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Immutable Conflicts Search Snapshots (append-only)
CREATE TABLE IF NOT EXISTS public.conflict_search_snapshots (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  run_by TEXT NOT NULL,
  run_by_id TEXT NOT NULL,
  data_snapshot_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  search_list_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  synonyms_used_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  synonym_library_version TEXT NOT NULL DEFAULT 'syn-v1',
  raw_hits_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  snapshot_hash TEXT NOT NULL,
  execution_ms INTEGER NOT NULL DEFAULT 0,
  is_diff_rerun BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent updates/deletes on immutable search snapshots
CREATE OR REPLACE FUNCTION public.fn_block_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'conflict_search_snapshots is immutable and append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_conflict_snapshots_immutable ON public.conflict_search_snapshots;
CREATE TRIGGER trg_conflict_snapshots_immutable
  BEFORE UPDATE OR DELETE ON public.conflict_search_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_snapshot_mutation();

-- 3. Structured Waivers & Consent Tracking (private signed file reference)
CREATE TABLE IF NOT EXISTS public.conflict_waivers (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('waiver', 'consent_letter', 'condition')),
  title TEXT NOT NULL,
  consenting_party TEXT,
  approved_wording TEXT,
  scope TEXT NOT NULL,
  issue_date DATE,
  due_date DATE NOT NULL,
  expiry_date DATE,
  signed_file_name TEXT,
  signed_storage_path TEXT,
  signed_uploaded_by TEXT,
  signed_uploaded_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('pending', 'satisfied', 'overdue', 'declined')),
  consequence_if_missed TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. SECURITY DEFINER Proxy Conflicts Search (Ethical Wall Masking enforced in DB)
CREATE OR REPLACE FUNCTION public.fn_proxy_conflicts_search(
  p_user_id TEXT,
  p_request_id TEXT,
  p_terms TEXT[]
)
RETURNS TABLE (
  matched_record_id TEXT,
  matched_name_en TEXT,
  matched_name_ar TEXT,
  match_reason TEXT,
  is_walled_masked BOOLEAN,
  conflicts_counsel_contact TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH matching_parties AS (
    SELECT DISTINCT
      pt.id AS party_id,
      pt.name_en,
      pt.name_ar,
      t.term AS matched_term
    FROM public.parties pt
    CROSS JOIN unnest(p_terms) AS t(term)
    WHERE char_length(trim(t.term)) >= 3
      AND (
        lower(pt.name_en) LIKE '%' || lower(trim(t.term)) || '%'
        OR (pt.name_ar IS NOT NULL AND pt.name_ar LIKE '%' || trim(t.term) || '%')
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(COALESCE(pt.payload_jsonb->'formerNames', '[]'::jsonb)) fn
          WHERE lower(fn) LIKE '%' || lower(trim(t.term)) || '%'
        )
        OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(COALESCE(pt.payload_jsonb->'aliases', '[]'::jsonb)) al
          WHERE lower(al) LIKE '%' || lower(trim(t.term)) || '%'
        )
      )
  )
  SELECT
    CASE
      WHEN ew.id IS NOT NULL AND public.fn_is_walled_out(p_user_id, ew.request_id) THEN ew.request_id
      ELSE mp.party_id
    END AS matched_record_id,
    CASE
      WHEN ew.id IS NOT NULL AND public.fn_is_walled_out(p_user_id, ew.request_id) THEN 'Walled Matter Hit'
      ELSE mp.name_en
    END AS matched_name_en,
    CASE
      WHEN ew.id IS NOT NULL AND public.fn_is_walled_out(p_user_id, ew.request_id) THEN NULL
      ELSE mp.name_ar
    END AS matched_name_ar,
    CASE
      WHEN ew.id IS NOT NULL AND public.fn_is_walled_out(p_user_id, ew.request_id)
        THEN 'Intersection with active Ethical Wall matter (details masked)'
      ELSE 'Matched search term: ' || mp.matched_term
    END AS match_reason,
    (ew.id IS NOT NULL AND public.fn_is_walled_out(p_user_id, ew.request_id)) AS is_walled_masked,
    CASE
      WHEN ew.id IS NOT NULL THEN COALESCE(ew.approved_by, 'Claire Vance') || ' (Conflicts Counsel)'
      ELSE NULL
    END AS conflicts_counsel_contact
  FROM matching_parties mp
  LEFT JOIN public.requests r
    ON r.id <> p_request_id
   AND EXISTS (
     SELECT 1 FROM jsonb_array_elements(COALESCE(r.payload_jsonb->'parties', '[]'::jsonb)) rp
     WHERE rp->>'partyId' = mp.party_id
   )
  LEFT JOIN public.ethical_walls ew
    ON ew.request_id = r.id AND ew.status = 'active';
END;
$$;

-- Enable RLS on all Phase 4 tables
ALTER TABLE public.conflict_synonyms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conflict_search_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conflict_waivers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conflict_synonyms_read_all ON public.conflict_synonyms;
CREATE POLICY conflict_synonyms_read_all ON public.conflict_synonyms
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS conflict_synonyms_write_roles ON public.conflict_synonyms;
CREATE POLICY conflict_synonyms_write_roles ON public.conflict_synonyms
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'it_admin'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'it_admin'));

DROP POLICY IF EXISTS conflict_snapshots_read_wall_safe ON public.conflict_search_snapshots;
CREATE POLICY conflict_snapshots_read_wall_safe ON public.conflict_search_snapshots
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.requests r WHERE r.id = conflict_search_snapshots.request_id)
  );

DROP POLICY IF EXISTS conflict_snapshots_insert_roles ON public.conflict_search_snapshots;
CREATE POLICY conflict_snapshots_insert_roles ON public.conflict_search_snapshots
  FOR INSERT TO authenticated
  WITH CHECK (
    current_setting('app.current_user_role', true) IN ('conflicts_analyst', 'conflicts_counsel', 'compliance_mlro', 'general_counsel', 'responsible_partner')
    AND EXISTS (SELECT 1 FROM public.requests r WHERE r.id = conflict_search_snapshots.request_id)
  );

DROP POLICY IF EXISTS conflict_waivers_wall_safe_all ON public.conflict_waivers;
CREATE POLICY conflict_waivers_wall_safe_all ON public.conflict_waivers
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.requests r WHERE r.id = conflict_waivers.request_id)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.requests r WHERE r.id = conflict_waivers.request_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.conflict_synonyms TO authenticated;
GRANT SELECT, INSERT ON public.conflict_search_snapshots TO authenticated;
REVOKE UPDATE, DELETE ON public.conflict_search_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conflict_waivers TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_proxy_conflicts_search(TEXT, TEXT, TEXT[]) TO authenticated;

CREATE INDEX IF NOT EXISTS idx_conflict_snapshots_req ON public.conflict_search_snapshots(request_id);
CREATE INDEX IF NOT EXISTS idx_conflict_waivers_req ON public.conflict_waivers(request_id);
