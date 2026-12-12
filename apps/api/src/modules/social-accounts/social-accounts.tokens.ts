import {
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

/** The refresh can take a network round trip; the transaction (and so the advisory lock) must outlive it. */
const LOCK_TX_TIMEOUT_MS = 60_000;

/**
 * Per-account lock on PostgreSQL: a transaction-scoped advisory lock keyed by the account. A second process refreshing
 * the same account blocks here, then reads the tokens the first one rotated and saved. Accounts do not block each other.
 */
export class PgAccountLock implements AccountLock {
  constructor(
    private readonly db: PrismaClient,
    private readonly ctx: TenantCtx,
    private readonly keyring: TokenKeyring,
  ) {}

  withLock<T>(accountId: string, fn: (store: TokenStore) => Promise<T>): Promise<T> {
    return withTenant(
      this.ctx.organizationId,
      this.ctx.userId,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:social-account:${accountId}`}, 0))`;
        return fn(new PgTokenStore(tx, this.ctx, accountId, this.keyring));
      },
      { db: this.db, timeoutMs: LOCK_TX_TIMEOUT_MS },
    );
  }
}

class PgTokenStore implements TokenStore {
  constructor(
    private readonly tx: Tx,
    private readonly ctx: TenantCtx,
    private readonly accountId: string,
    private readonly keyring: TokenKeyring,
  ) {}

  async load(): Promise<StoredTokens | undefined> {
    const row = await this.tx.socialAccount.findFirst({
      where: { id: this.accountId, organizationId: this.ctx.organizationId },
    });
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
    await this.tx.socialAccount.updateMany({
      where: { id: this.accountId, organizationId: org, status: { not: 'disconnected' } },
      data: {
        accessTokenEnc: sealToken(this.keyring, tokens.accessToken, accessAad(org, this.accountId)),
        refreshTokenEnc: tokens.refreshToken
          ? sealToken(this.keyring, tokens.refreshToken, refreshAad(org, this.accountId))
          : null,
        tokenExpiresAt: tokens.expiresAt ?? null,
        lastErrorCode: null,
      },
    });
  }

  async markReauthorizationRequired(reason: string): Promise<void> {
    const org = this.ctx.organizationId;
    const res = await this.tx.socialAccount.updateMany({
      where: { id: this.accountId, organizationId: org, status: 'connected' },
      data: { status: 'reauthorization_required', lastErrorCode: reason },
    });
    if (res.count > 0) {
      await this.tx.auditLog.create({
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
  }
}
