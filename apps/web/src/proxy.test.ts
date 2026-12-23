import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The proxy decides nothing about access; it enforces the web-tier controls of task 4.8a: same-origin state changes
// (CSRF), the sign-in rate limit, and a fresh CSP nonce per response.

const APP = 'http://localhost:3000';

async function load() {
  vi.resetModules();
  return (await import('./proxy')).proxy;
}

beforeEach(() => {
  vi.stubEnv('APP_URL', APP);
  vi.stubEnv('API_URL', 'http://localhost:4000');
  vi.stubEnv('OIDC_ISSUER', 'http://localhost:8080/realms/plan');
  vi.stubEnv('OIDC_CLIENT_ID', 'plan-web');
  vi.stubEnv('OIDC_CLIENT_SECRET', 'secret');
  vi.stubEnv('SESSION_SECRET', 's'.repeat(48));
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  vi.stubEnv('WEB_AUTH_RATE_LIMIT_PER_MINUTE', '2');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const req = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`${APP}${path}`, init);

describe('CSRF (cookie-authenticated web endpoints: server actions, route handlers)', () => {
  it.each([
    ['another site', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
    [
      'a lying Origin with cross-site fetch metadata',
      { origin: APP, 'sec-fetch-site': 'cross-site' },
    ],
    ['no Origin and no Referer', {}],
    ['an opaque Origin', { origin: 'null' }],
    ['a foreign Referer', { referer: 'https://evil.example/page' }],
  ])('refuses a POST from %s with 403 CSRF_REJECTED', async (_label, headers) => {
    const proxy = await load();
    const res = await proxy(
      req('/projects', { method: 'POST', headers: { 'next-action': 'abc', ...headers } }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'CSRF_REJECTED', message: 'Cross-site request refused' },
    });
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it.each(['PUT', 'PATCH', 'DELETE'])('checks %s too', async (method) => {
    const proxy = await load();
    expect(
      (await proxy(req('/x', { method, headers: { origin: 'https://evil.example' } }))).status,
    ).toBe(403);
  });

  it('lets a same-origin server action through (Origin, or Referer when Origin is absent)', async () => {
    const proxy = await load();
    for (const headers of <Record<string, string>[]>[
      { origin: APP, 'sec-fetch-site': 'same-origin' },
      { referer: `${APP}/projects` },
    ]) {
      const res = await proxy(req('/projects', { method: 'POST', headers }));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
  });

  it('compares against APP_URL only, never the Host the request names', async () => {
    const proxy = await load();
    const other = new NextRequest('http://attacker-host.example/projects', {
      method: 'POST',
      headers: { origin: 'http://attacker-host.example' },
    });
    expect((await proxy(other)).status).toBe(403);
  });

  it('never checks safe methods', async () => {
    const proxy = await load();
    const res = await proxy(req('/projects', { headers: { origin: 'https://evil.example' } }));
    expect(res.status).toBe(200);
  });
});

describe('CSP nonce', () => {
  it('sets a fresh nonce-based policy on the response and hands the nonce to the render', async () => {
    const proxy = await load();
    const a = await proxy(req('/login'));
    const b = await proxy(req('/login'));
    const csp = a.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).not.toBe(b.headers.get('content-security-policy'));
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    // Forwarded request headers (what Next.js reads to stamp its scripts).
    expect(a.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
    expect(a.headers.get('x-middleware-request-content-security-policy')).toBe(csp);
  });

  it('hands the address to the render, whatever the visitor sent under that name', async () => {
    const proxy = await load();
    const res = await proxy(req('/chat/x?m=5', { headers: { 'x-request-url': '/admin' } }));
    expect(res.headers.get('x-middleware-request-x-request-url')).toBe('/chat/x?m=5');
  });
});

describe('sign-in rate limit', () => {
  it('limits /auth/login and /auth/callback per forwarded address with 429 and Retry-After', async () => {
    const proxy = await load();
    const from = (ip: string) => ({ headers: { 'x-forwarded-for': ip } });
    expect((await proxy(req('/auth/login', from('203.0.113.5')))).status).toBe(200);
    expect((await proxy(req('/auth/callback?code=x', from('203.0.113.5')))).status).toBe(200);
    const limited = await proxy(req('/auth/login', from('203.0.113.5')));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await limited.json()).error.code).toBe('RATE_LIMITED');
    expect((await proxy(req('/auth/login', from('203.0.113.6')))).status).toBe(200);
    // Other pages are not in this bucket.
    expect((await proxy(req('/health', from('203.0.113.5')))).status).toBe(200);
  });

  it('trusts the address the reverse proxy vouches for with the proxy secret, without any hop count', async () => {
    const secret = 'a-test-internal-proxy-secret-0123456789';
    vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
    vi.stubEnv('INTERNAL_PROXY_SECRET', secret);
    const proxy = await load();
    const vouched = (ip: string, s = secret) => ({
      headers: { 'x-internal-proxy-secret': s, 'x-plan-client-ip': ip },
    });
    expect((await proxy(req('/auth/login', vouched('198.51.100.1')))).status).toBe(200);
    expect((await proxy(req('/auth/login', vouched('198.51.100.1')))).status).toBe(200);
    expect((await proxy(req('/auth/login', vouched('198.51.100.1')))).status).toBe(429);
    // A wrong secret vouches for nothing (and there is no trusted hop): never limited on a guess.
    for (let i = 0; i < 4; i++) {
      expect(
        (await proxy(req('/auth/login', vouched('198.51.100.2', 'wrong-secret')))).status,
      ).toBe(200);
    }
  });

  it('counts every IPv6 address of one /64 together', async () => {
    const proxy = await load();
    const from = (ip: string) => ({ headers: { 'x-forwarded-for': ip } });
    expect((await proxy(req('/auth/login', from('2001:db8:1:2::1')))).status).toBe(200);
    expect((await proxy(req('/auth/login', from('2001:db8:1:2::2')))).status).toBe(200);
    expect((await proxy(req('/auth/login', from('2001:db8:1:2::3')))).status).toBe(429);
  });

  it('never limits on a guessed address (no trusted proxy hop)', async () => {
    vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
    const proxy = await load();
    for (let i = 0; i < 5; i++) {
      expect(
        (await proxy(req('/auth/login', { headers: { 'x-forwarded-for': '203.0.113.9' } }))).status,
      ).toBe(200);
    }
  });
});
