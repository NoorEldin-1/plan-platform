import { createCsrfToken, OidcClientError, type OidcClient, type TokenSet } from '@plan/auth';
import { NextRequest, type NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAuthEnv } from './env';
import { handleCallback, handleLogin, handleLogout, RESET_LOGIN_HINT } from './handlers';
import type { AuthRuntime } from './server';
import { createSessionStore } from './session-store';

const env: WebAuthEnv = {
  appOrigin: 'http://localhost:3000',
  apiBaseUrl: 'http://localhost:4000/api/v1',
  issuer: 'http://idp.test/realms/plan',
  clientId: 'plan-web',
  clientSecret: 'secret',
  redirectUri: 'http://localhost:3000/auth/callback',
  postLogoutRedirectUri: 'http://localhost:3000/login',
  sessionSecret: 'handlers-test-secret-handlers-test-secret-01',
  sessionTtlSeconds: 3600,
  secureCookies: false,
  internalProxySecret: undefined,
  trustedProxyHops: 0,
};

const tokenSet = (): TokenSet => ({
  accessToken: 'access.token.value',
  refreshToken: 'refresh-token',
  idToken: 'id.token.value',
  accessTokenExpiresAt: Math.floor(Date.now() / 1000) + 300,
  identity: { issuer: env.issuer, subject: 'sub-1', emailVerified: true, claims: {} },
});

function runtimeWith(
  overrides: Partial<OidcClient> = {},
): AuthRuntime & { oidc: { [K in keyof OidcClient]: ReturnType<typeof vi.fn> } } {
  const oidc = {
    discovery: { get: vi.fn() },
    createAuthorizationRequest: vi.fn(async () => ({
      url: `${env.issuer}/protocol/openid-connect/auth?state=S&nonce=N`,
      state: 'state-1',
      nonce: 'nonce-1',
      codeVerifier: 'verifier-1'.padEnd(50, 'x'),
    })),
    exchangeCode: vi.fn(async () => tokenSet()),
    refresh: vi.fn(),
    buildEndSessionUrl: vi.fn(
      async () => `${env.issuer}/protocol/openid-connect/logout?id_token_hint=id.token.value`,
    ),
    ...overrides,
  };
  return { env, store: createSessionStore(env), oidc } as never;
}

const req = (
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) => new NextRequest(`${env.appOrigin}${path}`, init);

const cookieHeader = (res: NextResponse): string =>
  res.cookies
    .getAll()
    .filter((c) => c.value !== '')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

