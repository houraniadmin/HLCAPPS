-- Allow explicit IT Admin / General Counsel intake purge transactions to remove
-- dependent rows from conflict_search_snapshots and process_rule_evaluations
-- while keeping both tables 100% immutable and append-only for all normal operations.
--
-- UPDATE remains unconditionally blocked even if app.allow_admin_intake_purge is set.
-- DELETE is only permitted when the server sets the transaction-local setting
-- `SELECT set_config('app.allow_admin_intake_purge', 'true', true)` inside an
-- RBAC-checked purge transaction.

CREATE OR REPLACE FUNCTION public.fn_block_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_admin_intake_purge', true) = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'conflict_search_snapshots is immutable and append-only';
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_prevent_proc_eval_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_admin_intake_purge', true) = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'process_rule_evaluations is append-only and cannot be modified or deleted.';
END;
$$;
