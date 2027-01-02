import { describe, expect, it } from 'vitest';
import {
  METRIC_NAMES,
  authorizeMetrics,
  createMetrics,
  getMetrics,
  httpMetricsMiddleware,
  metricsToken,
} from './metrics.js';

describe('metrics registry', () => {
  it('exposes every contract metric name except the backup textfile one', async () => {
    const text = await createMetrics().registry.metrics();
    for (const [key, name] of Object.entries(METRIC_NAMES)) {
      if (key === 'backupLastSuccess') continue;
      expect(text).toContain(`# TYPE ${name} `);
    }
  });

  it('the shared instance is a singleton with default process metrics', async () => {
    expect(getMetrics()).toBe(getMetrics());
    expect(await getMetrics().registry.metrics()).toContain('process_cpu_user_seconds_total');
  });

  it('records requests with the matched route, not the raw url', async () => {
    const metrics = createMetrics();
    const mw = httpMetricsMiddleware(metrics);
    let finish: () => void = () => undefined;
    const res = { statusCode: 200, once: (_: 'finish', cb: () => void) => (finish = cb) };
    mw(
      { method: 'GET', baseUrl: '/api/v1', path: '/x/1', route: { path: '/x/:id' } },
      res,
      () => undefined,
    );
    finish();
    mw({ method: 'GET', path: '/scan' }, { ...res, statusCode: 404 }, () => undefined);
    finish();
    const text = await metrics.registry.metrics();
    expect(text).toContain(
      'plan_http_requests_total{method="GET",route="/api/v1/x/:id",status="200"} 1',
    );
    expect(text).toContain('route="unmatched",status="404"');
    expect(text).not.toContain('/x/1');
  });

  it('does not record the metrics endpoint itself', async () => {
    const metrics = createMetrics();
    let called = false;
    httpMetricsMiddleware(metrics)(
      { method: 'GET', path: '/metrics' },
      { statusCode: 200, once: () => undefined },
      () => (called = true),
    );
    expect(called).toBe(true);
    expect(
      await metrics.registry.getSingleMetricAsString('plan_http_requests_total'),
    ).not.toContain('{');
  });
});

describe('metricsToken', () => {
  it('rejects METRICS_TOKEN shorter than 32 in production', () => {
    const weak = { NODE_ENV: 'production', METRICS_TOKEN: 'short' };
    expect(() => metricsToken(weak)).toThrow(/METRICS_TOKEN must be at least 32/);
    expect(metricsToken({ ...weak, METRICS_TOKEN: 'a'.repeat(32) })).toBe('a'.repeat(32));
    expect(metricsToken({ METRICS_TOKEN: 'short' })).toBe('short');
  });

  it('is optional', () => {
    expect(metricsToken({ NODE_ENV: 'production' })).toBeUndefined();
    expect(metricsToken({ NODE_ENV: 'production', METRICS_TOKEN: ' ' })).toBeUndefined();
  });
});

describe('authorizeMetrics', () => {
  it('is disabled without a token, denied without or with a wrong bearer, ok with the right one', () => {
    expect(authorizeMetrics('Bearer t', undefined)).toBe('disabled');
    expect(authorizeMetrics(undefined, 't')).toBe('denied');
    expect(authorizeMetrics('Bearer wrong', 't')).toBe('denied');
    expect(authorizeMetrics('Basic t', 't')).toBe('denied');
    expect(authorizeMetrics('Bearer t', 't')).toBe('ok');
    expect(authorizeMetrics(['Bearer t'], 't')).toBe('ok');
  });
});
