-- Row-level security, integrity constraints and least-privilege grants.
-- Hand-written companion to 20261210000100_init (Prisma cannot express any of
-- this). Runs as plan_migrator, the owner of every object.
--
-- Tenant context contract (see ADR-002):
--   app.org_id            organization the transaction acts in
--   app.user_id           acting user (identity, not tenancy)
--   app.invite_token_hash sha-256 of an invitation token being looked up
-- All three are set with set_config(..., true) i.e. transaction-local.
-- After a transaction ends a custom GUC reads back as '' (not NULL), hence the
-- NULLIF(..., '') in every policy: "no context" must mean "no rows", never an
-- invalid-uuid error and never a match.

-- ---------------------------------------------------------------------------
-- 0. Preconditions: fail loudly if the role model is not what we rely on.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb INTO r
    FROM pg_roles WHERE rolname = 'plan_app';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'role plan_app must exist before migrating (see src/roles.ts / infrastructure/postgres/init)';
  END IF;
  IF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb THEN
    RAISE EXCEPTION 'plan_app must be NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB';
  END IF;
  IF current_user = 'plan_app' THEN
    RAISE EXCEPTION 'migrations must run as the owner role (plan_migrator), not plan_app';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. Integrity constraints that Prisma cannot model
-- ---------------------------------------------------------------------------
ALTER TABLE "users"
  ADD CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email")),
  ADD CONSTRAINT "users_email_not_blank" CHECK (length(btrim("email")) > 0);

ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_slug_format" CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{1,62}$');

ALTER TABLE "departments"
  ADD CONSTRAINT "departments_no_self_parent" CHECK ("parent_id" IS NULL OR "parent_id" <> "id");

ALTER TABLE "memberships"
  ADD CONSTRAINT "memberships_no_self_report"
  CHECK ("reports_to_membership_id" IS NULL OR "reports_to_membership_id" <> "id");

ALTER TABLE "membership_role_grants"
  ADD CONSTRAINT "grants_scope_shape" CHECK (
    ("scope_type" = 'organization' AND "scope_id" IS NULL)
    OR ("scope_type" <> 'organization' AND "scope_id" IS NOT NULL)
  );

-- one live grant per (membership, role, scope); revoked grants are history
CREATE UNIQUE INDEX "membership_role_grants_live_unique"
  ON "membership_role_grants" ("organization_id", "membership_id", "role_id", "scope_type", "scope_id")
  NULLS NOT DISTINCT
  WHERE "revoked_at" IS NULL;

ALTER TABLE "invitations"
  ADD CONSTRAINT "invitations_email_lowercase" CHECK ("email" = lower("email")),
  ADD CONSTRAINT "invitations_expiry_after_creation" CHECK ("expires_at" > "created_at"),
  ADD CONSTRAINT "invitations_single_outcome" CHECK ("accepted_at" IS NULL OR "revoked_at" IS NULL),
  ADD CONSTRAINT "invitations_token_hash_shape" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_positive_versions" CHECK ("revision" >= 1 AND "schema_version" >= 1 AND "attempts" >= 0);

CREATE INDEX "outbox_events_pending_idx"
  ON "outbox_events" ("available_at") WHERE "dispatched_at" IS NULL;

ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "idempotency_keys_expiry_after_creation" CHECK ("expires_at" > "created_at");

-- Polymorphic grant scope: workspace and department scopes must point at a row
-- of the SAME organization. (project/resource tables arrive in Phase 2 and
-- extend this function.) Runs as the invoking role, so RLS applies inside it.
CREATE FUNCTION "plan_check_grant_scope"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."scope_type" = 'workspace' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "workspaces" w
       WHERE w."organization_id" = NEW."organization_id" AND w."id" = NEW."scope_id"
    ) THEN
      RAISE EXCEPTION 'grant scope workspace % not found in organization %', NEW."scope_id", NEW."organization_id"
        USING ERRCODE = '23503';
    END IF;
  ELSIF NEW."scope_type" = 'department' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "departments" d
       WHERE d."organization_id" = NEW."organization_id" AND d."id" = NEW."scope_id"
    ) THEN
      RAISE EXCEPTION 'grant scope department % not found in organization %', NEW."scope_id", NEW."organization_id"
        USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "membership_role_grants_scope_check"
  BEFORE INSERT OR UPDATE OF "organization_id", "scope_type", "scope_id"
  ON "membership_role_grants"
  FOR EACH ROW EXECUTE FUNCTION "plan_check_grant_scope"();

-- ---------------------------------------------------------------------------
-- 2. Row-level security
-- ---------------------------------------------------------------------------

-- 2a. Uniform tenant tables: one FOR ALL policy keyed on organization_id.
--     (audit_logs is handled separately: append-only.)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'workspaces', 'departments', 'teams', 'memberships', 'roles',
    'role_permissions', 'membership_role_grants', 'invitations',
    'outbox_events', 'idempotency_keys'
  ]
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

-- 2b. organizations: the tenant root; its own id is the tenant id.
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "organizations"
  AS PERMISSIVE FOR ALL
  USING ("id" = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Organization switcher: a signed-in user may READ the organizations they hold
-- an active membership in, without choosing a tenant first. Read-only.
CREATE POLICY member_can_read ON "organizations"
  AS PERMISSIVE FOR SELECT
  USING ("id" IN (
    SELECT m."organization_id" FROM "memberships" m
     WHERE m."user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
       AND m."status" = 'active'
  ));

-- 2c. memberships: besides the tenant policy, a user can READ their own
--     memberships across organizations (identity resolution / switcher).
CREATE POLICY own_memberships_read ON "memberships"
  AS PERMISSIVE FOR SELECT
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- 2d. invitations: a not-yet-member presenting a token can find exactly the
--     row whose hash they hold (to learn which organization to act in). Read-only.
CREATE POLICY token_lookup ON "invitations"
  AS PERMISSIVE FOR SELECT
  USING ("token_hash" = NULLIF(current_setting('app.invite_token_hash', true), ''));

-- 2e. audit_logs: append-only. Policies exist for SELECT and INSERT only, so
--     UPDATE and DELETE are denied by RLS even if a grant is added by mistake.
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_read ON "audit_logs"
  AS PERMISSIVE FOR SELECT
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY tenant_append ON "audit_logs"
  AS PERMISSIVE FOR INSERT
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3. Grants: plan_migrator owns; plan_app gets DML only, nothing else.
--    Wipe first: the local bootstrap uses ALTER DEFAULT PRIVILEGES, which
--    would otherwise hand plan_app UPDATE/DELETE on audit_logs and any access
--    to _prisma_migrations. Future migrations that add tables MUST follow the
--    same REVOKE-then-GRANT pattern.
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM plan_app;
REVOKE ALL ON FUNCTION "plan_check_grant_scope"() FROM PUBLIC, plan_app; -- trigger-only
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM plan_app;
GRANT USAGE ON SCHEMA public TO plan_app;

-- global tables
GRANT SELECT, INSERT, UPDATE ON "users" TO plan_app;
GRANT SELECT ON "permissions" TO plan_app; -- catalog is managed by migrations/seed only

-- tenant root: no DELETE (organizations are archived, never dropped at runtime)
GRANT SELECT, INSERT, UPDATE ON "organizations" TO plan_app;

-- tenant tables
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "workspaces", "departments", "teams", "memberships", "roles",
  "role_permissions", "membership_role_grants", "invitations",
  "outbox_events", "idempotency_keys"
TO plan_app;

-- append-only evidence
GRANT SELECT, INSERT ON "audit_logs" TO plan_app;
