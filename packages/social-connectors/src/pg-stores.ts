import { randomUUID } from 'node:crypto';
import { openToken, sealToken, type TokenKeyring } from './crypto.js';
import {
  AttemptSupersededError,
  type AttemptFence,
  type AttemptPatch,
  type AttemptRecord,
  type AttemptStatus,
  type AttemptStore,
} from './publish.js';
import type { AccountLock, AccountStatus, StoredTokens, TokenStore } from './tokens.js';
import { ProviderError, type TokenSet } from './types.js';

/**
 * PostgreSQL implementations of the attempt ledger, the per-account lease lock and the token store, shared by the API
 * and the background worker. They depend only on a tagged-template SQL surface (a Prisma transaction client satisfies
 * it) and on a runner that opens ONE short transaction with the tenant context set, so every statement is confined by
 * row-level security to the tenant. No transaction is ever held across a provider call.
 *
 * Every clock comparison (claim stamp, lease expiry, lock lease) uses the DATABASE clock (`now()`), so processes with
 * skewed clocks agree on who holds what.
 */
export interface SqlTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
}
/** Adapts a lazily executed query (Prisma's PrismaPromise) to a real Promise. */
const q = async <T>(p: PromiseLike<T>): Promise<T> => p;

/** Runs `fn` in one short transaction inside the tenant (app.org_id set; app.user_id when acting for a person). */
export type TenantSqlRunner = <T>(fn: (tx: SqlTx) => Promise<T>) => Promise<T>;

export const accessAad = (orgId: string, accountId: string): string =>
  `${orgId}:${accountId}:access`;
export const refreshAad = (orgId: string, accountId: string): string =>
  `${orgId}:${accountId}:refresh`;

/** Lease on the per-account lock row. Must exceed the longest provider call (the adapter timeout is capped below). */
export const LOCK_LEASE_MS = 45_000;
/** How long a caller waits for another holder before giving up with a retryable error. */
export const LOCK_WAIT_MS = 30_000;
/** Upper bound for provider HTTP timeouts, so a call always ends inside the lease. */
export const MAX_PROVIDER_TIMEOUT_MS = 20_000;

/** The caller no longer holds the account lease (it lapsed and another process took it): nothing was written. */
export class AccountLeaseLostError extends ProviderError {
  constructor() {
    super('transient', 'The account lock lease was lost before the write');
    this.name = 'AccountLeaseLostError';
  }
}

interface AttemptRow {
  social_account_id: string;
  idempotency_key: string;
  payload_hash: string;
  status: string;
  attempt_count: number;
  provider_post_id: string | null;
  provider_job_id: string | null;
  provider_url: string | null;
  retry_after: Date | null;
  last_error_code: string | null;
  claimed_at: Date;
}

const toRecord = (r: AttemptRow): AttemptRecord => ({
  accountId: r.social_account_id,
  idempotencyKey: r.idempotency_key,
  payloadHash: r.payload_hash,
  status: r.status as AttemptStatus,
  attemptCount: r.attempt_count,
  ...(r.provider_post_id ? { providerPostId: r.provider_post_id } : {}),
  ...(r.provider_job_id ? { providerJobId: r.provider_job_id } : {}),
  ...(r.provider_url ? { providerUrl: r.provider_url } : {}),
  ...(r.retry_after ? { retryAfter: r.retry_after } : {}),
  ...(r.last_error_code ? { lastErrorCode: r.last_error_code } : {}),
  claimedAt: r.claimed_at,
});

/** The attempt ledger on PostgreSQL. Every call is its own short transaction. */
export class PgAttemptStore implements AttemptStore {
  constructor(
    private readonly run: TenantSqlRunner,
    private readonly organizationId: string,
  ) {}

  private async read(tx: SqlTx, accountId: string, key: string): Promise<AttemptRow | undefined> {
    const rows = await tx.$queryRaw<AttemptRow[]>`
      SELECT social_account_id::text, idempotency_key, payload_hash, status, attempt_count, provider_post_id,
             provider_job_id, provider_url, retry_after, last_error_code, claimed_at
        FROM social_publish_attempts
       WHERE organization_id = ${this.organizationId}::uuid AND social_account_id = ${accountId}::uuid
         AND idempotency_key = ${key}`;
    return rows[0];
  }

