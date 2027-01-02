import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { closeDb } from '@plan/database';
import { getMetrics, initTelemetry, metricsToken } from '@plan/observability';
import { loadWorkerConfig } from './config.js';
import { createHealthServer } from './health-server.js';
import { createLogger, describeError } from './logger.js';
import { loadProductionDeps, startWorker, type WorkerRuntime } from './runtime.js';

/**
 * Development convenience: load the repository `.env` (never overrides variables already set). Skipped in production
 * and when PLAN_SKIP_DOTENV=1 (hermetic runs such as scripts/e2e-stack.mjs).
 */
function loadDevEnv(): void {
  if (process.env.NODE_ENV === 'production' || process.env.PLAN_SKIP_DOTENV === '1') return;
  for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
  }
}

async function main(): Promise<void> {
  loadDevEnv();
  const telemetry = await initTelemetry('plan-worker');
  const logger = createLogger();
  const config = loadWorkerConfig();
  const state: { runtime?: WorkerRuntime } = {};
  let draining = false;

  const server = createHealthServer({
    checks: () =>
      state.runtime?.checks ?? [
        { name: 'startup', check: () => Promise.reject(new Error('starting')) },
      ],
    draining: () => draining,
    metrics: {
      token: metricsToken(),
      render: async () => {
        await state.runtime?.sampleMetrics();
        return getMetrics().registry.metrics();
      },
    },
  });
  await new Promise<void>((done) => server.listen(config.healthPort, done));
  logger.info('worker health listening', { port: config.healthPort });

  state.runtime = await startWorker(config, loadProductionDeps());

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    draining = true;
    logger.info('shutdown requested', { signal });
    const force = setTimeout(() => process.exit(1), config.shutdownTimeoutMs * 2 + 5_000);
    force.unref();
    await state.runtime?.stop();
    await new Promise<void>((done) => server.close(() => done()));
    await closeDb();
    await telemetry.shutdown().catch(() => undefined);
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => void shutdown(signal));
}

main().catch((error: unknown) => {
  createLogger().error('worker failed to start', { error: describeError(error) });
  process.exit(1);
});
