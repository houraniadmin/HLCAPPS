-- Phase 12: Eliminate recursive RLS policy evaluation (fixes "stack depth limit exceeded")
-- Preserves identical Ethical Wall, Break-Glass, and RBAC rules while avoiding self-table
-- queries through SECURITY DEFINER helpers under FORCE ROW LEVEL SECURITY.

-- 1. public.requests SELECT & UPDATE policies (evaluate directly on row columns — no fn_can_access_request self-query)
DROP POLICY IF EXISTS p_requests_select ON public.requests;
CREATE POLICY p_requests_select ON public.requests
  FOR SELECT TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND (
      public.fn_current_user_role() IN (
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'compliance_mlro',
        'general_counsel',
        'management_committee',
        'read_only_auditor'
      )
      OR (
        public.fn_current_user_role() = 'finance'
        AND state IN ('Engagement letter', 'Opening', 'Open')
      )
      OR (
        public.fn_current_user_role() = 'it_admin'
        AND confidentiality_level <> 'highly_confidential'
      )
      OR requester_id = public.fn_current_user_id()
      OR responsible_partner_id = public.fn_current_user_id()
      OR public.fn_current_user_id() = ANY(fee_earner_ids)
      OR (
        confidentiality_level = 'standard'
        AND practice = public.fn_current_user_practice()
      )
      OR public.fn_has_active_break_glass(public.fn_current_user_id(), id, FALSE)
    )
  );

DROP POLICY IF EXISTS p_requests_update ON public.requests;
CREATE POLICY p_requests_update ON public.requests
  FOR UPDATE TO authenticated
  USING (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
    AND (
      public.fn_current_user_role() IN (
        'conflicts_analyst',
        'conflicts_counsel',
        'kyc_analyst',
        'compliance_mlro',
        'general_counsel',
        'management_committee'
      )
      OR (
        public.fn_current_user_role() = 'finance'
        AND state IN ('Engagement letter', 'Opening', 'Open')
      )
      OR (
        public.fn_current_user_role() = 'it_admin'
        AND confidentiality_level <> 'highly_confidential'
      )
      OR requester_id = public.fn_current_user_id()
      OR responsible_partner_id = public.fn_current_user_id()
      OR public.fn_current_user_id() = ANY(fee_earner_ids)
      OR (
        confidentiality_level = 'standard'
        AND practice = public.fn_current_user_practice()
      )
      OR public.fn_has_active_break_glass(public.fn_current_user_id(), id, FALSE)
    )
  )
  WITH CHECK (
    NOT public.fn_is_walled_out(public.fn_current_user_id(), id)
    AND public.fn_current_user_role() <> 'read_only_auditor'
  );

-- 2. public.ethical_walls SELECT policy (evaluate directly against ethical_wall_members — no fn_is_walled_out self-query)
DROP POLICY IF EXISTS p_walls_select ON public.ethical_walls;
CREATE POLICY p_walls_select ON public.ethical_walls
  FOR SELECT TO authenticated
  USING (
    NOT (
      status = 'active'
      AND start_date <= CURRENT_DATE
      AND (end_date IS NULL OR end_date >= CURRENT_DATE)
      AND (
        (
          wall_type = 'exclusionary'
          AND EXISTS (
            SELECT 1 FROM public.ethical_wall_members m
            WHERE m.wall_id = ethical_walls.id
              AND m.user_id = public.fn_current_user_id()
              AND m.member_role = 'excluded'
          )
        )
        OR (
          wall_type = 'inclusionary'
          AND NOT EXISTS (
            SELECT 1 FROM public.ethical_wall_members m
            WHERE m.wall_id = ethical_walls.id
              AND m.user_id = public.fn_current_user_id()
              AND m.member_role = 'included'
          )
        )
      )
      AND NOT public.fn_has_active_break_glass(public.fn_current_user_id(), request_id, TRUE)
    )
  );

-- 3. public.users admin write policy (avoid calling fn_current_user_role() which can SELECT public.users)
DROP POLICY IF EXISTS p_users_admin_write ON public.users;
CREATE POLICY p_users_admin_write ON public.users
  FOR ALL TO authenticated
  USING (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'))
  WITH CHECK (current_setting('app.current_user_role', true) IN ('it_admin', 'general_counsel'));
