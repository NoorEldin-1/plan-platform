import { OidcClientError, type OidcClient, type TokenSet } from '@plan/auth';
import { describe, expect, it, vi } from 'vitest';
import { refreshIfNeeded } from './refresh';
import type { SessionData, SessionStore } from './session-store';

const NOW = 1_800_000_000;
const session = (over: Partial<SessionData> = {}): SessionData => ({
  v: 1,
  sid: 'sid',
  iss: 'http://idp',
  sub: 'user-1',
  at: 'old-access',
  atExp: NOW + 300,
  rt: 'old-refresh',
  rtExp: NOW + 1800,
  exp: NOW + 3600,
  ...over,
});
const store: Pick<SessionStore, 'withTokens'> = {
  withTokens: (data, t) => ({
    ...data,
    at: t.accessToken,
    atExp: t.accessTokenExpiresAt,
    ...(t.refreshToken ? { rt: t.refreshToken } : {}),
  }),
};
const tokenSet = (over: Partial<TokenSet> = {}): TokenSet => ({
  accessToken: 'new-access',
  refreshToken: 'new-refresh',
  accessTokenExpiresAt: NOW + 300,
  identity: { issuer: 'http://idp', subject: 'user-1', emailVerified: false, claims: {} },
  ...over,
});
const oidc = (impl: OidcClient['refresh']): Pick<OidcClient, 'refresh'> => ({
  refresh: vi.fn(impl),
});

describe('refreshIfNeeded', () => {
  it('does nothing while the access token has plenty of life left', async () => {
    const client = oidc(async () => tokenSet());
    const out = await refreshIfNeeded(session(), client, store, NOW);
    expect(out.kind).toBe('fresh');
    expect(client.refresh).not.toHaveBeenCalled();
  });

  it('refreshes shortly before expiry and adopts the rotated refresh token', async () => {
    const client = oidc(async () => tokenSet());
    const out = await refreshIfNeeded(session({ atExp: NOW + 10 }), client, store, NOW);
    expect(client.refresh).toHaveBeenCalledWith('old-refresh');
    expect(out).toMatchObject({
      kind: 'refreshed',
      session: { at: 'new-access', rt: 'new-refresh', sid: 'sid', exp: NOW + 3600 },
    });
  });

  it('refreshes an already expired access token', async () => {
    const out = await refreshIfNeeded(
      session({ atExp: NOW - 100 }),
      oidc(async () => tokenSet()),
      store,
      NOW,
    );
    expect(out.kind).toBe('refreshed');
  });

  it('ends the session when the refresh token was revoked', async () => {
    const out = await refreshIfNeeded(
      session({ atExp: NOW - 1 }),
      oidc(async () => {
        throw new OidcClientError('invalid_grant', 'revoked');
      }),
      store,
      NOW,
    );
    expect(out.kind).toBe('ended');
  });

  it('ends the session without calling the IdP when there is no usable refresh token', async () => {
    const client = oidc(async () => tokenSet());
    expect(
      (await refreshIfNeeded(session({ atExp: NOW - 1, rt: undefined }), client, store, NOW)).kind,
    ).toBe('ended');
    expect(
      (await refreshIfNeeded(session({ atExp: NOW - 1, rtExp: NOW - 1 }), client, store, NOW)).kind,
    ).toBe('ended');
    expect(client.refresh).not.toHaveBeenCalled();
  });

  it('keeps the session when the IdP is down (do not log everybody out during an outage)', async () => {
    const s = session({ atExp: NOW - 1 });
    const out = await refreshIfNeeded(
      s,
      oidc(async () => {
        throw new OidcClientError('provider_unavailable', 'down');
      }),
      store,
      NOW,
    );
    expect(out).toEqual({ kind: 'unavailable', session: s });
  });

  it('treats any other failure as the end of the session', async () => {
    const out = await refreshIfNeeded(
      session({ atExp: NOW - 1 }),
      oidc(async () => {
        throw new Error('weird');
      }),
      store,
      NOW,
    );
    expect(out.kind).toBe('ended');
  });

  it('refuses a refresh that returns a different subject', async () => {
    const out = await refreshIfNeeded(
      session({ atExp: NOW - 1 }),
      oidc(async () =>
        tokenSet({
          identity: {
            issuer: 'http://idp',
            subject: 'someone-else',
            emailVerified: false,
            claims: {},
          },
        }),
      ),
      store,
      NOW,
    );
    expect(out.kind).toBe('ended');
  });
});
