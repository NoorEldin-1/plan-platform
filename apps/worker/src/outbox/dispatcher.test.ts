import { describe, expect, it } from 'vitest';
import {
  capturingLogger,
  fakeSink,
  fakeStore,
  handlerFor,
  record,
  registryOf,
} from '../testing/fakes.js';
import { OutboxDispatcher } from './dispatcher.js';

const options = { batchSize: 3, leaseSeconds: 60, maxAttempts: 4, pollIntervalMs: 10 };
const make = (store: ReturnType<typeof fakeStore>, sink = fakeSink(), types = ['test.event']) =>
  new OutboxDispatcher({
    store,
    sink,
    registry: registryOf(handlerFor(types)),
    logger: capturingLogger(),
    options,
  });
const ev = (n: number, over = {}) =>
  record({ id: `00000000-0000-4000-8000-00000000000${n}`, ...over });

describe('OutboxDispatcher.tick', () => {
  it('claims with the configured batch/lease/attempt budget and enqueues one job per event, identifiers only', async () => {
    const store = fakeStore([ev(1, { attempts: 2, payload: { sealedToken: 'SECRET' } }), ev(2)]);
    const sink = fakeSink();
    const r = await make(store, sink).tick();
    expect(store.calls[0]).toEqual({
      method: 'claim',
      args: [{ limit: 3, leaseSeconds: 60, maxAttempts: 4 }],
    });
    expect(r).toEqual({ claimed: 2, enqueued: 2, ignored: 0, failed: 0 });
    expect(sink.jobs).toEqual([
      {
        eventId: ev(1).id,
        organizationId: ev(1).organizationId,
        eventType: 'test.event',
        attempt: 2,
      },
      {
        eventId: ev(2).id,
        organizationId: ev(2).organizationId,
        eventType: 'test.event',
        attempt: 1,
      },
    ]);
    expect(JSON.stringify(sink.jobs)).not.toContain('SECRET');
  });

  it('closes events nobody consumes instead of letting them pile up or burn retries', async () => {
    const store = fakeStore([ev(1, { eventType: 'invitation.revoked' }), ev(2)]);
    const sink = fakeSink();
    const r = await make(store, sink).tick();
    expect(r).toMatchObject({ claimed: 2, enqueued: 1, ignored: 1 });
    expect(store.calls.filter((c) => c.method === 'markDispatched').map((c) => c.args[1])).toEqual([
      ev(1).id,
    ]);
    expect(sink.jobs.map((j) => j.eventId)).toEqual([ev(2).id]);
  });

  it('a queue outage releases the claim (no attempt burned) and does not lose the event', async () => {
    const store = fakeStore([ev(1), ev(2)]);
    const r = await make(store, fakeSink(new Error('ECONNREFUSED'))).tick();
    expect(r).toMatchObject({ claimed: 2, enqueued: 0, failed: 2 });
    const released = store.calls.filter((c) => c.method === 'release');
    expect(released).toHaveLength(2);
    expect(released[0]?.args[3]).toMatch(/ECONNREFUSED/);
  });

  it('times out a hung enqueue instead of blocking the loop', async () => {
    const store = fakeStore([ev(1)]);
    const hung = { enqueue: () => new Promise<void>(() => undefined) };
    const d = new OutboxDispatcher({
      store,
      sink: hung,
      registry: registryOf(handlerFor(['test.event'])),
      logger: capturingLogger(),
      options: { ...options, enqueueTimeoutMs: 20 },
    });
    expect(await d.tick()).toMatchObject({ failed: 1 });
    expect(store.calls.some((c) => c.method === 'release')).toBe(true);
  });
});

describe('OutboxDispatcher loop', () => {
  it('polls until stopped, drains back-to-back while batches are full, and stop() waits for the cycle', async () => {
    const store = fakeStore([ev(1), ev(2), ev(3), ev(4), ev(5)]);
    const sink = fakeSink();
    const d = make(store, sink);
    d.start();
    d.start(); // idempotent
    await new Promise((r) => setTimeout(r, 120));
    await d.stop();
    expect(sink.jobs).toHaveLength(5);
    const claimsAtStop = store.calls.filter((c) => c.method === 'claim').length;
    expect(claimsAtStop).toBeGreaterThanOrEqual(3);
    await new Promise((r) => setTimeout(r, 60));
    expect(store.calls.filter((c) => c.method === 'claim').length).toBe(claimsAtStop); // really stopped
  });

  it('survives a failing poll and keeps going', async () => {
    const store = fakeStore([ev(1)]);
    let calls = 0;
    const original = store.claim.bind(store);
    store.claim = async (o) => {
      calls += 1;
      if (calls === 1) throw new Error('db down');
      return original(o);
    };
    const sink = fakeSink();
    const logger = capturingLogger();
    const d = new OutboxDispatcher({
      store,
      sink,
      registry: registryOf(handlerFor(['test.event'])),
      logger,
      options,
    });
    d.start();
    await new Promise((r) => setTimeout(r, 150));
    await d.stop();
    expect(logger.lines.some((l) => l.message === 'outbox poll failed')).toBe(true);
    expect(sink.jobs).toHaveLength(1);
  });

  it('stop() interrupts an idle sleep promptly', async () => {
    const d = new OutboxDispatcher({
      store: fakeStore(),
      sink: fakeSink(),
      registry: registryOf(),
      logger: capturingLogger(),
      options: { ...options, pollIntervalMs: 60_000 },
    });
    d.start();
    await new Promise((r) => setTimeout(r, 30));
    const t = Date.now();
    await d.stop();
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
