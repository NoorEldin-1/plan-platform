-- Delivery procedure (v1.2): tenant isolation for every new table (ENABLE + FORCE + tenant policy) and grants.
-- plan_app gets exactly what the API needs; the worker only reads project stages (notifications).

ALTER TABLE "procedure_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "procedure_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "procedure_templates" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "procedure_templates" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "procedure_template_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "procedure_template_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "procedure_template_versions" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "procedure_template_versions" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "org_role_defaults" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "org_role_defaults" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "org_role_defaults" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "org_role_defaults" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "project_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_roles" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "project_roles" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "project_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_stages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_stages" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "project_stages" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "stage_criteria" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stage_criteria" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stage_criteria" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "stage_criteria" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "stage_outputs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stage_outputs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stage_outputs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "stage_outputs" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "tailoring_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tailoring_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tailoring_logs" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "tailoring_logs" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "template_recommendations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "template_recommendations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "template_recommendations" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "template_recommendations" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "project_environments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_environments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_environments" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "project_environments" FROM PUBLIC, plan_app, plan_worker;

ALTER TABLE "environment_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "environment_credentials" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "environment_credentials" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
REVOKE ALL ON "environment_credentials" FROM PUBLIC, plan_app, plan_worker;

GRANT SELECT, INSERT, UPDATE ON "procedure_templates" TO plan_app;
-- versions are immutable (trigger) and never deleted
GRANT SELECT, INSERT ON "procedure_template_versions" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "org_role_defaults" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "project_roles" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "project_stages" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "stage_criteria" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "stage_outputs" TO plan_app;
-- the tailoring log is append-only evidence
GRANT SELECT, INSERT ON "tailoring_logs" TO plan_app;
GRANT SELECT, INSERT, UPDATE ON "template_recommendations" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "project_environments" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "environment_credentials" TO plan_app;
GRANT SELECT ON "project_stages" TO plan_worker;
