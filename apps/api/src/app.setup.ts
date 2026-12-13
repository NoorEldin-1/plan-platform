import type { INestApplication } from '@nestjs/common';
import { httpMetricsMiddleware, type PinoLogger } from '@plan/observability';
import { correlationMiddleware } from './common/correlation.js';
import { AllExceptionsFilter } from './common/error.filter.js';
import { requestLogMiddleware } from './common/request-observability.js';
import { webhookRawBody } from './modules/webhooks/raw-body.js';

export const API_PREFIX = 'api/v1';

export interface AppSetupOptions {
  /** When given, one structured line is written per request, correlated by the request's correlation id. */
  logger?: PinoLogger;
}

/** Shared bootstrap config, also used by integration tests. */
export function configureApp(app: INestApplication, options: AppSetupOptions = {}): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health', 'ready', 'metrics'] });
  app.use(correlationMiddleware);
  if (options.logger) app.use(requestLogMiddleware(options.logger));
  app.use(httpMetricsMiddleware());
  // Before the body parsers: webhook signatures are verified over the raw bytes.
  app.use(webhookRawBody);
  app.useGlobalFilters(new AllExceptionsFilter());
}
