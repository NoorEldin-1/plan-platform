import { OidcClientError, type TokenSet } from '@plan/auth';
import { describe, expect, it, vi } from 'vitest';
import type { WebAuthEnv } from './env';
import { RecordingJar, renewSession } from './proxy-session';
import { createSessionStore } from './session-store';

const env: WebAuthEnv = {
  appOrigin: 'http://localhost:3000',
  apiBaseUrl: 'http://localhost:4000/api/v1',
  issuer: 'http://idp.test/realms/plan',
  clientId: 'plan-web',
  clientSecret: 'secret',
  redirectUri: 'http://localhost:3000/auth/callback',
  postLogoutRedirectUri: 'http://localhost:3000/login',
  sessionSecret: 'proxy-test-secret-proxy-test-secret-0123456',
  sessionTtlSeconds: 3600,
  secureCookies: false,
  internalProxySecret: undefined,
  trustedProxyHops: 0,
};
const store = createSessionStore(env);
const now = () => Math.floor(Date.now() / 1000);
const tokens = (atExp: number, subject = 'sub-1'): TokenSet => ({
  accessToken: `access-${atExp}`,
  refreshToken: 'rt-1',
  accessTokenExpiresAt: atExp,
  identity: { issuer: env.issuer, subject, emailVerified: false, claims: {} },
});

async function jarWith(atExp: number) {
  const writer = new RecordingJar(() => undefined);
  await store.writeSession(writer, store.newSession(tokens(atExp)));
  const cookies = new Map(writer.sets.map((s) => [s.name, s.value]));
  return new RecordingJar((name) => cookies.get(name));
}

describe('renewSession (proxy)', () => {
  it('does nothing without a session', async () => {
    const jar = new RecordingJar(() => undefined);
    expect(await renewSession(jar, store, { refresh: vi.fn() })).toBe('none');
    expect(jar.changed).toBe(false);
  });

  it('leaves a healthy session untouched', async () => {
    const jar = await jarWith(now() + 300);
    const refresh = vi.fn();
    expect(await renewSession(jar, store, { refresh })).toBe('fresh');
    expect(refresh).not.toHaveBeenCalled();
    expect(jar.changed).toBe(false);
  });

  it('writes renewed tokens when the access token is about to expire', async () => {
    const jar = await jarWith(now() + 5);
    const refresh = vi.fn(async () => tokens(now() + 300));
    expect(await renewSession(jar, store, { refresh })).toBe('refreshed');
    const renewed = await store.readSession(jar);
    expect(renewed!.atExp).toBeGreaterThan(now() + 250);
    expect(jar.sets.length).toBeGreaterThan(0);
  });

  it('clears the cookies when the refresh token is rejected', async () => {
    const jar = await jarWith(now() - 5);
    const refresh = vi.fn(async () => {
      throw new OidcClientError('invalid_grant', 'revoked');
    });
    expect(await renewSession(jar, store, { refresh })).toBe('ended');
    expect(jar.deletes.length).toBeGreaterThan(0);
    expect(await store.readSession(jar)).toBeNull();
  });

  it('keeps the session when the IdP is down', async () => {
    const jar = await jarWith(now() - 5);
    const refresh = vi.fn(async () => {
      throw new OidcClientError('provider_unavailable', 'down');
    });
    expect(await renewSession(jar, store, { refresh })).toBe('unavailable');
    expect(jar.changed).toBe(false);
  });

  it('shares one IdP call between concurrent requests of the same session', async () => {
    const base = await jarWith(now() + 5);
    const copy = (): RecordingJar => new RecordingJar((n) => base.get(n));
    // "Concurrent" is made exact instead of timed: the IdP answers only once every request has read its session (the
    // read is asynchronous crypto, so on a busy machine the requests reach the IdP call at very different moments and
    // a fixed delay would let the first call finish before the last one arrives, which is not concurrency at all).
    const REQUESTS = 3;
    let read = 0;
    let allRead!: () => void;
    const everyRequestHasItsSession = new Promise<void>((resolve) => (allRead = resolve));
    const realRead = store.readSession.bind(store);
    const readSession = vi.spyOn(store, 'readSession').mockImplementation(async (jar) => {
      const session = await realRead(jar);
      read += 1;
      if (read === REQUESTS) allRead();
      return session;
    });
    let calls = 0;
    const refresh = vi.fn(async () => {
      calls += 1;
      await everyRequestHasItsSession;
      await new Promise((r) => setImmediate(r)); // let the other requests' continuations join this call first
      return tokens(now() + 300);
    });
    const results = await Promise.all([
      renewSession(copy(), store, { refresh }),
      renewSession(copy(), store, { refresh }),
      renewSession(copy(), store, { refresh }),
    ]);
    readSession.mockRestore();
    expect(results).toEqual(['refreshed', 'refreshed', 'refreshed']);
    expect(calls).toBe(1);
  });

  it('a request that still carries the old refresh token shortly after gets the same new tokens', async () => {
    const base = await jarWith(now() + 5);
    const copy = (): RecordingJar => new RecordingJar((n) => base.get(n));
    let calls = 0;
    // Like the IdP: a refresh token works once, a second use ends the session.
    const refresh = vi.fn(async () => {
      if (++calls > 1) throw new OidcClientError('invalid_grant', 'reuse exceeded');
      return tokens(now() + 300);
    });
    expect(await renewSession(copy(), store, { refresh })).toBe('refreshed');
    const late = copy();
    expect(await renewSession(late, store, { refresh })).toBe('refreshed');
    expect((await store.readSession(late))!.atExp).toBeGreaterThan(now() + 250);
    expect(calls).toBe(1);
  });
});
