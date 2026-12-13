import { createMetrics } from '@plan/observability';
import { describe, expect, it } from 'vitest';
import { oldestWaitingTimestamp, sampleMetrics } from './metrics-sampler.js';
import { capturingLogger } from './testing/fakes.js';

const job = (timestamp: number) => ({ timestamp }) as never;

describe('oldestWaitingTimestamp', () => {
  it('is undefined for an empty queue', async () => {
    const queue = { getWaitingCount: async () => 0, getWaiting: async () => [] };
    expect(await oldestWaitingTimestamp(queue as never)).toBeUndefined();
  });

  it.each([
    ['oldest at the head', [100, 200, 300]],
    ['oldest at the tail', [300, 200, 100]],
  ])('picks the oldest job whatever the list order (%s)', async (_n, stamps) => {
    const queue = {
      getWaitingCount: async () => stamps.length,
      getWaiting: async (a: number) => [job(stamps[a]!)],
    };
    expect(await oldestWaitingTimestamp(queue as never)).toBe(100);
  });
});

describe('sampleMetrics', () => {
  const base = () => ({ metrics: createMetrics(), logger: capturingLogger(), queueName: 'outbox' });

  it('sets queue age and the stalled gauge', async () => {
    const d = base();
    await sampleMetrics({
      ...d,
      oldestWaiting: async () => 1_000,
      countStalled: async () => 3,
      now: () => 31_000,
    });
    const text = await d.metrics.registry.metrics();
    expect(text).toContain('plan_queue_oldest_job_age_seconds{queue="outbox"} 30');
    expect(text).toContain('plan_publishing_jobs_stalled 3');
  });

  it('reports 0 for an empty queue and skips the stalled sampler when publishing is off', async () => {
    const d = base();
    await sampleMetrics({ ...d, oldestWaiting: async () => undefined, countStalled: undefined });
    expect(await d.metrics.registry.metrics()).toContain(
      'plan_queue_oldest_job_age_seconds{queue="outbox"} 0',
    );
  });

  it('a failing sampler is counted and logged, never silent, and the other sampler still runs', async () => {
    const d = base();
    await sampleMetrics({
      ...d,
      oldestWaiting: async () => {
        throw new Error('valkey down');
      },
      countStalled: async () => 2,
    });
    const text = await d.metrics.registry.metrics();
    expect(text).toContain('plan_metrics_sample_failures_total{sampler="queue_age"} 1');
    expect(text).toContain('plan_publishing_jobs_stalled 2');
    expect(
      d.logger.lines.some((l) => l.level === 'error' && l.message === 'metrics sampling failed'),
    ).toBe(true);
  });

  it('a hung sampler times out as a failure instead of stalling the scrape', async () => {
    const d = base();
    const started = Date.now();
    await sampleMetrics({
      ...d,
      timeoutMs: 20,
      oldestWaiting: () => new Promise(() => undefined),
      countStalled: async () => 1,
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await d.metrics.registry.metrics()).toContain(
      'plan_metrics_sample_failures_total{sampler="queue_age"} 1',
    );
  });
});
