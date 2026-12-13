import { createHash } from 'node:crypto';
import { TokenCryptoError } from './crypto.js';
import type { TokenManager } from './tokens.js';
import { AccountDisconnectedError, ReauthorizationRequiredError } from './tokens.js';
import type { ProviderAdapter, PublishOutcome, PublishRequest, ReconcileOutcome } from './types.js';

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

/**
 * The state an update expects to find. A writer only applies its outcome while the row is still the one it worked
 * from: a send that outlived its lease (moved to `reconciliation_required` by `expireLease`) or a manual resolution
 * made in the meantime is never overwritten by a late write.
 */
export interface AttemptFence {
  status: AttemptStatus;
  /** For `in_flight`: the claim this writer holds. */
  claimedAt?: Date;
}

/** The fenced update found the row in another state; `current` is what is stored now. */
export class AttemptSupersededError extends Error {
  constructor(readonly current: AttemptRecord) {
    super('The publish attempt changed since it was claimed');
    this.name = 'AttemptSupersededError';
  }
}

/** Ledger of send attempts, unique per (account, idempotency key). Must be durable and atomic. */
export interface AttemptStore {
  /**
   * Atomically creates the record as `in_flight` (count 1), or moves a `retryable` record whose `retryAfter`
   * has passed to `in_flight` (count + 1). Otherwise returns `claimed: false` with the current record.
   * A database store stamps `claimedAt` and compares `retryAfter` with the DATABASE clock (`now` is a hint for
   * in-memory stores), so the lease is measured on one clock only.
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
  /**
   * Applies `patch`. With a `fence`, only when the row still has the fenced status (and claim); otherwise throws
   * {@link AttemptSupersededError} with the stored record and changes nothing.
   */
  update(
    accountId: string,
    key: string,
    patch: AttemptPatch,
    fence?: AttemptFence,
  ): Promise<AttemptRecord>;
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

/**
 * Hash of what is sent under one key. Media count by their stable identity when they have one (a signed download URL
 * changes on every run and must never make a resend of the same content look like a different payload).
 */
export function payloadHash(req: PublishRequest): string {
  const media = req.media.map((m) => [
    m.kind,
    m.identity !== undefined ? `id:${m.identity}` : m.url,
    m.mimeType,
    m.sizeBytes ?? null,
  ]);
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
  /**
   * This send outlived its claim (the lease expired, or someone resolved the attempt meanwhile): its outcome was
   * NOT recorded. `record` is the stored state, which wins.
   */
  | { kind: 'superseded'; record: AttemptRecord }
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
  try {
    return await sendClaimed(deps, account, request, record, checked, policy, now);
  } catch (e) {
    if (e instanceof AttemptSupersededError) return { kind: 'superseded', record: e.current };
    throw e;
  }
}

async function sendClaimed(
  deps: PublishDeps,
  account: AccountContext,
  request: PublishRequest,
  record: AttemptRecord,
  checked: ReturnType<ProviderAdapter['validate']>,
  policy: RetryPolicy,
  now: () => Date,
): Promise<PublishResult> {
  // Every write of this send is fenced on the claim it holds.
  const fence: AttemptFence = {
    status: 'in_flight',
    ...(record.claimedAt ? { claimedAt: record.claimedAt } : {}),
  };
  if (!checked.ok) {
    // Invalid content is an actionable failure; nothing is sent.
    return {
      kind: 'failed',
      record: await deps.store.update(
        account.accountId,
        request.idempotencyKey,
        {
          status: 'failed',
          lastErrorCode: checked.issues[0]?.code ?? 'invalid_content',
        },
        fence,
      ),
    };
  }

  const finish = (patch: AttemptPatch): Promise<AttemptRecord> =>
    deps.store.update(account.accountId, request.idempotencyKey, patch, fence);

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
  const fence: AttemptFence = { status: rec.status };
  try {
    return await applyReconcile(deps, accountId, idempotencyKey, outcome, fence, rec);
  } catch (e) {
    if (e instanceof AttemptSupersededError) return { kind: 'not_applicable', record: e.current };
    throw e;
  }
}

async function applyReconcile(
  deps: Pick<PublishDeps, 'store' | 'tokens' | 'now'>,
  accountId: string,
  idempotencyKey: string,
  outcome: ReconcileOutcome,
  fence: AttemptFence,
  rec: AttemptRecord,
): Promise<ReconcileResult> {
  const update = (patch: AttemptPatch): Promise<AttemptRecord> =>
    deps.store.update(accountId, idempotencyKey, patch, fence);
  switch (outcome.status) {
    case 'published':
      return {
        kind: 'published',
        record: await update({
          status: 'published',
          ...(outcome.providerPostId ? { providerPostId: outcome.providerPostId } : {}),
          ...(outcome.url ? { providerUrl: outcome.url } : {}),
          ...(outcome.metricsLinkPending ? { lastErrorCode: 'metrics_link_pending' } : {}),
        }),
      };
    case 'pending':
      return {
        kind: 'pending',
        record: await update({
          status: 'pending',
          providerJobId: outcome.providerJobId,
        }),
      };
    case 'not_found':
      return {
        kind: 'safe_to_resend',
        record: await update({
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
  const fence: AttemptFence = { status: 'reconciliation_required' };
  try {
    if (resolution.outcome === 'published') {
      return await store.update(
        accountId,
        idempotencyKey,
        {
          status: 'published',
          providerPostId: resolution.providerPostId,
          ...(resolution.url ? { providerUrl: resolution.url } : {}),
          lastErrorCode: 'manually_resolved',
        },
        fence,
      );
    }
    return await store.update(
      accountId,
      idempotencyKey,
      {
        status: 'retryable',
        retryAfter: now(),
        lastErrorCode: 'manually_resolved_not_published',
      },
      fence,
    );
  } catch (e) {
    // a concurrent lookup or resolution got there first
    if (e instanceof AttemptSupersededError) return undefined;
    throw e;
  }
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

  async update(
    a: string,
    key: string,
    patch: AttemptPatch,
    fence?: AttemptFence,
  ): Promise<AttemptRecord> {
    const cur = this.rows.get(this.k(a, key));
    if (!cur) throw new Error('attempt not found');
    if (
      fence &&
      (cur.status !== fence.status ||
        (fence.claimedAt !== undefined && cur.claimedAt?.getTime() !== fence.claimedAt.getTime()))
    ) {
      throw new AttemptSupersededError({ ...cur });
    }
    // Evidence fields are only overwritten with a value; the other fields follow the patch (absent = cleared).
    const { providerPostId, providerJobId, providerUrl, ...rest } = patch;
    Object.assign(cur, { retryAfter: undefined, lastErrorCode: undefined }, rest);
    if (providerPostId !== undefined) cur.providerPostId = providerPostId;
    if (providerJobId !== undefined) cur.providerJobId = providerJobId;
    if (providerUrl !== undefined) cur.providerUrl = providerUrl;
    return { ...cur };
  }
}
