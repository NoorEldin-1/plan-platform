-- Project profile: material a person adds to a section (structure, logic, environment links, marketing) by hand,
-- next to what fills in from the linked outputs of the stages. At most one link: an https address or a project file.
CREATE TABLE "project_profile_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "section" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "file_id" UUID,
    "notes" TEXT NOT NULL DEFAULT '',
    "created_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_profile_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_profile_items_section_known" CHECK ("section" IN ('structure', 'logic', 'environments', 'marketing')),
    CONSTRAINT "project_profile_items_https" CHECK ("url" IS NULL OR "url" LIKE 'https://%'),
    CONSTRAINT "project_profile_items_one_link" CHECK ("url" IS NULL OR "file_id" IS NULL)
);
CREATE UNIQUE INDEX "project_profile_items_organization_id_id_key" ON "project_profile_items"("organization_id", "id");
CREATE INDEX "project_profile_items_org_project_idx" ON "project_profile_items"("organization_id", "project_id", "created_at");
CREATE INDEX "project_profile_items_org_file_idx" ON "project_profile_items"("organization_id", "file_id");
ALTER TABLE "project_profile_items" ADD CONSTRAINT "project_profile_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_profile_items" ADD CONSTRAINT "project_profile_items_project_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_profile_items" ADD CONSTRAINT "project_profile_items_file_fkey" FOREIGN KEY ("organization_id", "file_id") REFERENCES "files"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "project_profile_items" ADD CONSTRAINT "project_profile_items_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "project_profile_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_profile_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_profile_items" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "project_profile_items" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON "project_profile_items" TO plan_app;
