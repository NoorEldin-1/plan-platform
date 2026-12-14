import { startTestDatabase } from '@plan/testing';
import type { TestProject } from 'vitest/node';
import type { TestInfra } from '../../../apps/api/src/testing/provided.js';

/**
 * One pgvector/pgvector:0.8.7-pg16 for the whole acceptance run (real migrations, plan_app / plan_worker / plan_migrator roles exactly like the dev
 * stack). Set TEST_DATABASE_URL + TEST_DATABASE_MIGRATION_URL to reuse an already migrated database instead.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const db = await startTestDatabase();
  const infra: TestInfra = {
    appUrl: db.appUrl,
    migratorUrl: db.migratorUrl,
    workerUrl: db.workerUrl,
    issuerPort: 0,
  };
  project.provide('infra', infra);
  return async () => {
    await db.stop();
  };
}
