/**
 * Shared vocabulary of publishing jobs (task 3.6), used by the API (scheduling, queue, manual actions) and the worker
 * (claim, send, reconcile). The database repeats these sets in its checks.
 */
export const JOB_STATUSES = [
  'scheduled',
  'running',
  'retry_wait',
  'pending_provider',
  'reconciliation_required',
  'published',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Not finished: at most one such job per post and account (database partial unique index). */
export const OPEN_JOB_STATUSES: readonly JobStatus[] = [
  'scheduled',
  'running',
  'retry_wait',
  'pending_provider',
  'reconciliation_required',
];
/** Waiting for their time; cancel and reschedule apply to these (a running send is never cancelled under it). */
export const PENDING_JOB_STATUSES: readonly JobStatus[] = ['scheduled', 'retry_wait'];

export const JOB_EVENT_KINDS = [
  'scheduled',
  'claimed',
  'recheck_failed',
  'published',
  'retry_scheduled',
  'pending',
  'failed',
  'reconciliation_required',
  'reconciled',
  'lookup_inconclusive',
  'stuck_recovered',
  'cancelled',
  'rescheduled',
  'retried',
  'resolved',
  'superseded',
] as const;
export type JobEventKind = (typeof JOB_EVENT_KINDS)[number];

/**
 * The idempotency key of a job's sends. Stable for the job, so every retry of the same send reuses it (the provider
 * and the attempt ledger deduplicate); a NEW generation only after a publisher retries a job whose ledger row for the
 * current key is `failed` (the provider definitively refused it). No row is no proof: the key is kept.
 */
export const jobIdempotencyKey = (jobId: string, generation: number): string =>
  `pj:${jobId}:${generation}`;

const SECRETISH = /\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PARAM =
  /\b(access_token|refresh_token|token|code|client_secret|secret|password)=([^&\s]+)/gi;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** Diagnostics are stored and shown: never tokens or credentials, no control characters, at most 500 characters. */
export function sanitizeMessage(message: string | undefined | null): string | null {
  if (message === undefined || message === null) return null;
  const clean = message
    .replace(SECRETISH, '$1 [redacted]')
    .replace(SECRET_PARAM, '$1=[redacted]')
    .replace(CONTROL, ' ')
    .trim();
  return clean.slice(0, 500);
}

/** How a publish attempt's stored state maps onto the job (used after a send, a lookup or a recovery). */
export type AttemptState =
  'in_flight' | 'published' | 'pending' | 'retryable' | 'failed' | 'reconciliation_required';

/** Maximum automatic provider lookups for an uncertain send before it waits for a person. */
export const MAX_AUTO_LOOKUPS = 6;
/** Maximum polls of an async provider job before it is treated as uncertain. */
export const MAX_PENDING_POLLS = 20;

/** Delay before the n-th (1-based) automatic lookup / poll: 30 s doubling, capped at 30 min. */
export function lookupDelayMs(n: number): number {
  return Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, n - 1));
}
