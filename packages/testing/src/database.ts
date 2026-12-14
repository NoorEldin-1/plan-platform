import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, createSystemDb, roleBootstrapSql, type PrismaClient } from '@plan/database';
import pg from 'pg';
import { createFactories, type Factories } from './factories.js';

const DB = 'plan_test';
const SUPER = { user: 'postgres', password: 'postgres' };
const MIGRATOR_PASSWORD = 'migrator-test-pw';
const APP_PASSWORD = 'app-test-pw';
const WORKER_PASSWORD = 'worker-test-pw';

/** Env vars that switch startTestDatabase() to an already-running, already-migrated database. */
export const TEST_DATABASE_ENV = {
  /** Connection string of the restricted runtime role (plan_app). */
  app: 'TEST_DATABASE_URL',
  /** Connection string of the migration role (plan_migrator), used for fixtures. */
  migrator: 'TEST_DATABASE_MIGRATION_URL',
  /** Connection string of the background worker's role (plan_worker). Optional: only worker tests need it. */
  worker: 'TEST_DATABASE_WORKER_URL',
} as const;

export interface TestDatabase {
  /** Runtime role (plan_app, NOBYPASSRLS): what the API connects as. */
  appUrl: string;
  /** Migration role (plan_migrator): fixtures and system work only. */
  migratorUrl: string;
  /**
   * Connection string of the worker role (plan_worker, NOBYPASSRLS): the only role allowed to call
   * plan_outbox_claim. In reuse mode it comes from TEST_DATABASE_WORKER_URL and is an empty string when unset.
   */
  workerUrl: string;
  /** Prisma client over appUrl. Use with withTenant(..., { db: appDb }). */
  appDb: PrismaClient;
  /** Prisma client over migratorUrl. Use with withSystem(..., { db: systemDb }). */
  systemDb: PrismaClient;
  /** Typed fixture factories bound to systemDb. */
  factories: Factories;
  /** True when TEST_DATABASE_URL was used instead of a container. */
  reused: boolean;
  /**
   * Connection string of the container's superuser (BYPASSRLS): inspection only, for suites that must see every
   * tenant's rows at once (the cross-tenant penetration suite). Undefined when an existing database is reused.
   */
  superUrl?: string;
  /** Disconnects the clients and stops the container (no-op for the container when reused). */
  stop: () => Promise<void>;
}

/** Absolute path of the @plan/database package directory (where prisma/ lives). */
function databasePackageDir(): string {
  const entry = createRequire(import.meta.url).resolve('@plan/database');
  return resolve(dirname(entry), '..');
}

/** Applies the real migrations with `prisma migrate deploy` as plan_migrator. */
function migrate(migratorUrl: string): void {
  const dir = databasePackageDir();
  const prismaBin = createRequire(resolve(dir, 'package.json')).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
    cwd: dir,
    env: { ...process.env, DATABASE_MIGRATION_URL: migratorUrl },
    stdio: 'pipe',
  });
}

function connect(
  appUrl: string,
  migratorUrl: string,
  workerUrl: string,
  reused: boolean,
  stopContainer: () => Promise<void>,
  superUrl?: string,
): TestDatabase {
  const appDb = createDb({ connectionString: appUrl, max: 5, applicationName: 'plan-test-app' });
  const systemDb = createSystemDb({
    connectionString: migratorUrl,
    max: 5,
    applicationName: 'plan-test-system',
  });
  return {
    appUrl,
    migratorUrl,
    workerUrl,
    appDb,
    systemDb,
    factories: createFactories(systemDb),
    reused,
    ...(superUrl ? { superUrl } : {}),
    stop: async () => {
      await Promise.all([appDb.$disconnect(), systemDb.$disconnect()]);
      await stopContainer();
    },
  };
}

/**
 * Starts a pgvector/pgvector:0.8.7-pg16 (PostgreSQL 16 + pgvector) Testcontainer, bootstraps plan_migrator/plan_app/plan_worker exactly
 * like the dev bootstrap, and applies the real migrations. Set
 * TEST_DATABASE_URL (+ TEST_DATABASE_MIGRATION_URL) to reuse an existing,
 * migrated database and skip the container. Fixtures use unique names, so a
 * shared database is safe to reuse across runs.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const reuseApp = process.env[TEST_DATABASE_ENV.app];
  if (reuseApp) {
    const reuseMigrator = process.env[TEST_DATABASE_ENV.migrator];
    if (!reuseMigrator) {
      throw new Error(
        `${TEST_DATABASE_ENV.app} is set but ${TEST_DATABASE_ENV.migrator} is not: fixtures need the plan_migrator connection string`,
      );
    }
    return connect(
      reuseApp,
      reuseMigrator,
      process.env[TEST_DATABASE_ENV.worker] ?? '',
      true,
      async () => undefined,
    );
  }

  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg16')
    .withDatabase(DB)
    .withUsername(SUPER.user)
    .withPassword(SUPER.password)
    .start();
  try {
    const host = container.getHost();
    const port = container.getMappedPort(5432);
    const url = (user: string, password: string): string =>
      `postgresql://${user}:${password}@${host}:${port}/${DB}`;

    const admin = new pg.Client({ connectionString: url(SUPER.user, SUPER.password) });
    await admin.connect();
    try {
      for (const sql of roleBootstrapSql({
        database: DB,
        migratorPassword: MIGRATOR_PASSWORD,
        appPassword: APP_PASSWORD,
        workerPassword: WORKER_PASSWORD,
      })) {
        await admin.query(sql);
      }
    } finally {
      await admin.end();
    }

    const migratorUrl = url('plan_migrator', MIGRATOR_PASSWORD);
    migrate(migratorUrl);
    return connect(
      url('plan_app', APP_PASSWORD),
      migratorUrl,
      url('plan_worker', WORKER_PASSWORD),
      false,
      async () => {
        await container.stop();
      },
      url(SUPER.user, SUPER.password),
    );
  } catch (e) {
    await container.stop().catch(() => undefined);
    throw e;
  }
}
