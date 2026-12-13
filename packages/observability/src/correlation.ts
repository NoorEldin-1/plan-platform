import { AsyncLocalStorage } from 'node:async_hooks';

export const CORRELATION_HEADER = 'x-correlation-id';

interface CorrelationStore {
  correlationId: string;
}

const storage = new AsyncLocalStorage<CorrelationStore>();

/** Runs `fn` with `correlationId` bound: every log line written inside carries it (API request, worker job). */
export function runWithCorrelation<T>(correlationId: string | null | undefined, fn: () => T): T {
  if (!correlationId) return fn();
  return storage.run({ correlationId }, fn);
}

/** The correlation id bound to the current async context, if any. */
export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

/** The part of an HTTP request the observability helpers read. */
export interface CorrelatedRequestLike {
  correlationId?: string | undefined;
}
