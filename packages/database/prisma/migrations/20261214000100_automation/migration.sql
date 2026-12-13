-- Task 4.1: workflow automation. workflows (editable draft) -> workflow_versions (immutable, one per publish) ->
-- workflow_runs (pinned to the version they started with, with their identity, trigger snapshot, retries and chain)
-- -> workflow_actions (one row per step attempt). Incoming webhooks: webhook_hooks (per-hook secret) and
-- webhook_receipts (unique per provider + receipt id). Outbound requests only go to automation_destinations an
-- administrator approved.
--
-- Domain-event triggers are taken from the outbox in the SAME transaction that records the event (a trigger on
-- outbox_events), so a committed business change and the runs it starts can never disagree.

CREATE TABLE "workflows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    -- The draft: editable, may be incomplete. Validated fully only on validate / publish.
    "definition" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "latest_version" INTEGER NOT NULL DEFAULT 0,
    "current_version_id" UUID,
    -- Denormalized from the current version so the trigger paths are a single indexed lookup.
    "trigger_type" TEXT,
    "trigger_event_type" TEXT,
    "hook_id" UUID,
    "next_fire_at" TIMESTAMPTZ(3),
    -- Run identity: the member who published the current version. Re-checked at every step.
    "run_as_membership_id" UUID,
    "created_by_membership_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "published_by_membership_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "workflow_version_id" UUID NOT NULL,
    "run_as_membership_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "trigger_type" TEXT NOT NULL,
    -- Event idempotency: one run per workflow per trigger occurrence (event id, fire time, webhook receipt).
    "trigger_key" TEXT NOT NULL,
    "trigger_event_id" UUID,
    "trigger_event_type" TEXT,
    -- Untrusted data (event payload / webhook body): only ever read through the condition and placeholder paths.
    "trigger_snapshot" JSONB NOT NULL DEFAULT '{}',
    "trigger_correlation_id" TEXT,
    -- Every change an action makes carries this as its correlation id: that is how an event caused by an
    -- automation is traced back to the run (loop prevention).
    "correlation_id" TEXT NOT NULL DEFAULT ('wfr-' || replace(gen_random_uuid()::text, '-', '')),
    "parent_run_id" UUID,
    "origin_run_id" UUID,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "chain_workflow_ids" UUID[] NOT NULL DEFAULT '{}',
    -- Action idempotency keys derive from this: a replay keeps the original's root, so completed steps are not redone.
    "idempotency_root" UUID NOT NULL DEFAULT gen_random_uuid(),
    "replay_of_run_id" UUID,
    "replayed_by_membership_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_until" TIMESTAMPTZ(3),
    "error_code" TEXT,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "step_index" INTEGER NOT NULL,
    "action_key" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "output" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "workflow_actions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "webhook_hooks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    -- AES-256-GCM sealed (AUTOMATION_SECRET_KEYS); the plaintext is shown once, at creation / rotation.
    "secret_ciphertext" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_membership_id" UUID NOT NULL,
    "rotated_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_hooks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "webhook_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "hook_id" UUID,
    "payload_sha256" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_receipts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "automation_destinations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret_ciphertext" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "approved_by_membership_id" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_destinations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "workflows_organization_id_id_key" ON "workflows"("organization_id", "id");