let runtime: ReturnType<typeof runtimeWith>;
beforeEach(() => {
  runtime = runtimeWith();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /auth/login', () => {
  it('redirects to the IdP and stores state, nonce, PKCE verifier and returnTo in a sealed httpOnly cookie', async () => {
    const res = await handleLogin(req('/auth/login?returnTo=/projects'), runtime);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/protocol/openid-connect/auth');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const cookie = res.cookies.get('plan-oidc')!;
    expect(cookie).toBeDefined();
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=lax/i);
    expect(set).toMatch(/Path=\/auth/);
    expect(cookie.value).not.toContain('verifier-1');
    expect(cookie.value).not.toContain('state-1');
  });

  it('forwards a sane login_hint and drops a malformed one', async () => {
    await handleLogin(req('/auth/login?login_hint=ana%40example.test'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({
      loginHint: 'ana@example.test',
    });
    await handleLogin(req('/auth/login?login_hint=a%0D%0Ab'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({});
    await handleLogin(req(`/auth/login?login_hint=${'a'.repeat(300)}`), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({});
  });

  it('MFA step-up: step=mfa forces a fresh sign-in, step=mfa-setup asks the IdP to register a second factor', async () => {
    await handleLogin(req('/auth/login?step=mfa&returnTo=/admin/support-access'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({ prompt: 'login' });
    await handleLogin(req('/auth/login?step=mfa-setup'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({
      action: 'CONFIGURE_TOTP',
    });
    await handleLogin(req('/auth/login?step=password&returnTo=/account'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({
      action: 'UPDATE_PASSWORD',
    });
    await handleLogin(req('/auth/login?step=other'), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({});
  });

  describe('self-registration (step=register)', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('opens the identity provider sign-up form, keeping the flow cookie, while it is enabled', async () => {
      vi.stubEnv('AUTH_REGISTRATION_ENABLED', 'true');
      const res = await handleLogin(
        req('/auth/login?step=register&login_hint=ana%40example.test&returnTo=/invites/t'),
        runtime,
      );
      expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({
        loginHint: 'ana@example.test',
        flow: 'registration',
      });
      expect(res.status).toBe(302);
      expect(res.cookies.get('plan-oidc')).toBeDefined();
    });

    it('goes back to /login (no dead link) while it is off, the default', async () => {
      const res = await handleLogin(req('/auth/login?step=register'), runtime);
      expect(runtime.oidc.createAuthorizationRequest).not.toHaveBeenCalled();
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('http://localhost:3000/login');
    });
  });

  it('step=reset is a normal authorization request (flow cookie, PKCE) carrying the reset marker hint', async () => {
    const res = await handleLogin(
      req('/auth/login?step=reset&login_hint=someone%40example.test'),
      runtime,
    );
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({
      loginHint: RESET_LOGIN_HINT,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/protocol/openid-connect/auth');
    // Finishing the reset ends on /auth/callback, which needs the flow cookie to accept the result.
    expect(res.cookies.get('plan-oidc')).toBeDefined();
  });

  it('passes the visitor language (plan-locale cookie) to the identity provider, ignoring unknown values', async () => {
    await handleLogin(req('/auth/login', { headers: { cookie: 'plan-locale=ar' } }), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({ uiLocales: 'ar' });
    await handleLogin(req('/auth/login', { headers: { cookie: 'plan-locale=zz' } }), runtime);
    expect(runtime.oidc.createAuthorizationRequest).toHaveBeenLastCalledWith({});
  });

  it('sanitizes returnTo (no open redirect)', async () => {
    const res = await handleLogin(req('/auth/login?returnTo=https://evil.test/'), runtime);
    const cb = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie: cookieHeader(res) } }),
      runtime,
    );
    expect(cb.headers.get('location')).toBe('http://localhost:3000/dashboard');
  });

  it('shows "unavailable" on /login when the IdP cannot be reached', async () => {
    const r = runtimeWith({
      createAuthorizationRequest: vi.fn(async () => {
        throw new OidcClientError('provider_unavailable', 'down');
      }),
    });
    const res = await handleLogin(req('/auth/login'), r);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?error=unavailable');
  });
});

describe('GET /auth/callback', () => {
  async function start(returnTo = '/projects') {
    const res = await handleLogin(
      req(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`),
      runtime,
    );
    return cookieHeader(res);
  }

  it('creates the session, clears the flow cookie and redirects to returnTo', async () => {
    const cookie = await start('/projects?tab=board');
    const res = await handleCallback(
      req('/auth/callback?code=the-code&state=state-1', { headers: { cookie } }),
      runtime,
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/projects?tab=board');
    expect(runtime.oidc.exchangeCode).toHaveBeenCalledWith({
      code: 'the-code',
      codeVerifier: 'verifier-1'.padEnd(50, 'x'),
      nonce: 'nonce-1',
    });
    const names = res.cookies.getAll().map((c) => c.name);
    expect(names).toContain('plan-session.0');
    // flow cookie expired
    expect(res.cookies.get('plan-oidc')?.value).toBe('');
    // session cookie is httpOnly + lax, and the tokens are not readable
    const setCookies = res.headers.getSetCookie().filter((c) => c.startsWith('plan-session.0='));
    expect(setCookies[0]).toMatch(/HttpOnly/i);
    expect(setCookies[0]).toMatch(/SameSite=lax/i);
    expect(setCookies[0]).not.toContain('access.token.value');
  });

  it('refuses a state mismatch (CSRF on the callback) and does not exchange the code', async () => {
    const cookie = await start();
    const res = await handleCallback(
      req('/auth/callback?code=c&state=attacker', { headers: { cookie } }),
      runtime,
    );
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?error=state');
    expect(runtime.oidc.exchangeCode).not.toHaveBeenCalled();
    expect(res.cookies.get('plan-session.0')).toBeUndefined();
  });

  it('refuses a callback without state or without the flow cookie', async () => {
    const cookie = await start();
    expect(
      (
        await handleCallback(req('/auth/callback?code=c', { headers: { cookie } }), runtime)
      ).headers.get('location'),
    ).toContain('error=state');
    expect(
      (await handleCallback(req('/auth/callback?code=c&state=state-1'), runtime)).headers.get(
        'location',
      ),
    ).toContain('error=expired');
  });

  it('refuses a tampered flow cookie', async () => {
    const valid = await start();
    // Flip a character well inside the token: the last base64url character can carry unused padding bits.
    const at = valid.length - 12;
    const cookie = `${valid.slice(0, at)}${valid[at] === 'A' ? 'B' : 'A'}${valid.slice(at + 1)}`;
    const res = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie } }),
      runtime,
    );
    expect(res.headers.get('location')).toContain('error=expired');
    expect(runtime.oidc.exchangeCode).not.toHaveBeenCalled();
  });

  it('reports an IdP error response as "denied" without echoing it', async () => {
    const cookie = await start();
    const res = await handleCallback(
      req('/auth/callback?error=access_denied&error_description=<script>', { headers: { cookie } }),
      runtime,
    );
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?error=denied');
  });

  it('rejects a mismatching iss parameter (mix-up attack)', async () => {
    const cookie = await start();
    const res = await handleCallback(
      req('/auth/callback?code=c&state=state-1&iss=http://evil.test', { headers: { cookie } }),
      runtime,
    );
    expect(res.headers.get('location')).toContain('error=state');
    expect(runtime.oidc.exchangeCode).not.toHaveBeenCalled();
  });

  it('accepts the matching iss parameter', async () => {
    const cookie = await start();
    const res = await handleCallback(
      req(`/auth/callback?code=c&state=state-1&iss=${encodeURIComponent(env.issuer)}`, {
        headers: { cookie },
      }),
      runtime,
    );
    expect(res.headers.get('location')).toBe('http://localhost:3000/projects');
  });

  it('maps token exchange failures to "failed" and outages to "unavailable"', async () => {
    const cookie = await start();
    runtime.oidc.exchangeCode.mockRejectedValueOnce(new OidcClientError('invalid_grant', 'x'));
    const failed = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie } }),
      runtime,
    );
    expect(failed.headers.get('location')).toContain('error=failed');
    expect(failed.cookies.get('plan-session.0')).toBeUndefined();
    runtime.oidc.exchangeCode.mockRejectedValueOnce(
      new OidcClientError('provider_unavailable', 'x'),
    );
    const down = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie } }),
      runtime,
    );
    expect(down.headers.get('location')).toContain('error=unavailable');
  });

  it('issues a fresh session id every login (no session fixation)', async () => {
    const a = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie: await start() } }),
      runtime,
    );
    const b = await handleCallback(
      req('/auth/callback?code=c&state=state-1', { headers: { cookie: await start() } }),
      runtime,
    );
    const read = async (res: NextResponse) =>
      runtime.store.readSession({
        get: (n) => res.cookies.get(n)?.value,
        set: vi.fn(),
        delete: vi.fn(),
      });
    expect((await read(a))!.sid).not.toBe((await read(b))!.sid);
  });
});

describe('POST /auth/logout', () => {
  async function signedIn() {
    const cb = await handleCallback(
      req('/auth/callback?code=c&state=state-1', {
        headers: { cookie: cookieHeader(await handleLogin(req('/auth/login'), runtime)) },
      }),
      runtime,
    );
    const cookie = cookieHeader(cb);
    const session = (await runtime.store.readSession({
      get: (n) => cb.cookies.get(n)?.value,
      set: vi.fn(),
      delete: vi.fn(),
    }))!;
    return { cookie, csrf: createCsrfToken(env.sessionSecret, session.sid) };
  }

  it('ends the session and sends the browser to the IdP end-session endpoint with the id token hint', async () => {
    const { cookie, csrf } = await signedIn();
    const res = await handleLogout(
      req('/auth/logout', {
        method: 'POST',
        headers: { cookie, origin: env.appOrigin, 'x-csrf-token': csrf },
      }),
      runtime,
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('/protocol/openid-connect/logout');
    expect(runtime.oidc.buildEndSessionUrl).toHaveBeenCalledWith({ idToken: 'id.token.value' });
    expect(res.cookies.get('plan-session.0')?.value).toBe('');
    expect(res.cookies.get('plan-org')?.value).toBe('');
  });

  it('accepts the CSRF token as a form field', async () => {
    const { cookie, csrf } = await signedIn();
    const res = await handleLogout(
      req('/auth/logout', {
        method: 'POST',
        headers: {
          cookie,
          origin: env.appOrigin,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: `csrf=${encodeURIComponent(csrf)}`,
      }),
      runtime,
    );
    expect(res.status).toBe(303);
  });

  it('refuses a cross-origin POST even with a valid token', async () => {
    const { cookie, csrf } = await signedIn();
    const res = await handleLogout(
      req('/auth/logout', {
        method: 'POST',
        headers: { cookie, origin: 'https://evil.test', 'x-csrf-token': csrf },
      }),
      runtime,
    );
    expect(res.status).toBe(403);
    expect(res.cookies.get('plan-session.0')).toBeUndefined();
    expect(runtime.oidc.buildEndSessionUrl).not.toHaveBeenCalled();
  });

  it('refuses a same-origin POST without a token', async () => {
    const { cookie } = await signedIn();
    const res = await handleLogout(
      req('/auth/logout', { method: 'POST', headers: { cookie, origin: env.appOrigin } }),
      runtime,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'CSRF_FAILED' } });
  });

  it("refuses another session's token", async () => {
    const { cookie } = await signedIn();
    const res = await handleLogout(
      req('/auth/logout', {
        method: 'POST',
        headers: {
          cookie,
          origin: env.appOrigin,
          'x-csrf-token': createCsrfToken(env.sessionSecret, 'other-sid'),
        },
      }),
      runtime,
    );
    expect(res.status).toBe(403);
  });

  it('simply returns to /login when there is no session', async () => {
    const res = await handleLogout(
      req('/auth/logout', { method: 'POST', headers: { origin: env.appOrigin } }),
      runtime,
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(env.postLogoutRedirectUri);
  });

  it('still ends the local session when the IdP end-session URL cannot be built', async () => {
    const { cookie, csrf } = await signedIn();
    runtime.oidc.buildEndSessionUrl.mockRejectedValueOnce(new Error('down'));
    const res = await handleLogout(
      req('/auth/logout', {
        method: 'POST',
        headers: { cookie, origin: env.appOrigin, 'x-csrf-token': csrf },
      }),
      runtime,
    );
    expect(res.headers.get('location')).toBe(env.postLogoutRedirectUri);
    expect(res.cookies.get('plan-session.0')?.value).toBe('');
  });
});
