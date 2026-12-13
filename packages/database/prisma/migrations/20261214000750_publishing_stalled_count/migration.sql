-- Task 4.7: the `plan_publishing_jobs_stalled` gauge. Counts publishing jobs that are `running` and were claimed longer
-- than the lease ago, across tenants, by DB time. Count only (no ids): the worker role has no table access, so like
-- plan_publishing_due this opens the migrator-only scan policy for its own transaction. Unlike plan_publishing_due it
-- has no row limit and is not mixed with due rows, so it cannot under-report.
CREATE FUNCTION "plan_publishing_stalled_count"(p_lease_seconds integer)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 86400 THEN
    RAISE EXCEPTION 'p_lease_seconds must be between 1 and 86400' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.publishing_scan', 'on', true);
  SELECT count(*)::integer INTO n
    FROM public."publishing_jobs" j
   WHERE j."status" = 'running'
     AND j."claimed_at" < now() - make_interval(secs => p_lease_seconds);
  PERFORM set_config('app.publishing_scan', 'off', true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION "plan_publishing_stalled_count"(integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_publishing_stalled_count"(integer) TO plan_worker;