CREATE INDEX "workflows_org_created_idx" ON "workflows"("organization_id", "created_at", "id");
CREATE INDEX "workflows_event_trigger_idx" ON "workflows"("organization_id", "trigger_event_type") WHERE "enabled";
CREATE INDEX "workflows_timer_due_idx" ON "workflows"("next_fire_at") WHERE "enabled";
CREATE UNIQUE INDEX "workflow_versions_organization_id_id_key" ON "workflow_versions"("organization_id", "id");
CREATE UNIQUE INDEX "workflow_versions_workflow_version_key" ON "workflow_versions"("workflow_id", "version");
CREATE UNIQUE INDEX "workflow_runs_organization_id_id_key" ON "workflow_runs"("organization_id", "id");
CREATE UNIQUE INDEX "workflow_runs_trigger_key" ON "workflow_runs"("workflow_id", "trigger_key");
CREATE UNIQUE INDEX "workflow_runs_correlation_id_key" ON "workflow_runs"("correlation_id");
CREATE INDEX "workflow_runs_org_created_idx" ON "workflow_runs"("organization_id", "created_at" DESC, "id" DESC);
CREATE INDEX "workflow_runs_workflow_started_idx" ON "workflow_runs"("workflow_id", "started_at");
CREATE INDEX "workflow_runs_workflow_created_idx" ON "workflow_runs"("workflow_id", "created_at");
CREATE INDEX "workflow_runs_due_idx" ON "workflow_runs"("next_attempt_at") WHERE "status" = 'queued';
CREATE INDEX "workflow_runs_lease_idx" ON "workflow_runs"("lease_until") WHERE "status" = 'running';
CREATE UNIQUE INDEX "workflow_actions_organization_id_id_key" ON "workflow_actions"("organization_id", "id");
CREATE UNIQUE INDEX "workflow_actions_attempt_key" ON "workflow_actions"("run_id", "step_index", "attempt");
-- Action idempotency: a step that succeeded once is never executed again under the same key (replays included).
CREATE UNIQUE INDEX "workflow_actions_done_key" ON "workflow_actions"("organization_id", "idempotency_key") WHERE "status" = 'succeeded';
CREATE UNIQUE INDEX "webhook_hooks_organization_id_id_key" ON "webhook_hooks"("organization_id", "id");
CREATE UNIQUE INDEX "webhook_receipts_organization_id_id_key" ON "webhook_receipts"("organization_id", "id");
CREATE UNIQUE INDEX "webhook_receipts_provider_receipt_key" ON "webhook_receipts"("provider", "receipt_id");
CREATE UNIQUE INDEX "automation_destinations_organization_id_id_key" ON "automation_destinations"("organization_id", "id");

