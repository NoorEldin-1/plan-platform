/**
 * SQL that bootstraps the three database roles and the database/schema ownership
 * model. Used by the integration tests; the local dev stack has the equivalent in
 * infrastructure/postgres/init. Run it as a superuser connected to the target
 * database. Passwords are literals escaped here, not interpolated by callers.
 */
export interface RoleBootstrapOptions {
  database: string;
  migratorPassword: string;
  appPassword: string;
  /** plan_worker: the background worker's own login (see migration 20261210000500_worker_role). */
  workerPassword: string;
}

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const ident = (s: string): string => `"${s.replace(/"/g, '""')}"`;

export function roleBootstrapSql(o: RoleBootstrapOptions): string[] {
  const db = ident(o.database);
  return [
    `CREATE ROLE plan_migrator LOGIN PASSWORD ${lit(o.migratorPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    `CREATE ROLE plan_app LOGIN PASSWORD ${lit(o.appPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    // plan_worker: the outbox dispatcher and consumers. Same attributes as plan_app, but a separate identity so the
    // one cross-tenant capability (plan_outbox_claim) can be granted to it alone.
    `CREATE ROLE plan_worker LOGIN PASSWORD ${lit(o.workerPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    `ALTER DATABASE ${db} OWNER TO plan_migrator`,
    `REVOKE ALL ON DATABASE ${db} FROM PUBLIC`,
    `GRANT CONNECT ON DATABASE ${db} TO plan_app, plan_worker, plan_migrator`,
    `GRANT CREATE, TEMPORARY ON DATABASE ${db} TO plan_migrator`,
    `ALTER SCHEMA public OWNER TO plan_migrator`,
    // pgvector is not a trusted extension: the superuser creates it (needs the pgvector/pgvector:0.8.7-pg16 image).
    `CREATE EXTENSION IF NOT EXISTS vector`,
    `REVOKE ALL ON SCHEMA public FROM PUBLIC`,
    `GRANT USAGE ON SCHEMA public TO plan_app, plan_worker`,
    // Same permissive default privileges as the dev bootstrap: the migration
    // must tighten them itself (REVOKE-then-GRANT), which the tests prove.
    `ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO plan_app`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO plan_app`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE plan_migrator IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO plan_app`,
  ];
}
