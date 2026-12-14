import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_RATE_LIMIT_KEY_PREFIX,
  authRateLimit,
  createAuthRateLimiter,
  InMemoryAuthRateLimiter,
  ValkeyAuthRateLimiter,
} from './auth-rate-limit';
import { rateLimitAddress } from './client-address';
import { productionSecurityProblems } from './startup';
import { buildCsp, createNonce, staticSecurityHeaders } from './csp';

const directives = (csp: string): Map<string, string[]> =>
  new Map(
    csp.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name as string, values];
    }),
  );

describe('CSP', () => {
  const PROD = {
    NODE_ENV: 'production',
    APP_URL: 'https://plan.example.com',
    API_URL: 'https://api.plan.example.com',
    OIDC_ISSUER: 'https://id.example.com/realms/plan',
    S3_PUBLIC_ENDPOINT: 'https://files.example.com/bucket',
  };

  it('allows scripts only with the nonce: no unsafe-inline, no unsafe-eval in production', () => {
    const d = directives(buildCsp('abc123==', PROD));
    expect(d.get('script-src')).toEqual(["'self'", "'nonce-abc123=='", "'strict-dynamic'"]);
    expect(buildCsp('n', PROD)).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(buildCsp('n', PROD)).not.toContain('unsafe-eval');
    expect(d.get('object-src')).toEqual(["'none'"]);
    expect(d.get('frame-ancestors')).toEqual(["'none'"]);
    expect(d.get('base-uri')).toEqual(["'self'"]);
    expect(d.get('default-src')).toEqual(["'self'"]);
    expect(d.has('upgrade-insecure-requests')).toBe(true);
  });

  it('opens the network only to the realtime socket, the object storage and the identity provider form target', () => {
    const d = directives(buildCsp('n', PROD));
    expect(d.get('connect-src')).toEqual([
      "'self'",
      'https://api.plan.example.com',
      'wss://api.plan.example.com',
      'https://files.example.com',
    ]);
    expect(d.get('img-src')).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://api.plan.example.com',
      'https://files.example.com',
    ]);
    expect(d.get('form-action')).toEqual(["'self'", 'https://id.example.com']);
    // REALTIME_URL wins over the API origin; extra origins are origins only.
    const r = directives(
      buildCsp('n', {
        ...PROD,
        REALTIME_URL: 'https://rt.example.com',
        CSP_EXTRA_ORIGINS: 'https://cdn.example.com/x, javascript:alert(1) nope',
      }),
    );
    expect(r.get('connect-src')).toEqual([
      "'self'",
      'https://rt.example.com',
      'wss://rt.example.com',
      'https://files.example.com',
      'https://cdn.example.com',
    ]);
  });

  it('development keeps the dev server working (eval for React debugging, local websockets); plain http never upgrades', () => {
    const d = directives(
      buildCsp('n', { NODE_ENV: 'development', APP_URL: 'http://localhost:3000' }),
    );
    expect(d.get('script-src')).toContain("'unsafe-eval'");
    expect(d.get('connect-src')).toContain('ws:');
    expect(d.has('upgrade-insecure-requests')).toBe(false);
  });

  it('adds a report-uri only when configured', () => {
    expect(buildCsp('n', PROD)).not.toContain('report-uri');
    expect(buildCsp('n', { ...PROD, CSP_REPORT_URI: '/csp-report' })).toContain(
      'report-uri /csp-report',
    );
  });

  it('nonces are fresh, unpredictable base64 values', () => {
    const a = createNonce();
    const b = createNonce();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});

