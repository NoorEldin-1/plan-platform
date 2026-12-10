-- PLAN local bootstrap. Runs once, on first init of the data volume, as the
-- bootstrap superuser, connected to the `plan` database (POSTGRES_DB=plan).
-- DEV-ONLY passwords. Production uses real secrets supplied out of band.

-- plan_migrator: owns the database and schema objects, may create things.
CREATE ROLE plan_migrator LOGIN PASSWORD 'plan_migrator_dev'
  NOSUPERUSER NOCREATEROLE NOBYPASSRLS;

-- plan_app: runtime role. Not an owner, cannot bypass RLS, cannot create.
CREATE ROLE plan_app LOGIN PASSWORD 'plan_app_dev'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

ALTER DATABASE plan OWNER TO plan_migrator;

-- Extensions need elevated rights, so create them here once.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- Tighten defaults: nobody gets implicit access.
REVOKE ALL ON DATABASE plan FROM PUBLIC;
GRANT CONNECT ON DATABASE plan TO plan_app, plan_migrator;
GRANT CREATE, TEMPORARY ON DATABASE plan TO plan_migrator;

ALTER SCHEMA public OWNER TO plan_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO plan_app;

-- Tables: NO default grant. Every migration that adds a table must
-- REVOKE then explicitly GRANT the minimal DML to plan_app (see
-- packages/database migrations). Deny-by-default for new tables.
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO plan_app;
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO plan_app;
