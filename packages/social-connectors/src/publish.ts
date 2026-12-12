import { createHash } from 'node:crypto';
import { TokenCryptoError } from './crypto.js';
import type { TokenManager } from './tokens.js';
import { AccountDisconnectedError, ReauthorizationRequiredError } from './tokens.js';
import type { ProviderAdapter, PublishOutcome, PublishRequest } from './types.js';

export type AttemptStatus =
  'in_flight' | 'published' | 'pending' | 'retryable' | 'failed' | 'reconciliation_required';

export interface AttemptRecord {
  accountId: string;
  idempotencyKey: string;
  payloadHash: string;
  status: AttemptStatus;
  attemptCount: number;
  providerPostId?: string;
  providerJobId?: string;
  providerUrl?: string;
  retryAfter?: Date;
  lastErrorCode?: string;
  /** When the current send was claimed; an `in_flight` row older than the lease is presumed crashed. */
  claimedAt?: Date;
}

export type AttemptPatch = Partial<
  Pick<
    AttemptRecord,
    'providerPostId' | 'providerJobId' | 'providerUrl' | 'retryAfter' | 'lastErrorCode'
  >
> & { status: AttemptStatus };

/** Ledger of send attempts, unique per (account, idempotency key). Must be durable and atomic. */
export interface AttemptStore {
  /**
   * Atomically creates the record as `in_flight` (count 1), or moves a `retryable` record whose `retryAfter`
   * has passed to `in_flight` (count + 1). Otherwise returns `claimed: false` with the current record.
   */
  claim(
    accountId: string,
    key: string,
    payloadHash: string,
    now: Date,
  ): Promise<{ claimed: boolean; record: AttemptRecord }>;
  /**
   * Atomically moves an `in_flight` record claimed more than `leaseMs` before `now` to `reconciliation_required`
   * (code `lease_expired`) and returns it; returns undefined when nothing was expired. NEVER to `retryable`: the
   * crashed worker may have got the post out before it died.
   */
  expireLease(
    accountId: string,
    key: string,
    now: Date,
    leaseMs: number,
  ): Promise<AttemptRecord | undefined>;
  update(accountId: string, key: string, patch: AttemptPatch): Promise<AttemptRecord>;
  get(accountId: string, key: string): Promise<AttemptRecord | undefined>;
}

/** How long a claimed send may stay `in_flight` before it is presumed crashed (provider timeouts are far shorter). */
export const DEFAULT_LEASE_MS = 5 * 60_000;

export class IdempotencyKeyReuseError extends Error {
  constructor() {
    super('The idempotency key was already used with a different payload');
    this.name = 'IdempotencyKeyReuseError';
  }
}

export function payloadHash(req: PublishRequest): string {
  const media = req.media.map((m) => [m.kind, m.url, m.mimeType, m.sizeBytes ?? null]);
  return createHash('sha256')
    .update(JSON.stringify([req.idempotencyKey, req.text, media]))
    .digest('hex');
}

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Returns [0,1); injectable for tests. */
  random: () => number;
}
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 30_000,
  maxDelayMs: 3_600_000,
  random: Math.random,
};

/** Bounded exponential backoff with full jitter on the upper half; the provider hint is a floor. */
export function backoffMs(attempt: number, policy: RetryPolicy, hintMs?: number): number {
  const exp = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jittered = Math.round(exp / 2 + (exp / 2) * policy.random());
  return Math.max(jittered, hintMs ?? 0);
}

export type PublishResult =
  | { kind: 'published'; record: AttemptRecord }
  | { kind: 'pending'; record: AttemptRecord }
  | { kind: 'retry'; record: AttemptRecord; retryAfter: Date }
  | { kind: 'failed'; record: AttemptRecord }
  | { kind: 'reconciliation_required'; record: AttemptRecord }
  /** Another worker holds the send; do nothing. */
  | { kind: 'in_flight_elsewhere'; record: AttemptRecord }
  | { kind: 'reauthorization_required'; record: AttemptRecord }
  | { kind: 'disconnected'; record: AttemptRecord };