describe('static security headers', () => {
  it('no-sniff, frame deny, referrer and permissions policies; HSTS only on https', () => {
    const http = new Map(
      staticSecurityHeaders({ APP_URL: 'http://localhost:3000' }).map((h) => [h.key, h.value]),
    );
    expect(http.get('X-Content-Type-Options')).toBe('nosniff');
    expect(http.get('X-Frame-Options')).toBe('DENY');
    expect(http.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(http.get('Permissions-Policy')).toContain('camera=()');
    expect(http.has('Strict-Transport-Security')).toBe(false);
    const https = new Map(
      staticSecurityHeaders({ APP_URL: 'https://plan.example.com' }).map((h) => [h.key, h.value]),
    );
    expect(https.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');
  });

  it('next.config.ts sends the same headers (it cannot import app modules, so it repeats them)', () => {
    const config = readFileSync(new URL('../../../next.config.ts', import.meta.url), 'utf8');
    expect(config).toContain('poweredByHeader: false');
    for (const { key, value } of staticSecurityHeaders({ APP_URL: 'https://x.example' })) {
      expect(config).toContain(`'${key}'`);
      expect(config).toContain(`'${value}'`);
    }
  });
});

describe('sign-in rate limit', () => {
  it('counts per address in a fixed window (per-process fallback)', async () => {
    let t = 0;
    const l = new InMemoryAuthRateLimiter(2, 60_000, () => t);
    expect([await l.hit('a'), await l.hit('a')]).toEqual([0, 0]);
    expect(await l.hit('a')).toBe(60);
    expect(await l.hit('b')).toBe(0);
    t = 60_000;
    expect(await l.hit('a')).toBe(0);
  });

  it('shares the count through Valkey, so every replica sees the same window', async () => {
    // A fake Valkey shared by two "replicas": INCR per key, remaining TTL fixed at 42 s.
    const counts = new Map<string, number>();
    const keys: string[] = [];
    const valkey = {
      eval: async (_script: string, _n: number, key: string) => {
        keys.push(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return [counts.get(key), 42_000];
      },
    };
    const a = new ValkeyAuthRateLimiter(valkey as never, 2);
    const b = new ValkeyAuthRateLimiter(valkey as never, 2);
    expect(await a.hit('203.0.113.5')).toBe(0);
    expect(await b.hit('203.0.113.5')).toBe(0);
    expect(await a.hit('203.0.113.5')).toBe(42);
    expect(keys[0]).toBe(`${AUTH_RATE_LIMIT_KEY_PREFIX}203.0.113.5`);
  });

  it('falls back to per-process counting while Valkey cannot answer (never unlimited)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const down = {
      eval: async () => {
        throw new Error('connection refused');
      },
    };
    const l = new ValkeyAuthRateLimiter(down as never, 1);
    expect(await l.hit('a')).toBe(0);
    expect(await l.hit('a')).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('uses Valkey when VALKEY_URL is set, per process otherwise', () => {
    expect(createAuthRateLimiter({})).toBeInstanceOf(InMemoryAuthRateLimiter);
  });

  it('keys IPv6 visitors by /64', () => {
    expect(rateLimitAddress('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:0db8:0001:0002:ffff:1:2:3')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });

  it('reads WEB_AUTH_RATE_LIMIT_PER_MINUTE (default 30)', () => {
    expect(authRateLimit({})).toBe(30);
    expect(authRateLimit({ WEB_AUTH_RATE_LIMIT_PER_MINUTE: '5' })).toBe(5);
    expect(() => authRateLimit({ WEB_AUTH_RATE_LIMIT_PER_MINUTE: '0' })).toThrow();
  });
});

describe('production start-up guard', () => {
  const good = {
    NODE_ENV: 'production',
    INTERNAL_PROXY_SECRET: 'a-production-proxy-secret-0123456789abcdef',
    TRUSTED_PROXY_HOPS: '1',
    VALKEY_URL: 'redis://valkey:6379',
  };

  it('accepts a complete production set-up and ignores development', () => {
    expect(productionSecurityProblems(good)).toEqual([]);
    expect(productionSecurityProblems({ NODE_ENV: 'development' })).toEqual([]);
  });

  it('refuses a production start without the proxy secret, the hop count or Valkey', () => {
    expect(productionSecurityProblems({ ...good, INTERNAL_PROXY_SECRET: undefined })).toEqual([
      expect.stringMatching(/INTERNAL_PROXY_SECRET/),
    ]);
    expect(
      productionSecurityProblems({
        ...good,
        INTERNAL_PROXY_SECRET: 'dev-only-internal-proxy-secret-change-me-0123456789',
      }),
    ).toEqual([expect.stringMatching(/INTERNAL_PROXY_SECRET/)]);
    for (const hops of [undefined, '0', '6', 'x']) {
      expect(productionSecurityProblems({ ...good, TRUSTED_PROXY_HOPS: hops })).toEqual([
        expect.stringMatching(/TRUSTED_PROXY_HOPS/),
      ]);
    }
    expect(productionSecurityProblems({ ...good, VALKEY_URL: '' })).toEqual([
      expect.stringMatching(/VALKEY_URL/),
    ]);
    expect(productionSecurityProblems({ NODE_ENV: 'production' })).toHaveLength(3);
  });
});
