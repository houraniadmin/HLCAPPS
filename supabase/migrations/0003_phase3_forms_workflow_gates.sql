-- ============================================================================
-- PHASE 3: Dynamic Forms, Workflow State Machine, Gates G0-G8 & SLAs
-- Preserves all Phase 1 (RBAC, Ethical Walls, Audit) and Phase 2 (Parties, 3E)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.form_configs (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'retired')),
  description TEXT NOT NULL DEFAULT '',
  sections_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.workflow_configs (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('published', 'retired')),
  recheck_age_limit_days INTEGER NOT NULL DEFAULT 30,
  auto_suspend_urgent_opening BOOLEAN NOT NULL DEFAULT TRUE,
  gate_slas_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.request_conditions (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  due_date DATE NOT NULL,
  evidence_required TEXT NOT NULL,
  missed_consequence TEXT NOT NULL CHECK (missed_consequence IN ('block_billing', 'suspend_matter', 'escalate_gc', 'freeze_workspace')),
  status TEXT NOT NULL CHECK (status IN ('open', 'satisfied', 'overdue', 'consequence_triggered')),
  evidence_note TEXT,
  satisfied_by TEXT,
  satisfied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.request_documents (
  id TEXT PRIMARY KEY,
  request_id TEXT REFERENCES public.requests(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('email', 'pdf', 'docx', 'text')),
  uploaded_by TEXT NOT NULL,
  raw_excerpt TEXT NOT NULL DEFAULT '',
  parsed_suggestions_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row-Level Security (RLS)
ALTER TABLE public.form_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_conditions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS form_configs_read_all ON public.form_configs;
CREATE POLICY form_configs_read_all ON public.form_configs
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS form_configs_admin_write ON public.form_configs;
CREATE POLICY form_configs_admin_write ON public.form_configs
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'));

DROP POLICY IF EXISTS workflow_configs_read_all ON public.workflow_configs;
CREATE POLICY workflow_configs_read_all ON public.workflow_configs
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS workflow_configs_admin_write ON public.workflow_configs;
CREATE POLICY workflow_configs_admin_write ON public.workflow_configs
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'compliance_mlro', 'general_counsel'));

-- request_conditions inherits ethical wall isolation from linked request
DROP POLICY IF EXISTS request_conditions_wall_safe_read ON public.request_conditions;
CREATE POLICY request_conditions_wall_safe_read ON public.request_conditions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = request_conditions.request_id
    )
  );

DROP POLICY IF EXISTS request_conditions_wall_safe_write ON public.request_conditions;
CREATE POLICY request_conditions_wall_safe_write ON public.request_conditions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = request_conditions.request_id
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = request_conditions.request_id
    )
  );

DROP POLICY IF EXISTS request_documents_wall_safe_all ON public.request_documents;
CREATE POLICY request_documents_wall_safe_all ON public.request_documents
  FOR ALL TO authenticated
  USING (
    request_documents.request_id IS NULL
    OR EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = request_documents.request_id
    )
  )
  WITH CHECK (
    request_documents.request_id IS NULL
    OR EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = request_documents.request_id
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.form_configs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.workflow_configs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_conditions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_documents TO authenticated;

CREATE INDEX IF NOT EXISTS idx_request_conditions_req ON public.request_conditions(request_id);
CREATE INDEX IF NOT EXISTS idx_request_documents_req ON public.request_documents(request_id);
