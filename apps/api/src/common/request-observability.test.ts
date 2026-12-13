import { createLogger } from '@plan/observability';
import { describe, expect, it } from 'vitest';
import { correlationMiddleware } from './correlation.js';
import { requestLogMiddleware } from './request-observability.js';

function setup() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    service: 'plan-api',
    destination: { write: (chunk: string) => void lines.push(JSON.parse(chunk)) },
  });
  return { lines, logger };
}

describe('requestLogMiddleware', () => {
  it('logs one completion line carrying the request correlation id and the route template only', () => {
    const { lines, logger } = setup();
    const req = {
      method: 'POST',
      baseUrl: '/api/v1',
      route: { path: '/posts/:id' },
      headers: { 'x-correlation-id': 'corr-abc' } as Record<string, string>,
      correlationId: undefined as string | undefined,
    };
    let finish: () => void = () => undefined;
    const res = {
      statusCode: 201,
      setHeader: () => undefined,
      once: (_: 'finish', cb: () => void) => (finish = cb),
    };
    correlationMiddleware(req, res, () => undefined);
    requestLogMiddleware(logger)(req, res, () => undefined);
    finish();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      message: 'request completed',
      correlationId: 'corr-abc',
      method: 'POST',
      route: '/api/v1/posts/:id',
      status: 201,
    });
    expect(JSON.stringify(lines[0])).not.toContain('headers');
  });

  it('marks unmatched routes', () => {
    const { lines, logger } = setup();
    let finish: () => void = () => undefined;
    const res = { statusCode: 404, once: (_: 'finish', cb: () => void) => (finish = cb) };
    requestLogMiddleware(logger)({ method: 'GET', correlationId: 'c' }, res, () => undefined);
    finish();
    expect(lines[0]).toMatchObject({ route: 'unmatched', status: 404 });
  });
});
