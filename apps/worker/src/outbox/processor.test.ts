import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_DOWN_MIN_ATTEMPTS,
  DependencyDownError,
  PermanentDeliveryError,
  TransientDeliveryError,
} from '../errors.js';
import { capturingLogger, fakeStore, handlerFor, record, registryOf } from '../testing/fakes.js';
import { createOutboxProcessor, OutboxJobError } from './processor.js';

const job = (e = record()) => ({
  eventId: e.id,
  organizationId: e.organizationId,
  eventType: e.eventType,
  attempt: e.attempts,
});
const NOW = new Date('2026-06-01T00:00:00Z');
const make = (
  store: ReturnType<typeof fakeStore>,
  handle: () => Promise<void>,
  over: { maxAttempts?: number } = {},
) =>
  createOutboxProcessor({
    store,
    registry: registryOf(handlerFor(['test.event'], handle)),
    logger: capturingLogger(),
    maxAttempts: over.maxAttempts ?? 5,
    backoff: { baseMs: 1000, maxMs: 60_000 },
    now: () => NOW,
    random: () => 1,
  });
const methods = (s: ReturnType<typeof fakeStore>) => s.calls.map((c) => c.method);

describe('outbox processor', () => {
  it('delivers: handler runs once, event is marked dispatched', async () => {
    const e = record();
    const store = fakeStore([e]);
    let runs = 0;
    const out = await make(store, async () => void (runs += 1))(job(e));
    expect(out).toBe('delivered');
    expect(runs).toBe(1);
    expect(methods(store)).toEqual(['load', 'markDispatched']);
  });

  it('skips a job whose event is already delivered, dead-lettered or unknown (a redelivered job is harmless)', async () => {
    const store = fakeStore([]);
    let runs = 0;
    expect(await make(store, async () => void (runs += 1))(job())).toBe('skipped');
    expect(runs).toBe(0);
    expect(methods(store)).toEqual(['load']);
  });

  it('a failing handler schedules a retry with exponential backoff and surfaces the failure', async () => {
    const e = record({ attempts: 3 });
    const store = fakeStore([e]);
    const p = make(store, async () => {
      throw new Error('smtp down');
    });
    await expect(p(job(e))).rejects.toMatchObject({ name: 'OutboxJobError', outcome: 'retry' });
    const retry = store.calls.find((c) => c.method === 'scheduleRetry');
    expect(retry?.args[2]).toMatch(/smtp down/);
    // attempt 3 => exp 4000, random=1 => full 4000ms
    expect((retry?.args[3] as Date).getTime() - NOW.getTime()).toBe(4000);
    expect(methods(store)).not.toContain('markDispatched');
    expect(methods(store)).not.toContain('deadLetter');
  });

  it('retry delays grow with the attempt number', async () => {
    const delays: number[] = [];
    for (const attempts of [1, 2, 3, 4]) {
      const e = record({ attempts });
      const store = fakeStore([e]);
      await make(store, async () => Promise.reject(new TransientDeliveryError('busy')))(
        job(e),
      ).catch(() => undefined);
      delays.push(
        (store.calls.find((c) => c.method === 'scheduleRetry')?.args[3] as Date).getTime() -
          NOW.getTime(),
      );
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  it('dead-letters when the attempt budget is spent', async () => {
    const e = record({ attempts: 5 });
    const store = fakeStore([e]);
    await expect(
      make(store, async () => Promise.reject(new Error('still down')), { maxAttempts: 5 })(job(e)),
    ).rejects.toMatchObject({ outcome: 'dead_letter' });
    expect(methods(store)).toEqual(['load', 'deadLetter']);
    expect(store.calls[1]?.args[2]).toMatch(/still down/);
  });

  it('keeps retrying a dependency outage (scanner down) past the ordinary budget, then dead-letters', async () => {
    const down = () => Promise.reject(new DependencyDownError('scanner unavailable'));
    const e = record({ attempts: 5 });
    const store = fakeStore([e]);
    await expect(make(store, down, { maxAttempts: 5 })(job(e))).rejects.toMatchObject({
      outcome: 'retry',
    });
    expect(methods(store)).toEqual(['load', 'scheduleRetry']);
    const last = record({ attempts: DEPENDENCY_DOWN_MIN_ATTEMPTS });
    const store2 = fakeStore([last]);
    await expect(make(store2, down, { maxAttempts: 5 })(job(last))).rejects.toMatchObject({
      outcome: 'dead_letter',
    });
  });

  it('does not retry a permanent failure: dead-letters on the first attempt', async () => {
    const e = record({ attempts: 1 });
    const store = fakeStore([e]);
    const error = await make(store, async () =>
      Promise.reject(new PermanentDeliveryError('bad payload')),
    )(job(e)).catch((x: unknown) => x);
    expect(error).toBeInstanceOf(OutboxJobError);
    expect(methods(store)).toEqual(['load', 'deadLetter']);
  });

  it('dead-letters an event type that lost its handler', async () => {
    const e = record({ eventType: 'orphan.event' });
    const store = fakeStore([e]);
    const p = createOutboxProcessor({
      store,
      registry: registryOf(),
      logger: capturingLogger(),
      maxAttempts: 5,
      backoff: { baseMs: 1, maxMs: 2 },
    });
    await expect(p(job(e))).rejects.toMatchObject({ outcome: 'dead_letter' });
    expect(store.calls[1]?.args[2]).toMatch(/No handler registered for orphan\.event/);
  });

  it('logs identifiers, never the payload', async () => {
    const e = record({ payload: { sealedToken: 'SECRET-TOKEN' } });
    const store = fakeStore([e]);
    const logger = capturingLogger();
    const p = createOutboxProcessor({
      store,
      registry: registryOf(handlerFor(['test.event'])),
      logger,
      maxAttempts: 5,
      backoff: { baseMs: 1, maxMs: 2 },
    });
    await p(job(e));
    expect(JSON.stringify(logger.lines)).not.toContain('SECRET-TOKEN');
    expect(logger.lines[0]?.fields).toMatchObject({
      eventId: e.id,
      organizationId: e.organizationId,
      correlationId: 'corr-1',
    });
  });
});
