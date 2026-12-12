-- Task 3.9: timesheets. One period per member, weekly (Monday..Sunday) or calendar monthly as the organization configures; submitting it freezes the covered time entries and
-- starts an approval request (resource type 'timesheet'). History is append-only (timesheet_events).

CREATE TABLE "timesheets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "period_kind" TEXT NOT NULL DEFAULT 'weekly',
    "status" TEXT NOT NULL DEFAULT 'open',
    -- Number of submissions so far; the approval engine freezes this revision in each request.
    "revision" INTEGER NOT NULL DEFAULT 0,
    -- Frozen at the last submission.
    "total_minutes" INTEGER NOT NULL DEFAULT 0,
    "entry_count" INTEGER NOT NULL DEFAULT 0,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_membership_id" UUID,
    "approval_request_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timesheets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "timesheet_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "timesheet_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "actor_membership_id" UUID,
    "reason" TEXT,
    "approval_request_id" UUID,
    -- What was frozen (submit) or what a correction reopened: the entries as they were.
    "snapshot" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timesheet_events_pkey" PRIMARY KEY ("id")
);

-- Organization-level choice of the period (default weekly when no row exists).
CREATE TABLE "timesheet_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "period_kind" TEXT NOT NULL DEFAULT 'weekly',
    "updated_by_membership_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timesheet_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "timesheet_settings_organization_id_id_key" ON "timesheet_settings"("organization_id", "id");
CREATE UNIQUE INDEX "timesheet_settings_organization_id_key" ON "timesheet_settings"("organization_id");
ALTER TABLE "timesheet_settings" ADD CONSTRAINT "timesheet_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheet_settings" ADD CONSTRAINT "timesheet_settings_actor_fkey" FOREIGN KEY ("organization_id", "updated_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheet_settings" ADD CONSTRAINT "timesheet_settings_kind_known" CHECK ("period_kind" IN ('weekly', 'monthly'));
CREATE TRIGGER "timesheet_settings_bump_version" BEFORE UPDATE ON "timesheet_settings"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

CREATE UNIQUE INDEX "timesheet_events_organization_id_id_key" ON "timesheet_events"("organization_id", "id");
CREATE UNIQUE INDEX "timesheets_organization_id_id_key" ON "timesheets"("organization_id", "id");
CREATE UNIQUE INDEX "timesheets_member_period_key" ON "timesheets"("organization_id", "membership_id", "period_start");
CREATE INDEX "timesheets_status_idx" ON "timesheets"("organization_id", "status", "period_start");
CREATE INDEX "timesheet_events_timesheet_idx" ON "timesheet_events"("organization_id", "timesheet_id", "created_at");

ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_decider_fkey" FOREIGN KEY ("organization_id", "decided_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheets" ADD CONSTRAINT "timesheets_request_fkey" FOREIGN KEY ("organization_id", "approval_request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheet_events" ADD CONSTRAINT "timesheet_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheet_events" ADD CONSTRAINT "timesheet_events_timesheet_fkey" FOREIGN KEY ("organization_id", "timesheet_id") REFERENCES "timesheets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "timesheet_events" ADD CONSTRAINT "timesheet_events_actor_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- A time entry points at the timesheet that froze it (MATCH SIMPLE: no timesheet, no check).
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_timesheet_fkey" FOREIGN KEY ("organization_id", "timesheet_id") REFERENCES "timesheets"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "timesheets"
  ADD CONSTRAINT "timesheets_status_known" CHECK ("status" IN ('open', 'submitted', 'changes_requested', 'rejected', 'approved', 'reopened')),
  ADD CONSTRAINT "timesheets_period_kind_known" CHECK ("period_kind" IN ('weekly', 'monthly')),
  -- weekly: Monday..Sunday; monthly: the first day to the last day of one calendar month
  ADD CONSTRAINT "timesheets_period_shape" CHECK (
    ("period_kind" = 'weekly' AND EXTRACT(ISODOW FROM "period_start") = 1 AND "period_end" = "period_start" + 6)
    OR ("period_kind" = 'monthly' AND EXTRACT(DAY FROM "period_start") = 1
        AND "period_end" = ("period_start" + INTERVAL '1 month' - INTERVAL '1 day')::date)),
  ADD CONSTRAINT "timesheets_numbers" CHECK ("revision" >= 0 AND "total_minutes" >= 0 AND "entry_count" >= 0 AND "version" >= 1),
  ADD CONSTRAINT "timesheets_submitted_shape" CHECK ("status" NOT IN ('submitted', 'approved') OR ("revision" >= 1 AND "submitted_at" IS NOT NULL)),
  ADD CONSTRAINT "timesheets_approved_shape" CHECK ("status" <> 'approved' OR "decided_at" IS NOT NULL);

ALTER TABLE "timesheet_events"
  ADD CONSTRAINT "timesheet_events_kind_known" CHECK ("kind" IN ('submitted', 'approved', 'rejected', 'changes_requested', 'withdrawn', 'cancelled', 'reopened')),
  ADD CONSTRAINT "timesheet_events_reason_length" CHECK ("reason" IS NULL OR length("reason") <= 500),
  ADD CONSTRAINT "timesheet_events_reopen_reason" CHECK ("kind" <> 'reopened' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0));

