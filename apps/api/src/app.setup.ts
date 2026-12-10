import type { INestApplication } from '@nestjs/common';

export const API_PREFIX = 'api/v1';

/** Shared bootstrap config, also used by integration tests. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health', 'ready'] });
}
