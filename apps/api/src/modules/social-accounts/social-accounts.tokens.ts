import { randomUUID } from 'node:crypto';
import {
  ProviderError,
  openToken,
  sealToken,
  type AccountLock,
  type AccountStatus,
  type StoredTokens,
  type TokenKeyring,
  type TokenSet,
  type TokenStore,
} from '@plan/social-connectors';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';

/** Who the work is done for. A worker passes the organization and a system user id. */
export interface TenantCtx {
  organizationId: string;
  userId: string;
}

export const accessAad = (orgId: string, accountId: string): string =>
  `${orgId}:${accountId}:access`;
export const refreshAad = (orgId: string, accountId: string): string =>
  `${orgId}:${accountId}:refresh`;
export const verifierAad = (orgId: string, txId: string): string => `${orgId}:${txId}:pkce`;

/** Lease on the per-account lock row. Must exceed the longest provider call (the adapter timeout is capped below). */
export const LOCK_LEASE_MS = 45_000;
/** How long a caller waits for another holder before giving up with a retryable error. */
export const LOCK_WAIT_MS = 30_000;
/** Upper bound for provider HTTP timeouts, so a call always ends inside the lease. */
export const MAX_PROVIDER_TIMEOUT_MS = 20_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Per-account lock WITHOUT a long-held transaction: a lease row (`social_account_locks`) taken and released in short
 * transactions. The holder talks to the provider with no pooled connection pinned; every store operation is its own short
 * transaction, so a rotated refresh token is committed the moment it is saved, whatever happens afterwards. A holder that
 * crashes only leaves a lease that lapses. A second process for the same account polls the row, then re-reads the tokens
 * the first one saved. Accounts do not block each other.
 */
export class PgAccountLock implements AccountLock {
  constructor(
    private readonly db: PrismaClient,
    private readonly ctx: TenantCtx,
    private readonly keyring: TokenKeyring,
  ) {}

  private run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.ctx.organizationId, this.ctx.userId, fn, { db: this.db });
  }

  async withLock<T>(accountId: string, fn: (store: TokenStore) => Promise<T>): Promise<T> {
    const org = this.ctx.organizationId;
    const owner = randomUUID();
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const got = await this.run(
        (tx) => tx.$executeRaw`
          INSERT INTO social_account_locks (organization_id, social_account_id, owner, lease_until)
          VALUES (${org}::uuid, ${accountId}::uuid, ${owner}, now() + make_interval(secs => ${LOCK_LEASE_MS / 1000}::double precision))
          ON CONFLICT (organization_id, social_account_id)
          DO UPDATE SET owner = EXCLUDED.owner, lease_until = EXCLUDED.lease_until
          WHERE social_account_locks.lease_until < now()`,
      );
      if (got === 1) break;
      if (Date.now() >= deadline) {
        throw new ProviderError('transient', 'Another refresh of this account is taking too long');
      }
      await sleep(75 + Math.floor(Math.random() * 75));
    }
    try {
      return await fn(new PgTokenStore(this.db, this.ctx, accountId, this.keyring));
    } finally {
      await this.run(
        (tx) =>
          tx.$executeRaw`DELETE FROM social_account_locks WHERE organization_id = ${org}::uuid AND social_account_id = ${accountId}::uuid AND owner = ${owner}`,
      ).catch(() => undefined); // a failed release only lets the lease lapse
    }
  }
}

class PgTokenStore implements TokenStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly ctx: TenantCtx,
    private readonly accountId: string,
    private readonly keyring: TokenKeyring,
  ) {}

  private run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.ctx.organizationId, this.ctx.userId, fn, { db: this.db });
  }

  async load(): Promise<StoredTokens | undefined> {
    const row = await this.run((tx) =>
      tx.socialAccount.findFirst({
        where: { id: this.accountId, organizationId: this.ctx.organizationId },
      }),
    );
    if (!row) return undefined;
    const org = this.ctx.organizationId;
    return {
      status: row.status as AccountStatus,
      // A disconnected account holds no credentials (database check); the empty string is never used.
      accessToken: row.accessTokenEnc
        ? openToken(this.keyring, row.accessTokenEnc, accessAad(org, row.id))
        : '',
      ...(row.refreshTokenEnc
        ? { refreshToken: openToken(this.keyring, row.refreshTokenEnc, refreshAad(org, row.id)) }
        : {}),
      ...(row.tokenExpiresAt ? { expiresAt: row.tokenExpiresAt } : {}),
    };
  }

  async save(tokens: TokenSet): Promise<void> {
    const org = this.ctx.organizationId;
    await this.run((tx) =>
      tx.socialAccount.updateMany({
        where: { id: this.accountId, organizationId: org, status: { not: 'disconnected' } },
        data: {
          accessTokenEnc: sealToken(
            this.keyring,
            tokens.accessToken,
            accessAad(org, this.accountId),
          ),
          refreshTokenEnc: tokens.refreshToken
            ? sealToken(this.keyring, tokens.refreshToken, refreshAad(org, this.accountId))
            : null,
          tokenExpiresAt: tokens.expiresAt ?? null,
          lastErrorCode: null,
        },
      }),
    );
  }

  async markReauthorizationRequired(reason: string): Promise<void> {
    const org = this.ctx.organizationId;
    await this.run(async (tx) => {
      const res = await tx.socialAccount.updateMany({
        where: { id: this.accountId, organizationId: org, status: 'connected' },
        data: { status: 'reauthorization_required', lastErrorCode: reason },
      });
      if (res.count > 0) {
        await tx.auditLog.create({
          data: {
            organizationId: org,
            actorUserId: this.ctx.userId,
            operation: 'social_account.reauthorization_required',
            resourceType: 'social_account',
            resourceId: this.accountId,
            summary: { reason },
            outcome: 'success',
          },
        });
      }
    });
  }
}
