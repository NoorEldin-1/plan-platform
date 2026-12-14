-- Fix wave 2 / Task D: competitor tracking (spec: "competitor tracking use data the platform and account permit; show
-- blocked and unavailable capabilities in context"). A brand follows public accounts of other organizations on the
-- providers that expose them through an official API. The worker reads each competitor with a connected account's token
-- of the same brand and provider (never scraping) and appends a snapshot of the public figures.

CREATE TABLE "competitor_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "provider_profile_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by_membership_id" UUID NOT NULL,
    "last_checked_at" TIMESTAMPTZ(3),
    "next_check_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_status" TEXT NOT NULL DEFAULT 'pending',
    "last_error_code" TEXT,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competitor_profiles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "competitor_profiles_organization_id_id_key" ON "competitor_profiles"("organization_id", "id");
-- One active entry per brand, provider and handle (an archived one can be added again).
CREATE UNIQUE INDEX "competitor_profiles_active_key" ON "competitor_profiles"("organization_id", "brand_id", "provider", "handle") WHERE "status" = 'active';
CREATE INDEX "competitor_profiles_brand_idx" ON "competitor_profiles"("organization_id", "brand_id", "status");

ALTER TABLE "competitor_profiles" ADD CONSTRAINT "competitor_profiles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "competitor_profiles" ADD CONSTRAINT "competitor_profiles_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "competitor_profiles" ADD CONSTRAINT "competitor_profiles_creator_fkey" FOREIGN KEY ("organization_id", "created_by_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "competitor_profiles"
  ADD CONSTRAINT "competitor_profiles_status_known" CHECK ("status" IN ('active', 'archived')),
  ADD CONSTRAINT "competitor_profiles_last_status_known" CHECK ("last_status" IN ('pending', 'ok', 'rate_limited', 'transient', 'not_found', 'skipped_capability', 'no_account', 'skipped_no_adapter', 'reauthorization_required', 'failed')),
  ADD CONSTRAINT "competitor_profiles_handle_shape" CHECK ("handle" ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  ADD CONSTRAINT "competitor_profiles_name_len" CHECK (length(btrim("display_name")) BETWEEN 1 AND 200),
  ADD CONSTRAINT "competitor_profiles_failures" CHECK ("consecutive_failures" >= 0);

ALTER TABLE "competitor_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "competitor_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "competitor_profiles"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Cross-tenant discovery for the worker: SELECT-only policy for the owner, open only while the discovery function runs.
CREATE POLICY competitors_scan ON "competitor_profiles"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.competitors_scan', true) = 'on');

-- The API adds, renames and archives (never deletes: the history stays). The worker records the outcome of each check.
REVOKE ALL ON "competitor_profiles" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT ON "competitor_profiles" TO plan_app;
GRANT UPDATE ("display_name", "status", "next_check_at", "version", "updated_at") ON "competitor_profiles" TO plan_app;
GRANT SELECT ON "competitor_profiles" TO plan_worker;
GRANT UPDATE ("display_name", "provider_profile_id", "last_checked_at", "next_check_at", "last_status", "last_error_code", "consecutive_failures", "updated_at")
  ON "competitor_profiles" TO plan_worker;

CREATE TABLE "competitor_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "competitor_id" UUID NOT NULL,
    "social_account_id" UUID NOT NULL,
    "collected_at" TIMESTAMPTZ(3) NOT NULL,
    "followers" BIGINT,
    "media_count" BIGINT,
    "avg_likes" DOUBLE PRECISION,
    "avg_comments" DOUBLE PRECISION,
    "sampled_posts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competitor_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "competitor_snapshots_organization_id_id_key" ON "competitor_snapshots"("organization_id", "id");
CREATE UNIQUE INDEX "competitor_snapshots_reading_key" ON "competitor_snapshots"("organization_id", "competitor_id", "collected_at");
CREATE INDEX "competitor_snapshots_history_idx" ON "competitor_snapshots"("organization_id", "competitor_id", "collected_at" DESC);

ALTER TABLE "competitor_snapshots" ADD CONSTRAINT "competitor_snapshots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "competitor_snapshots" ADD CONSTRAINT "competitor_snapshots_competitor_fkey" FOREIGN KEY ("organization_id", "competitor_id") REFERENCES "competitor_profiles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "competitor_snapshots" ADD CONSTRAINT "competitor_snapshots_account_fkey" FOREIGN KEY ("organization_id", "social_account_id") REFERENCES "social_accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "competitor_snapshots"
  ADD CONSTRAINT "competitor_snapshots_counts" CHECK (("followers" IS NULL OR "followers" >= 0) AND ("media_count" IS NULL OR "media_count" >= 0) AND "sampled_posts" >= 0),
  ADD CONSTRAINT "competitor_snapshots_avgs" CHECK (("avg_likes" IS NULL OR "avg_likes" >= 0) AND ("avg_comments" IS NULL OR "avg_comments" >= 0));

ALTER TABLE "competitor_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "competitor_snapshots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "competitor_snapshots"
  AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Snapshots are readings: the worker appends, the API reads, nobody edits.
REVOKE ALL ON "competitor_snapshots" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT ON "competitor_snapshots" TO plan_app;
GRANT SELECT, INSERT ON "competitor_snapshots" TO plan_worker;

-- Active competitors whose next check is due. Ids only; the worker then works inside the tenant's transaction.
CREATE FUNCTION "plan_competitors_due"(p_limit integer)
  RETURNS TABLE ("organization_id" uuid, "competitor_id" uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.competitors_scan', 'on', true);
  RETURN QUERY
  SELECT c."organization_id", c."id"
    FROM public."competitor_profiles" c
   WHERE c."status" = 'active' AND c."next_check_at" <= now()
   ORDER BY c."next_check_at", c."id"
   LIMIT p_limit;
  PERFORM set_config('app.competitors_scan', 'off', true);
END
$$;
REVOKE ALL ON FUNCTION "plan_competitors_due"(integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_competitors_due"(integer) TO plan_worker;
