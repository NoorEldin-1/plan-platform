-- CreateEnum
CREATE TYPE "project_status" AS ENUM ('draft', 'active', 'on_hold', 'delivered', 'archived');

-- CreateEnum
CREATE TYPE "project_visibility" AS ENUM ('members', 'org', 'portal');

-- CreateEnum
CREATE TYPE "project_member_role" AS ENUM ('manager', 'contributor', 'reviewer', 'approver', 'viewer', 'client_guest');

-- CreateEnum
CREATE TYPE "milestone_status" AS ENUM ('open', 'achieved');

-- CreateEnum
CREATE TYPE "deliverable_status" AS ENUM ('pending', 'done');

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "title_ar" TEXT,
    "owner_membership_id" UUID NOT NULL,
    "workspace_id" UUID,
    "department_id" UUID,
    "client_reference" TEXT,
    "objective" TEXT,
    "scope" TEXT,
    "start_date" DATE NOT NULL,
    "target_date" DATE NOT NULL,
    "status" "project_status" NOT NULL DEFAULT 'draft',
    "visibility" "project_visibility" NOT NULL DEFAULT 'members',
    "budget" DECIMAL(18,2),
    "currency" CHAR(3),
    "created_from_template" TEXT,
    "created_by_membership_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "role" "project_member_role" NOT NULL DEFAULT 'contributor',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_phases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_phases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "milestones" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "phase_id" UUID,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "due_date" DATE NOT NULL,
    "status" "milestone_status" NOT NULL DEFAULT 'open',
    "achieved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "milestones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deliverables" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "milestone_id" UUID,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "status" "deliverable_status" NOT NULL DEFAULT 'pending',
    "due_date" DATE,
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deliverables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "description" TEXT,
    "definition" JSONB NOT NULL DEFAULT '{}',
    "created_by_membership_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "projects_organization_id_status_idx" ON "projects"("organization_id", "status");

-- CreateIndex
CREATE INDEX "projects_organization_id_owner_membership_id_idx" ON "projects"("organization_id", "owner_membership_id");

-- CreateIndex
CREATE INDEX "projects_organization_id_department_id_idx" ON "projects"("organization_id", "department_id");

