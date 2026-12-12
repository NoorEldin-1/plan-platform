-- Task 3.12: reports and exports. export_jobs (asynchronous exports; the file lives in the object store, access is
-- re-checked at download), report_schedules (+ recipients, + a run ledger). The worker generates exports and runs
-- schedules under plan_worker, so it gets the narrowest column-level read access to the data a report reads.

CREATE TABLE "export_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "requested_by_membership_id" UUID NOT NULL,
    "report_type" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    -- Projects whose figures are IN the file. Download is refused when the owner lost access to any of them.
    "scope_project_ids" UUID[] NOT NULL DEFAULT '{}',
    "row_count" INTEGER,
    "size_bytes" BIGINT,
    "sha256" TEXT,
    "storage_key" TEXT,
    "file_name" TEXT,
    "error_code" TEXT,
    "schedule_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "report_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "owner_membership_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "report_type" TEXT NOT NULL,
    -- Filters + a RELATIVE window ("last_7_days", ...): the period is resolved at each run, in the tenant zone.
    "params" JSONB NOT NULL,
    "cadence" TEXT NOT NULL,
    "hour" SMALLINT NOT NULL DEFAULT 8,
    "weekday" SMALLINT,
    "day_of_month" SMALLINT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ(3) NOT NULL,
    "last_run_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "report_schedule_recipients" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_schedule_recipients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "report_schedule_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "recipient_membership_id" UUID NOT NULL,
    "run_at" TIMESTAMPTZ(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "export_job_id" UUID,
    -- Lease: set when a worker takes the run (first claim or recovery); a pending run whose lease is old is stale.
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_schedule_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "export_jobs_organization_id_id_key" ON "export_jobs"("organization_id", "id");
CREATE INDEX "export_jobs_requester_idx" ON "export_jobs"("organization_id", "requested_by_membership_id", "requested_at" DESC);
CREATE UNIQUE INDEX "report_schedules_organization_id_id_key" ON "report_schedules"("organization_id", "id");
CREATE INDEX "report_schedules_due_idx" ON "report_schedules"("next_run_at") WHERE "active";
CREATE INDEX "report_schedules_owner_idx" ON "report_schedules"("organization_id", "owner_membership_id");
CREATE UNIQUE INDEX "report_schedule_recipients_organization_id_id_key" ON "report_schedule_recipients"("organization_id", "id");
CREATE UNIQUE INDEX "report_schedule_runs_organization_id_id_key" ON "report_schedule_runs"("organization_id", "id");
CREATE UNIQUE INDEX "report_schedule_recipients_key" ON "report_schedule_recipients"("schedule_id", "membership_id");
CREATE INDEX "report_schedule_recipients_org_idx" ON "report_schedule_recipients"("organization_id", "schedule_id");
-- One outcome per recipient per scheduled instant: a re-run of the same instant cannot deliver twice.
CREATE UNIQUE INDEX "report_schedule_runs_key" ON "report_schedule_runs"("schedule_id", "run_at", "recipient_membership_id");
CREATE INDEX "report_schedule_runs_org_idx" ON "report_schedule_runs"("organization_id", "schedule_id", "run_at" DESC);

ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_requester_fkey" FOREIGN KEY ("organization_id", "requested_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_schedule_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedule_runs" ADD CONSTRAINT "report_schedule_runs_schedule_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedule_runs" ADD CONSTRAINT "report_schedule_runs_member_fkey" FOREIGN KEY ("organization_id", "recipient_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_schedule_runs" ADD CONSTRAINT "report_schedule_runs_job_fkey" FOREIGN KEY ("organization_id", "export_job_id") REFERENCES "export_jobs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "export_jobs"
  ADD CONSTRAINT "export_jobs_format_known" CHECK ("format" IN ('csv')),
  ADD CONSTRAINT "export_jobs_status_known" CHECK ("status" IN ('queued', 'running', 'completed', 'failed', 'denied')),
  ADD CONSTRAINT "export_jobs_type_not_blank" CHECK (length(btrim("report_type")) > 0),
  ADD CONSTRAINT "export_jobs_completed_shape" CHECK ("status" <> 'completed' OR ("storage_key" IS NOT NULL AND "size_bytes" IS NOT NULL AND "sha256" IS NOT NULL AND "expires_at" IS NOT NULL AND "completed_at" IS NOT NULL)),
  ADD CONSTRAINT "export_jobs_attempts_nonneg" CHECK ("attempts" >= 0);

ALTER TABLE "report_schedules"
  ADD CONSTRAINT "report_schedules_cadence_known" CHECK ("cadence" IN ('daily', 'weekly', 'monthly')),
  ADD CONSTRAINT "report_schedules_hour_range" CHECK ("hour" BETWEEN 0 AND 23),
  ADD CONSTRAINT "report_schedules_weekday_range" CHECK ("weekday" IS NULL OR "weekday" BETWEEN 1 AND 7),
  -- 1-28: every month has these days, so "monthly" never skips a month.
  ADD CONSTRAINT "report_schedules_dom_range" CHECK ("day_of_month" IS NULL OR "day_of_month" BETWEEN 1 AND 28),
  ADD CONSTRAINT "report_schedules_cadence_shape" CHECK (
    ("cadence" = 'daily' AND "weekday" IS NULL AND "day_of_month" IS NULL)
    OR ("cadence" = 'weekly' AND "weekday" IS NOT NULL AND "day_of_month" IS NULL)
    OR ("cadence" = 'monthly' AND "weekday" IS NULL AND "day_of_month" IS NOT NULL)),
  ADD CONSTRAINT "report_schedules_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "report_schedules_version_positive" CHECK ("version" >= 1);

ALTER TABLE "report_schedule_runs"
  ADD CONSTRAINT "report_schedule_runs_outcome_known" CHECK ("outcome" IN ('pending', 'delivered', 'denied', 'failed'));

CREATE TRIGGER "report_schedules_bump_version" BEFORE UPDATE ON "report_schedules"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "export_jobs_bump_version" BEFORE UPDATE ON "export_jobs"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row level security: every table is tenant-isolated, FORCE so the owner role is bound too.
ALTER TABLE "export_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "export_jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "export_jobs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_schedules" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_schedule_recipients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_schedule_recipients" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_schedule_recipients" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "report_schedule_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_schedule_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_schedule_runs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------------------------------------------
-- Grants. plan_app: requests an export, manages schedules, reads the run ledger. plan_worker: finishes exports,
-- advances schedules and writes the ledger. Nobody deletes exports or the ledger.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON "export_jobs", "report_schedules", "report_schedule_recipients", "report_schedule_runs" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "export_jobs" TO plan_app;
-- A schedule is deactivated, never deleted (its run ledger stays).
GRANT SELECT, INSERT, UPDATE ON "report_schedules" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "report_schedule_recipients" TO plan_app;
GRANT SELECT ON "report_schedule_runs" TO plan_app;

GRANT SELECT, INSERT, UPDATE ON "export_jobs" TO plan_worker;
GRANT SELECT ON "report_schedules", "report_schedule_recipients" TO plan_worker;
GRANT UPDATE ("next_run_at", "last_run_at", "version", "updated_at") ON "report_schedules" TO plan_worker;
-- A run first records every recipient as pending (the claim), then settles each one.
GRANT SELECT, INSERT ON "report_schedule_runs" TO plan_worker;
GRANT UPDATE ("outcome", "reason", "export_job_id", "claimed_at", "attempts") ON "report_schedule_runs" TO plan_worker;

-- Cross-tenant discovery of STALE runs (pending, lease older than p_before): same device as the due scan.
CREATE POLICY report_schedule_runs_scan ON "report_schedule_runs"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.report_runs', true) = 'on');

CREATE FUNCTION "plan_report_runs_stale"(p_before timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "run_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_before IS NULL THEN
    RAISE EXCEPTION 'p_before is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.report_runs', 'on', true);
  RETURN QUERY
  SELECT r."organization_id", r."id"
    FROM public."report_schedule_runs" r
   WHERE r."outcome" = 'pending' AND r."claimed_at" < p_before
   ORDER BY r."claimed_at", r."id"
   LIMIT p_limit;
  PERFORM set_config('app.report_runs', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_report_runs_stale"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_report_runs_stale"(timestamptz, integer) TO plan_worker;

-- Cross-tenant discovery of schedules that are due (ids only). Same device as plan_approval_timers_due: a SELECT-only
-- policy for the table owner that is open only while the function has raised a transaction-local flag.
CREATE POLICY report_schedules_scan ON "report_schedules"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.report_schedules', true) = 'on');

CREATE FUNCTION "plan_report_schedules_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "schedule_id" uuid)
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
  PERFORM set_config('app.report_schedules', 'on', true);
  RETURN QUERY
  SELECT s."organization_id", s."id"
    FROM public."report_schedules" s
   WHERE s."active" AND s."next_run_at" <= p_now
   ORDER BY s."next_run_at", s."id"
   LIMIT p_limit;
  PERFORM set_config('app.report_schedules', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_report_schedules_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_report_schedules_due"(timestamptz, integer) TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- What a report reads, for plan_worker (it builds the recipient's permissions and runs the same queries as the API).
-- Column-level and SELECT only; every statement still runs inside one tenant transaction under RLS.
-- ---------------------------------------------------------------------------------------------------------------
GRANT SELECT ("id", "time_zone", "status") ON "organizations" TO plan_worker;
GRANT SELECT ("user_id") ON "memberships" TO plan_worker;
GRANT SELECT ("name", "is_system") ON "roles" TO plan_worker;
GRANT SELECT ("organization_id", "role_id", "permission_id") ON "role_permissions" TO plan_worker;
GRANT SELECT ("id", "key") ON "permissions" TO plan_worker;
GRANT SELECT ("id", "organization_id", "code", "title", "title_ar", "status", "workspace_id", "department_id",
              "owner_membership_id", "visibility", "target_date") ON "projects" TO plan_worker;
GRANT SELECT ("id", "organization_id", "project_id", "membership_id") ON "project_members" TO plan_worker;
GRANT SELECT ("id", "organization_id", "project_id", "status", "due_date", "completed_at", "created_at",
              "deleted_at", "estimate_minutes", "actual_minutes") ON "tasks" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "task_id", "to_status", "created_at") ON "task_status_history" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "currency") ON "project_budget_settings" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "planned") ON "budget_lines" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "amount", "incurred_on") ON "budget_expenses" TO plan_worker;
GRANT SELECT ("organization_id", "project_id", "status", "started_at", "work_date", "duration_minutes") ON "time_entries" TO plan_worker;

-- Campaign reports (brand filter): the worker evaluates the studio's own visibility rule for the recipient.
GRANT SELECT ("id", "organization_id", "name") ON "brands" TO plan_worker;
GRANT SELECT ("id", "organization_id", "brand_id", "name", "status", "start_date", "end_date", "currency", "budget")
  ON "campaigns" TO plan_worker;
GRANT SELECT ("organization_id", "brand_id", "membership_id") ON "brand_members" TO plan_worker;
