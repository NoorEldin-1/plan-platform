-- Task 2.6: sprints, ordered backlog, risks, change requests, budget (exact decimals).
-- Tasks get sprint / backlog rank / story points columns here; they are written ONLY through the tasks API
-- (TasksService.updateVersioned), never directly by this module's tables.

CREATE TYPE "sprint_status" AS ENUM ('planned', 'active', 'closed');
CREATE TYPE "sprint_move_reason" AS ENUM ('planned', 'unplanned', 'carried_over', 'returned_to_backlog');
CREATE TYPE "risk_status" AS ENUM ('open', 'mitigated', 'accepted', 'closed');
CREATE TYPE "change_request_status" AS ENUM (
  'draft', 'pending', 'approved', 'rejected', 'changes_requested', 'cancelled'
);

-- Shared version bump: every UPDATE moves the optimistic-concurrency token, whoever makes it.
CREATE FUNCTION "plan_bump_version"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW."version" := OLD."version" + 1;
  NEW."updated_at" := now();
  RETURN NEW;
END
$$;

-- Sprints ----------------------------------------------------------------------------
CREATE TABLE "sprints" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "goal" TEXT,
    "status" "sprint_status" NOT NULL DEFAULT 'planned',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_membership_id" UUID,
    "close_target_sprint_id" UUID,
    "carried_count" INTEGER,
    "points_planned" INTEGER,
    "points_completed" INTEGER,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sprints_pkey" PRIMARY KEY ("id")
);

-- Append-only history of every move of a task between sprints / the backlog.
CREATE TABLE "sprint_task_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "from_sprint_id" UUID,
    "to_sprint_id" UUID,
    "reason" "sprint_move_reason" NOT NULL,
    "closing_sprint_id" UUID,
    "actor_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sprint_task_events_pkey" PRIMARY KEY ("id")
);

-- Task columns: sprint, rank inside its container (backlog or one sprint), story points.
ALTER TABLE "tasks"
  ADD COLUMN "sprint_id" UUID,
  ADD COLUMN "backlog_rank" TEXT COLLATE "C",
  ADD COLUMN "story_points" INTEGER;
ALTER TABLE "tasks"
  ADD CONSTRAINT "tasks_story_points_range" CHECK ("story_points" IS NULL OR ("story_points" BETWEEN 1 AND 21)),
  ADD CONSTRAINT "tasks_backlog_rank_shape" CHECK (
    "backlog_rank" IS NULL OR ("backlog_rank" ~ '^[0-9A-Za-z]{1,120}$' AND "backlog_rank" !~ '0$'));

-- Risks ------------------------------------------------------------------------------
CREATE TABLE "risks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "probability" SMALLINT NOT NULL,
    "impact" SMALLINT NOT NULL,
    "score" SMALLINT GENERATED ALWAYS AS ("probability" * "impact") STORED,
    "owner_membership_id" UUID NOT NULL,
    "response" TEXT,
    "due_date" DATE,
    "status" "risk_status" NOT NULL DEFAULT 'open',
    "is_blocking" BOOLEAN NOT NULL DEFAULT false,
    "closed_at" TIMESTAMPTZ(3),
    "created_by_membership_id" UUID NOT NULL,
    "updated_by_membership_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "risks_pkey" PRIMARY KEY ("id")
);

-- Change requests ---------------------------------------------------------------------
CREATE TABLE "change_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "time_impact_days" INTEGER NOT NULL DEFAULT 0,
    "cost_impact" NUMERIC(18,2) NOT NULL DEFAULT 0,
    "deliverables_impact" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" "change_request_status" NOT NULL DEFAULT 'draft',
    -- Content revision the approval request freezes; moves only when the content changes.
    "revision" INTEGER NOT NULL DEFAULT 1,
    "approval_request_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "applied_budget_line_id" UUID,
    "requested_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("id")
);

-- Budget -------------------------------------------------------------------------------
CREATE TABLE "project_budget_settings" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "alert_threshold" NUMERIC(5,4) NOT NULL DEFAULT 0.8,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_budget_settings_pkey" PRIMARY KEY ("organization_id", "project_id")
);

