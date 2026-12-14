import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import type { TestInfra } from './provided.js';

const DB = 'plan_test';
const SUPER = { user: 'postgres', password: 'postgres' };
const MIGRATOR_PASSWORD = 'migrator-test-pw';
const APP_PASSWORD = 'app-test-pw';
const WORKER_PASSWORD = 'worker-test-pw';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

/**
 * One pgvector/pgvector:0.8.7-pg16 (PostgreSQL 16 + pgvector) for the whole run: bootstrap roles exactly like the dev stack, apply the
 * REAL migrations as plan_migrator, then seed Org A / Org B for the test issuer's URL.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const issuerPort = await freePort();
  // SEED.oidcIssuer is read at import time of @plan/database, so set the env first.
  process.env.OIDC_ISSUER = `http://127.0.0.1:${issuerPort}`;
  const database = await import('@plan/database');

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
    for (const sql of database.roleBootstrapSql({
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

  const infra: TestInfra = {
    appUrl: url('plan_app', APP_PASSWORD),
    migratorUrl: url('plan_migrator', MIGRATOR_PASSWORD),
    workerUrl: url('plan_worker', WORKER_PASSWORD),
    issuerPort,
  };

  const dbPackage = fileURLToPath(new URL('../../../../packages/database/', import.meta.url));
  const prismaBin = createRequire(pathToFileURL(`${dbPackage}package.json`)).resolve(
    'prisma/build/index.js',
  );
  execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_MIGRATION_URL: infra.migratorUrl },
    stdio: 'pipe',
  });

  const systemDb = database.createSystemDb({ connectionString: infra.migratorUrl });
  try {
    await database.seed(systemDb);
  } finally {
    await systemDb.$disconnect();
  }

  project.provide('infra', infra);
  return async () => {
    await container.stop();
  };
}