ALTER TABLE "workflows" ADD CONSTRAINT "workflows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_run_as_fkey" FOREIGN KEY ("organization_id", "run_as_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_hook_fkey" FOREIGN KEY ("organization_id", "hook_id") REFERENCES "webhook_hooks"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_fkey" FOREIGN KEY ("organization_id", "workflow_id") REFERENCES "workflows"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_publisher_fkey" FOREIGN KEY ("organization_id", "published_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_current_version_fkey" FOREIGN KEY ("organization_id", "current_version_id") REFERENCES "workflow_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_workflow_fkey" FOREIGN KEY ("organization_id", "workflow_id") REFERENCES "workflows"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_version_fkey" FOREIGN KEY ("organization_id", "workflow_version_id") REFERENCES "workflow_versions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_run_as_fkey" FOREIGN KEY ("organization_id", "run_as_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_parent_fkey" FOREIGN KEY ("organization_id", "parent_run_id") REFERENCES "workflow_runs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_replay_fkey" FOREIGN KEY ("organization_id", "replay_of_run_id") REFERENCES "workflow_runs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "workflow_actions" ADD CONSTRAINT "workflow_actions_run_fkey" FOREIGN KEY ("organization_id", "run_id") REFERENCES "workflow_runs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "webhook_hooks" ADD CONSTRAINT "webhook_hooks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "webhook_hooks" ADD CONSTRAINT "webhook_hooks_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "webhook_receipts" ADD CONSTRAINT "webhook_receipts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "webhook_receipts" ADD CONSTRAINT "webhook_receipts_hook_fkey" FOREIGN KEY ("organization_id", "hook_id") REFERENCES "webhook_hooks"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "automation_destinations" ADD CONSTRAINT "automation_destinations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "automation_destinations" ADD CONSTRAINT "automation_destinations_approver_fkey" FOREIGN KEY ("organization_id", "approved_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "workflows"
  ADD CONSTRAINT "workflows_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "workflows_trigger_type_known" CHECK ("trigger_type" IS NULL OR "trigger_type" IN ('event', 'schedule', 'at', 'webhook')),
  ADD CONSTRAINT "workflows_enabled_needs_version" CHECK (NOT "enabled" OR ("current_version_id" IS NOT NULL AND "run_as_membership_id" IS NOT NULL)),
  ADD CONSTRAINT "workflows_version_positive" CHECK ("version" >= 1);
ALTER TABLE "workflow_versions"
  ADD CONSTRAINT "workflow_versions_version_positive" CHECK ("version" >= 1);
ALTER TABLE "workflow_runs"
  ADD CONSTRAINT "workflow_runs_status_known" CHECK ("status" IN ('queued', 'running', 'succeeded', 'skipped', 'failed', 'blocked', 'cancelled')),
  ADD CONSTRAINT "workflow_runs_trigger_type_known" CHECK ("trigger_type" IN ('event', 'schedule', 'at', 'webhook', 'replay', 'intake_capped')),
  ADD CONSTRAINT "workflow_runs_attempts_bounded" CHECK ("attempts" >= 0 AND "max_attempts" BETWEEN 1 AND 10 AND "attempts" <= "max_attempts"),
  ADD CONSTRAINT "workflow_runs_depth_nonneg" CHECK ("depth" >= 0);
ALTER TABLE "workflow_actions"
  ADD CONSTRAINT "workflow_actions_status_known" CHECK ("status" IN ('running', 'succeeded', 'failed', 'denied', 'skipped'));
ALTER TABLE "webhook_hooks"
  ADD CONSTRAINT "webhook_hooks_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120);
ALTER TABLE "webhook_receipts"
  ADD CONSTRAINT "webhook_receipts_provider_known" CHECK ("provider" ~ '^[a-z][a-z0-9_]{1,31}$');
ALTER TABLE "automation_destinations"
  ADD CONSTRAINT "automation_destinations_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "automation_destinations_url_scheme" CHECK ("url" ~ '^https?://');

CREATE TRIGGER "workflows_bump_version" BEFORE UPDATE ON "workflows"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "workflow_runs_bump_version" BEFORE UPDATE ON "workflow_runs"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "webhook_hooks_bump_version" BEFORE UPDATE ON "webhook_hooks"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "automation_destinations_bump_version" BEFORE UPDATE ON "automation_destinations"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row level security: every table is tenant-isolated, FORCE so the owner role is bound too.
ALTER TABLE "workflows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workflows" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "workflows" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "workflow_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workflow_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "workflow_versions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "workflow_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workflow_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "workflow_runs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "workflow_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workflow_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "workflow_actions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "webhook_hooks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_hooks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "webhook_hooks" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "webhook_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "webhook_receipts" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "automation_destinations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "automation_destinations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "automation_destinations" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------------------------------------------
-- Grants. plan_app: the API (definitions, publishing, run execution, hooks, receipts). plan_worker: the timer
-- scheduler only (reads due workflows, records the run, advances the schedule). Versions, receipts and step rows are
-- never updated or deleted; nothing is deleted at all (workflows are archived, hooks disabled).
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON "workflows", "workflow_versions", "workflow_runs", "workflow_actions", "webhook_hooks",
  "webhook_receipts", "automation_destinations" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "workflows" TO plan_app;
GRANT SELECT, INSERT ON "workflow_versions" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "workflow_runs" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "workflow_actions" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "webhook_hooks" TO plan_app;
GRANT SELECT, INSERT ON "webhook_receipts" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "automation_destinations" TO plan_app;

GRANT SELECT ("id", "organization_id", "enabled", "trigger_type", "next_fire_at", "current_version_id",
              "run_as_membership_id", "archived_at") ON "workflows" TO plan_worker;
GRANT UPDATE ("next_fire_at", "version", "updated_at") ON "workflows" TO plan_worker;
GRANT SELECT ("id", "organization_id", "workflow_id", "definition") ON "workflow_versions" TO plan_worker;
GRANT SELECT ("id", "organization_id", "workflow_id", "trigger_key") ON "workflow_runs" TO plan_worker;
GRANT INSERT ("organization_id", "workflow_id", "workflow_version_id", "run_as_membership_id", "trigger_type",
              "trigger_key", "trigger_snapshot") ON "workflow_runs" TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Domain-event intake: a run per enabled event workflow, recorded in the transaction that wrote the outbox event.
-- An event written by an automation carries the run's correlation id: the new run records its parent, the chain of
-- workflows above it and its depth, and the executor refuses loops and over-deep chains.
-- Intake volume cap: a workflow records about 60 runs per minute from events (twice the execution rate limit of
-- 30 / minute, ENGINE_LIMITS.maxIntakePerMinute; a soft bound, concurrent transactions are not serialized). A burst
-- beyond that (a bulk update of thousands of tasks) is not recorded as runs, so it can neither flood the run table nor
-- drown real failures in the failed-run queue. It is never silent: the dropped runs are counted on ONE marker run per
-- workflow and minute (plan_automation_intake_capped), blocked INTAKE_CAPPED in the failed-run queue, and the
-- executor reports them as plan_automation_runs_total{status="intake_capped"}.
-- The function reads and writes ONLY rows of the event's own organization (policy automation_intake, keyed on the
-- event's organization id, open only while the function runs).
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY automation_intake ON "workflows"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING ("organization_id"::text = current_setting('app.automation_intake', true));
CREATE POLICY automation_intake ON "workflow_runs"
  AS PERMISSIVE FOR ALL
  TO plan_migrator
  USING ("organization_id"::text = current_setting('app.automation_intake', true))
  WITH CHECK ("organization_id"::text = current_setting('app.automation_intake', true));

-- The marker of runs dropped by the intake cap: one run per workflow and minute (trigger key intake_capped:<minute>),
-- queued so the runner settles it as blocked INTAKE_CAPPED and reports the newly dropped count ("unreported").
-- Invoker rights: called by the intake trigger (its policy) and by the API's webhook intake (tenant context).
CREATE FUNCTION "plan_automation_intake_capped"(
  p_org uuid, p_workflow uuid, p_version uuid, p_run_as uuid, p_event_type text, p_now timestamptz)
  RETURNS void
  LANGUAGE sql
  SET search_path = public, pg_temp
AS $$
  INSERT INTO public."workflow_runs" (
    "organization_id", "workflow_id", "workflow_version_id", "run_as_membership_id", "trigger_type", "trigger_key",
    "trigger_event_type", "trigger_snapshot", "status", "next_attempt_at")
  VALUES (
    p_org, p_workflow, p_version, p_run_as, 'intake_capped',
    'intake_capped:' || to_char(date_trunc('minute', p_now AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI"Z"'),
    p_event_type,
    jsonb_build_object('eventType', p_event_type, 'dropped', 1, 'unreported', 1,
                       'window', to_char(date_trunc('minute', p_now AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI"Z"')),
    'queued', p_now)
  ON CONFLICT ("workflow_id", "trigger_key") DO UPDATE SET
    "trigger_snapshot" = "workflow_runs"."trigger_snapshot"
      || jsonb_build_object(
           'dropped', COALESCE(("workflow_runs"."trigger_snapshot" ->> 'dropped')::int, 0) + 1,
           'unreported', COALESCE(("workflow_runs"."trigger_snapshot" ->> 'unreported')::int, 0) + 1),
    "status" = 'queued',
    "lease_until" = NULL,
    "next_attempt_at" = p_now;
$$;
REVOKE ALL ON FUNCTION "plan_automation_intake_capped"(uuid, uuid, uuid, uuid, text, timestamptz) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_automation_intake_capped"(uuid, uuid, uuid, uuid, text, timestamptz) TO plan_app;

CREATE FUNCTION "plan_automation_event_intake"()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  w record;
  p_id uuid;
  p_workflow uuid;
  p_depth integer;
  p_origin uuid;
  p_chain uuid[];
BEGIN
  PERFORM set_config('app.automation_intake', NEW."organization_id"::text, true);
  IF EXISTS (
    SELECT 1 FROM public."workflows" f
     WHERE f."organization_id" = NEW."organization_id" AND f."enabled" AND f."trigger_type" = 'event'
       AND f."trigger_event_type" = NEW."event_type"
  ) THEN
    IF NEW."correlation_id" LIKE 'wfr-%' THEN
      SELECT r."id", r."workflow_id", r."depth", r."origin_run_id", r."chain_workflow_ids"
        INTO p_id, p_workflow, p_depth, p_origin, p_chain
        FROM public."workflow_runs" r
       WHERE r."organization_id" = NEW."organization_id" AND r."correlation_id" = NEW."correlation_id";
    END IF;
    FOR w IN
      SELECT f."id", f."current_version_id", f."run_as_membership_id"
        FROM public."workflows" f
       WHERE f."organization_id" = NEW."organization_id" AND f."enabled" AND f."trigger_type" = 'event'
         AND f."trigger_event_type" = NEW."event_type"
    LOOP
      IF (
        SELECT count(*) FROM public."workflow_runs" r
         WHERE r."workflow_id" = w."id" AND r."created_at" > now() - interval '1 minute'
           AND r."trigger_type" <> 'intake_capped'
      ) >= 60 THEN
        PERFORM public."plan_automation_intake_capped"(
          NEW."organization_id", w."id", w."current_version_id", w."run_as_membership_id", NEW."event_type", now());
        CONTINUE;
      END IF;
      INSERT INTO public."workflow_runs" (
        "organization_id", "workflow_id", "workflow_version_id", "run_as_membership_id", "trigger_type",
        "trigger_key", "trigger_event_id", "trigger_event_type", "trigger_snapshot", "trigger_correlation_id",
        "parent_run_id", "origin_run_id", "depth", "chain_workflow_ids")
      VALUES (
        NEW."organization_id", w."id", w."current_version_id", w."run_as_membership_id", 'event',
        'event:' || NEW."id"::text, NEW."id", NEW."event_type",
        jsonb_build_object('eventId', NEW."id", 'eventType', NEW."event_type", 'resourceId', NEW."resource_id",
                           'occurredAt', NEW."created_at", 'payload', NEW."payload"),
        NEW."correlation_id",
        p_id, COALESCE(p_origin, p_id), CASE WHEN p_id IS NULL THEN 0 ELSE p_depth + 1 END,
        CASE WHEN p_id IS NULL THEN '{}'::uuid[] ELSE p_chain || p_workflow END)
      ON CONFLICT ("workflow_id", "trigger_key") DO NOTHING;
    END LOOP;
  END IF;
  PERFORM set_config('app.automation_intake', '', true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "plan_automation_event_intake"() FROM PUBLIC, plan_app, plan_worker;

CREATE TRIGGER "outbox_events_automation_intake" AFTER INSERT ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION "plan_automation_event_intake"();

-- Cross-tenant discovery of runs to execute (ids only): queued and due, or running with an expired lease (the
-- executor died). Same device as the other discovery functions: a SELECT-only policy for the owner, open only
-- while the function has raised its transaction-local flag.
CREATE POLICY automation_runs_scan ON "workflow_runs"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.automation_runs', true) = 'on');

CREATE FUNCTION "plan_automation_runs_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "run_id" uuid)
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
  PERFORM set_config('app.automation_runs', 'on', true);
  RETURN QUERY
  SELECT r."organization_id", r."id"
    FROM public."workflow_runs" r
   WHERE (r."status" = 'queued' AND r."next_attempt_at" <= p_now)
      OR (r."status" = 'running' AND r."lease_until" < p_now)
   ORDER BY r."next_attempt_at", r."id"
   LIMIT p_limit;
  PERFORM set_config('app.automation_runs', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_automation_runs_due"(timestamptz, integer) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_automation_runs_due"(timestamptz, integer) TO plan_app;

-- Cross-tenant discovery of due timers (schedule / one-shot workflows), for the worker's scheduler.
CREATE POLICY automation_timers_scan ON "workflows"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.automation_timers', true) = 'on');

CREATE FUNCTION "plan_automation_timers_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "workflow_id" uuid)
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
  PERFORM set_config('app.automation_timers', 'on', true);
  RETURN QUERY
  SELECT f."organization_id", f."id"
    FROM public."workflows" f
   WHERE f."enabled" AND f."trigger_type" IN ('schedule', 'at') AND f."next_fire_at" <= p_now
   ORDER BY f."next_fire_at", f."id"
   LIMIT p_limit;
  PERFORM set_config('app.automation_timers', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_automation_timers_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_automation_timers_due"(timestamptz, integer) TO plan_worker;

-- An incoming webhook names only its hook id: this resolves the hook's organization (nothing else) so the request
-- can continue under that tenant's context. Unknown and disabled hooks are indistinguishable (no row).
CREATE POLICY webhook_hooks_lookup ON "webhook_hooks"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.webhook_hook_lookup', true) = 'on');

CREATE FUNCTION "plan_webhook_hook_org"(p_hook_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_org uuid;
BEGIN
  PERFORM set_config('app.webhook_hook_lookup', 'on', true);
  SELECT h."organization_id" INTO v_org FROM public."webhook_hooks" h WHERE h."id" = p_hook_id AND h."enabled";
  PERFORM set_config('app.webhook_hook_lookup', 'off', true);
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION "plan_webhook_hook_org"(uuid) FROM PUBLIC, plan_worker;
GRANT EXECUTE ON FUNCTION "plan_webhook_hook_org"(uuid) TO plan_app;
