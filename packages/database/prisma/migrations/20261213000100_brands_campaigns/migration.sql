-- Task 3.1: brands (members, timezone) and campaigns. Account-to-brand assignment is social_accounts.brand_id (FK in the next migration).

CREATE TYPE "brand_status" AS ENUM ('active', 'archived');
CREATE TYPE "campaign_status" AS ENUM ('draft', 'planned', 'active', 'paused', 'completed', 'cancelled');

CREATE TABLE "brands" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "timezone" TEXT NOT NULL,
    "status" "brand_status" NOT NULL DEFAULT 'active',
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "brand_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "added_by_membership_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brand_members_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "campaigns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT,
    "status" "campaign_status" NOT NULL DEFAULT 'draft',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "owner_membership_id" UUID NOT NULL,
    "budget" NUMERIC(18,2),
    "currency" TEXT,
    "channels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "kpis" JSONB NOT NULL DEFAULT '[]',
    "created_by_membership_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "brands_organization_id_id_key" ON "brands"("organization_id", "id");
CREATE UNIQUE INDEX "brands_organization_id_lower_name_key" ON "brands"("organization_id", lower("name"));
CREATE UNIQUE INDEX "brand_members_organization_id_id_key" ON "brand_members"("organization_id", "id");
CREATE UNIQUE INDEX "brand_members_organization_id_brand_id_membership_id_key" ON "brand_members"("organization_id", "brand_id", "membership_id");
CREATE INDEX "brand_members_organization_id_membership_id_idx" ON "brand_members"("organization_id", "membership_id");
CREATE UNIQUE INDEX "campaigns_organization_id_id_key" ON "campaigns"("organization_id", "id");
CREATE INDEX "campaigns_organization_id_brand_id_status_idx" ON "campaigns"("organization_id", "brand_id", "status");

ALTER TABLE "brands" ADD CONSTRAINT "brands_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "brand_members" ADD CONSTRAINT "brand_members_organization_id_brand_id_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "brand_members" ADD CONSTRAINT "brand_members_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "brand_members" ADD CONSTRAINT "brand_members_organization_id_added_by_fkey" FOREIGN KEY ("organization_id", "added_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_brand_id_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_owner_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "brands"
  ADD CONSTRAINT "brands_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 120),
  ADD CONSTRAINT "brands_timezone_not_blank" CHECK (length(btrim("timezone")) > 0 AND length("timezone") <= 64);
ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_name_not_blank" CHECK (length(btrim("name")) > 0 AND length("name") <= 200),
  ADD CONSTRAINT "campaigns_dates_ordered" CHECK ("end_date" >= "start_date"),
  ADD CONSTRAINT "campaigns_budget_nonneg" CHECK ("budget" IS NULL OR "budget" >= 0),
  ADD CONSTRAINT "campaigns_budget_has_currency" CHECK (("budget" IS NULL) OR ("currency" IS NOT NULL)),
  ADD CONSTRAINT "campaigns_currency_shape" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "campaigns_channels_limit" CHECK (cardinality("channels") <= 20),
  ADD CONSTRAINT "campaigns_kpis_array" CHECK (jsonb_typeof("kpis") = 'array' AND jsonb_array_length("kpis") <= 20);

CREATE TRIGGER "brands_bump_version" BEFORE UPDATE ON "brands" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();
CREATE TRIGGER "campaigns_bump_version" BEFORE UPDATE ON "campaigns" FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row-level security -------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['brands', 'brand_members', 'campaigns']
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

-- Grants: explicit, nothing by default ---------------------------------------------------------------
REVOKE ALL ON "brands", "brand_members", "campaigns" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "brands", "campaigns" TO plan_app;
GRANT SELECT, INSERT, DELETE ON "brand_members" TO plan_app;
