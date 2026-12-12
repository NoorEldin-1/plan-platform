-- Task 2.2 (tasks core): tasks, subtasks, checklists, assignees, custom fields, per-project code counter.
-- Status is a column with an initial value only; transitions belong to task 2.3.

CREATE TYPE "task_status" AS ENUM (
  'backlog', 'todo', 'in_progress', 'submitted', 'in_review', 'pending_approval',
  'changes_requested', 'completed', 'blocked', 'cancelled'
);
CREATE TYPE "task_priority" AS ENUM ('low', 'normal', 'high', 'urgent');
CREATE TYPE "custom_field_type" AS ENUM ('text', 'number', 'date', 'boolean', 'select');

-- Per-project task numbering. One row per project; the row lock serialises concurrent creators.
CREATE TABLE "project_task_counters" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "project_task_counters_pkey" PRIMARY KEY ("organization_id", "project_id")
);

CREATE TABLE "tasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "task_status" NOT NULL DEFAULT 'backlog',
    "priority" "task_priority" NOT NULL DEFAULT 'normal',
    "parent_id" UUID,
    "department_id" UUID,
    "phase_id" UUID,
    "reviewer_membership_id" UUID,
    "approver_membership_id" UUID,
    "start_date" DATE,
    "due_date" DATE,
    "estimate_minutes" INTEGER,
    "actual_minutes" INTEGER NOT NULL DEFAULT 0,
    "acceptance_criteria" JSONB NOT NULL DEFAULT '[]',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "custom_fields" JSONB NOT NULL DEFAULT '{}',
    "completed_at" TIMESTAMPTZ(3),
    "created_by_membership_id" UUID NOT NULL,
    "updated_by_membership_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_checklist_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_checklist_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_assignees" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "assigned_by_membership_id" UUID,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_assignees_pkey" PRIMARY KEY ("organization_id", "task_id", "membership_id")
);

CREATE TABLE "custom_field_definitions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "label_ar" TEXT,
    "type" "custom_field_type" NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "required" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_field_definitions_pkey" PRIMARY KEY ("id")
);

-- Indexes -------------------------------------------------------------------------
CREATE UNIQUE INDEX "tasks_organization_id_id_key" ON "tasks"("organization_id", "id");
CREATE UNIQUE INDEX "tasks_organization_id_project_id_id_key" ON "tasks"("organization_id", "project_id", "id");
CREATE UNIQUE INDEX "tasks_organization_id_project_id_number_key" ON "tasks"("organization_id", "project_id", "number");
CREATE UNIQUE INDEX "tasks_organization_id_project_id_code_key" ON "tasks"("organization_id", "project_id", "code");
CREATE INDEX "tasks_organization_id_project_id_status_idx" ON "tasks"("organization_id", "project_id", "status");
CREATE INDEX "tasks_organization_id_project_id_parent_id_idx" ON "tasks"("organization_id", "project_id", "parent_id");
CREATE INDEX "tasks_organization_id_project_id_created_at_id_idx" ON "tasks"("organization_id", "project_id", "created_at", "id");
CREATE INDEX "tasks_organization_id_due_date_idx" ON "tasks"("organization_id", "due_date");
CREATE INDEX "tasks_tags_idx" ON "tasks" USING GIN ("tags");

CREATE UNIQUE INDEX "task_checklist_items_organization_id_id_key" ON "task_checklist_items"("organization_id", "id");
CREATE INDEX "task_checklist_items_organization_id_task_id_position_idx" ON "task_checklist_items"("organization_id", "task_id", "position");

CREATE INDEX "task_assignees_organization_id_membership_id_idx" ON "task_assignees"("organization_id", "membership_id");

CREATE UNIQUE INDEX "custom_field_definitions_organization_id_id_key" ON "custom_field_definitions"("organization_id", "id");
CREATE UNIQUE INDEX "custom_field_definitions_organization_id_project_id_key_key" ON "custom_field_definitions"("organization_id", "project_id", "key");