-- Identity never changes; the status only moves along the allowed edges. Approved can only be reopened (a correction).
CREATE FUNCTION "plan_timesheet_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  -- A never-submitted placeholder row may be re-cut when the organization changes its period kind.
  IF NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
     OR NEW."membership_id" IS DISTINCT FROM OLD."membership_id"
     OR (OLD."revision" > 0 AND (
          NEW."period_start" IS DISTINCT FROM OLD."period_start"
       OR NEW."period_end" IS DISTINCT FROM OLD."period_end"
       OR NEW."period_kind" IS DISTINCT FROM OLD."period_kind"))
     OR NEW."period_start" IS DISTINCT FROM OLD."period_start" THEN
    RAISE EXCEPTION 'timesheet identity is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."revision" < OLD."revision" THEN
    RAISE EXCEPTION 'timesheet revision cannot go back' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" IN ('open', 'changes_requested', 'rejected', 'reopened') AND NEW."status" = 'submitted')
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('approved', 'changes_requested', 'rejected', 'open'))
    OR (OLD."status" = 'approved' AND NEW."status" = 'reopened')) THEN
    RAISE EXCEPTION 'timesheet_transition_invalid: % -> %', OLD."status", NEW."status" USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Frozen totals only change when the timesheet is (re)submitted.
  IF NEW."status" <> 'submitted' AND NEW."revision" IS DISTINCT FROM OLD."revision" THEN
    RAISE EXCEPTION 'timesheet revision only moves on submit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "timesheets_guard" BEFORE UPDATE ON "timesheets"
  FOR EACH ROW EXECUTE FUNCTION "plan_timesheet_guard"();
CREATE TRIGGER "timesheets_bump_version" BEFORE UPDATE ON "timesheets"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- A member's submitted (or decided) periods never overlap, so switching the organization from weekly to monthly can
-- never count the same day twice. Open (never submitted or withdrawn) rows are placeholders and do not count.
CREATE FUNCTION "plan_timesheet_overlap_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."status" <> 'open' AND EXISTS (
    SELECT 1 FROM "timesheets" o
     WHERE o."organization_id" = NEW."organization_id" AND o."membership_id" = NEW."membership_id"
       AND o."id" <> NEW."id" AND o."status" <> 'open'
       AND o."period_start" <= NEW."period_end" AND o."period_end" >= NEW."period_start") THEN
    RAISE EXCEPTION 'timesheet_period_overlap: another timesheet of this member covers part of the period'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "timesheets_overlap_guard" BEFORE INSERT OR UPDATE OF "status" ON "timesheets"
  FOR EACH ROW EXECUTE FUNCTION "plan_timesheet_overlap_guard"();
