import type { PlanMetrics } from '@plan/observability';
import type { Queue } from 'bullmq';
import type { Logger } from './logger.js';
import { describeError } from './logger.js';

/**
 * Creation time (ms) of the OLDEST waiting job. BullMQ's list ordering is an implementation detail (new jobs are pushed
 * at one end, workers pop the other), so both ends of the waiting list are read and the smaller timestamp wins.
 */
export async function oldestWaitingTimestamp(queue: Pick<Queue, 'getWaiting' | 'getWaitingCount'>) {
  const count = await queue.getWaitingCount();
  if (count === 0) return undefined;
  const [head] = await queue.getWaiting(0, 0);
  // `count` can include prioritized jobs that are not in the list: a tail past the end is simply empty.
  const [tail] = await queue.getWaiting(Math.max(0, count - 1), Math.max(0, count - 1));
  const stamps = [head?.timestamp, tail?.timestamp].filter((t): t is number => t !== undefined);
  return stamps.length > 0 ? Math.min(...stamps) : undefined;
}

export interface SamplerDeps {
  metrics: PlanMetrics;
  logger: Logger;
  queueName: string;
  oldestWaiting(): Promise<number | undefined>;
  /** Absent when publishing is not configured. */
  countStalled: (() => Promise<number>) | undefined;
  now?: () => number;
  /** Per-sampler budget so a hung dependency never stalls the scrape. Default 2000 ms. */
  timeoutMs?: number;
}

/**
 * Refreshes the pull-style gauges. A failing sampler is logged as an error AND counted in
 * `plan_metrics_sample_failures_total{sampler}` (alerted on), and the scrape itself still succeeds.
 */
export async function sampleMetrics(deps: SamplerDeps): Promise<void> {
  const { metrics, logger } = deps;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? 2000;
  const run = async (sampler: string, fn: () => Promise<void>): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`sampler timed out after ${timeoutMs} ms`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      metrics.metricsSampleFailures.inc({ sampler });
      logger.error('metrics sampling failed', { sampler, error: describeError(error) });
    } finally {
      clearTimeout(timer);
    }
  };
  await run('queue_age', async () => {
    const oldest = await deps.oldestWaiting();
    metrics.queueOldestJobAge.set(
      { queue: deps.queueName },
      oldest === undefined ? 0 : Math.max(0, (now() - oldest) / 1000),
    );
  });
  const countStalled = deps.countStalled;
  if (countStalled) {
    await run('publishing_stalled', async () => {
      metrics.publishingJobsStalled.set(await countStalled());
    });
  }
}