-- CreateIndex
CREATE INDEX "projects_organization_id_created_at_id_idx" ON "projects"("organization_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_id_key" ON "projects"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_code_key" ON "projects"("organization_id", "code");

-- CreateIndex
CREATE INDEX "project_members_organization_id_membership_id_idx" ON "project_members"("organization_id", "membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_members_organization_id_id_key" ON "project_members"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "project_members_organization_id_project_id_membership_id_key" ON "project_members"("organization_id", "project_id", "membership_id");

-- CreateIndex
CREATE INDEX "project_phases_organization_id_project_id_position_idx" ON "project_phases"("organization_id", "project_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "project_phases_organization_id_id_key" ON "project_phases"("organization_id", "id");

-- CreateIndex
CREATE INDEX "milestones_organization_id_project_id_due_date_idx" ON "milestones"("organization_id", "project_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "milestones_organization_id_id_key" ON "milestones"("organization_id", "id");

-- CreateIndex
CREATE INDEX "deliverables_organization_id_project_id_idx" ON "deliverables"("organization_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "deliverables_organization_id_id_key" ON "deliverables"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "project_templates_organization_id_id_key" ON "project_templates"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "project_templates_organization_id_name_key" ON "project_templates"("organization_id", "name");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_owner_membership_id_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_created_by_membership_id_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_workspace_id_fkey" FOREIGN KEY ("organization_id", "workspace_id") REFERENCES "workspaces"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_phases" ADD CONSTRAINT "project_phases_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_phases" ADD CONSTRAINT "project_phases_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_organization_id_phase_id_fkey" FOREIGN KEY ("organization_id", "phase_id") REFERENCES "project_phases"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "deliverables" ADD CONSTRAINT "deliverables_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "deliverables" ADD CONSTRAINT "deliverables_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "deliverables" ADD CONSTRAINT "deliverables_organization_id_milestone_id_fkey" FOREIGN KEY ("organization_id", "milestone_id") REFERENCES "milestones"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_templates" ADD CONSTRAINT "project_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ---------------------------------------------------------------------------
-- Hand-written companion (Prisma cannot express any of this): integrity
-- constraints, project-scope validation for grants, the archive read-only
-- triggers, row-level security and least-privilege grants.
-- Runs as plan_migrator, the owner of every object.
-- ---------------------------------------------------------------------------

-- 1. Integrity constraints ---------------------------------------------------
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9]{1,5}$'),
  ADD CONSTRAINT "projects_title_not_blank" CHECK (length(btrim("title")) > 0),
  ADD CONSTRAINT "projects_dates_ordered" CHECK ("target_date" >= "start_date"),
  ADD CONSTRAINT "projects_budget_shape" CHECK (
    ("budget" IS NULL AND "currency" IS NULL)
    OR ("budget" IS NOT NULL AND "budget" >= 0 AND COALESCE("currency" ~ '^[A-Z]{3}$', false))
  ),
  ADD CONSTRAINT "projects_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "projects_archived_at_matches_status" CHECK (("status" = 'archived') = ("archived_at" IS NOT NULL));

ALTER TABLE "project_phases"
  ADD CONSTRAINT "project_phases_name_not_blank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "project_phases_position_nonneg" CHECK ("position" >= 0);

ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_name_not_blank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "milestones_achieved_at_matches_status" CHECK (("status" = 'achieved') = ("achieved_at" IS NOT NULL));

ALTER TABLE "deliverables"
  ADD CONSTRAINT "deliverables_name_not_blank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "deliverables_completed_at_matches_status" CHECK (("status" = 'done') = ("completed_at" IS NOT NULL));

ALTER TABLE "project_templates"
  ADD CONSTRAINT "project_templates_name_not_blank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "project_templates_definition_is_object" CHECK (jsonb_typeof("definition") = 'object');

-- A milestone's phase and a deliverable's milestone must belong to the SAME project
-- (MATCH SIMPLE: the constraint is not enforced while the optional column is NULL).
CREATE UNIQUE INDEX "project_phases_org_project_id_key" ON "project_phases" ("organization_id", "project_id", "id");
CREATE UNIQUE INDEX "milestones_org_project_id_key" ON "milestones" ("organization_id", "project_id", "id");

ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_phase_same_project"
  FOREIGN KEY ("organization_id", "project_id", "phase_id")
  REFERENCES "project_phases" ("organization_id", "project_id", "id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "deliverables"
  ADD CONSTRAINT "deliverables_milestone_same_project"
  FOREIGN KEY ("organization_id", "project_id", "milestone_id")
  REFERENCES "milestones" ("organization_id", "project_id", "id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 2. Grant scope validation now knows projects ----------------------------------
CREATE OR REPLACE FUNCTION "plan_check_grant_scope"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  -- A missing scope id is the CHECK constraint's business (grants_scope_shape), not this trigger's.
  IF NEW."scope_id" IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."scope_type" = 'workspace' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "workspaces" w
       WHERE w."organization_id" = NEW."organization_id" AND w."id" = NEW."scope_id"
    ) THEN
      RAISE EXCEPTION 'grant scope workspace % not found in organization %', NEW."scope_id", NEW."organization_id"
        USING ERRCODE = '23503';
    END IF;
  ELSIF NEW."scope_type" = 'department' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "departments" d
       WHERE d."organization_id" = NEW."organization_id" AND d."id" = NEW."scope_id"
    ) THEN
      RAISE EXCEPTION 'grant scope department % not found in organization %', NEW."scope_id", NEW."organization_id"
        USING ERRCODE = '23503';
    END IF;
  ELSIF NEW."scope_type" = 'project' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "projects" p
       WHERE p."organization_id" = NEW."organization_id" AND p."id" = NEW."scope_id"
    ) THEN
      RAISE EXCEPTION 'grant scope project % not found in organization %', NEW."scope_id", NEW."organization_id"
        USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- 3. Archive = read-only, enforced in the database as well as in the API ----------
-- plan_assert_project_writable(org, project): raises when the project is archived.
-- Later tasks (tasks, files, ...) call it from their own triggers. SQLSTATE 55000
-- (object_not_in_prerequisite_state) is what the API maps to 409 PROJECT_ARCHIVED.
CREATE FUNCTION "plan_assert_project_writable"(p_org uuid, p_project uuid) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "projects" p
     WHERE p."organization_id" = p_org AND p."id" = p_project AND p."status" = 'archived'
  ) THEN
    RAISE EXCEPTION 'project % is archived and read-only', p_project USING ERRCODE = '55000';
  END IF;
END
$$;

CREATE FUNCTION "plan_project_children_writable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_org uuid;
  v_project uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_org := OLD."organization_id"; v_project := OLD."project_id";
  ELSE
    v_org := NEW."organization_id"; v_project := NEW."project_id";
  END IF;
  PERFORM "plan_assert_project_writable"(v_org, v_project);
  IF TG_OP = 'UPDATE' AND (OLD."project_id" <> NEW."project_id") THEN
    PERFORM "plan_assert_project_writable"(OLD."organization_id", OLD."project_id");
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION "plan_project_row_writable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  -- An archived project row may only be restored (status leaves 'archived').
  IF OLD."status" = 'archived' AND NEW."status" = 'archived' THEN
    RAISE EXCEPTION 'project % is archived and read-only', OLD."id" USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "projects_archived_readonly"
  BEFORE UPDATE ON "projects"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_row_writable"();

CREATE TRIGGER "project_members_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "project_members"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "project_phases_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "project_phases"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "milestones_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "milestones"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "deliverables_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "deliverables"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();

-- 4. Row-level security ------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects', 'project_members', 'project_phases', 'milestones', 'deliverables', 'project_templates'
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

-- 5. Grants: explicit, nothing by default -------------------------------------------
REVOKE ALL ON "projects", "project_members", "project_phases", "milestones", "deliverables", "project_templates"
  FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_project_children_writable"(), "plan_project_row_writable"() FROM PUBLIC, plan_app; -- trigger-only
REVOKE ALL ON FUNCTION "plan_assert_project_writable"(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "plan_assert_project_writable"(uuid, uuid) TO plan_app;

-- projects are archived, never dropped at runtime
GRANT SELECT, INSERT, UPDATE ON "projects" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "project_members", "project_phases", "milestones", "deliverables", "project_templates"
TO plan_app;
