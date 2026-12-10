import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { OutboxJob, JobSink } from './outbox/types.js';
import type { ProcessOutcome } from './outbox/processor.js';

export interface QueueConnectionOptions {
  valkeyUrl: string;
}

/**
 * One ioredis connection shared by the Queue (producer) and the health check. BullMQ requires
 * `maxRetriesPerRequest: null` for the blocking worker connection, which it duplicates from this one.
 */
export function createValkeyConnection({ valkeyUrl }: QueueConnectionOptions): Redis {
  return new Redis(valkeyUrl, { maxRetriesPerRequest: null, enableReadyCheck: true });
}

export interface OutboxQueue extends JobSink {
  readonly queue: Queue<OutboxJob>;
  close(): Promise<void>;
}

export interface QueueOptions {
  connection: Redis;
  name: string;
  prefix: string;
}

/** Job ids are unique per (event, attempt): a failed attempt never blocks the next attempt's job id. */
export const jobIdFor = (job: OutboxJob): string => `${job.eventId}_${job.attempt}`;

export function createOutboxQueue({ connection, name, prefix }: QueueOptions): OutboxQueue {
  const queue = new Queue<OutboxJob>(name, {
    connection,
    prefix,
    defaultJobOptions: {
      // Retries are owned by the outbox (database), not by BullMQ: one queue attempt per delivery attempt.
      attempts: 1,
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 7 * 86_400, count: 5000 },
    },
  });
  return {
    queue,
    async enqueue(job) {
      await queue.add(job.eventType, job, { jobId: jobIdFor(job) });
    },
    async close() {
      await queue.close();
    },
  };
}

export interface ConsumerOptions {
  connection: Redis;
  name: string;
  prefix: string;
  concurrency: number;
  process(job: OutboxJob): Promise<ProcessOutcome>;
}

export interface OutboxConsumer {
  readonly worker: Worker<OutboxJob>;
  /** Waits for active jobs (or `force` abandons them: they are re-delivered after their lease). */
  close(force?: boolean): Promise<void>;
}

export function createOutboxConsumer({
  connection,
  name,
  prefix,
  concurrency,
  process,
}: ConsumerOptions): OutboxConsumer {
  const worker = new Worker<OutboxJob, ProcessOutcome>(
    name,
    (job: Job<OutboxJob>) => process(job.data),
    {
      connection,
      prefix,
      concurrency,
      // A job that stalls (worker died) is picked up again; handlers are idempotent.
      stalledInterval: 30_000,
      maxStalledCount: 2,
    },
  );
  // BullMQ emits 'error' for connection problems; without a listener Node would crash the process.
  worker.on('error', () => undefined);
  return {
    worker,
    async close(force = false) {
      await worker.close(force);
    },
  };
}
