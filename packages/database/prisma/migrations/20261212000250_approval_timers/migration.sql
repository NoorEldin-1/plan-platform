-- Task 2.9 (approval timers): lets the background worker fire approval reminders and escalations.
--
-- Same model as Phase 1's worker role (20261210000500_worker_role): plan_worker has NO blanket access. It gets
--   1. ONE cross-tenant discovery function (which requests have a timer due: ids only, no content), and
--   2. the narrowest per-tenant privileges for the work itself, used inside an ordinary tenant transaction
--      (SET LOCAL app.org_id), under the normal tenant_isolation policies, and
--   3. ONE SECURITY DEFINER function for the two writes the worker is still not allowed to make directly
--      (outbox events and the audit row), restricted to exactly what a timer run produces.
-- A compromised worker therefore cannot approve or reject anything (it may not touch a request's status),
-- cannot add a decision, cannot forge arbitrary outbox events or audit rows, and cannot read other tenants.

-- ---------------------------------------------------------------------------
-- 1. Cross-tenant discovery: requests that have a reminder or an escalation due.
--    Same RLS trick as plan_outbox_claim: a SELECT-only policy for the table owner that is only open while
--    the function has raised a transaction-local flag. plan_app / plan_worker never match it.
-- ---------------------------------------------------------------------------
CREATE POLICY approval_timers_scan ON "approval_requests"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.approval_timers', true) = 'on');

CREATE POLICY approval_timers_scan ON "approval_request_steps"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.approval_timers', true) = 'on');

-- A timer that is due but already fired (reminded_at / escalated_at set) is not returned, so a run is
-- idempotent: once fired, the request drops out of the result by itself.
CREATE FUNCTION "plan_approval_timers_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "request_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.approval_timers', 'on', true);

  RETURN QUERY
  SELECT x."organization_id", x."request_id"
    FROM (
      SELECT r."organization_id" AS "organization_id",
             r."id" AS "request_id",
             min(least(
               CASE WHEN s."reminded_at" IS NULL AND s."reminder_at" <= p_now THEN s."reminder_at" END,
               CASE WHEN s."escalated_at" IS NULL AND s."escalation_at" <= p_now THEN s."escalation_at" END
             )) AS "due_at"
        FROM public."approval_requests" r
        JOIN public."approval_request_steps" s
          ON s."organization_id" = r."organization_id" AND s."request_id" = r."id"
       WHERE r."status" = 'pending'
         AND s."status" = 'active'
         AND (
           (s."reminded_at" IS NULL AND s."reminder_at" <= p_now)
           OR (s."escalated_at" IS NULL AND s."escalation_at" <= p_now)
         )
       GROUP BY r."organization_id", r."id"
    ) x
   ORDER BY x."due_at", x."request_id"
   LIMIT p_limit;

  PERFORM set_config('app.approval_timers', 'off', true);
END
$$;

REVOKE ALL ON FUNCTION "plan_approval_timers_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_approval_timers_due"(timestamptz, integer) TO plan_worker;

-- ---------------------------------------------------------------------------
-- 2. The two writes the worker may not make directly. Only reminder / escalation events about an existing
--    request of the CURRENT tenant, plus the one audit row of the run. p_events is a JSON array of
--    {"eventType": ..., "payload": {...}}.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "plan_approval_timer_emit"(
  p_organization_id uuid,
  p_request_id uuid,
  p_revision integer,
  p_events jsonb,
  p_correlation_id text
) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.org_id', true), '')::uuid;
  v_count integer;
BEGIN
  -- the caller must already be inside the tenant it names
  IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'tenant context does not match the organization' USING ERRCODE = '42501';
  END IF;
  IF p_revision IS NULL OR p_revision < 1 THEN
    RAISE EXCEPTION 'p_revision must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array'
     OR jsonb_array_length(p_events) < 1 OR jsonb_array_length(p_events) > 20 THEN
    RAISE EXCEPTION 'p_events must be an array of 1 to 20 events' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_events) e
     WHERE jsonb_typeof(e) <> 'object'
        OR (e ->> 'eventType') IS NULL
        OR (e ->> 'eventType') NOT IN ('approval.reminder.due', 'approval.escalated')
        OR jsonb_typeof(e -> 'payload') IS DISTINCT FROM 'object'
  ) THEN
    RAISE EXCEPTION 'only approval reminder and escalation events may be emitted here' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."approval_requests" r
     WHERE r."organization_id" = p_organization_id AND r."id" = p_request_id
  ) THEN
    RAISE EXCEPTION 'approval request not found' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public."outbox_events"
    ("organization_id", "event_type", "resource_id", "revision", "payload", "correlation_id")
  SELECT p_organization_id, e ->> 'eventType', p_request_id, p_revision, e -> 'payload', p_correlation_id
    FROM jsonb_array_elements(p_events) e;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  INSERT INTO public."audit_logs"
    ("organization_id", "actor_user_id", "operation", "resource_type", "resource_id", "summary", "outcome", "correlation_id")
  VALUES (
    p_organization_id, NULL, 'approval.timers.fire', 'approval_request', p_request_id,
    jsonb_build_object('effects', (SELECT jsonb_agg(e ->> 'eventType') FROM jsonb_array_elements(p_events) e)),
    'success', p_correlation_id
  );
  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION "plan_approval_timer_emit"(uuid, uuid, integer, jsonb, text) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_approval_timer_emit"(uuid, uuid, integer, jsonb, text) TO plan_worker;

-- ---------------------------------------------------------------------------
-- 3. Narrow per-tenant privileges for the timer run itself.
-- ---------------------------------------------------------------------------
-- Read the request aggregate (the decisions too: the engine needs who already decided).
GRANT SELECT ON "approval_requests", "approval_request_steps", "approval_step_approvers", "approval_decisions"
  TO plan_worker;

-- A timer run changes exactly: the request's version stamp, a step's reminded_at / escalated_at, and it adds
-- the escalation approver. It can never change a status, record or alter a decision.
GRANT UPDATE ("version", "updated_at") ON "approval_requests" TO plan_worker;
GRANT UPDATE ("reminded_at", "escalated_at") ON "approval_request_steps" TO plan_worker;
GRANT INSERT ON "approval_step_approvers" TO plan_worker;

-- Resolving an escalation target needs the organization directory, and only the columns it filters on.
GRANT SELECT ("id", "organization_id", "status", "department_id", "reports_to_membership_id")
  ON "memberships" TO plan_worker;
GRANT SELECT ("id", "organization_id", "key") ON "roles" TO plan_worker;
GRANT SELECT ("id", "organization_id", "membership_id", "role_id", "scope_type", "scope_id", "revoked_at")
  ON "membership_role_grants" TO plan_worker;
GRANT SELECT ("id", "organization_id", "manager_membership_id") ON "departments" TO plan_worker;
