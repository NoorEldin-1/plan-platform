-- Goals linked to the projects that deliver them. A goal without key results rolls its progress up from these projects.
CREATE TABLE "objective_projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "objective_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "objective_projects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "objective_projects_organization_id_id_key" ON "objective_projects"("organization_id", "id");
CREATE UNIQUE INDEX "objective_projects_organization_id_objective_id_project_id_key" ON "objective_projects"("organization_id", "objective_id", "project_id");
CREATE INDEX "objective_projects_organization_id_project_id_idx" ON "objective_projects"("organization_id", "project_id");
ALTER TABLE "objective_projects" ADD CONSTRAINT "objective_projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objective_projects" ADD CONSTRAINT "objective_projects_objective_fkey" FOREIGN KEY ("organization_id", "objective_id") REFERENCES "objectives"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "objective_projects" ADD CONSTRAINT "objective_projects_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "objective_projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "objective_projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "objective_projects" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON "objective_projects" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, DELETE ON "objective_projects" TO plan_app;
