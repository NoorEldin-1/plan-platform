-- Task 4.4 (fix round 1): retention of AI proposals. A proposal's payload is model output (tasks, risks, content
-- drafts). It is needed until the proposal is decided or expires; after that it follows the tenant's AI retention
-- (`ai_policies.retention_days`, default 30, 0 = purge as soon as the proposal is decided or has expired), exactly
-- like the prompts and outputs of the usage ledger. The row (action, target, hash, status, created ids) stays as the
-- audit trail; only the payload is emptied.

ALTER TABLE "ai_proposals" ADD COLUMN "payload_purged_at" TIMESTAMPTZ(3);

-- The worker reads only what it needs to decide, and may only empty the payload (never read it).
GRANT SELECT ("id", "organization_id", "status", "expires_at", "decided_at", "payload_purged_at") ON "ai_proposals" TO plan_worker;
GRANT UPDATE ("payload", "payload_purged_at") ON "ai_proposals" TO plan_worker;

-- Cross-tenant discovery (ids only), same device as the usage ledger: a SELECT-only policy for the owner, open only
-- while the discovery function has raised its transaction-local flag.
CREATE POLICY ai_retention_scan ON "ai_proposals"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.ai_retention', true) = 'on');

CREATE OR REPLACE FUNCTION "plan_ai_retention_due"(p_now timestamptz, p_pending_seconds integer, p_limit integer)
  RETURNS TABLE ("organization_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_pending_seconds IS NULL OR p_pending_seconds < 60 OR p_pending_seconds > 86400 THEN
    RAISE EXCEPTION 'p_pending_seconds must be between 60 and 86400' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.ai_retention', 'on', true);
  RETURN QUERY
  SELECT due."org"
    FROM (
      SELECT u."organization_id" AS "org"
        FROM public."ai_usage" u
        LEFT JOIN public."ai_policies" p ON p."organization_id" = u."organization_id"
       WHERE ((u."prompt" IS NOT NULL OR u."output" IS NOT NULL)
              AND u."created_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30)))
          OR (u."status" = 'pending' AND u."created_at" < p_now - make_interval(secs => p_pending_seconds))
      UNION
      SELECT pr."organization_id" AS "org"
        FROM public."ai_proposals" pr
        LEFT JOIN public."ai_policies" p ON p."organization_id" = pr."organization_id"
       WHERE pr."payload_purged_at" IS NULL
         AND ((pr."status" IN ('applied', 'rejected', 'failed')
               AND pr."decided_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30)))
           OR (pr."status" IN ('pending', 'applying')
               AND pr."expires_at" < p_now - make_interval(days => COALESCE(p."retention_days", 30))))
    ) due
   ORDER BY due."org"
   LIMIT p_limit;
  PERFORM set_config('app.ai_retention', 'off', true);
END
$$;