export interface PublishDeps {
  store: AttemptStore;
  tokens: TokenManager;
  leaseMs?: number;
  adapter: ProviderAdapter;
  policy?: RetryPolicy;
  now?: () => Date;
}

export interface AccountContext {
  accountId: string;
  accountType: string;
  scopes: readonly string[];
}

const fromRecord = (r: AttemptRecord): PublishResult => {
  switch (r.status) {
    case 'published':
      return { kind: 'published', record: r };
    case 'pending':
      return { kind: 'pending', record: r };
    case 'failed':
      return { kind: 'failed', record: r };
    case 'reconciliation_required':
      return { kind: 'reconciliation_required', record: r };
    case 'retryable':
      return { kind: 'retry', record: r, retryAfter: r.retryAfter ?? new Date(0) };
    default:
      return { kind: 'in_flight_elsewhere', record: r };
  }
};

/**
 * Sends at most once per idempotency key unless the previous attempt is PROVEN not to have created a post.
 * - a replay of a published/pending/failed key returns the stored result and never reaches the provider;
 * - an uncertain send moves to `reconciliation_required` and is never resent until reconcile / manual resolution;
 * - transient and rate-limited failures retry with bounded backoff, jitter and the provider's hint;
 * - a revoked grant fails closed (account must be reauthorized) and nothing is sent.
 */
export async function publishIdempotent(
  deps: PublishDeps,
  account: AccountContext,
  request: PublishRequest,
): Promise<PublishResult> {
  const now = deps.now ?? ((): Date => new Date());
  const policy = deps.policy ?? DEFAULT_RETRY_POLICY;
  const hash = payloadHash(request);

  await deps.store.expireLease(
    account.accountId,
    request.idempotencyKey,
    now(),
    deps.leaseMs ?? DEFAULT_LEASE_MS,
  );
  const existing = await deps.store.get(account.accountId, request.idempotencyKey);
  if (existing && existing.payloadHash !== hash) throw new IdempotencyKeyReuseError();

  const checked = deps.adapter.validate(account.accountType, account.scopes, request);

  const { claimed, record } = await deps.store.claim(
    account.accountId,
    request.idempotencyKey,
    hash,
    now(),
  );
  if (!claimed) {
    if (record.payloadHash !== hash) throw new IdempotencyKeyReuseError();
    return fromRecord(record);
  }
  if (!checked.ok) {
    // Invalid content is an actionable failure; nothing is sent.
    return {
      kind: 'failed',
      record: await deps.store.update(account.accountId, request.idempotencyKey, {
        status: 'failed',
        lastErrorCode: checked.issues[0]?.code ?? 'invalid_content',
      }),
    };
  }

  const finish = (patch: AttemptPatch): Promise<AttemptRecord> =>
    deps.store.update(account.accountId, request.idempotencyKey, patch);

  let accessToken: string;
  try {
    accessToken = await deps.tokens.getAccessToken(account.accountId, deps.adapter);
  } catch (e) {
    // A missing/rotated-away encryption key is a configuration fault: fail loudly, never retry it as transient.
    if (e instanceof TokenCryptoError) throw e;
    if (e instanceof ReauthorizationRequiredError) {
      return {
        kind: 'reauthorization_required',
        record: await finish({ status: 'retryable', lastErrorCode: 'reauthorization_required' }),
      };
    }
    if (e instanceof AccountDisconnectedError) {
      return {
        kind: 'disconnected',
        record: await finish({ status: 'failed', lastErrorCode: 'account_disconnected' }),
      };
    }
    // Token refresh hit a transient error: nothing was sent, so it is safe to retry.
    const delay = backoffMs(record.attemptCount, policy);
    return retryOrFail(finish, record, policy, now, delay, 'token_refresh_failed');
  }

  let outcome: PublishOutcome;
  try {
    outcome = await deps.adapter.publish(accessToken, request);
  } catch {
    outcome = { status: 'uncertain' };
  }

  switch (outcome.status) {
    case 'published':
      return {
        kind: 'published',
        record: await finish({
          status: 'published',
          providerPostId: outcome.providerPostId,
          ...(outcome.url ? { providerUrl: outcome.url } : {}),
        }),
      };
    case 'pending':
      return {
        kind: 'pending',
        record: await finish({ status: 'pending', providerJobId: outcome.providerJobId }),
      };
    case 'transient_failure':
      return retryOrFail(
        finish,
        record,
        policy,
        now,
        backoffMs(record.attemptCount, policy, outcome.retryAfterMs),
        outcome.code,
      );
    case 'rate_limited':
      return retryOrFail(
        finish,
        record,
        policy,
        now,
        backoffMs(record.attemptCount, policy, outcome.retryAfterMs),
        'rate_limited',
      );
    case 'invalid_content':
      return {
        kind: 'failed',
        record: await finish({ status: 'failed', lastErrorCode: outcome.code }),
      };
    case 'revoked':
      await deps.tokens.markRevoked(account.accountId);
      return {
        kind: 'reauthorization_required',
        record: await finish({ status: 'retryable', lastErrorCode: 'revoked' }),
      };
    case 'uncertain':
      return {
        kind: 'reconciliation_required',
        record: await finish({
          status: 'reconciliation_required',
          lastErrorCode: 'uncertain_result',
        }),
      };
  }
}

