import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { roleBootstrapSql } from '../roles.js';
import type { PgUrls } from './provided.js';

const DB = 'plan_test';
const SUPER = { user: 'postgres', password: 'postgres' };
const MIGRATOR_PASSWORD = 'migrator-test-pw';
const APP_PASSWORD = 'app-test-pw';
const WORKER_PASSWORD = 'worker-test-pw';

/**
 * Starts one pgvector/pgvector:0.8.7-pg16 container for the whole run, creates the three roles the
 * same way the dev bootstrap does, then applies the REAL migrations with
 * `prisma migrate deploy` as plan_migrator (exactly what `pnpm migrate` does).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg16')
    .withDatabase(DB)
    .withUsername(SUPER.user)
    .withPassword(SUPER.password)
    .start();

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

  const urls: PgUrls = {
    superuser: url(SUPER.user, SUPER.password),
    migrator: url('plan_migrator', MIGRATOR_PASSWORD),
    app: url('plan_app', APP_PASSWORD),
    worker: url('plan_worker', WORKER_PASSWORD),
  };

  const prismaBin = createRequire(import.meta.url).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
    cwd: new URL('../..', import.meta.url),
    env: { ...process.env, DATABASE_MIGRATION_URL: urls.migrator },
    stdio: 'pipe',
  });

  project.provide('pgUrls', urls);

  return async () => {
    await container.stop();
  };
}
