import type { INestApplication } from '@nestjs/common';
import { httpMetricsMiddleware, type PinoLogger } from '@plan/observability';
import { CLIENT_IP_RESOLVER, type ClientIpResolver } from './common/client-ip.js';
import { correlationMiddleware } from './common/correlation.js';
import { AllExceptionsFilter } from './common/error.filter.js';
import { requestLogMiddleware } from './common/request-observability.js';
import { ipRateLimitMiddleware } from './common/security/rate-limit.js';
import {
  RATE_LIMIT_CONFIG,
  RATE_LIMIT_STORE,
  type RateLimitConfig,
} from './common/security/rate-limit.config.js';
import type { RateLimitStore } from './common/security/rate-limit.store.js';
import {
  loadSecurityHeadersOptions,
  securityHeadersMiddleware,
} from './common/security/security-headers.js';
import { webhookRawBody } from './modules/webhooks/raw-body.js';

export const API_PREFIX = 'api/v1';

export interface AppSetupOptions {
  /** When given, one structured line is written per request, correlated by the request's correlation id. */
  logger?: PinoLogger;
}

/** Shared bootstrap config, also used by integration tests. */
export function configureApp(app: INestApplication, options: AppSetupOptions = {}): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health', 'ready', 'metrics'] });
  // No framework banner (`X-Powered-By: Express`).
  (app.getHttpAdapter().getInstance() as { disable?(setting: string): void }).disable?.(
    'x-powered-by',
  );
  app.use(securityHeadersMiddleware(loadSecurityHeadersOptions()));
  app.use(correlationMiddleware);
  if (options.logger) app.use(requestLogMiddleware(options.logger));
  app.use(httpMetricsMiddleware());
  // Global per-client-address limit, before routing and authentication (probes and /metrics are exempt).
  app.use(
    ipRateLimitMiddleware(
      app.get<RateLimitConfig>(RATE_LIMIT_CONFIG),
      app.get<RateLimitStore>(RATE_LIMIT_STORE),
      app.get<ClientIpResolver>(CLIENT_IP_RESOLVER),
    ),
  );
  // Before the body parsers: webhook signatures are verified over the raw bytes.
  app.use(webhookRawBody);
  app.useGlobalFilters(new AllExceptionsFilter());
}