CREATE TABLE "budget_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "planned" NUMERIC(18,2) NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL DEFAULT 0,
    "change_request_id" UUID,
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "budget_lines_pkey" PRIMARY KEY ("id")
);

-- Actual spend = the exact sum of a line's expenses (a ledger: corrections are negative entries).
CREATE TABLE "budget_expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "amount" NUMERIC(18,2) NOT NULL,
    "note" TEXT,
    "incurred_on" DATE NOT NULL DEFAULT CURRENT_DATE,
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "budget_expenses_pkey" PRIMARY KEY ("id")
);

-- Indexes ---------------------------------------------------------------------------------
CREATE UNIQUE INDEX "sprints_organization_id_id_key" ON "sprints"("organization_id", "id");
CREATE UNIQUE INDEX "sprints_organization_id_project_id_id_key" ON "sprints"("organization_id", "project_id", "id");
CREATE UNIQUE INDEX "sprints_organization_id_project_id_name_key" ON "sprints"("organization_id", "project_id", "name");
-- One active sprint per project, enforced by the database.
CREATE UNIQUE INDEX "sprints_one_active_per_project" ON "sprints"("organization_id", "project_id") WHERE "status" = 'active';
CREATE INDEX "sprints_organization_id_project_id_start_date_idx" ON "sprints"("organization_id", "project_id", "start_date");

CREATE INDEX "sprint_task_events_organization_id_task_id_created_at_idx" ON "sprint_task_events"("organization_id", "task_id", "created_at");
CREATE INDEX "sprint_task_events_organization_id_closing_sprint_id_idx" ON "sprint_task_events"("organization_id", "closing_sprint_id");

-- Rank is unique inside one container (the backlog, or one sprint); unranked tasks (NULL) are allowed anywhere.
CREATE UNIQUE INDEX "tasks_backlog_rank_key" ON "tasks"("organization_id", "project_id", "backlog_rank")
  WHERE "sprint_id" IS NULL AND "backlog_rank" IS NOT NULL AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX "tasks_sprint_rank_key" ON "tasks"("organization_id", "project_id", "sprint_id", "backlog_rank")
  WHERE "sprint_id" IS NOT NULL AND "backlog_rank" IS NOT NULL AND "deleted_at" IS NULL;
CREATE INDEX "tasks_organization_id_sprint_id_idx" ON "tasks"("organization_id", "sprint_id") WHERE "sprint_id" IS NOT NULL;

CREATE UNIQUE INDEX "risks_organization_id_id_key" ON "risks"("organization_id", "id");
CREATE UNIQUE INDEX "risks_organization_id_project_id_number_key" ON "risks"("organization_id", "project_id", "number");
CREATE INDEX "risks_organization_id_project_id_status_idx" ON "risks"("organization_id", "project_id", "status");

CREATE UNIQUE INDEX "change_requests_organization_id_id_key" ON "change_requests"("organization_id", "id");
CREATE UNIQUE INDEX "change_requests_organization_id_project_id_number_key" ON "change_requests"("organization_id", "project_id", "number");
CREATE UNIQUE INDEX "change_requests_organization_id_approval_request_id_key" ON "change_requests"("organization_id", "approval_request_id") WHERE "approval_request_id" IS NOT NULL;
CREATE INDEX "change_requests_organization_id_project_id_status_idx" ON "change_requests"("organization_id", "project_id", "status");

CREATE UNIQUE INDEX "budget_lines_organization_id_id_key" ON "budget_lines"("organization_id", "id");
CREATE UNIQUE INDEX "budget_lines_organization_id_project_id_id_key" ON "budget_lines"("organization_id", "project_id", "id");
CREATE INDEX "budget_lines_organization_id_project_id_position_idx" ON "budget_lines"("organization_id", "project_id", "position");
CREATE UNIQUE INDEX "budget_lines_organization_id_change_request_id_key" ON "budget_lines"("organization_id", "change_request_id") WHERE "change_request_id" IS NOT NULL;
CREATE INDEX "budget_expenses_organization_id_line_id_idx" ON "budget_expenses"("organization_id", "line_id");

