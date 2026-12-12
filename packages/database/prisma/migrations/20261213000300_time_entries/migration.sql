-- Task 3.8: time tracking. One row per captured interval (timer or manual entry); every correction and void is an
-- append-only revision, the original captured values stay on the row (original_*, immutable).

CREATE TABLE "time_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "duration_minutes" INTEGER,
    "work_date" DATE NOT NULL,
    "time_zone" TEXT NOT NULL,
    "note" TEXT,
    -- A timer left running past a day keeps its real duration and is flagged for the member to review.
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "original_started_at" TIMESTAMPTZ(3),
    "original_ended_at" TIMESTAMPTZ(3),
    "original_duration_minutes" INTEGER,
    -- Link to the covering timesheet (task 3.9); a linked entry is locked for standard edits.
    "timesheet_id" UUID,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "time_entry_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "reason" TEXT,
    "actor_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_entry_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "time_entry_revisions_organization_id_id_key" ON "time_entry_revisions"("organization_id", "id");
CREATE UNIQUE INDEX "time_entries_organization_id_id_key" ON "time_entries"("organization_id", "id");
-- At most one live timer per member per organization, decided by the database (two devices cannot race past it).
CREATE UNIQUE INDEX "time_entries_one_live_timer" ON "time_entries"("organization_id", "membership_id") WHERE "status" = 'running';
CREATE INDEX "time_entries_member_started_idx" ON "time_entries"("organization_id", "membership_id", "started_at");
CREATE INDEX "time_entries_member_work_date_idx" ON "time_entries"("organization_id", "membership_id", "work_date");
CREATE INDEX "time_entries_task_idx" ON "time_entries"("organization_id", "task_id");
CREATE INDEX "time_entries_timesheet_idx" ON "time_entries"("organization_id", "timesheet_id");
CREATE UNIQUE INDEX "time_entry_revisions_entry_revision_key" ON "time_entry_revisions"("entry_id", "revision");
CREATE INDEX "time_entry_revisions_organization_id_entry_id_idx" ON "time_entry_revisions"("organization_id", "entry_id");

ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_member_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_task_fkey" FOREIGN KEY ("organization_id", "task_id") REFERENCES "tasks"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entry_revisions" ADD CONSTRAINT "time_entry_revisions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entry_revisions" ADD CONSTRAINT "time_entry_revisions_entry_fkey" FOREIGN KEY ("organization_id", "entry_id") REFERENCES "time_entries"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "time_entry_revisions" ADD CONSTRAINT "time_entry_revisions_actor_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_source_known" CHECK ("source" IN ('timer', 'manual')),
  ADD CONSTRAINT "time_entries_status_known" CHECK ("status" IN ('running', 'recorded', 'voided')),
  ADD CONSTRAINT "time_entries_running_shape" CHECK ("status" <> 'running' OR ("source" = 'timer' AND "started_at" IS NOT NULL AND "ended_at" IS NULL AND "duration_minutes" IS NULL)),
  ADD CONSTRAINT "time_entries_recorded_shape" CHECK ("status" <> 'recorded' OR ("duration_minutes" IS NOT NULL AND "duration_minutes" >= 1 AND ("duration_minutes" <= 1440 OR "needs_review"))),
  ADD CONSTRAINT "time_entries_interval_ordered" CHECK ("ended_at" IS NULL OR ("started_at" IS NOT NULL AND "ended_at" > "started_at")),
  ADD CONSTRAINT "time_entries_voided_duration" CHECK ("duration_minutes" IS NULL OR ("duration_minutes" >= 1 AND ("duration_minutes" <= 1440 OR "needs_review"))),
  ADD CONSTRAINT "time_entries_note_length" CHECK ("note" IS NULL OR length("note") <= 1000),
  ADD CONSTRAINT "time_entries_zone_not_blank" CHECK (length(btrim("time_zone")) > 0),
  ADD CONSTRAINT "time_entries_version_positive" CHECK ("version" >= 1 AND "revision" >= 1);

ALTER TABLE "time_entry_revisions"
  ADD CONSTRAINT "time_entry_revisions_kind_known" CHECK ("kind" IN ('captured', 'correction', 'void')),
  ADD CONSTRAINT "time_entry_revisions_reason_length" CHECK ("reason" IS NULL OR length("reason") <= 500);

-- The captured values, the owner and the source never change; corrections go in the current columns + a revision.
CREATE FUNCTION "plan_time_entry_guard"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
     OR NEW."membership_id" IS DISTINCT FROM OLD."membership_id"
     OR NEW."source" IS DISTINCT FROM OLD."source"
     OR (OLD."status" <> 'running' AND (
          NEW."original_started_at" IS DISTINCT FROM OLD."original_started_at"
       OR NEW."original_ended_at" IS DISTINCT FROM OLD."original_ended_at"
       OR NEW."original_duration_minutes" IS DISTINCT FROM OLD."original_duration_minutes")) THEN
    RAISE EXCEPTION 'time entry captured values are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD."status" = 'voided' AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'a voided time entry cannot be revived' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- A running timer gets its original end and duration once, when it is stopped.
