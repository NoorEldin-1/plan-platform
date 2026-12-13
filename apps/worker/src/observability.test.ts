import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHealthServer } from './health-server.js';
import { createLogger } from './logger.js';
import { createOutboxProcessor } from './outbox/processor.js';
import { fakeStore, handlerFor, record, registryOf } from './testing/fakes.js';

describe('worker logger', () => {
  it('redacts secrets in fields and adds the correlation id in scope', async () => {
    const { runWithCorrelation } = await import('@plan/observability');
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line));
    runWithCorrelation('corr-w', () =>
      logger.info('step', {
        accessToken: 'tok-123',
        headers: { authorization: 'Bearer z' },
        eventId: 'e1',
      }),
    );
    const out = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(out).toMatchObject({ correlationId: 'corr-w', eventId: 'e1', service: 'plan-worker' });
    expect(lines[0]).not.toContain('tok-123');
    expect(lines[0]).not.toContain('Bearer z');
  });
});

describe('correlation id from the outbox event reaches the job logs', () => {
  it('a handler log line carries the event correlation id without passing it explicitly', async () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line));
    const e = record({ correlationId: 'req-777' });
    const processor = createOutboxProcessor({
      store: fakeStore([e]),
      registry: registryOf(
        handlerFor(['test.event'], async () => {
          logger.info('handler ran');
        }),
      ),
      logger,
      maxAttempts: 5,
      backoff: { baseMs: 1000, maxMs: 60_000 },
    });
    await processor({
      eventId: e.id,
      organizationId: e.organizationId,
      eventType: e.eventType,
      attempt: e.attempts,
    });
    const handlerLine = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.message === 'handler ran');
    expect(handlerLine?.correlationId).toBe('req-777');
  });
});

describe('worker GET /metrics', () => {
  const make = (token: string | undefined) =>
    createHealthServer({
      metrics: { token, render: () => Promise.resolve('# TYPE plan_x counter\n') },
    });
  const servers: ReturnType<typeof make>[] = [];
  const start = async (token: string | undefined): Promise<string> => {
    const s = make(token);
    servers.push(s);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  let withToken = '';
  let without = '';
  beforeAll(async () => {
    withToken = await start('secret-metrics');
    without = await start(undefined);
  });
  afterAll(async () => {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  });

  it('requires the bearer token', async () => {
    expect((await fetch(`${withToken}/metrics`)).status).toBe(401);
    expect(
      (await fetch(`${withToken}/metrics`, { headers: { authorization: 'Bearer nope' } })).status,
    ).toBe(401);
    const ok = await fetch(`${withToken}/metrics`, {
      headers: { authorization: 'Bearer secret-metrics' },
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('# TYPE plan_x');
  });

  it('does not exist without a configured token', async () => {
    expect(
      (await fetch(`${without}/metrics`, { headers: { authorization: 'Bearer secret-metrics' } }))
        .status,
    ).toBe(404);
  });
});

describe('describeError', () => {
  it('bounds the work for a huge error body and redacts credentials', async () => {
    const { describeError } = await import('./logger.js');
    const started = Date.now();
    const text = describeError(new Error(`Bearer abc.def ${'x'.repeat(2_000_000)}`));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text).not.toContain('abc.def');
  });
});
