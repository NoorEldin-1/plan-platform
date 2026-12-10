import { describeError, type Logger } from '../logger.js';
import type { HandlerRegistry } from '../handlers/registry.js';
import type { JobSink, OutboxStore } from './types.js';

export interface DispatcherOptions {
  batchSize: number;
  leaseSeconds: number;
  maxAttempts: number;
  pollIntervalMs: number;
  /** Delay applied to an event whose enqueue failed (queue outage). */
  enqueueRetryMs?: number;
  /** Upper bound for one enqueue call. */
  enqueueTimeoutMs?: number;
}

export interface DispatcherDeps {
  store: OutboxStore;
  sink: JobSink;
  registry: HandlerRegistry;
  logger: Logger;
  options: DispatcherOptions;
}

export interface TickResult {
  claimed: number;
  enqueued: number;
  /** Events nobody consumes (yet): closed as dispatched. */
  ignored: number;
  failed: number;
}

const withTimeout = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });

/**
 * Polls the outbox and hands due events to the queue (ADR-003). Several dispatchers (processes) can run
 * side by side: the claim is `FOR UPDATE SKIP LOCKED`, so each event goes to exactly one of them at a time.
 */
export class OutboxDispatcher {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: DispatcherDeps) {}

  /** One claim -> enqueue cycle. Public so tests and operators can drive it deterministically. */
  async tick(): Promise<TickResult> {
    const { store, sink, registry, logger, options } = this.deps;
    const result: TickResult = { claimed: 0, enqueued: 0, ignored: 0, failed: 0 };
    const events = await store.claim({
      limit: options.batchSize,
      leaseSeconds: options.leaseSeconds,
      maxAttempts: options.maxAttempts,
    });
    result.claimed = events.length;

    for (const event of events) {
      const ref = {
        eventId: event.id,
        organizationId: event.organizationId,
        eventType: event.eventType,
        correlationId: event.correlationId,
      };
      try {
        if (!registry.has(event.eventType)) {
          // No consumer for this event type (audit-only or a future consumer): delivered to nobody.
          await store.markDispatched(event.organizationId, event.id);
          result.ignored += 1;
          logger.info('outbox event has no consumer, closed', ref);
          continue;
        }
        await withTimeout(
          sink.enqueue({
            eventId: event.id,
            organizationId: event.organizationId,
            eventType: event.eventType,
            attempt: event.attempts,
          }),
          options.enqueueTimeoutMs ?? 10_000,
          'enqueue',
        );
        result.enqueued += 1;
      } catch (error) {
        result.failed += 1;
        const text = describeError(error);
        logger.error('could not hand outbox event to the queue', { ...ref, error: text });
        try {
          await store.release(
            event.organizationId,
            event.id,
            options.enqueueRetryMs ?? 5_000,
            text,
          );
        } catch (releaseError) {
          // The lease will expire by itself and the event is claimed again.
          logger.error('could not release outbox event', {
            ...ref,
            error: describeError(releaseError),
          });
        }
      }
    }
    return result;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  /** Stops polling and waits for the cycle in flight. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.current;
    this.running = false;
  }

  private async loop(): Promise<void> {
    const { logger, options } = this.deps;
    while (!this.stopping) {
      let delay = options.pollIntervalMs;
      try {
        const r = await this.tick();
        this.consecutiveFailures = 0;
        if (r.claimed >= options.batchSize) delay = 0; // more is waiting: do not sleep
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(
          30_000,
          options.pollIntervalMs * 2 ** Math.min(this.consecutiveFailures, 6),
        );
        logger.error('outbox poll failed', { error: describeError(error), retryInMs: delay });
      }
      if (this.stopping) break;
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, delay);
        });
        this.wake = undefined;
      }
    }
  }
}