CREATE TRIGGER "time_entries_guard" BEFORE UPDATE ON "time_entries"
  FOR EACH ROW EXECUTE FUNCTION "plan_time_entry_guard"();
CREATE TRIGGER "time_entries_bump_version" BEFORE UPDATE ON "time_entries"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

REVOKE ALL ON FUNCTION "plan_time_entry_guard"() FROM PUBLIC, plan_app; -- trigger-only

ALTER TABLE "time_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "time_entries"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "time_entry_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_entry_revisions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "time_entry_revisions"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: entries are never deleted, revisions are append-only.
REVOKE ALL ON "time_entries", "time_entry_revisions" FROM PUBLIC, plan_app;
GRANT SELECT, INSERT, UPDATE ON "time_entries" TO plan_app;
GRANT SELECT, INSERT ON "time_entry_revisions" TO plan_app;

CREATE OR REPLACE FUNCTION "plan_task_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_cur uuid;
  v_next uuid;
  v_deleted timestamptz;
  v_hops integer := 0;
  v_phase_project uuid;
BEGIN
  -- Time tracking (3.8) keeps tasks.actual_minutes = the sum of recorded time entries. That roll-up is not an edit of
  -- the task: it neither bumps the optimistic-concurrency token nor needs the project to be writable (a timer must
  -- stay stoppable after the project is archived).
  IF TG_OP = 'UPDATE' AND NEW."actual_minutes" IS DISTINCT FROM OLD."actual_minutes"
     AND (to_jsonb(NEW) - 'actual_minutes' - 'version' - 'updated_at')
       = (to_jsonb(OLD) - 'actual_minutes' - 'version' - 'updated_at') THEN
    NEW."version" := OLD."version";
    RETURN NEW;
  END IF;

  PERFORM "plan_assert_project_writable"(NEW."organization_id", NEW."project_id");

  IF TG_OP = 'UPDATE' THEN
    IF NEW."project_id" <> OLD."project_id" OR NEW."number" <> OLD."number"
       OR NEW."code" <> OLD."code" OR NEW."organization_id" <> OLD."organization_id"
       OR NEW."created_by_membership_id" <> OLD."created_by_membership_id" THEN
      RAISE EXCEPTION 'task_identity_immutable: project, number, code and creator never change'
        USING ERRCODE = '23514';
    END IF;
    -- Every change moves the optimistic-concurrency token, whoever makes it.
    NEW."version" := OLD."version" + 1;
    NEW."updated_at" := now();
  END IF;

  IF NEW."phase_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."phase_id" IS DISTINCT FROM OLD."phase_id") THEN
    SELECT "project_id" INTO v_phase_project FROM "project_phases"
     WHERE "organization_id" = NEW."organization_id" AND "id" = NEW."phase_id";
    IF v_phase_project IS DISTINCT FROM NEW."project_id" THEN
      RAISE EXCEPTION 'task_phase_project_mismatch: the phase belongs to another project'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."parent_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."parent_id" IS DISTINCT FROM OLD."parent_id") THEN
    -- Serialise parent changes inside a project: two concurrent moves (A under B, B under A) must not both pass.
    PERFORM pg_advisory_xact_lock(hashtextextended('plan:task-tree:' || NEW."project_id"::text, 0));
    IF NEW."parent_id" = NEW."id" THEN
      RAISE EXCEPTION 'task_parent_cycle: a task cannot be its own parent' USING ERRCODE = '23514';
    END IF;
    SELECT "deleted_at" INTO v_deleted FROM "tasks"
     WHERE "organization_id" = NEW."organization_id" AND "id" = NEW."parent_id";
    IF NOT FOUND OR v_deleted IS NOT NULL THEN
      RAISE EXCEPTION 'task_parent_missing: the parent task does not exist' USING ERRCODE = '23514';
    END IF;
    v_cur := NEW."parent_id";
    WHILE v_cur IS NOT NULL LOOP
      v_hops := v_hops + 1;
      IF v_hops > 1000 THEN
        RAISE EXCEPTION 'task_parent_cycle: the task tree is damaged' USING ERRCODE = '23514';
      END IF;
      SELECT "parent_id" INTO v_next FROM "tasks"
       WHERE "organization_id" = NEW."organization_id" AND "id" = v_cur;
      IF v_next = NEW."id" THEN
        RAISE EXCEPTION 'task_parent_cycle: the parent is a descendant of this task' USING ERRCODE = '23514';
      END IF;
      v_cur := v_next;
    END LOOP;
  END IF;
  RETURN NEW;
END
$$;
