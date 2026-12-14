import { startTestDatabase } from '@plan/testing';
import { startSeaweedFs } from '@plan/storage/testing';
import type { StorageConfig } from '@plan/storage';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';
import type { TestInfra } from '../../../apps/api/src/testing/provided.js';

export interface SecurityInfra extends TestInfra {
  /** Container superuser (BYPASSRLS): inspection of every tenant at once. Never used to act. */
  superUrl: string;
  valkeyUrl: string;
  storage: StorageConfig;
}

declare module 'vitest' {
  export interface ProvidedContext {
    security: SecurityInfra;
  }
}

/**
 * One PostgreSQL (real migrations and roles), one S3-compatible object store and one Valkey for the whole run.
 * Nothing is reused from a developer machine: the suite only runs in CI (job `security`).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [db, s3, valkey] = await Promise.all([
    startTestDatabase(),
    startSeaweedFs('plan-security'),
    new GenericContainer('valkey/valkey:8')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  ]);
  if (!db.superUrl) throw new Error('the security suite needs its own database container');
  const infra: SecurityInfra = {
    appUrl: db.appUrl,
    migratorUrl: db.migratorUrl,
    workerUrl: db.workerUrl,
    issuerPort: 0,
    superUrl: db.superUrl,
    valkeyUrl: `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
    storage: s3.config,
  };
  project.provide('security', infra);
  project.provide('infra', infra);
  return async () => {
    await Promise.allSettled([db.stop(), s3.stop(), valkey.stop()]);
  };
}