-- Foreign keys (organization-aware, never cascading) -----------------------------------------
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_closed_by_fkey" FOREIGN KEY ("organization_id", "closed_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_project_id_close_target_fkey" FOREIGN KEY ("organization_id", "project_id", "close_target_sprint_id") REFERENCES "sprints"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "sprint_task_events" ADD CONSTRAINT "sprint_task_events_organization_id_project_id_task_id_fkey" FOREIGN KEY ("organization_id", "project_id", "task_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprint_task_events" ADD CONSTRAINT "sprint_task_events_from_fkey" FOREIGN KEY ("organization_id", "project_id", "from_sprint_id") REFERENCES "sprints"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprint_task_events" ADD CONSTRAINT "sprint_task_events_to_fkey" FOREIGN KEY ("organization_id", "project_id", "to_sprint_id") REFERENCES "sprints"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprint_task_events" ADD CONSTRAINT "sprint_task_events_closing_fkey" FOREIGN KEY ("organization_id", "project_id", "closing_sprint_id") REFERENCES "sprints"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sprint_task_events" ADD CONSTRAINT "sprint_task_events_actor_fkey" FOREIGN KEY ("organization_id", "actor_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A task's sprint is always a sprint of the SAME project and organization.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_project_id_sprint_id_fkey" FOREIGN KEY ("organization_id", "project_id", "sprint_id") REFERENCES "sprints"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "risks" ADD CONSTRAINT "risks_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "risks" ADD CONSTRAINT "risks_organization_id_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "risks" ADD CONSTRAINT "risks_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "risks" ADD CONSTRAINT "risks_organization_id_updated_by_fkey" FOREIGN KEY ("organization_id", "updated_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_organization_id_requested_by_fkey" FOREIGN KEY ("organization_id", "requested_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_organization_id_approval_request_id_fkey" FOREIGN KEY ("organization_id", "approval_request_id") REFERENCES "approval_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "project_budget_settings" ADD CONSTRAINT "project_budget_settings_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_organization_id_change_request_id_fkey" FOREIGN KEY ("organization_id", "change_request_id") REFERENCES "change_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_organization_id_applied_line_fkey" FOREIGN KEY ("organization_id", "applied_budget_line_id") REFERENCES "budget_lines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "budget_expenses" ADD CONSTRAINT "budget_expenses_organization_id_project_id_line_id_fkey" FOREIGN KEY ("organization_id", "project_id", "line_id") REFERENCES "budget_lines"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "budget_expenses" ADD CONSTRAINT "budget_expenses_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Check constraints ---------------------------------------------------------------------------
ALTER TABLE "sprints"
  ADD CONSTRAINT "sprints_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 120),
  ADD CONSTRAINT "sprints_goal_length" CHECK ("goal" IS NULL OR length("goal") <= 1000),
  ADD CONSTRAINT "sprints_dates_ordered" CHECK ("end_date" >= "start_date"),
  ADD CONSTRAINT "sprints_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "sprints_close_fields" CHECK (
    ("status" = 'closed') = ("closed_at" IS NOT NULL)),
  ADD CONSTRAINT "sprints_not_own_target" CHECK ("close_target_sprint_id" IS NULL OR "close_target_sprint_id" <> "id");
ALTER TABLE "risks"
  ADD CONSTRAINT "risks_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 300),
  ADD CONSTRAINT "risks_probability_range" CHECK ("probability" BETWEEN 1 AND 5),
  ADD CONSTRAINT "risks_impact_range" CHECK ("impact" BETWEEN 1 AND 5),
  ADD CONSTRAINT "risks_number_positive" CHECK ("number" > 0);
ALTER TABLE "change_requests"
  ADD CONSTRAINT "change_requests_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 300),
  ADD CONSTRAINT "change_requests_time_impact_range" CHECK ("time_impact_days" BETWEEN -3650 AND 3650),
  ADD CONSTRAINT "change_requests_deliverables_limit" CHECK (cardinality("deliverables_impact") <= 50),
  ADD CONSTRAINT "change_requests_number_positive" CHECK ("number" > 0);
