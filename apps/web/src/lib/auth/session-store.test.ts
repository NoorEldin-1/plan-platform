import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TokenSet } from '@plan/auth';
import { MAX_CHUNKS, type CookieJar, type CookieOptions } from './cookies';
import type { WebAuthEnv } from './env';
import { cookieNames, createSessionStore, type SessionData } from './session-store';

class MemoryJar implements CookieJar {
  readonly store = new Map<string, { value: string; options?: CookieOptions }>();
  get = (name: string) => this.store.get(name)?.value;
  set = (name: string, value: string, options: CookieOptions) =>
    void this.store.set(name, { value, options });
  readonly deletions: { name: string; path: string; secure: boolean }[] = [];
  delete = (name: string, options: { path: string; secure: boolean }) => {
    this.deletions.push({ name, ...options });
    this.store.delete(name);
  };
}

const env: WebAuthEnv = {
  appOrigin: 'http://localhost:3000',
  apiBaseUrl: 'http://localhost:4000/api/v1',
  issuer: 'http://idp.test/realms/plan',
  clientId: 'plan-web',
  clientSecret: 'secret',
  redirectUri: 'http://localhost:3000/auth/callback',
  postLogoutRedirectUri: 'http://localhost:3000/login',
  sessionSecret: 'test-session-secret-test-session-secret-0123',
  sessionTtlSeconds: 3600,
  secureCookies: false,
  internalProxySecret: undefined,
  trustedProxyHops: 0,
};

const big = (n: number) => 'x'.repeat(n);
function tokens(over: Partial<TokenSet> = {}): TokenSet {
  const now = Math.floor(Date.now() / 1000);
  return {
    accessToken: `a.${big(1400)}.c`,
    refreshToken: `r.${big(800)}.c`,
    idToken: `i.${big(1500)}.c`,
    accessTokenExpiresAt: now + 300,
    refreshTokenExpiresAt: now + 1800,
    identity: { issuer: env.issuer, subject: 'sub-1', emailVerified: true, claims: {} },
    ...over,
  };
}

afterEach(() => vi.useRealTimers());