  get(accountId: string, key: string): Promise<AttemptRecord | undefined> {
    return this.run(async (tx) => {
      const r = await this.read(tx, accountId, key);
      return r ? toRecord(r) : undefined;
    });
  }

  claim(accountId: string, key: string, payloadHash: string) {
    const org = this.organizationId;
    return this.run(async (tx) => {
      // Atomic create-or-reclaim: the unique (org, account, key) index decides who sends. DB clock only.
      const created = await tx.$executeRaw`
        INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status, attempt_count, claimed_at)
        VALUES (${org}::uuid, ${accountId}::uuid, ${key}, ${payloadHash}, 'in_flight', 1, now())
        ON CONFLICT (organization_id, social_account_id, idempotency_key) DO NOTHING`;
      let claimed = created === 1;
      if (!claimed) {
        const reclaimed = await tx.$executeRaw`
          UPDATE social_publish_attempts
             SET status = 'in_flight', attempt_count = attempt_count + 1, claimed_at = now(), updated_at = now()
           WHERE organization_id = ${org}::uuid AND social_account_id = ${accountId}::uuid
             AND idempotency_key = ${key} AND payload_hash = ${payloadHash}
             AND status = 'retryable' AND (retry_after IS NULL OR retry_after <= now())`;
        claimed = reclaimed === 1;
      }
      const r = await this.read(tx, accountId, key);
      if (!r) throw new Error('publish attempt vanished');
      return { claimed, record: toRecord(r) };
    });
  }

  expireLease(
    accountId: string,
    key: string,
    _now: Date,
    leaseMs: number,
  ): Promise<AttemptRecord | undefined> {
    return this.run(async (tx) => {
      // One conditional UPDATE on the DB clock: only a claim older than the lease moves, and only to reconciliation.
      const n = await tx.$executeRaw`
        UPDATE social_publish_attempts
           SET status = 'reconciliation_required', last_error_code = 'lease_expired', updated_at = now()
         WHERE organization_id = ${this.organizationId}::uuid AND social_account_id = ${accountId}::uuid
           AND idempotency_key = ${key} AND status = 'in_flight'
           AND claimed_at < now() - make_interval(secs => ${leaseMs / 1000}::double precision)`;
      if (n === 0) return undefined;
      const r = await this.read(tx, accountId, key);
      return r ? toRecord(r) : undefined;
    });
  }

  update(
    accountId: string,
    key: string,
    patch: AttemptPatch,
    fence?: AttemptFence,
  ): Promise<AttemptRecord> {
    const org = this.organizationId;
    return this.run(async (tx) => {
      // Evidence fields are only ever overwritten with a value; a null never erases a stored provider id.
      const n = await tx.$executeRaw`
        UPDATE social_publish_attempts
           SET status = ${patch.status},
               provider_post_id = coalesce(${patch.providerPostId ?? null}::text, provider_post_id),
               provider_job_id = coalesce(${patch.providerJobId ?? null}::text, provider_job_id),
               provider_url = coalesce(${patch.providerUrl ?? null}::text, provider_url),
               retry_after = ${patch.retryAfter ?? null}::timestamptz,
               last_error_code = ${patch.lastErrorCode ?? null}::text,
               updated_at = now()
         WHERE organization_id = ${org}::uuid AND social_account_id = ${accountId}::uuid AND idempotency_key = ${key}
           AND (${fence?.status ?? null}::text IS NULL OR status = ${fence?.status ?? null}::text)
           AND (${fence?.claimedAt ?? null}::timestamptz IS NULL OR claimed_at = ${fence?.claimedAt ?? null}::timestamptz)`;
      const r = await this.read(tx, accountId, key);
      if (!r) throw new Error('publish attempt not found');
      if (n === 0) throw new AttemptSupersededError(toRecord(r));
      return toRecord(r);
    });
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Per-account lock WITHOUT a long-held transaction: a lease row (`social_account_locks`) taken and released in short
 * transactions. The holder talks to the provider with no pooled connection pinned; every store operation is its own
 * short transaction and verifies that the lease is STILL held by this owner (a fencing check), so a holder whose lease
 * lapsed can never overwrite what the next holder saved. A crashed holder only leaves a lease that lapses.
 */
export class PgAccountLock implements AccountLock {
  constructor(
    private readonly run: TenantSqlRunner,
    private readonly organizationId: string,
    private readonly keyring: TokenKeyring,
  ) {}

  async withLock<T>(accountId: string, fn: (store: TokenStore) => Promise<T>): Promise<T> {
    const org = this.organizationId;
    const owner = randomUUID();
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const got = await this.run((tx) =>
        q(tx.$executeRaw`
          INSERT INTO social_account_locks (organization_id, social_account_id, owner, lease_until)
          VALUES (${org}::uuid, ${accountId}::uuid, ${owner}, now() + make_interval(secs => ${LOCK_LEASE_MS / 1000}::double precision))
          ON CONFLICT (organization_id, social_account_id)
          DO UPDATE SET owner = EXCLUDED.owner, lease_until = EXCLUDED.lease_until
          WHERE social_account_locks.lease_until < now()`),
      );
      if (got === 1) break;
      if (Date.now() >= deadline) {
        throw new ProviderError(
          'transient',
          'Another operation on this account is taking too long',
        );
      }
      await sleep(75 + Math.floor(Math.random() * 75));
    }
    try {
      return await fn(new PgTokenStore(this.run, org, accountId, owner, this.keyring));
    } finally {
      await this.run((tx) =>
        q(
          tx.$executeRaw`DELETE FROM social_account_locks WHERE organization_id = ${org}::uuid AND social_account_id = ${accountId}::uuid AND owner = ${owner}`,
        ),
      ).catch(() => undefined); // a failed release only lets the lease lapse
    }
  }
}

interface AccountRow {
  id: string;
  status: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: Date | null;
}

/** Tokens of one account, valid only while `owner` holds the account lease. */
export class PgTokenStore implements TokenStore {
  constructor(
    private readonly run: TenantSqlRunner,
    private readonly organizationId: string,
    private readonly accountId: string,
    private readonly owner: string,
    private readonly keyring: TokenKeyring,
  ) {}