-- Foreign keys (organization-aware, never cascading) -------------------------------
ALTER TABLE "project_task_counters" ADD CONSTRAINT "project_task_counters_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- A parent lives in the same project: the FK itself carries project_id.
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_project_id_parent_id_fkey" FOREIGN KEY ("organization_id", "project_id", "parent_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- Deleting a phase leaves its tasks without a phase (column list keeps organization_id intact).
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_phase_id_fkey" FOREIGN KEY ("organization_id", "phase_id") REFERENCES "project_phases"("organization_id", "id") ON DELETE SET NULL ("phase_id") ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_reviewer_membership_id_fkey" FOREIGN KEY ("organization_id", "reviewer_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_approver_membership_id_fkey" FOREIGN KEY ("organization_id", "approver_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_created_by_membership_id_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_updated_by_membership_id_fkey" FOREIGN KEY ("organization_id", "updated_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_checklist_items" ADD CONSTRAINT "task_checklist_items_organization_id_project_id_task_id_fkey" FOREIGN KEY ("organization_id", "project_id", "task_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_organization_id_project_id_task_id_fkey" FOREIGN KEY ("organization_id", "project_id", "task_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_organization_id_assigned_by_fkey" FOREIGN KEY ("organization_id", "assigned_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Check constraints ----------------------------------------------------------------
ALTER TABLE "tasks"
  ADD CONSTRAINT "tasks_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 300),
  ADD CONSTRAINT "tasks_number_positive" CHECK ("number" > 0),
  ADD CONSTRAINT "tasks_code_shape" CHECK ("code" ~ '^[A-Z][A-Z0-9]{1,5}-[0-9]+$'),
  ADD CONSTRAINT "tasks_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "tasks_estimate_nonneg" CHECK ("estimate_minutes" IS NULL OR "estimate_minutes" >= 0),
  ADD CONSTRAINT "tasks_actual_nonneg" CHECK ("actual_minutes" >= 0),
  ADD CONSTRAINT "tasks_dates_ordered" CHECK ("start_date" IS NULL OR "due_date" IS NULL OR "due_date" >= "start_date"),
  ADD CONSTRAINT "tasks_not_own_parent" CHECK ("parent_id" IS NULL OR "parent_id" <> "id"),
  ADD CONSTRAINT "tasks_json_shapes" CHECK (
    jsonb_typeof("acceptance_criteria") = 'array' AND jsonb_typeof("custom_fields") = 'object'),
  ADD CONSTRAINT "tasks_tags_limit" CHECK (cardinality("tags") <= 20);
ALTER TABLE "task_checklist_items"
  ADD CONSTRAINT "task_checklist_items_text_not_blank" CHECK (length(btrim("text")) > 0 AND length("text") <= 500),
  ADD CONSTRAINT "task_checklist_items_position_nonneg" CHECK ("position" >= 0);
ALTER TABLE "project_task_counters" ADD CONSTRAINT "project_task_counters_nonneg" CHECK ("last_number" >= 0);
ALTER TABLE "custom_field_definitions"
  ADD CONSTRAINT "custom_field_definitions_key_shape" CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$'),
  ADD CONSTRAINT "custom_field_definitions_label_not_blank" CHECK (length(btrim("label")) > 0),
  ADD CONSTRAINT "custom_field_definitions_options_array" CHECK (jsonb_typeof("options") = 'array');

-- Task guard: archive read-only, immutable identity, version bump, parent rules ------
CREATE FUNCTION "plan_task_guard"() RETURNS trigger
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

CREATE TRIGGER "tasks_guard"
  BEFORE INSERT OR UPDATE ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_guard"();

CREATE TRIGGER "task_checklist_items_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "task_checklist_items"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "task_assignees_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "task_assignees"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "custom_field_definitions_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "custom_field_definitions"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();

-- Row-level security ------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'project_task_counters', 'tasks', 'task_checklist_items', 'task_assignees', 'custom_field_definitions'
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

-- Grants: explicit, nothing by default (tasks are soft-deleted, never dropped at runtime) -----
REVOKE ALL ON "project_task_counters", "tasks", "task_checklist_items", "task_assignees", "custom_field_definitions"
  FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_task_guard"() FROM PUBLIC, plan_app; -- trigger-only
GRANT SELECT, INSERT, UPDATE ON "project_task_counters", "tasks", "custom_field_definitions" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "task_checklist_items" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "task_assignees" TO plan_app;
