-- Task 4.8a: support-access grants (spec p.16 "support access explicitly granted, time-limited, scoped, audited").
-- A platform operator requests read access to one organization; an organization owner (support_access.manage) grants
-- it with a scope (read permissions) and an expiry (at most SUPPORT_ACCESS_MAX_HOURS, never above 72 hours), denies
-- it, or revokes it early. Every request made under a grant is written to audit_logs with the grant id. A worker
-- closes grants whose time is up (the API already refuses them the moment they expire).

CREATE TABLE "support_access_grants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_scope" TEXT[] NOT NULL,
    "requested_hours" SMALLINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "scope" TEXT[] NOT NULL DEFAULT '{}',
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "ended_by_user_id" UUID,
    "ended_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "support_access_grants_organization_id_id_key" ON "support_access_grants"("organization_id", "id");
-- One open (requested or active) grant per operator and organization.
CREATE UNIQUE INDEX "support_access_grants_open_key" ON "support_access_grants"("organization_id", "requested_by_user_id")
  WHERE "status" IN ('requested', 'active');
CREATE INDEX "support_access_grants_org_created_idx" ON "support_access_grants"("organization_id", "created_at" DESC);
CREATE INDEX "support_access_grants_active_expiry_idx" ON "support_access_grants"("expires_at") WHERE "status" = 'active';

ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_requested_by_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_decided_by_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_ended_by_fkey" FOREIGN KEY ("ended_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "support_access_grants"
  ADD CONSTRAINT "support_access_grants_status_check" CHECK ("status" IN ('requested', 'active', 'denied', 'revoked', 'expired')),
  ADD CONSTRAINT "support_access_grants_reason_length" CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
  ADD CONSTRAINT "support_access_grants_hours_range" CHECK ("requested_hours" BETWEEN 1 AND 72),
  ADD CONSTRAINT "support_access_grants_scope_size" CHECK (
    cardinality("requested_scope") BETWEEN 1 AND 64 AND cardinality("scope") <= 64),
  -- A granted (or formerly granted) row always knows who decided and when it ends, and never lasts over 72 hours.
  ADD CONSTRAINT "support_access_grants_granted_shape" CHECK (
    "status" NOT IN ('active', 'revoked', 'expired')
    OR ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "expires_at" IS NOT NULL
        AND cardinality("scope") >= 1 AND "expires_at" > "decided_at"
        AND "expires_at" <= "decided_at" + interval '72 hours')),
  ADD CONSTRAINT "support_access_grants_denied_shape" CHECK (
    "status" <> 'denied' OR ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "expires_at" IS NULL)),
  ADD CONSTRAINT "support_access_grants_ended_shape" CHECK (
    ("status" IN ('revoked', 'expired')) = ("ended_at" IS NOT NULL)),
  ADD CONSTRAINT "support_access_grants_version_positive" CHECK ("version" >= 1);

CREATE TRIGGER "support_access_grants_bump_version" BEFORE UPDATE ON "support_access_grants"
  FOR EACH ROW EXECUTE FUNCTION "plan_bump_version"();

-- Row level security: tenant-isolated, FORCE so the owner role is bound too.
ALTER TABLE "support_access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_access_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "support_access_grants" AS PERMISSIVE FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Grants. The API requests, decides, revokes and reads (never deletes: the history is evidence). The worker has no
-- table privilege at all: it closes expired grants through plan_support_access_expire below.
REVOKE ALL ON "support_access_grants" FROM PUBLIC, plan_app, plan_worker;
GRANT SELECT, INSERT, UPDATE ON "support_access_grants" TO plan_app;

-- ---------------------------------------------------------------------------------------------------------------
-- Auto-expiry. Discovery is a cross-tenant SELECT by the table owner, open only while the function has raised its
-- transaction-local flag; each expiry and its audit row are then written under that tenant's own context.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY support_access_expiry_scan ON "support_access_grants"
  AS PERMISSIVE FOR SELECT
  TO plan_migrator
  USING (current_setting('app.support_access_expiry', true) = 'on');

CREATE FUNCTION "plan_support_access_expire"(p_now timestamptz, p_limit integer)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_orgs uuid[];
  v_users uuid[];
  v_expires timestamptz[];
  v_count integer := 0;
  v_prev_org text := current_setting('app.org_id', true);
  i integer;
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'p_now is required' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.support_access_expiry', 'on', true);
  SELECT coalesce(array_agg(d."id" ORDER BY d."expires_at"), '{}'),
         coalesce(array_agg(d."organization_id" ORDER BY d."expires_at"), '{}'),
         coalesce(array_agg(d."requested_by_user_id" ORDER BY d."expires_at"), '{}'),
         coalesce(array_agg(d."expires_at" ORDER BY d."expires_at"), '{}')
    INTO v_ids, v_orgs, v_users, v_expires
    FROM (SELECT g."id", g."organization_id", g."requested_by_user_id", g."expires_at"
            FROM public."support_access_grants" g
           WHERE g."status" = 'active' AND g."expires_at" <= p_now
           ORDER BY g."expires_at"
           LIMIT p_limit) d;
  PERFORM set_config('app.support_access_expiry', 'off', true);

  FOR i IN 1 .. coalesce(array_length(v_ids, 1), 0) LOOP
    PERFORM set_config('app.org_id', v_orgs[i]::text, true);
    UPDATE public."support_access_grants"
       SET "status" = 'expired', "ended_at" = p_now, "updated_at" = p_now
     WHERE "id" = v_ids[i] AND "status" = 'active';
    IF FOUND THEN
      INSERT INTO public."audit_logs" ("organization_id", "operation", "resource_type", "resource_id", "summary", "outcome")
      VALUES (v_orgs[i], 'support_access.expired', 'support_access_grant', v_ids[i],
              jsonb_build_object('grantId', v_ids[i], 'requestedByUserId', v_users[i], 'expiresAt', v_expires[i]),
              'success');
      v_count := v_count + 1;
    END IF;
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_prev_org, ''), true);
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION "plan_support_access_expire"(timestamptz, integer) FROM PUBLIC, plan_app;
GRANT EXECUTE ON FUNCTION "plan_support_access_expire"(timestamptz, integer) TO plan_worker;

-- Existing organizations (review M-5): give their system owner role `support_access.manage`, so the owner can see and
-- decide support-access requests from day one. Idempotent (ON CONFLICT DO NOTHING). Same pattern as the template
-- backfill: plan_migrator is NOBYPASSRLS, so FORCE is lifted only inside this one statement.
INSERT INTO "permissions" ("key", "description")
VALUES ('support_access.manage', 'Grant, deny and revoke time-limited support access for platform operators')
ON CONFLICT ("key") DO NOTHING;

DO $$
BEGIN
  ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
  INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_id")
  SELECT r."organization_id", r."id", p."id"
  FROM "roles" r
  CROSS JOIN "permissions" p
  WHERE r."is_system" AND r."key" = 'owner' AND p."key" = 'support_access.manage'
  ON CONFLICT DO NOTHING;
  ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
  ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
END
$$;