REVOKE ALL ON FUNCTION "plan_timesheet_overlap_guard"() FROM PUBLIC, plan_app;

-- THE LOCK. No time entry can be inserted, changed or voided inside a submitted or approved period, whatever the caller.
-- It takes the per-member advisory lock the time service and the submit use, so a submit and a concurrent entry write
-- are strictly ordered: the entry either lands before the submit freezes the week or is refused after.
-- Linking an entry to its timesheet (only timesheet_id changes) is the one change allowed.
CREATE FUNCTION "plan_time_entry_period_lock"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_locked text;
  v_sheet record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('plan:time:' || NEW."organization_id"::text || ':' || NEW."membership_id"::text, 0));
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'timesheet_id' - 'version' - 'updated_at')
       = (to_jsonb(OLD) - 'timesheet_id' - 'version' - 'updated_at') THEN
    -- Only the link changes. Allowed: unset -> a SUBMITTED timesheet of the same member (the submit freezing the entry),
    -- and linked -> unset once that timesheet is no longer submitted or approved (withdrawal, decision, reopen).
    IF NEW."timesheet_id" IS NOT DISTINCT FROM OLD."timesheet_id" THEN
      RETURN NEW;
    END IF;
    IF OLD."timesheet_id" IS NULL THEN
      SELECT "membership_id", "status" INTO v_sheet FROM "timesheets"
       WHERE "organization_id" = NEW."organization_id" AND "id" = NEW."timesheet_id";
      IF NOT FOUND OR v_sheet."status" <> 'submitted' OR v_sheet."membership_id" <> NEW."membership_id" THEN
        RAISE EXCEPTION 'timesheet_period_locked: an entry can only be linked to a submitted timesheet of its owner'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW."timesheet_id" IS NOT NULL THEN
      RAISE EXCEPTION 'timesheet_period_locked: a frozen entry cannot be moved to another timesheet'
        USING ERRCODE = 'integrity_constraint_violation';
    ELSIF EXISTS (SELECT 1 FROM "timesheets" t
                   WHERE t."organization_id" = OLD."organization_id" AND t."id" = OLD."timesheet_id"
                     AND t."status" IN ('submitted', 'approved')) THEN
      RAISE EXCEPTION 'timesheet_period_locked: an entry of a submitted or approved timesheet cannot be released'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT "status" INTO v_locked FROM "timesheets"
   WHERE "organization_id" = NEW."organization_id" AND "membership_id" = NEW."membership_id"
     AND "period_start" <= NEW."work_date" AND "period_end" >= NEW."work_date"
     AND "status" IN ('submitted', 'approved');
  IF NOT FOUND AND TG_OP = 'UPDATE' AND OLD."work_date" IS DISTINCT FROM NEW."work_date" THEN
    SELECT "status" INTO v_locked FROM "timesheets"
     WHERE "organization_id" = OLD."organization_id" AND "membership_id" = OLD."membership_id"
       AND "period_start" <= OLD."work_date" AND "period_end" >= OLD."work_date"
       AND "status" IN ('submitted', 'approved');
  END IF;
  IF v_locked IS NOT NULL THEN
    RAISE EXCEPTION 'timesheet_period_locked: the period is % and its time entries cannot change', v_locked
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "time_entries_period_lock" BEFORE INSERT OR UPDATE ON "time_entries"
  FOR EACH ROW EXECUTE FUNCTION "plan_time_entry_period_lock"();

REVOKE ALL ON FUNCTION "plan_timesheet_guard"() FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_time_entry_period_lock"() FROM PUBLIC, plan_app;

ALTER TABLE "timesheets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timesheets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "timesheets"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "timesheet_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timesheet_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "timesheet_events"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE "timesheet_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timesheet_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "timesheet_settings"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: timesheets are never deleted, events are append-only.
REVOKE ALL ON "timesheets", "timesheet_events", "timesheet_settings" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "timesheet_settings" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "timesheets" TO plan_app;
GRANT SELECT, INSERT ON "timesheet_events" TO plan_app;
