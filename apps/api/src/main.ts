import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { createLogger, initTelemetry, metricsToken } from '@plan/observability';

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

async function bootstrap(): Promise<void> {
  loadDevEnv();
  metricsToken(); // a weak one stops the start
  // Telemetry first so the instrumentations can patch http/pg/ioredis before the application modules load.
  const telemetry = await initTelemetry('plan-api');
  const { AppModule } = await import('./app.module.js');
  const { configureApp } = await import('./app.setup.js');
  const app = await NestFactory.create(AppModule);
  configureApp(app, { logger: createLogger({ service: 'plan-api' }) });
  process.once('beforeExit', () => void telemetry.shutdown());
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4000);
  await app.listen(port);
  console.log(`api listening on :${port}`);
}

void bootstrap();
