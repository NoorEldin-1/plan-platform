-- Delivery procedure (v1.2): the five new permission keys, granted to the system roles of every existing
-- organization (new organizations get them from DEFAULT_ROLES). Idempotent. plan_migrator is NOBYPASSRLS, so FORCE
-- is lifted only inside this one statement (same pattern as the earlier role backfills).
INSERT INTO "permissions" ("key", "description") VALUES
  ('procedure.read', 'View delivery procedure templates and project procedures'),
  ('procedure.manage', 'Manage delivery procedure templates and role defaults'),
  ('project_stage.update', 'Work on procedure stages: start, check criteria, link outputs, complete'),
  ('project_profile.manage', 'Manage the project profile: environments and test accounts'),
  ('project_secret.reveal', 'Reveal project test-account secrets (audited)')
ON CONFLICT ("key") DO NOTHING;

DO $$
BEGIN
  ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
  INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_id")
  SELECT r."organization_id", r."id", p."id"
    FROM "roles" r
    JOIN (VALUES
      ('owner', 'procedure.read'),
      ('owner', 'procedure.manage'),
      ('owner', 'project_stage.update'),
      ('owner', 'project_profile.manage'),
      ('owner', 'project_secret.reveal'),
      ('department_manager', 'procedure.read'),
      ('department_manager', 'project_stage.update'),
      ('department_manager', 'project_profile.manage'),
      ('department_manager', 'project_secret.reveal'),
      ('project_manager', 'procedure.read'),
      ('project_manager', 'project_stage.update'),
      ('project_manager', 'project_profile.manage'),
      ('project_manager', 'project_secret.reveal'),
      ('executive', 'procedure.read'),
      ('team_lead', 'procedure.read'),
      ('employee', 'procedure.read'),
      ('marketing_manager', 'procedure.read'),
      ('creator_designer', 'procedure.read'),
      ('publisher', 'procedure.read'),
      ('team_lead', 'project_stage.update'),
      ('employee', 'project_stage.update'),
      ('marketing_manager', 'project_stage.update'),
      ('creator_designer', 'project_stage.update')
    ) AS m("role_key", "permission_key") ON m."role_key" = r."key"
    JOIN "permissions" p ON p."key" = m."permission_key"
   WHERE r."is_system"
  ON CONFLICT DO NOTHING;
  ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
END
$$;
