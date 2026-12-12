-- Task 2.5: saved task views (list / board / calendar filters) of a project, personal or shared with the project's members.

CREATE TABLE "saved_views" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "owner_membership_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'list',
    "filters" JSONB NOT NULL DEFAULT '{}',
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_views_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "saved_views_organization_id_id_key" ON "saved_views"("organization_id", "id");
CREATE UNIQUE INDEX "saved_views_owner_name_key" ON "saved_views"("organization_id", "project_id", "owner_membership_id", "name");
CREATE INDEX "saved_views_organization_id_project_id_idx" ON "saved_views"("organization_id", "project_id");

ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "saved_views"
  ADD CONSTRAINT "saved_views_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 80),
  ADD CONSTRAINT "saved_views_kind_known" CHECK ("kind" IN ('list', 'board', 'calendar')),
  ADD CONSTRAINT "saved_views_filters_object" CHECK (jsonb_typeof("filters") = 'object' AND pg_column_size("filters") <= 2048),
  ADD CONSTRAINT "saved_views_version_positive" CHECK ("version" >= 1);

-- Every UPDATE moves the optimistic-concurrency token (function from the 2.6 migration).
CREATE TRIGGER "saved_views_bump_version" BEFORE UPDATE ON "saved_views"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

ALTER TABLE "saved_views" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "saved_views" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "saved_views"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants: explicit, nothing by default.
REVOKE ALL ON "saved_views" FROM PUBLIC, plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "saved_views" TO plan_app;
