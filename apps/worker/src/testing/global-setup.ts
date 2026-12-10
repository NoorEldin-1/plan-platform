import { startTestDatabase } from '@plan/testing';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';
import type { WorkerTestInfra } from './provided.js';

/**
 * One PostgreSQL (real migrations, real roles), one Valkey and one Mailpit for the whole run. The Valkey and
 * Mailpit images are the same ones the dev stack uses (infrastructure/docker-compose.dev.yml).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [database, valkey, mailpit] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('valkey/valkey:8')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
    new GenericContainer('axllent/mailpit:latest')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/livez', 8025))
      .start(),
  ]);

  const infra: WorkerTestInfra = {
    appUrl: database.appUrl,
    migratorUrl: database.migratorUrl,
    workerUrl: database.workerUrl,
    valkeyUrl: `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
    smtpHost: mailpit.getHost(),
    smtpPort: mailpit.getMappedPort(1025),
    mailpitApi: `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`,
  };
  project.provide('infra', infra);

  return async () => {
    await Promise.allSettled([database.stop(), valkey.stop(), mailpit.stop()]);
  };
}
