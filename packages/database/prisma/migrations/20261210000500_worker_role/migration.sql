-- Task 1.14 hardening: the background worker gets its own database identity, plan_worker.
--
-- Why: plan_outbox_claim() is the ONE cross-tenant read path in the system (it hands the dispatcher due outbox
-- events of every tenant). Granting it to plan_app, the API's runtime role, meant that anyone who obtained the
-- API's database credentials (or an injection primitive inside the API) could enumerate and lease every tenant's
-- pending events. Now only plan_worker can call it, and plan_worker holds nothing but the DML the worker needs.
--
-- Same role model as plan_app: LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, owns nothing. After the
-- claim, every statement the worker issues runs inside a tenant transaction (SET LOCAL app.org_id) under the
-- ordinary tenant_isolation policies, exactly like an API request.
--
-- The role itself is created by the bootstrap (infrastructure/postgres/init, roleBootstrapSql): creating roles
-- needs CREATEROLE, which plan_migrator deliberately lacks.

-- ---------------------------------------------------------------------------
-- 0. Preconditions: fail loudly if the role model is not what we rely on.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin INTO r
    FROM pg_roles WHERE rolname = 'plan_worker';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'role plan_worker must exist before migrating (see src/roles.ts / infrastructure/postgres/init; an existing dev volume needs `pnpm dev:reset`)';
  END IF;
  IF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb THEN
    RAISE EXCEPTION 'plan_worker must be NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB';
  END IF;
  IF NOT r.rolcanlogin THEN
    RAISE EXCEPTION 'plan_worker must be a LOGIN role';
  END IF;
  IF current_user = 'plan_worker' THEN
    RAISE EXCEPTION 'migrations must run as the owner role (plan_migrator), not plan_worker';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. The cross-tenant claim path belongs to plan_worker alone.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION "plan_outbox_claim"(integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "plan_outbox_claim"(integer, integer, integer) FROM plan_app;
GRANT EXECUTE ON FUNCTION "plan_outbox_claim"(integer, integer, integer) TO plan_worker;

-- Deny by default for functions created from now on: a new function is executable by nobody until a migration
-- names the role (PostgreSQL otherwise grants EXECUTE to PUBLIC, and the local bootstrap used to grant it to plan_app).
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM plan_app;

-- ---------------------------------------------------------------------------
-- 2. plan_worker: only the DML the dispatcher and the delivery handlers need.
--    REVOKE first (the bootstrap's default privileges may have granted more), then GRANT.
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM plan_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM plan_worker;
REVOKE CREATE ON SCHEMA public FROM plan_worker;
GRANT USAGE ON SCHEMA public TO plan_worker;

-- Outbox: read the event it was handed, mark it dispatched / dead-lettered / retry later. Never creates or
-- deletes events (the API's transactional writes create them; retention removes them).
GRANT SELECT, UPDATE ON "outbox_events" TO plan_worker;

-- Delivery ledger (idempotency of at-least-once delivery): claim, mark sent, release.
GRANT SELECT, INSERT, UPDATE, DELETE ON "idempotency_keys" TO plan_worker;
