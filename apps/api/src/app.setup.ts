import type { INestApplication } from '@nestjs/common';
import { correlationMiddleware } from './common/correlation.js';
import { AllExceptionsFilter } from './common/error.filter.js';

export const API_PREFIX = 'api/v1';

/** Shared bootstrap config, also used by integration tests. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health', 'ready'] });
  app.use(correlationMiddleware);
  app.useGlobalFilters(new AllExceptionsFilter());
}