  async load(): Promise<StoredTokens | undefined> {
    const org = this.organizationId;
    const rows = await this.run((tx) =>
      q(tx.$queryRaw<AccountRow[]>`
        SELECT id::text, status, access_token_enc, refresh_token_enc, token_expires_at
          FROM social_accounts WHERE organization_id = ${org}::uuid AND id = ${this.accountId}::uuid`),
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      status: row.status as AccountStatus,
      // A disconnected account holds no credentials (database check); the empty string is never used.
      accessToken: row.access_token_enc
        ? openToken(this.keyring, row.access_token_enc, accessAad(org, row.id))
        : '',
      ...(row.refresh_token_enc
        ? { refreshToken: openToken(this.keyring, row.refresh_token_enc, refreshAad(org, row.id)) }
        : {}),
      ...(row.token_expires_at ? { expiresAt: row.token_expires_at } : {}),
    };
  }

  async save(tokens: TokenSet): Promise<void> {
    const org = this.organizationId;
    const access = sealToken(this.keyring, tokens.accessToken, accessAad(org, this.accountId));
    const refresh = tokens.refreshToken
      ? sealToken(this.keyring, tokens.refreshToken, refreshAad(org, this.accountId))
      : null;
    const outcome = await this.run(async (tx) => {
      // The lease row is locked for the write, so it cannot be taken over between the check and the update.
      const held = await tx.$queryRaw<{ ok: number }[]>`
        SELECT 1 AS ok FROM social_account_locks
         WHERE organization_id = ${org}::uuid AND social_account_id = ${this.accountId}::uuid
           AND owner = ${this.owner} AND lease_until > now()
           FOR UPDATE`;
      if (held.length === 0) return 'lost' as const;
      await tx.$executeRaw`
        UPDATE social_accounts
           SET access_token_enc = ${access}, refresh_token_enc = ${refresh},
               token_expires_at = ${tokens.expiresAt ?? null}::timestamptz, last_error_code = NULL, updated_at = now()
         WHERE organization_id = ${org}::uuid AND id = ${this.accountId}::uuid AND status <> 'disconnected'`;
      return 'saved' as const;
    });
    if (outcome === 'lost') throw new AccountLeaseLostError();
  }

  async markReauthorizationRequired(reason: string): Promise<void> {
    const rows = await this.run((tx) =>
      q(tx.$queryRaw<{ held: boolean }[]>`
        SELECT plan_social_account_mark_reauth(${this.organizationId}::uuid, ${this.accountId}::uuid, ${reason}, ${this.owner}) AS held`),
    );
    if (!rows[0]?.held) throw new AccountLeaseLostError();
  }
}
