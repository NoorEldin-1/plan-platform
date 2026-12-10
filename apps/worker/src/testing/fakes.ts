import { HandlerRegistry, type EventHandler } from '../handlers/registry.js';
import { silentLogger, type Logger } from '../logger.js';
import type {
  ClaimOptions,
  JobSink,
  OutboxJob,
  OutboxRecord,
  OutboxStore,
} from '../outbox/types.js';

export const record = (over: Partial<OutboxRecord> = {}): OutboxRecord => ({
  id: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  eventType: 'test.event',
  resourceId: null,
  revision: 1,
  schemaVersion: 1,
  payload: {},
  correlationId: 'corr-1',
  attempts: 1,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
});

export interface FakeStore extends OutboxStore {
  calls: { method: string; args: unknown[] }[];
  pending: OutboxRecord[];
  loadable: Map<string, OutboxRecord>;
}

/** In-memory OutboxStore recording every call. */
export function fakeStore(initial: OutboxRecord[] = []): FakeStore {
  const calls: FakeStore['calls'] = [];
  const store: FakeStore = {
    calls,
    pending: [...initial],
    loadable: new Map(initial.map((e) => [e.id, e])),
    async claim(options: ClaimOptions) {
      calls.push({ method: 'claim', args: [options] });
      return store.pending.splice(0, options.limit);
    },
    async load(organizationId, id) {
      calls.push({ method: 'load', args: [organizationId, id] });
      return store.loadable.get(id) ?? null;
    },
    async markDispatched(organizationId, id) {
      calls.push({ method: 'markDispatched', args: [organizationId, id] });
      return store.loadable.delete(id);
    },
    async scheduleRetry(organizationId, id, error, availableAt) {
      calls.push({ method: 'scheduleRetry', args: [organizationId, id, error, availableAt] });
    },
    async deadLetter(organizationId, id, error) {
      calls.push({ method: 'deadLetter', args: [organizationId, id, error] });
      store.loadable.delete(id);
    },
    async release(organizationId, id, delayMs, error) {
      calls.push({ method: 'release', args: [organizationId, id, delayMs, error] });
    },
  };
  return store;
}

export function fakeSink(failWith?: Error): JobSink & { jobs: OutboxJob[] } {
  const jobs: OutboxJob[] = [];
  return {
    jobs,
    async enqueue(job) {
      if (failWith) throw failWith;
      jobs.push(job);
    },
  };
}

export const handlerFor = (
  eventTypes: string[],
  handle: EventHandler['handle'] = async () => undefined,
): EventHandler => ({
  name: `handler-${eventTypes.join('+')}`,
  eventTypes,
  handle,
});

export const registryOf = (...handlers: EventHandler[]): HandlerRegistry => {
  const r = new HandlerRegistry();
  for (const h of handlers) r.register(h);
  return r;
};

export const capturingLogger = (): Logger & {
  lines: { level: string; message: string; fields?: Record<string, unknown> }[];
} => {
  const lines: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  return {
    lines,
    info: (message, fields) =>
      void lines.push({ level: 'info', message, ...(fields ? { fields } : {}) }),
    warn: (message, fields) =>
      void lines.push({ level: 'warn', message, ...(fields ? { fields } : {}) }),
    error: (message, fields) =>
      void lines.push({ level: 'error', message, ...(fields ? { fields } : {}) }),
  };
};

export { silentLogger };
