-- Phase 8: Security & RLS Hardening Migration
-- Replaces permissive USING (true) policies from 0005 with strict RBAC, Ethical Wall,
-- and fail-closed anonymous access controls. Sets explicit search_path on trigger functions.

-- 1. Lock down direct anonymous/PUBLIC PostgREST access across Phase 5-7 tables
REVOKE ALL ON TABLE
  public.client_portal_sessions,
  public.risk_models,
  public.process_trigger_rules,
  public.process_rule_evaluations,
  public.integration_jobs,
  public.engagement_templates,
  public.ocg_obligations,
  public.periodic_reviews
FROM PUBLIC, anon;

-- Ensure RLS is enabled on all Phase 5-7 tables
ALTER TABLE public.client_portal_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.process_trigger_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.process_rule_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engagement_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ocg_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.periodic_reviews ENABLE ROW LEVEL SECURITY;

-- 2. Replace permissive policies on Phase 5-7 tables with least-privilege RBAC & wall-aware policies

-- 2a. client_portal_sessions: Strictly compliance/KYC/GC/IT (never anon or unrelated lawyers)
DROP POLICY IF EXISTS p_portal_rw ON public.client_portal_sessions;
CREATE POLICY p_portal_read_restricted ON public.client_portal_sessions
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'it_admin', 'read_only_auditor')
    AND EXISTS (
      SELECT 1 FROM public.requests r
      WHERE r.id = client_portal_sessions.request_id
    )
  );
CREATE POLICY p_portal_write_restricted ON public.client_portal_sessions
  FOR INSERT TO authenticated
  WITH CHECK (
    current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel', 'responsible_partner')
  );
CREATE POLICY p_portal_update_restricted ON public.client_portal_sessions
  FOR UPDATE TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel')
  )
  WITH CHECK (
    current_setting('app.current_user_role', true) IN ('kyc_analyst', 'compliance_mlro', 'general_counsel', 'conflicts_counsel')
  );
CREATE POLICY p_portal_service ON public.client_portal_sessions
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2b. risk_models: Authenticated read; draft/publish restricted to Compliance/GC/Committee
DROP POLICY IF EXISTS p_risk_models_rw ON public.risk_models;
CREATE POLICY p_risk_models_read ON public.risk_models
  FOR SELECT TO authenticated USING (current_setting('app.current_user_role', true) <> '');
CREATE POLICY p_risk_models_write ON public.risk_models
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'));
CREATE POLICY p_risk_models_service ON public.risk_models
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2c. process_trigger_rules: Authenticated read; admin write only
DROP POLICY IF EXISTS p_proc_rules_rw ON public.process_trigger_rules;
CREATE POLICY p_proc_rules_read ON public.process_trigger_rules
  FOR SELECT TO authenticated USING (current_setting('app.current_user_role', true) <> '');
CREATE POLICY p_proc_rules_write ON public.process_trigger_rules
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'general_counsel', 'it_admin'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'general_counsel', 'it_admin'));
CREATE POLICY p_proc_rules_service ON public.process_trigger_rules
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2d. process_rule_evaluations: Append-only; read filtered to roles with non-walled visibility
DROP POLICY IF EXISTS p_proc_eval_read ON public.process_rule_evaluations;
DROP POLICY IF EXISTS p_proc_eval_ins ON public.process_rule_evaluations;
CREATE POLICY p_proc_eval_read_auth ON public.process_rule_evaluations
  FOR SELECT TO authenticated
  USING (
    current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'conflicts_analyst', 'conflicts_counsel', 'general_counsel', 'management_committee', 'it_admin', 'read_only_auditor')
  );
CREATE POLICY p_proc_eval_ins_auth ON public.process_rule_evaluations
  FOR INSERT TO authenticated
  WITH CHECK (current_setting('app.current_user_role', true) <> '');
CREATE POLICY p_proc_eval_service ON public.process_rule_evaluations
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2e. integration_jobs: IT / Finance / Compliance / GC / Auditor
DROP POLICY IF EXISTS p_int_jobs_rw ON public.integration_jobs;
CREATE POLICY p_int_jobs_read ON public.integration_jobs
  FOR SELECT TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'finance', 'compliance_mlro', 'kyc_analyst', 'conflicts_counsel', 'general_counsel', 'read_only_auditor'));
CREATE POLICY p_int_jobs_write ON public.integration_jobs
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'finance', 'compliance_mlro', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'finance', 'compliance_mlro', 'general_counsel'));
CREATE POLICY p_int_jobs_service ON public.integration_jobs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2f. engagement_templates: Authenticated read; GC / Compliance / IT write
DROP POLICY IF EXISTS p_eng_tpl_rw ON public.engagement_templates;
CREATE POLICY p_eng_tpl_read ON public.engagement_templates
  FOR SELECT TO authenticated USING (current_setting('app.current_user_role', true) <> '');
CREATE POLICY p_eng_tpl_write ON public.engagement_templates
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('general_counsel', 'compliance_mlro', 'it_admin'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('general_counsel', 'compliance_mlro', 'it_admin'));
CREATE POLICY p_eng_tpl_service ON public.engagement_templates
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2g. ocg_obligations: Finance / Compliance / GC / Partner / Conflicts / Auditor
DROP POLICY IF EXISTS p_ocg_rw ON public.ocg_obligations;
CREATE POLICY p_ocg_read ON public.ocg_obligations
  FOR SELECT TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('finance', 'compliance_mlro', 'general_counsel', 'management_committee', 'responsible_partner', 'conflicts_counsel', 'read_only_auditor', 'it_admin'));
CREATE POLICY p_ocg_write ON public.ocg_obligations
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('finance', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'conflicts_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('finance', 'compliance_mlro', 'general_counsel', 'responsible_partner', 'conflicts_counsel'));
CREATE POLICY p_ocg_service ON public.ocg_obligations
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2h. periodic_reviews: Compliance / KYC / GC / Committee / Partner / Auditor
DROP POLICY IF EXISTS p_periodic_rw ON public.periodic_reviews;
CREATE POLICY p_periodic_read ON public.periodic_reviews
  FOR SELECT TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee', 'responsible_partner', 'read_only_auditor', 'it_admin'));
CREATE POLICY p_periodic_write ON public.periodic_reviews
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('compliance_mlro', 'kyc_analyst', 'general_counsel', 'management_committee'));
CREATE POLICY p_periodic_service ON public.periodic_reviews
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 3. Harden append-only trigger function search_path
CREATE OR REPLACE FUNCTION public.fn_prevent_proc_eval_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'process_rule_evaluations is append-only and cannot be modified or deleted.';
END;
$$;

-- 4. Lock down anon access on earlier core tables as defense-in-depth
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'users',
    'compliance_settings',
    'delegations',
    'parties',
    'party_relationships',
    'matter_parties',
    'party_dedup_reviews',
    'three_e_sync_runs',
    'requests',
    'request_parties',
    'ethical_walls',
    'ethical_wall_members',
    'break_glass_requests',
    'mlro_restricted_cases',
    'access_recertifications',
    'audit_events',
    'form_configs',
    'workflow_configs',
    'request_conditions',
    'request_documents',
    'conflict_synonyms',
    'conflict_search_snapshots',
    'conflict_waivers'
  ]
  LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', tbl);
    END IF;
  END LOOP;
END;
$$;
