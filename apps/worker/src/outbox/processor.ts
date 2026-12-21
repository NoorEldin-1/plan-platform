import { runWithCorrelation } from '@plan/observability';
import { backoffDelayMs, type BackoffOptions } from '../backoff.js';
import { DependencyDownError, PermanentDeliveryError } from '../errors.js';
import type { HandlerRegistry } from '../handlers/registry.js';
import { describeError, type Logger } from '../logger.js';
import type { OutboxJob, OutboxStore } from './types.js';

export type ProcessOutcome =
  | 'delivered'
  /** Already delivered / dead-lettered / unknown: nothing to do (a redelivered job is harmless). */
  | 'skipped';

export interface ProcessorDeps {
  store: OutboxStore;
  registry: HandlerRegistry;
  logger: Logger;
  maxAttempts: number;
  backoff: BackoffOptions;
  now?: () => Date;
  random?: () => number;
}

/** What went wrong with a job, after the database already recorded it (retry scheduled or dead-lettered). */
export class OutboxJobError extends Error {
  override readonly name = 'OutboxJobError';
  constructor(
    message: string,
    readonly outcome: 'retry' | 'dead_letter',
    override readonly cause: unknown,
  ) {
    super(message);
  }
}

/**
 * Consumer side: runs in the tenant's own context. The job only names the event; the row (and therefore the
 * payload) is re-read from the database, which stays the source of truth for delivery state.
 */
export function createOutboxProcessor(
  deps: ProcessorDeps,
): (job: OutboxJob) => Promise<ProcessOutcome> {
  const { store, registry, logger, maxAttempts, backoff } = deps;
  const now = deps.now ?? (() => new Date());

  return async function process(job) {
    const event = await store.load(job.organizationId, job.eventId);
    if (!event) {
      logger.info('outbox event already settled, job skipped', {
        eventId: job.eventId,
        organizationId: job.organizationId,
      });
      return 'skipped';
    }
    const handler = registry.get(event.eventType);
    const log = {
      eventId: event.id,
      organizationId: event.organizationId,
      eventType: event.eventType,
      correlationId: event.correlationId,
      attempt: event.attempts,
    };

    try {
      if (!handler)
        throw new PermanentDeliveryError(`No handler registered for ${event.eventType}`);
      // Every log line a handler writes carries the correlation id of the API request that caused the event.
      await runWithCorrelation(event.correlationId, () => handler.handle(event));
    } catch (error) {
      const text = describeError(error);
      const permanent = error instanceof PermanentDeliveryError;
      // A dependency outage (the virus scanner restarting) is retried for longer: the work is fine, the service is not.
      const limit =
        error instanceof DependencyDownError
          ? Math.max(maxAttempts, error.minAttempts)
          : maxAttempts;
      if (permanent || event.attempts >= limit) {
        await store.deadLetter(event.organizationId, event.id, text);
        logger.error('outbox event dead-lettered', { ...log, permanent, error: text });
        throw new OutboxJobError(`dead-lettered: ${text}`, 'dead_letter', error);
      }
      const delay = backoffDelayMs(event.attempts, backoff, deps.random);
      await store.scheduleRetry(
        event.organizationId,
        event.id,
        text,
        new Date(now().getTime() + delay),
      );
      logger.warn('outbox event failed, retry scheduled', {
        ...log,
        retryInMs: delay,
        error: text,
      });
      throw new OutboxJobError(`retry in ${delay}ms: ${text}`, 'retry', error);
    }

    await store.markDispatched(event.organizationId, event.id);
    logger.info('outbox event delivered', log);
    return 'delivered';
  };
}