async function retryOrFail(
  finish: (p: AttemptPatch) => Promise<AttemptRecord>,
  record: AttemptRecord,
  policy: RetryPolicy,
  now: () => Date,
  delayMs: number,
  code: string,
): Promise<PublishResult> {
  if (record.attemptCount >= policy.maxAttempts) {
    return {
      kind: 'failed',
      record: await finish({ status: 'failed', lastErrorCode: 'retries_exhausted' }),
    };
  }
  const retryAfter = new Date(now().getTime() + delayMs);
  return {
    kind: 'retry',
    retryAfter,
    record: await finish({ status: 'retryable', retryAfter, lastErrorCode: code }),
  };
}

export type ReconcileResult =
  | { kind: 'published'; record: AttemptRecord }
  | { kind: 'pending'; record: AttemptRecord }
  | { kind: 'safe_to_resend'; record: AttemptRecord }
  | { kind: 'still_unknown'; record: AttemptRecord }
  | { kind: 'not_applicable'; record?: AttemptRecord };

/**
 * Looks the key up at the provider. Only a positive `not_found` makes a resend safe; a failed or unsupported
 * lookup leaves the attempt in reconciliation.
 */
export async function reconcileAttempt(
  deps: Pick<PublishDeps, 'store' | 'tokens' | 'adapter' | 'now' | 'leaseMs'>,
  accountId: string,
  idempotencyKey: string,
  /**
   * The text that was sent. The scheduling job (3.6) MUST pass it: Instagram and Threads can only link a
   * published container to its media id by exact text, and without it the attempt is marked metrics_link_pending.
   */
  sent?: { text?: string },
): Promise<ReconcileResult> {
  await deps.store.expireLease(
    accountId,
    idempotencyKey,
    (deps.now ?? ((): Date => new Date()))(),
    deps.leaseMs ?? DEFAULT_LEASE_MS,
  );
  const rec = await deps.store.get(accountId, idempotencyKey);
  if (!rec || (rec.status !== 'reconciliation_required' && rec.status !== 'pending')) {
    return { kind: 'not_applicable', ...(rec ? { record: rec } : {}) };
  }
  let outcome;
  try {
    const token = await deps.tokens.getAccessToken(accountId, deps.adapter);
    outcome = await deps.adapter.reconcile(token, {
      idempotencyKey,
      ...(rec.providerJobId ? { providerJobId: rec.providerJobId } : {}),
      ...(sent?.text !== undefined ? { text: sent.text } : {}),
      ...(rec.claimedAt ? { attemptedAt: rec.claimedAt } : {}),
    });
  } catch {
    return { kind: 'still_unknown', record: rec };
  }
  switch (outcome.status) {
    case 'published':
      return {
        kind: 'published',
        record: await deps.store.update(accountId, idempotencyKey, {
          status: 'published',
          ...(outcome.providerPostId ? { providerPostId: outcome.providerPostId } : {}),
          ...(outcome.url ? { providerUrl: outcome.url } : {}),
          ...(outcome.metricsLinkPending ? { lastErrorCode: 'metrics_link_pending' } : {}),
        }),
      };
    case 'pending':
      return {
        kind: 'pending',
        record: await deps.store.update(accountId, idempotencyKey, {
          status: 'pending',
          providerJobId: outcome.providerJobId,
        }),
      };
    case 'not_found':
      return {
        kind: 'safe_to_resend',
        record: await deps.store.update(accountId, idempotencyKey, {
          status: 'retryable',
          retryAfter: (deps.now ?? ((): Date => new Date()))(),
          lastErrorCode: 'reconciled_not_found',
        }),
      };
    case 'revoked':
      await deps.tokens.markRevoked(accountId);
      return { kind: 'still_unknown', record: rec };
    case 'unknown':
      return { kind: 'still_unknown', record: rec };
  }
}

