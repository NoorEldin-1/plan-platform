import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { oldestWaitingTimestamp } from './metrics-sampler.js';
import './testing/provided.js';

describe('oldestWaitingTimestamp against a real BullMQ queue', () => {
  const infra = inject('infra');
  let connection: Redis;
  let queue: Queue;
  beforeAll(async () => {
    connection = new Redis(infra.valkeyUrl, { maxRetriesPerRequest: null });
    queue = new Queue(`age-${randomUUID()}`, { connection, prefix: 'plan-metrics-test' });
  });
  afterAll(async () => {
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    connection.disconnect();
  });

  it('returns the creation time of the OLDEST of several waiting jobs', async () => {
    expect(await oldestWaitingTimestamp(queue)).toBeUndefined();
    const first = await queue.add('a', { n: 1 });
    await new Promise((r) => setTimeout(r, 25));
    const second = await queue.add('b', { n: 2 });
    await new Promise((r) => setTimeout(r, 25));
    const third = await queue.add('c', { n: 3 });
    expect(second.timestamp).toBeGreaterThan(first.timestamp);
    expect(await oldestWaitingTimestamp(queue)).toBe(first.timestamp);
    expect(third.timestamp).toBeGreaterThan(second.timestamp);
  });
});
