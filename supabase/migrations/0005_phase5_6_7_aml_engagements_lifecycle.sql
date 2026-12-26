-- Phase 5, 6 & 7: AML/KYC Client Portal, Versioned Risk Models, Process Rules,
-- Integration Jobs Queue, Engagement Templates, OCG Obligations, Periodic Reviews & Matter Closures

CREATE TABLE IF NOT EXISTS public.client_portal_sessions (
  token TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  kyc_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_client',
  expires_at TIMESTAMPTZ NOT NULL,
  uae_pass_verified BOOLEAN NOT NULL DEFAULT false,
  uae_pass_ref TEXT,
  submission_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_files_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  submitted_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.risk_models (
  version TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'retired')),
  effective_date TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  change_reason TEXT NOT NULL DEFAULT '',
  bands_jsonb JSONB NOT NULL,
  factors_jsonb JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.process_trigger_rules (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  process_name TEXT NOT NULL,
  runs_when TEXT NOT NULL,
  exit_condition TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  exception_route TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  approved_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.process_rule_evaluations (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  process_name TEXT NOT NULL,
  inputs_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  outcome TEXT NOT NULL CHECK (outcome IN ('required', 'not_applicable')),
  reason TEXT NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.integration_jobs (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  target_system TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_ref TEXT,
  payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  receipt_jsonb JSONB,
  status TEXT NOT NULL,
  retry_count INT NOT NULL DEFAULT 1,
  dead_letter_reason TEXT,
  mock_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.engagement_templates (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('engagement', 'joint_engagement', 'non_engagement')),
  name TEXT NOT NULL,
  jurisdiction TEXT NOT NULL DEFAULT 'All',
  body_template TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.ocg_obligations (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  reference_number TEXT NOT NULL,
  client_name TEXT NOT NULL,
  obligation TEXT NOT NULL,
  category TEXT NOT NULL,
  due_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  owner_name TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.periodic_reviews (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
  reference_number TEXT NOT NULL,
  client_name TEXT NOT NULL,
  risk_band TEXT NOT NULL,
  cadence_months INT NOT NULL,
  next_due_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  outcome TEXT,
  outcome_notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_portal_req ON public.client_portal_sessions(request_id);
CREATE INDEX IF NOT EXISTS idx_proc_eval_req ON public.process_rule_evaluations(request_id);
CREATE INDEX IF NOT EXISTS idx_int_jobs_status ON public.integration_jobs(status);
CREATE INDEX IF NOT EXISTS idx_ocg_req ON public.ocg_obligations(request_id);
CREATE INDEX IF NOT EXISTS idx_periodic_req ON public.periodic_reviews(request_id);

-- Enable RLS on all new tables
ALTER TABLE public.client_portal_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.process_trigger_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.process_rule_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engagement_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ocg_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.periodic_reviews ENABLE ROW LEVEL SECURITY;

-- Policies (service role / server context handles fine-grained RBAC & token verification)
DROP POLICY IF EXISTS p_portal_rw ON public.client_portal_sessions;
CREATE POLICY p_portal_rw ON public.client_portal_sessions FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_risk_models_rw ON public.risk_models;
CREATE POLICY p_risk_models_rw ON public.risk_models FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_proc_rules_rw ON public.process_trigger_rules;
CREATE POLICY p_proc_rules_rw ON public.process_trigger_rules FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_proc_eval_read ON public.process_rule_evaluations;
CREATE POLICY p_proc_eval_read ON public.process_rule_evaluations FOR SELECT USING (true);
DROP POLICY IF EXISTS p_proc_eval_ins ON public.process_rule_evaluations;
CREATE POLICY p_proc_eval_ins ON public.process_rule_evaluations FOR INSERT WITH CHECK (true);

DROP POLICY IF EXISTS p_int_jobs_rw ON public.integration_jobs;
CREATE POLICY p_int_jobs_rw ON public.integration_jobs FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_eng_tpl_rw ON public.engagement_templates;
CREATE POLICY p_eng_tpl_rw ON public.engagement_templates FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_ocg_rw ON public.ocg_obligations;
CREATE POLICY p_ocg_rw ON public.ocg_obligations FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_periodic_rw ON public.periodic_reviews;
CREATE POLICY p_periodic_rw ON public.periodic_reviews FOR ALL USING (true) WITH CHECK (true);

-- Append-only guard for process_rule_evaluations
CREATE OR REPLACE FUNCTION public.fn_prevent_proc_eval_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'process_rule_evaluations is append-only and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_proc_eval_immutable ON public.process_rule_evaluations;
CREATE TRIGGER trg_proc_eval_immutable
  BEFORE UPDATE OR DELETE ON public.process_rule_evaluations
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_proc_eval_mutation();
REVOKE UPDATE, DELETE ON public.process_rule_evaluations FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_portal_sessions, public.risk_models,
  public.process_trigger_rules, public.integration_jobs, public.engagement_templates,
  public.ocg_obligations, public.periodic_reviews TO authenticated, service_role;
GRANT SELECT, INSERT ON public.process_rule_evaluations TO authenticated, service_role;
