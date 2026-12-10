-- Task 1.14 (outbox dispatcher): dead-lettering and a cross-tenant claim path for the worker.
--
-- Why a SECURITY DEFINER function: outbox_events is under FORCE ROW LEVEL SECURITY keyed on
-- app.org_id, and the worker runs as plan_app (no BYPASSRLS) before it knows which tenants have
-- pending events. Instead of giving the worker the migration role or a BYPASSRLS role, the ONLY
-- cross-tenant capability is plan_outbox_claim(): it can claim due, undelivered events and nothing else
-- (no other table, no arbitrary predicate). Everything the worker does AFTER the claim (load the event,
-- run the handler, mark it dispatched/failed, write delivery ledgers) happens in an ordinary
-- per-tenant transaction (app.org_id set), under the normal tenant_isolation policy.
--
-- How the function gets past RLS: the function is owned by plan_migrator (the table owner, also bound
-- by FORCE RLS), so a dedicated policy lets plan_migrator act ONLY while the function has raised the
-- transaction-local flag app.outbox_dispatch. plan_app never matches this policy (it is TO plan_migrator)
-- and a direct plan_migrator session sees nothing unless it sets the flag itself (it is the schema owner
-- anyway). The flag is cleared before the function returns.

ALTER TABLE "outbox_events"
  ADD COLUMN "dead_lettered_at" TIMESTAMPTZ(3);

-- An event is either delivered or dead-lettered, never both.
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_single_outcome" CHECK ("dispatched_at" IS NULL OR "dead_lettered_at" IS NULL);

-- Replace the pending index: dead-lettered rows are not "due" any more.
DROP INDEX "outbox_events_pending_idx";
CREATE INDEX "outbox_events_due_idx"
  ON "outbox_events" ("available_at", "id")
  WHERE "dispatched_at" IS NULL AND "dead_lettered_at" IS NULL;

-- Operators look at dead letters per tenant.
CREATE INDEX "outbox_events_dead_letter_idx"
  ON "outbox_events" ("organization_id", "dead_lettered_at")
  WHERE "dead_lettered_at" IS NOT NULL;

CREATE POLICY outbox_dispatcher ON "outbox_events"
  AS PERMISSIVE FOR ALL
  TO plan_migrator
  USING (current_setting('app.outbox_dispatch', true) = 'on')
  WITH CHECK (current_setting('app.outbox_dispatch', true) = 'on');

-- Claims up to p_limit due events across ALL tenants, concurrently safe (FOR UPDATE SKIP LOCKED):
--   * attempts is incremented and available_at pushed p_lease_seconds into the future (a lease), so an
--     event whose worker crashed becomes due again by itself, and two dispatchers never get the same event;
--   * an event that already used p_max_attempts is dead-lettered instead of returned.
-- Returns the claimed rows (post-update: attempts already includes this claim).
CREATE FUNCTION "plan_outbox_claim"(p_limit integer, p_lease_seconds integer, p_max_attempts integer)
  RETURNS SETOF "outbox_events"
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 86400 THEN
    RAISE EXCEPTION 'p_lease_seconds must be between 1 and 86400' USING ERRCODE = '22023';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 100 THEN
    RAISE EXCEPTION 'p_max_attempts must be between 1 and 100' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.outbox_dispatch', 'on', true);

  -- Exhausted events (typically: the worker kept crashing on them) go to the dead-letter state.
  UPDATE public."outbox_events" e
     SET "dead_lettered_at" = now(),
         "last_error" = coalesce(e."last_error", 'lease expired without a result')
   WHERE e."id" IN (
           SELECT x."id" FROM public."outbox_events" x
            WHERE x."dispatched_at" IS NULL AND x."dead_lettered_at" IS NULL
              AND x."available_at" <= now() AND x."attempts" >= p_max_attempts
            FOR UPDATE SKIP LOCKED
         );

  RETURN QUERY
  WITH due AS (
    SELECT x."id" FROM public."outbox_events" x
     WHERE x."dispatched_at" IS NULL AND x."dead_lettered_at" IS NULL
       AND x."available_at" <= now() AND x."attempts" < p_max_attempts
     ORDER BY x."available_at", x."id"
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public."outbox_events" e
       SET "attempts" = e."attempts" + 1,
           "available_at" = now() + make_interval(secs => p_lease_seconds)
      FROM due
     WHERE e."id" = due."id"
    RETURNING e.*
  )
  SELECT * FROM claimed;

  PERFORM set_config('app.outbox_dispatch', 'off', true);
END
$$;

REVOKE ALL ON FUNCTION "plan_outbox_claim"(integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "plan_outbox_claim"(integer, integer, integer) TO plan_app;
