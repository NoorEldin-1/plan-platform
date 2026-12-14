-- Fix wave 2 (task C): the daily summary. The organization's "daily summary hour" setting (tenant_settings.
-- notification_digest_hour, default 8) decides when the worker sends each person a summary of their day, on the
-- organization's own clock (organizations.time_zone). One ledger row per organization and local day makes a run
-- happen once however many workers there are and however often the worker restarts.
--
-- Same model as the other background jobs: plan_worker has NO blanket access. It gets ONE cross-tenant discovery
-- function (which organizations are due today: ids and a date, no content) and the narrowest per-tenant privileges
-- for the run itself, used inside an ordinary tenant transaction under the normal tenant_isolation policies.

CREATE TABLE "daily_summary_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "recipients" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_summary_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "daily_summary_runs_organization_id_id_key" ON "daily_summary_runs"("organization_id", "id");
-- The claim: the first worker to insert the day's row owns the run.
CREATE UNIQUE INDEX "daily_summary_runs_org_day_key" ON "daily_summary_runs"("organization_id", "local_date");

ALTER TABLE "daily_summary_runs" ADD CONSTRAINT "daily_summary_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "daily_summary_runs" ADD CONSTRAINT "daily_summary_runs_recipients_check" CHECK ("recipients" >= 0);

ALTER TABLE "daily_summary_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "daily_summary_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "daily_summary_runs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The worker claims a day (INSERT), records how many people it told (UPDATE of that one column) and reads the ledger.
-- The API never touches it, and nobody deletes a ledger row.
REVOKE ALL ON "daily_summary_runs" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "daily_summary_runs" TO plan_worker;
GRANT UPDATE ("recipients") ON "daily_summary_runs" TO plan_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Cross-tenant discovery: organizations whose local clock has reached their summary hour and that have not been
-- summarized for their local day. Same device as plan_report_schedules_due: SELECT-only policies for the table owner,
-- open only while the function has raised a transaction-local flag. plan_app / plan_worker never match them.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY daily_summary_scan ON "organizations"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.daily_summary', true) = 'on');

CREATE POLICY daily_summary_scan ON "tenant_settings"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.daily_summary', true) = 'on');

CREATE POLICY daily_summary_scan ON "daily_summary_runs"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.daily_summary', true) = 'on');

CREATE FUNCTION "plan_daily_summary_due"(p_now timestamptz, p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "local_date" date)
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

  PERFORM set_config('app.daily_summary', 'on', true);

  RETURN QUERY
  SELECT o."id", (p_now AT TIME ZONE o."time_zone")::date
    FROM public."organizations" o
    LEFT JOIN public."tenant_settings" s ON s."organization_id" = o."id"
   WHERE o."status" = 'active'
     -- a time zone the database does not know is skipped instead of failing the scan for everybody
     AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z."name" = o."time_zone")
     AND extract(hour FROM (p_now AT TIME ZONE o."time_zone")) >= COALESCE(s."notification_digest_hour", 8)
     AND NOT EXISTS (
       SELECT 1 FROM public."daily_summary_runs" r
        WHERE r."organization_id" = o."id" AND r."local_date" = (p_now AT TIME ZONE o."time_zone")::date
     )
   ORDER BY o."id"
   LIMIT p_limit;

  PERFORM set_config('app.daily_summary', 'off', true);
END
$$;

REVOKE ALL ON FUNCTION "plan_daily_summary_due"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_daily_summary_due"(timestamptz, integer) TO plan_worker;

-- What the run reads for one organization: who has what assigned. Column-level and SELECT only.
GRANT SELECT ("organization_id", "task_id", "membership_id") ON "task_assignees" TO plan_worker;
