-- Task 2.4: task dependencies. A link says "successor waits for predecessor"; both tasks live in the same project
-- of the same organization (the composite foreign keys carry organization_id AND project_id), links are unique per
-- pair, never self-referencing and never cyclic.

CREATE TYPE "task_dependency_type" AS ENUM ('finish_to_start');

CREATE TABLE "task_dependencies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "predecessor_id" UUID NOT NULL,
    "successor_id" UUID NOT NULL,
    "type" "task_dependency_type" NOT NULL DEFAULT 'finish_to_start',
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_dependencies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "task_dependencies_no_self_link" CHECK ("predecessor_id" <> "successor_id")
);

CREATE UNIQUE INDEX "task_dependencies_organization_id_id_key" ON "task_dependencies"("organization_id", "id");
-- One link per ordered pair (a reverse link is a cycle, rejected by the guard below).
CREATE UNIQUE INDEX "task_dependencies_pair_key" ON "task_dependencies"("organization_id", "project_id", "predecessor_id", "successor_id");
CREATE INDEX "task_dependencies_successor_idx" ON "task_dependencies"("organization_id", "project_id", "successor_id");
CREATE INDEX "task_dependencies_predecessor_idx" ON "task_dependencies"("organization_id", "project_id", "predecessor_id");

ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_predecessor_fkey" FOREIGN KEY ("organization_id", "project_id", "predecessor_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_successor_fkey" FOREIGN KEY ("organization_id", "project_id", "successor_id") REFERENCES "tasks"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Guard: serialise the project's graph, then refuse self-links, deleted tasks and cycles. The advisory lock is
-- what makes concurrent inserts safe: the second transaction waits for the first to finish and its recursive
-- check (a new READ COMMITTED snapshot per statement) then sees the first link.
CREATE FUNCTION "plan_task_dependency_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer;
  v_cycle boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('plan:task-dependencies:' || NEW."project_id"::text, 0));

  IF NEW."predecessor_id" = NEW."successor_id" THEN
    RAISE EXCEPTION 'task_dependency_self: a task cannot depend on itself' USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO v_deleted FROM "tasks"
   WHERE "organization_id" = NEW."organization_id" AND "project_id" = NEW."project_id"
     AND "id" IN (NEW."predecessor_id", NEW."successor_id") AND "deleted_at" IS NOT NULL;
  IF v_deleted > 0 THEN
    RAISE EXCEPTION 'task_dependency_task_deleted: a deleted task cannot be linked' USING ERRCODE = '23514';
  END IF;

  -- The new link closes a cycle when the successor already reaches the predecessor through live tasks.
  WITH RECURSIVE "reach"("id") AS (
    SELECT d."successor_id"
      FROM "task_dependencies" d
      JOIN "tasks" ts ON ts."organization_id" = d."organization_id" AND ts."id" = d."successor_id" AND ts."deleted_at" IS NULL
     WHERE d."organization_id" = NEW."organization_id" AND d."project_id" = NEW."project_id"
       AND d."predecessor_id" = NEW."successor_id"
    UNION
    SELECT d."successor_id"
      FROM "task_dependencies" d
      JOIN "reach" r ON d."predecessor_id" = r."id"
      JOIN "tasks" ts ON ts."organization_id" = d."organization_id" AND ts."id" = d."successor_id" AND ts."deleted_at" IS NULL
     WHERE d."organization_id" = NEW."organization_id" AND d."project_id" = NEW."project_id"
  )
  SELECT EXISTS (SELECT 1 FROM "reach" WHERE "id" = NEW."predecessor_id") INTO v_cycle;
  IF v_cycle THEN
    RAISE EXCEPTION 'task_dependency_cycle: the link would create a dependency cycle' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

-- Links are immutable: change one by removing it and adding another.
CREATE FUNCTION "plan_task_dependency_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'task_dependency_immutable: remove the link and add a new one' USING ERRCODE = '23514';
END
$$;

CREATE TRIGGER "task_dependencies_archived_readonly"
  BEFORE INSERT OR UPDATE OR DELETE ON "task_dependencies"
  FOR EACH ROW EXECUTE FUNCTION "plan_project_children_writable"();
CREATE TRIGGER "task_dependencies_guard"
  BEFORE INSERT ON "task_dependencies"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_dependency_guard"();
CREATE TRIGGER "task_dependencies_immutable"
  BEFORE UPDATE ON "task_dependencies"
  FOR EACH ROW EXECUTE FUNCTION "plan_task_dependency_immutable"();

-- Row-level security -------------------------------------------------------------------
ALTER TABLE "task_dependencies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_dependencies" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "task_dependencies"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: explicit, nothing by default --------------------------------------------------
REVOKE ALL ON "task_dependencies" FROM PUBLIC, plan_app;
REVOKE ALL ON FUNCTION "plan_task_dependency_guard"(), "plan_task_dependency_immutable"() FROM PUBLIC, plan_app; -- trigger-only
GRANT SELECT, INSERT, DELETE ON "task_dependencies" TO plan_app;