ALTER TABLE "project_budget_settings"
  ADD CONSTRAINT "project_budget_settings_currency_shape" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "project_budget_settings_threshold_range" CHECK ("alert_threshold" > 0 AND "alert_threshold" <= 1);
ALTER TABLE "budget_lines"
  ADD CONSTRAINT "budget_lines_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 200),
  ADD CONSTRAINT "budget_lines_planned_nonneg" CHECK ("planned" >= 0);
ALTER TABLE "budget_expenses"
  ADD CONSTRAINT "budget_expenses_amount_nonzero" CHECK ("amount" <> 0);

-- Guards -----------------------------------------------------------------------------------------
-- Sprint life cycle: planned -> active -> closed, closed rows never change, started/closed stamped by status.
CREATE FUNCTION "plan_sprint_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM "plan_assert_project_writable"(NEW."organization_id", NEW."project_id");
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'closed' THEN
      RAISE EXCEPTION 'sprint_closed: a closed sprint is read-only' USING ERRCODE = '23514';
    END IF;
    IF NEW."project_id" <> OLD."project_id" OR NEW."organization_id" <> OLD."organization_id" THEN
      RAISE EXCEPTION 'sprint_identity_immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> OLD."status"
       AND NOT (OLD."status" = 'planned' AND NEW."status" = 'active')
       AND NOT (OLD."status" = 'active' AND NEW."status" = 'closed') THEN
      RAISE EXCEPTION 'sprint_illegal_transition: % -> %', OLD."status", NEW."status" USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + 1;
    NEW."updated_at" := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "sprints_guard" BEFORE INSERT OR UPDATE ON "sprints"
  FOR EACH ROW EXECUTE FUNCTION "plan_sprint_guard"();

-- A task can be put into a sprint only while the sprint is not closed.
CREATE FUNCTION "plan_task_sprint_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_status "sprint_status";
BEGIN
  IF NEW."sprint_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."sprint_id" IS DISTINCT FROM OLD."sprint_id") THEN
    SELECT "status" INTO v_status FROM "sprints"
     WHERE "organization_id" = NEW."organization_id" AND "id" = NEW."sprint_id";
    IF v_status = 'closed' THEN
      RAISE EXCEPTION 'sprint_closed: tasks cannot be planned into a closed sprint' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "tasks_sprint_guard" BEFORE INSERT OR UPDATE OF "sprint_id" ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_sprint_guard"();

CREATE TRIGGER "risks_bump_version" BEFORE UPDATE ON "risks" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "change_requests_bump_version" BEFORE UPDATE ON "change_requests" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "budget_lines_bump_version" BEFORE UPDATE ON "budget_lines" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "project_budget_settings_bump_version" BEFORE UPDATE ON "project_budget_settings" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Archive = read-only for every child table (the sprints guard above covers sprints).
CREATE TRIGGER "sprint_task_events_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "sprint_task_events" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "risks_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "risks" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "change_requests_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "change_requests" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "project_budget_settings_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "project_budget_settings" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "budget_lines_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "budget_lines" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "budget_expenses_archived_readonly" BEFORE INSERT OR UPDATE OR DELETE ON "budget_expenses" FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();

-- Row-level security -------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sprints', 'sprint_task_events', 'risks', 'change_requests',
    'project_budget_settings', 'budget_lines', 'budget_expenses'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL
        USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
        WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
    $p$, t);
  END LOOP;
END
$$;

-- Grants: explicit, nothing by default --------------------------------------------------------------
REVOKE ALL ON "sprints", "sprint_task_events", "risks", "change_requests",
  "project_budget_settings", "budget_lines", "budget_expenses" FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_bump_version"(), "plan_sprint_guard"(), "plan_task_sprint_guard"() FROM PUBLIC, plan_app; -- trigger-only
GRANT SELECT, INSERT, UPDATE ON "sprints", "risks", "change_requests", "project_budget_settings" TO plan_app;
-- History and the expense ledger are append-only; a line can be removed only while it has no expenses (FK).
GRANT SELECT, INSERT ON "sprint_task_events", "budget_expenses" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "budget_lines" TO plan_app;
