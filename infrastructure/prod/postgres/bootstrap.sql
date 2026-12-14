-- PLAN production database bootstrap (task 4.10). Idempotent: the `db-bootstrap` one-shot service runs it on EVERY
-- deploy, before `migrate`, as the PostgreSQL superuser, for a fresh volume and for an existing database alike.
-- It is the production counterpart of infrastructure/postgres/init/01-roles-and-db.sql (same roles, same grants), with
-- passwords supplied as psql variables from the environment instead of development literals:
--   psql -v migrator_password=... -v app_password=... -v worker_password=... -v keycloak_password=... -v backup_password=...
-- Re-running it also rotates the role passwords to the current values.
\set ON_ERROR_STOP on

-- Roles (created once, password re-applied every run).
SELECT format('CREATE ROLE plan_migrator LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plan_migrator') \gexec
SELECT format('CREATE ROLE plan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plan_app') \gexec
SELECT format('CREATE ROLE plan_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'worker_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plan_worker') \gexec
SELECT format('CREATE ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'keycloak_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keycloak') \gexec

-- plan_backup (task 4.11): read-only, BYPASSRLS (FORCE RLS applies even to table owners), used only by the backup job.
SELECT format('CREATE ROLE plan_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD %L', :'backup_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plan_backup') \gexec
GRANT pg_read_all_data TO plan_backup;

-- Attributes and passwords are RE-ASSERTED on every run, so a role created by hand or by an older version is brought
-- back to the intended privileges (runtime roles never bypass RLS; only plan_backup does).
-- Password rotation: re-applying an unchanged value is harmless. A CHANGED value takes effect here, before the
-- application containers are recreated: running pools keep their sessions, but new connections of the old containers
-- fail until `up` recreates them a moment later (deploy.sh). Rotate during a deploy, not on a running stack alone.
SELECT format('ALTER ROLE plan_migrator LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'migrator_password') \gexec
SELECT format('ALTER ROLE plan_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'app_password') \gexec
SELECT format('ALTER ROLE plan_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'worker_password') \gexec
SELECT format('ALTER ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'keycloak_password') \gexec
SELECT format('ALTER ROLE plan_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD %L', :'backup_password') \gexec

-- Identity provider database (Keycloak), owned by its own role, isolated from the application database.
SELECT 'CREATE DATABASE keycloak OWNER keycloak'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'keycloak') \gexec
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE keycloak TO plan_backup;

-- Application database (POSTGRES_DB=plan creates it on a fresh volume).
SELECT 'CREATE DATABASE plan'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'plan') \gexec
ALTER DATABASE plan OWNER TO plan_migrator;

\connect plan

-- Extensions need superuser rights (pgvector is not a trusted extension), so they are created here, before any
-- migration runs, on fresh AND existing databases.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

REVOKE ALL ON DATABASE plan FROM PUBLIC;
GRANT CONNECT ON DATABASE plan TO plan_app, plan_worker, plan_migrator, plan_backup;
GRANT CREATE, TEMPORARY ON DATABASE plan TO plan_migrator;

ALTER SCHEMA public OWNER TO plan_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO plan_app, plan_worker;

-- Tables get NO default grant (every migration grants explicitly). Sequences: usage for the runtime role.
ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO plan_app;
