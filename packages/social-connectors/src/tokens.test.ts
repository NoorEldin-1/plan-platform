import { describe, expect, it } from 'vitest';
import {
  AccountDisconnectedError,
  InMemoryTokenAccounts,
  ReauthorizationRequiredError,
  TokenManager,
} from './tokens.js';
import { ProviderError, type ProviderAdapter } from './types.js';

const NOW = 1_000_000_000_000;

function fakeAdapter(refresh: ProviderAdapter['refresh']): ProviderAdapter {
  return { refresh } as unknown as ProviderAdapter;
}
const ok = fakeAdapter(async () => ({ accessToken: 'n', scopes: [] }));

function setup(over: { expiresAt?: Date; noRefresh?: boolean } = {}) {
  const accounts = new InMemoryTokenAccounts();
  accounts.set('a1', {
    status: 'connected',
    accessToken: 'old-access',
    ...(over.noRefresh ? {} : { refreshToken: 'rt-1' }),
    expiresAt: over.expiresAt ?? new Date(NOW + 10_000),
  });
  return { accounts, mgr: new TokenManager({ lock: accounts, skewMs: 60_000, now: () => NOW }) };
}

describe('TokenManager', () => {
  it('returns a valid token without refreshing', async () => {
    const { mgr } = setup({ expiresAt: new Date(NOW + 3_600_000) });
    let calls = 0;
    const tok = await mgr.getAccessToken(
      'a1',
      fakeAdapter(async () => {
        calls += 1;
        return { accessToken: 'n', scopes: [] };
      }),
    );
    expect(tok).toBe('old-access');
    expect(calls).toBe(0);
  });

  it('refreshes inside the skew window and stores the rotated pair', async () => {
    const { mgr, accounts } = setup();
    const adapter = fakeAdapter(async (rt) => {
      expect(rt).toBe('rt-1');
      return {
        accessToken: 'new-access',
        refreshToken: 'rt-2',
        expiresAt: new Date(NOW + 3_600_000),
        scopes: [],
      };
    });
    expect(await mgr.getAccessToken('a1', adapter)).toBe('new-access');
    expect(accounts.tokens.get('a1')).toMatchObject({
      accessToken: 'new-access',
      refreshToken: 'rt-2',
    });
  });

  it('keeps the old refresh token when the provider does not rotate', async () => {
    const { mgr, accounts } = setup();
    await mgr.getAccessToken(
      'a1',
      fakeAdapter(async () => ({
        accessToken: 'n',
        expiresAt: new Date(NOW + 3_600_000),
        scopes: [],
      })),
    );
    expect(accounts.tokens.get('a1')?.refreshToken).toBe('rt-1');
  });

  it('concurrent callers trigger exactly one refresh (per-account lock) and all get the new token', async () => {
    const { mgr } = setup();
    let calls = 0;
    const adapter = fakeAdapter(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return {
        accessToken: `access-${calls}`,
        refreshToken: `rt-${calls + 1}`,
        expiresAt: new Date(NOW + 3_600_000),
        scopes: [],
      };
    });
    const out = await Promise.all(
      Array.from({ length: 8 }, () => mgr.getAccessToken('a1', adapter)),
    );
    expect(calls).toBe(1);
    expect(new Set(out)).toEqual(new Set(['access-1']));
  });

  it('different accounts do not block each other', async () => {
    const { mgr, accounts } = setup();
    accounts.set('a2', {
      status: 'connected',
      accessToken: 'x',
      refreshToken: 'r',
      expiresAt: new Date(NOW),
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = mgr.getAccessToken(
      'a1',
      fakeAdapter(async () => {
        await gate;
        return { accessToken: 's', scopes: [] };
      }),
    );
    const fast = await mgr.getAccessToken(
      'a2',
      fakeAdapter(async () => ({ accessToken: 'f', scopes: [] })),
    );
    expect(fast).toBe('f');
    release();
    await slow;
  });

  it('a rejected refresh token marks the account for reauthorization and then fails closed', async () => {
    const { mgr, accounts } = setup();
    const gone = fakeAdapter(async () => {
      throw new ProviderError('revoked', 'gone');
    });
    await expect(mgr.getAccessToken('a1', gone)).rejects.toBeInstanceOf(
      ReauthorizationRequiredError,
    );
    expect(accounts.tokens.get('a1')?.status).toBe('reauthorization_required');
    const never = fakeAdapter(async () => {
      throw new Error('must not be called');
    });
    await expect(mgr.getAccessToken('a1', never)).rejects.toBeInstanceOf(
      ReauthorizationRequiredError,
    );
  });

  it('a transient refresh failure leaves the account connected', async () => {
    const { mgr, accounts } = setup();
    const down = fakeAdapter(async () => {
      throw new ProviderError('transient', 'down');
    });
    await expect(mgr.getAccessToken('a1', down)).rejects.toBeInstanceOf(ProviderError);
    expect(accounts.tokens.get('a1')?.status).toBe('connected');
  });

  it('an expired token without a refresh token needs reauthorization', async () => {
    const { mgr, accounts } = setup({ noRefresh: true, expiresAt: new Date(NOW - 1) });
    await expect(mgr.getAccessToken('a1', ok)).rejects.toBeInstanceOf(ReauthorizationRequiredError);
    expect(accounts.tokens.get('a1')?.status).toBe('reauthorization_required');
  });

  it('refuses disconnected and unknown accounts', async () => {
    const { mgr, accounts } = setup();
    accounts.set('d', { status: 'disconnected', accessToken: 'x' });
    await expect(mgr.getAccessToken('d', ok)).rejects.toBeInstanceOf(AccountDisconnectedError);
    await expect(mgr.getAccessToken('nope', ok)).rejects.toBeInstanceOf(AccountDisconnectedError);
  });
});
