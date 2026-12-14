-- Fix wave 2 (task C): employee daily report. One row per member and organization-local calendar day. A draft can be
-- saved and edited; a submitted report can still be corrected on the same day. Managers read the reports of the
-- people in their scope (decided by the API with `daily_report.read`; the database only isolates tenants).

CREATE TABLE "daily_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "report_date" DATE NOT NULL,
    "accomplished" TEXT NOT NULL DEFAULT '',
    "plan_next" TEXT,
    "minutes_logged" INTEGER,
    "has_blocker" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "submitted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "daily_reports_organization_id_id_key" ON "daily_reports"("organization_id", "id");
-- One report per person and day: a second submit edits the same row.
CREATE UNIQUE INDEX "daily_reports_person_day_key" ON "daily_reports"("organization_id", "membership_id", "report_date");
CREATE INDEX "daily_reports_org_day_idx" ON "daily_reports"("organization_id", "report_date" DESC);

ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_membership_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "daily_reports"
  ADD CONSTRAINT "daily_reports_status_check" CHECK ("status" IN ('draft', 'submitted')),
  ADD CONSTRAINT "daily_reports_accomplished_length" CHECK (length("accomplished") <= 4000),
  ADD CONSTRAINT "daily_reports_plan_next_length" CHECK ("plan_next" IS NULL OR length("plan_next") <= 4000),
  ADD CONSTRAINT "daily_reports_minutes_range" CHECK ("minutes_logged" IS NULL OR "minutes_logged" BETWEEN 0 AND 1440),
  -- A submitted report always says what was done and when it was sent.
  ADD CONSTRAINT "daily_reports_submitted_shape" CHECK (
    "status" <> 'submitted' OR (length(btrim("accomplished")) >= 1 AND "submitted_at" IS NOT NULL)),
  ADD CONSTRAINT "daily_reports_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "daily_reports_bump_version" BEFORE UPDATE ON "daily_reports"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row level security: tenant-isolated, FORCE so the owner role is bound too.
ALTER TABLE "daily_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "daily_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "daily_reports" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants. The API writes and reads; reports are never deleted (history). The worker does not touch them.
REVOKE ALL ON "daily_reports" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "daily_reports" TO plan_app;

-- New permissions for existing organizations: every default role that gets them in `@plan/permissions` gets them
-- in organizations that already exist. Idempotent. plan_migrator is NOBYPASSRLS, so FORCE is lifted only inside this
-- one statement (same pattern as the earlier role backfills).
INSERT INTO "permissions" ("key", "description") VALUES
  ('daily_report.submit', 'Write and submit your own daily report'),
  ('daily_report.read', 'Read the daily reports of the people in your scope')
ON CONFLICT ("key") DO NOTHING;

DO $$
BEGIN
  ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
  INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_id")
  SELECT r."organization_id", r."id", p."id"
    FROM "roles" r
    JOIN (VALUES
      ('owner', 'daily_report.submit'),
      ('department_manager', 'daily_report.submit'),
      ('project_manager', 'daily_report.submit'),
      ('team_lead', 'daily_report.submit'),
      ('employee', 'daily_report.submit'),
      ('marketing_manager', 'daily_report.submit'),
      ('creator_designer', 'daily_report.submit'),
      ('publisher', 'daily_report.submit'),
      ('owner', 'daily_report.read'),
      ('department_manager', 'daily_report.read'),
      ('project_manager', 'daily_report.read'),
      ('team_lead', 'daily_report.read'),
      ('marketing_manager', 'daily_report.read')
    ) AS m("role_key", "permission_key") ON m."role_key" = r."key"
    JOIN "permissions" p ON p."key" = m."permission_key"
   WHERE r."is_system"
  ON CONFLICT DO NOTHING;
  ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
END
$$;