/** Authorized manual resolution of an uncertain attempt (the caller audits who decided and why). */
export async function resolveManually(
  store: AttemptStore,
  accountId: string,
  idempotencyKey: string,
  resolution:
    { outcome: 'published'; providerPostId: string; url?: string } | { outcome: 'not_published' },
  now: () => Date = () => new Date(),
  leaseMs: number = DEFAULT_LEASE_MS,
): Promise<AttemptRecord | undefined> {
  await store.expireLease(accountId, idempotencyKey, now(), leaseMs);
  const rec = await store.get(accountId, idempotencyKey);
  if (!rec || rec.status !== 'reconciliation_required') return undefined;
  if (resolution.outcome === 'published') {
    return store.update(accountId, idempotencyKey, {
      status: 'published',
      providerPostId: resolution.providerPostId,
      ...(resolution.url ? { providerUrl: resolution.url } : {}),
      lastErrorCode: 'manually_resolved',
    });
  }
  return store.update(accountId, idempotencyKey, {
    status: 'retryable',
    retryAfter: now(),
    lastErrorCode: 'manually_resolved_not_published',
  });
}

/** In-memory ledger for unit tests. */
export class InMemoryAttemptStore implements AttemptStore {
  readonly rows = new Map<string, AttemptRecord>();
  private k = (a: string, key: string): string => `${a}\u0000${key}`;

  async get(a: string, key: string): Promise<AttemptRecord | undefined> {
    const r = this.rows.get(this.k(a, key));
    return r ? { ...r } : undefined;
  }

  async claim(a: string, key: string, hash: string, now: Date) {
    const cur = this.rows.get(this.k(a, key));
    if (!cur) {
      const record: AttemptRecord = {
        accountId: a,
        idempotencyKey: key,
        payloadHash: hash,
        status: 'in_flight',
        attemptCount: 1,
        claimedAt: now,
      };
      this.rows.set(this.k(a, key), record);
      return { claimed: true, record: { ...record } };
    }
    if (
      cur.status === 'retryable' &&
      (!cur.retryAfter || cur.retryAfter <= now) &&
      cur.payloadHash === hash
    ) {
      cur.status = 'in_flight';
      cur.attemptCount += 1;
      cur.claimedAt = now;
      return { claimed: true, record: { ...cur } };
    }
    return { claimed: false, record: { ...cur } };
  }

  async expireLease(a: string, key: string, now: Date, leaseMs: number) {
    const cur = this.rows.get(this.k(a, key));
    if (!cur || cur.status !== 'in_flight' || !cur.claimedAt) return undefined;
    if (now.getTime() - cur.claimedAt.getTime() <= leaseMs) return undefined;
    cur.status = 'reconciliation_required';
    cur.lastErrorCode = 'lease_expired';
    return { ...cur };
  }

  async update(a: string, key: string, patch: AttemptPatch): Promise<AttemptRecord> {
    const cur = this.rows.get(this.k(a, key));
    if (!cur) throw new Error('attempt not found');
    Object.assign(cur, patch);
    return { ...cur };
  }
}
