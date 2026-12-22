-- Deleting a project: the row and its records stay (audit, foreign keys) but nobody can open it any more.
-- A deleted project is always archived, so every "not archived" list and every write guard already excludes it.
ALTER TABLE "projects" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "projects"
  ADD CONSTRAINT "projects_deleted_is_archived" CHECK ("deleted_at" IS NULL OR "status" = 'archived');

CREATE OR REPLACE FUNCTION "plan_project_row_writable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  -- An archived project row may only be restored (status leaves 'archived') or deleted.
  IF OLD."status" = 'archived' AND NEW."status" = 'archived'
     AND NOT (OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'project % is archived and read-only', OLD."id" USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$$;

-- The worker reads projects column by column (scheduled reports check access with the same rule as the API).
GRANT SELECT ("deleted_at") ON "projects" TO plan_worker;
