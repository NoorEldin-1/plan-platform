import { ProviderError, type ProviderAdapter, type TokenSet } from './types.js';

export type AccountStatus = 'connected' | 'reauthorization_required' | 'disconnected';

export interface StoredTokens {
  status: AccountStatus;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}

/** Persistence of one account's tokens (encryption is the implementation's concern). */
export interface TokenStore {
  load(): Promise<StoredTokens | undefined>;
  save(tokens: TokenSet): Promise<void>;
  markReauthorizationRequired(reason: string): Promise<void>;
}

/**
 * Serializes work per account. `fn` receives a store that is consistent with the lock (for PostgreSQL: the
 * same transaction that holds the advisory lock), so a second worker waits and then re-reads the rotated tokens.
 */
export interface AccountLock {
  withLock<T>(accountId: string, fn: (store: TokenStore) => Promise<T>): Promise<T>;
}

export class ReauthorizationRequiredError extends Error {
  constructor(readonly accountId: string) {
    super('The provider access was revoked or expired: the account must be reauthorized');
    this.name = 'ReauthorizationRequiredError';
  }
}

export class AccountDisconnectedError extends Error {
  constructor(readonly accountId: string) {
    super('The account is disconnected');
    this.name = 'AccountDisconnectedError';
  }
}

const DEFAULT_SKEW_MS = 120_000;

function usable(t: StoredTokens, now: number, skewMs: number): boolean {
  return !t.expiresAt || t.expiresAt.getTime() - skewMs > now;
}

export interface TokenManagerOptions {
  lock: AccountLock;
  /** Refresh when the access token expires within this window. */
  skewMs?: number;
  now?: () => number;
}

/**
 * Returns an access token that is valid for the next `skewMs`, refreshing on demand under the per-account lock.
 * Providers that ROTATE refresh tokens invalidate the old one on use, so the refresh and the save of the new pair
 * happen together under the lock, and a second caller re-reads the result instead of refreshing again.
 */
export class TokenManager {
  private readonly skewMs: number;
  private readonly now: () => number;
  constructor(private readonly opts: TokenManagerOptions) {
    this.skewMs = opts.skewMs ?? DEFAULT_SKEW_MS;
    this.now = opts.now ?? Date.now;
  }

  async getAccessToken(
    accountId: string,
    adapter: ProviderAdapter,
    force = false,
  ): Promise<string> {
    // Failures are RETURNED from the locked section and thrown after it: a throw would roll back the transaction of a
    // database-backed lock, losing the "reauthorization required" mark that must persist.
    const result = await this.opts.lock.withLock(
      accountId,
      async (store): Promise<{ token: string } | { fail: Error }> => {
        const current = await store.load();
        if (!current || current.status === 'disconnected') {
          return { fail: new AccountDisconnectedError(accountId) };
        }
        if (current.status === 'reauthorization_required') {
          return { fail: new ReauthorizationRequiredError(accountId) };
        }
        if (!force && usable(current, this.now(), this.skewMs))
          return { token: current.accessToken };
        if (!current.refreshToken) {
          await store.markReauthorizationRequired('expired_without_refresh_token');
          return { fail: new ReauthorizationRequiredError(accountId) };
        }
        let fresh: TokenSet;
        try {
          fresh = await adapter.refresh(current.refreshToken);
        } catch (e) {
          if (e instanceof ProviderError && e.kind === 'revoked') {
            await store.markReauthorizationRequired('refresh_rejected');
            return { fail: new ReauthorizationRequiredError(accountId) };
          }
          throw e; // transient: leave the account connected, the caller retries
        }
        await store.save({ ...fresh, refreshToken: fresh.refreshToken ?? current.refreshToken });
        return { token: fresh.accessToken };
      },
    );
    if ('fail' in result) throw result.fail;
    return result.token;
  }

  /** Called when a provider call answered "revoked": fail closed and ask for reauthorization. */
  async markRevoked(accountId: string): Promise<void> {
    await this.opts.lock.withLock(accountId, (store) =>
      store.markReauthorizationRequired('provider_revoked'),
    );
  }
}

/** In-process lock and store for unit tests and single-process tools. */
export class InMemoryTokenAccounts implements AccountLock {
  private readonly tails = new Map<string, Promise<unknown>>();
  readonly tokens = new Map<string, StoredTokens>();
  readonly reasons = new Map<string, string>();

  set(accountId: string, t: StoredTokens): void {
    this.tokens.set(accountId, t);
  }

  async withLock<T>(accountId: string, fn: (store: TokenStore) => Promise<T>): Promise<T> {
    const prev = this.tails.get(accountId) ?? Promise.resolve();
    const run = prev.then(() => fn(this.storeFor(accountId)));
    this.tails.set(
      accountId,
      run.catch(() => undefined),
    );
    return run;
  }

  private storeFor(accountId: string): TokenStore {
    return {
      load: async () => this.tokens.get(accountId),
      save: async (t) => {
        this.tokens.set(accountId, {
          status: 'connected',
          accessToken: t.accessToken,
          ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}),
          ...(t.expiresAt ? { expiresAt: t.expiresAt } : {}),
        });
      },
      markReauthorizationRequired: async (reason) => {
        const cur = this.tokens.get(accountId);
        if (cur) this.tokens.set(accountId, { ...cur, status: 'reauthorization_required' });
        this.reasons.set(accountId, reason);
      },
    };
  }
}
