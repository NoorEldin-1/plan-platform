-- PLAN local bootstrap. Runs once, on first init of the data volume, as the
-- bootstrap superuser, connected to the `plan` database (POSTGRES_DB=plan).
-- DEV-ONLY passwords. Production uses real secrets supplied out of band.

-- plan_migrator: owns the database and schema objects, may create things.
CREATE ROLE plan_migrator LOGIN PASSWORD 'plan_migrator_dev'
  NOSUPERUSER NOCREATEROLE NOBYPASSRLS;

-- plan_app: runtime role. Not an owner, cannot bypass RLS, cannot create.
CREATE ROLE plan_app LOGIN PASSWORD 'plan_app_dev'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- plan_worker: the background worker (outbox dispatcher + consumers). Same attributes as plan_app but its own
-- identity: it alone may call plan_outbox_claim(), the one cross-tenant read path (see migration
-- 20261210000500_worker_role). Everything else it does runs under tenant RLS like the API.
CREATE ROLE plan_worker LOGIN PASSWORD 'plan_worker_dev'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

ALTER DATABASE plan OWNER TO plan_migrator;

-- Extensions need elevated rights, so create them here once.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
-- pgvector (embeddings, task 4.3): needs the pgvector/pgvector:0.8.7-pg16 image.
CREATE EXTENSION IF NOT EXISTS vector;

-- Tighten defaults: nobody gets implicit access.
REVOKE ALL ON DATABASE plan FROM PUBLIC;
GRANT CONNECT ON DATABASE plan TO plan_app, plan_worker, plan_migrator;
GRANT CREATE, TEMPORARY ON DATABASE plan TO plan_migrator;

ALTER SCHEMA public OWNER TO plan_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO plan_app, plan_worker;

-- Tables: NO default grant. Every migration that adds a table must
-- REVOKE then explicitly GRANT the minimal DML to plan_app (see
-- packages/database migrations). Deny-by-default for new tables.
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO plan_app;
-- Functions: NO default grant either (a function is callable only by the role a migration names; see
-- migration 20261210000500_worker_role, which also removes PUBLIC's implicit EXECUTE for future functions).
