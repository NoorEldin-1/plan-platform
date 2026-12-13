-- Task 4.6a: tenant settings (new organization-level settings only) and per-tenant feature flag overrides.
-- Platform defaults live in the environment; a row here overrides the default for one organization.

CREATE TABLE "tenant_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "support_email" TEXT,
    "notification_digest_hour" SMALLINT NOT NULL DEFAULT 8,
    "allow_guest_invites" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tenant_feature_flags" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_feature_flags_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenant_settings_organization_id_key" ON "tenant_settings"("organization_id");
CREATE UNIQUE INDEX "tenant_settings_organization_id_id_key" ON "tenant_settings"("organization_id", "id");
CREATE UNIQUE INDEX "tenant_feature_flags_organization_id_id_key" ON "tenant_feature_flags"("organization_id", "id");
CREATE UNIQUE INDEX "tenant_feature_flags_org_key_key" ON "tenant_feature_flags"("organization_id", "key");

ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_updated_by_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tenant_feature_flags" ADD CONSTRAINT "tenant_feature_flags_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "tenant_feature_flags" ADD CONSTRAINT "tenant_feature_flags_updated_by_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_digest_hour_range" CHECK ("notification_digest_hour" BETWEEN 0 AND 23),
  ADD CONSTRAINT "tenant_settings_support_email_shape" CHECK ("support_email" IS NULL OR (length("support_email") <= 254 AND "support_email" LIKE '%_@_%')),
  ADD CONSTRAINT "tenant_settings_version_positive" CHECK ("version" >= 1);

ALTER TABLE "tenant_feature_flags"
  ADD CONSTRAINT "tenant_feature_flags_key_shape" CHECK ("key" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' AND length("key") <= 64);

CREATE TRIGGER "tenant_settings_bump_version" BEFORE UPDATE ON "tenant_settings"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row level security: tenant-isolated, FORCE so the owner role is bound too.
ALTER TABLE "tenant_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_settings" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);
ALTER TABLE "tenant_feature_flags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_feature_flags" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_feature_flags" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants. The API reads and writes both tables; flags are set back to the default by deleting the override.
-- The worker only reads (it asks "is this feature on for this tenant?").
REVOKE ALL ON "tenant_settings", "tenant_feature_flags" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "tenant_settings" TO plan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "tenant_feature_flags" TO plan_app;
GRANT SELECT ON "tenant_settings", "tenant_feature_flags" TO plan_worker;