describe('session cookie', () => {
  it('round-trips a session through chunked, encrypted cookies', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    const data = store.newSession(tokens());
    await store.writeSession(jar, data);
    const names = [...jar.store.keys()];
    expect(names.length).toBeGreaterThan(1);
    expect(names.every((n) => n.startsWith('plan-session.'))).toBe(true);
    expect(await store.readSession(jar)).toEqual(data);
  });

  it('keeps every cookie comfortably below the 4096 byte browser limit', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    for (const [name, { value }] of jar.store)
      expect(name.length + value.length + 120).toBeLessThan(4096);
  });

  it('sets httpOnly, SameSite=Lax, path / and a max age equal to the remaining lifetime', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    for (const { options } of jar.store.values()) {
      expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', secure: false });
      expect(options!.maxAge).toBeGreaterThan(3590);
      expect(options!.maxAge).toBeLessThanOrEqual(3600);
    }
  });

  it('uses Secure cookies with the __Host- prefix when secureCookies is on', async () => {
    const store = createSessionStore({ ...env, secureCookies: true });
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    expect([...jar.store.keys()].every((n) => n.startsWith('__Host-plan-session.'))).toBe(true);
    for (const { options } of jar.store.values())
      expect(options).toMatchObject({ secure: true, path: '/' });
    expect(cookieNames(true).flow).toBe('__Secure-plan-oidc');
  });

  it('does not contain tokens in clear text', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(
      jar,
      store.newSession(tokens({ refreshToken: 'REFRESH-SECRET-VALUE' })),
    );
    expect([...jar.store.values()].some(({ value }) => value.includes('REFRESH-SECRET'))).toBe(
      false,
    );
  });

  it('refuses tampered, foreign-secret and truncated cookies', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    const first = jar.store.get('plan-session.0')!;
    const at = first.value.length - 12; // inside the token, not the final base64url char (unused bits)
    const flipped = `${first.value.slice(0, at)}${first.value[at] === 'A' ? 'B' : 'A'}${first.value.slice(at + 1)}`;
    jar.store.set('plan-session.0', { ...first, value: flipped });
    expect(await store.readSession(jar)).toBeNull();

    const other = createSessionStore({ ...env, sessionSecret: `${env.sessionSecret}-other` });
    const jar2 = new MemoryJar();
    await store.writeSession(jar2, store.newSession(tokens()));
    expect(await other.readSession(jar2)).toBeNull();

    const jar3 = new MemoryJar();
    await store.writeSession(jar3, store.newSession(tokens()));
    jar3.delete('plan-session.1', { path: '/', secure: false });
    expect(await store.readSession(jar3)).toBeNull();
  });

  it('returns null without cookies', async () => {
    expect(await createSessionStore(env).readSession(new MemoryJar())).toBeNull();
  });

  it('expires at the absolute lifetime, independent of token refreshes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    const first = store.newSession(tokens());
    await store.writeSession(jar, first);
    vi.setSystemTime(new Date('2026-12-10T10:30:00Z'));
    const refreshed = store.withTokens(
      first,
      tokens({ accessTokenExpiresAt: Math.floor(Date.now() / 1000) + 300 }),
    );
    expect(refreshed.exp).toBe(first.exp);
    expect(refreshed.sid).toBe(first.sid);
    await store.writeSession(jar, refreshed);
    expect(await store.readSession(jar)).not.toBeNull();
    vi.setSystemTime(new Date('2026-12-10T11:00:01Z'));
    expect(await store.readSession(jar)).toBeNull();
  });

  it('writing an already expired session removes the cookies instead', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    const data: SessionData = {
      ...store.newSession(tokens()),
      exp: Math.floor(Date.now() / 1000) - 5,
    };
    await store.writeSession(jar, data);
    expect(jar.store.size).toBe(0);
  });

  it('clearSession removes every chunk, also leftovers of a longer earlier value', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    jar.set(`plan-session.${MAX_CHUNKS - 1}`, 'leftover', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    store.clearSession(jar);
    expect(jar.store.size).toBe(0);
  });

  it('expires cookies with the original path and Secure attribute (required for __Host- cookies)', async () => {
    const store = createSessionStore({ ...env, secureCookies: true });
    const jar = new MemoryJar();
    store.clearSession(jar);
    store.clearFlow(jar);
    const session = jar.deletions.filter((d) => d.name.startsWith('__Host-plan-session.'));
    expect(session.length).toBe(MAX_CHUNKS);
    expect(session.every((d) => d.path === '/' && d.secure)).toBe(true);
    expect(jar.deletions.find((d) => d.name === '__Secure-plan-oidc')).toMatchObject({
      path: '/auth',
      secure: true,
    });
  });

  it('shrinking a session removes stale trailing chunks', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeSession(jar, store.newSession(tokens()));
    const before = jar.store.size;
    await store.writeSession(
      jar,
      store.newSession(
        tokens({ idToken: undefined, refreshToken: undefined, accessToken: 'a.b.c' }),
      ),
    );
    expect(jar.store.size).toBeLessThan(before);
    expect(await store.readSession(jar)).not.toBeNull();
  });

  it('derives the CSRF token from the session id', () => {
    const store = createSessionStore(env);
    const a = store.newSession(tokens());
    const b = store.newSession(tokens());
    expect(store.csrfToken(a)).not.toBe(store.csrfToken(b));
    expect(store.csrfToken(a)).toBe(store.csrfToken(a));
  });
});

describe('login flow cookie', () => {
  const flow = { state: 's', nonce: 'n', codeVerifier: 'v'.repeat(60), returnTo: '/projects' };

  it('round-trips and is scoped to /auth, httpOnly and short-lived', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeFlow(jar, flow);
    expect(await store.readFlow(jar)).toEqual(flow);
    expect(jar.store.get('plan-oidc')!.options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/auth',
      maxAge: 600,
    });
    store.clearFlow(jar);
    expect(await store.readFlow(jar)).toBeNull();
  });

  it('cannot be used as a session cookie (purpose separation)', async () => {
    const store = createSessionStore(env);
    const jar = new MemoryJar();
    await store.writeFlow(jar, flow);
    const sealed = jar.get('plan-oidc')!;
    const forged = new MemoryJar();
    forged.set('plan-session.0', sealed, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    expect(await store.readSession(forged)).toBeNull();
  });

  it('ignores a flow cookie that lacks required fields', async () => {
    expect(await createSessionStore(env).readFlow(new MemoryJar())).toBeNull();
  });
});
