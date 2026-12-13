-- Task 3.10: capacity and workload. Work schedules (weekly shifts in an IANA zone), their dated assignment to members,
-- holidays, approved leave and dated allocations. All amounts are whole minutes; all dates are tenant calendar days.

CREATE TABLE "work_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "time_zone" TEXT NOT NULL,
    -- [{ weekday: 1..7 (ISO, Monday = 1), startMinute, endMinute, breakMinutes }]; endMinute > 1440 crosses midnight.
    "days" JSONB NOT NULL DEFAULT '[]',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_schedules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "schedule_assignments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "holidays" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    -- NULL = the whole organization; otherwise only members on that schedule.
    "schedule_id" UUID,
    "holiday_date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "leave_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    -- NULL = whole days; otherwise this many minutes are lost on each scheduled day in the range.
    "minutes_per_day" INTEGER,
    "note" TEXT,
    -- pending (a member's request awaiting the approval engine), approved (counts), rejected, cancelled.
    "status" TEXT NOT NULL DEFAULT 'approved',
    -- requested = asked by the member; recorded = entered directly by a manager (approved at once, audited).
    "source" TEXT NOT NULL DEFAULT 'recorded',
    "approval_request_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "unit" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "note" TEXT,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allocations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "work_schedules_organization_id_id_key" ON "work_schedules"("organization_id", "id");
CREATE UNIQUE INDEX "work_schedules_name_key" ON "work_schedules"("organization_id", lower("name"));
-- At most one default schedule per organization.
CREATE UNIQUE INDEX "work_schedules_one_default" ON "work_schedules"("organization_id") WHERE "is_default";
CREATE UNIQUE INDEX "schedule_assignments_organization_id_id_key" ON "schedule_assignments"("organization_id", "id");
CREATE UNIQUE INDEX "schedule_assignments_member_from_key" ON "schedule_assignments"("organization_id", "membership_id", "effective_from");
CREATE INDEX "schedule_assignments_schedule_idx" ON "schedule_assignments"("organization_id", "schedule_id");
CREATE UNIQUE INDEX "holidays_organization_id_id_key" ON "holidays"("organization_id", "id");
CREATE UNIQUE INDEX "holidays_org_day_key" ON "holidays"("organization_id", "holiday_date") WHERE "schedule_id" IS NULL;
CREATE UNIQUE INDEX "holidays_schedule_day_key" ON "holidays"("organization_id", "schedule_id", "holiday_date") WHERE "schedule_id" IS NOT NULL;
CREATE INDEX "holidays_date_idx" ON "holidays"("organization_id", "holiday_date");
CREATE UNIQUE INDEX "leave_entries_organization_id_id_key" ON "leave_entries"("organization_id", "id");
CREATE INDEX "leave_entries_member_range_idx" ON "leave_entries"("organization_id", "membership_id", "start_date", "end_date");
CREATE UNIQUE INDEX "allocations_organization_id_id_key" ON "allocations"("organization_id", "id");
CREATE INDEX "allocations_member_range_idx" ON "allocations"("organization_id", "membership_id", "start_date", "end_date");
CREATE INDEX "allocations_project_idx" ON "allocations"("organization_id", "project_id");

ALTER TABLE "work_schedules" ADD CONSTRAINT "work_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "schedule_assignments" ADD CONSTRAINT "schedule_assignments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "schedule_assignments" ADD CONSTRAINT "schedule_assignments_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "schedule_assignments" ADD CONSTRAINT "schedule_assignments_schedule_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "work_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "schedule_assignments" ADD CONSTRAINT "schedule_assignments_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_schedule_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "work_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "leave_entries" ADD CONSTRAINT "leave_entries_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "work_schedules"
  ADD CONSTRAINT "work_schedules_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  ADD CONSTRAINT "work_schedules_zone_not_blank" CHECK (length(btrim("time_zone")) > 0),
  ADD CONSTRAINT "work_schedules_days_shape" CHECK (jsonb_typeof("days") = 'array' AND jsonb_array_length("days") <= 7),
  ADD CONSTRAINT "work_schedules_version_positive" CHECK ("version" >= 1);
ALTER TABLE "holidays"
  ADD CONSTRAINT "holidays_name_length" CHECK (length(btrim("name")) BETWEEN 1 AND 120);
ALTER TABLE "leave_entries"
  ADD CONSTRAINT "leave_entries_kind_known" CHECK ("kind" IN ('annual', 'sick', 'unpaid', 'other')),
  ADD CONSTRAINT "leave_entries_status_known" CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled')),
  ADD CONSTRAINT "leave_entries_source_known" CHECK ("source" IN ('requested', 'recorded')),
  ADD CONSTRAINT "leave_entries_recorded_shape" CHECK ("source" <> 'recorded' OR "status" IN ('approved', 'cancelled')),
  ADD CONSTRAINT "leave_entries_range_ordered" CHECK ("end_date" >= "start_date" AND "end_date" - "start_date" <= 366),
  ADD CONSTRAINT "leave_entries_minutes_range" CHECK ("minutes_per_day" IS NULL OR "minutes_per_day" BETWEEN 1 AND 1440),
  ADD CONSTRAINT "leave_entries_note_length" CHECK ("note" IS NULL OR length("note") <= 500),
  ADD CONSTRAINT "leave_entries_version_positive" CHECK ("version" >= 1);
ALTER TABLE "allocations"
  ADD CONSTRAINT "allocations_unit_known" CHECK ("unit" IN ('minutes_per_week', 'percent')),
  ADD CONSTRAINT "allocations_range_ordered" CHECK ("end_date" >= "start_date" AND "end_date" - "start_date" <= 1830),
  ADD CONSTRAINT "allocations_amount_range" CHECK (("unit" = 'percent' AND "amount" BETWEEN 1 AND 100) OR ("unit" = 'minutes_per_week' AND "amount" BETWEEN 1 AND 10080)),
  ADD CONSTRAINT "allocations_note_length" CHECK ("note" IS NULL OR length("note") <= 500),
  ADD CONSTRAINT "allocations_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "work_schedules_bump_version" BEFORE UPDATE ON "work_schedules"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "leave_entries_bump_version" BEFORE UPDATE ON "leave_entries"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "allocations_bump_version" BEFORE UPDATE ON "allocations"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

ALTER TABLE "work_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "work_schedules"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "schedule_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "schedule_assignments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "schedule_assignments"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "holidays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "holidays" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "holidays"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "leave_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "leave_entries"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "allocations"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants (plan_worker gets nothing: no background job touches capacity data).
REVOKE ALL ON "work_schedules", "schedule_assignments", "holidays", "leave_entries", "allocations" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "work_schedules" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "schedule_assignments" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "holidays" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "leave_entries" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "allocations" TO plan_app;
