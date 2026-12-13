import 'reflect-metadata';
import { type ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSION_REQUIREMENTS_KEY } from '@plan/permissions/nest';
import { describe, expect, it, vi } from 'vitest';
import { ClientIpResolver } from '../client-ip.js';
import { toErrorResponse } from '../error.filter.js';
import { hasMfa, loadMfaConfig, MfaGuard, REQUIRE_MFA_KEY } from './mfa.js';
import {
  ipRateLimitMiddleware,
  isRateLimitExempt,
  RATE_LIMIT_BUCKET_KEY,
  RateLimitGuard,
  rateLimitedError,
} from './rate-limit.js';
import { loadRateLimitConfig, type RateLimitConfig } from './rate-limit.config.js';
import { InMemoryRateLimitStore, ValkeyRateLimitStore } from './rate-limit.store.js';
import {
  API_SECURITY_HEADERS,
  HSTS_VALUE,
  loadSecurityHeadersOptions,
  securityHeadersMiddleware,
} from './security-headers.js';

const config = (over: Partial<RateLimitConfig> = {}): RateLimitConfig => ({
  enabled: true,
  windowMs: 60_000,
  perIp: 3,
  perUser: 2,
  perOrg: 5,
  buckets: { ai: 1, export: 1 },
  ...over,
});

describe('InMemoryRateLimitStore', () => {
  it('counts per key within the window and reports when the window resets', async () => {
    let t = 1_000_000;
    const store = new InMemoryRateLimitStore(() => t);
    expect((await store.hit('a', 2, 60_000)).allowed).toBe(true);
    expect((await store.hit('a', 2, 60_000)).allowed).toBe(true);
    expect(await store.hit('a', 2, 60_000)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect((await store.hit('b', 2, 60_000)).allowed).toBe(true);
    t += 45_000;
    expect((await store.hit('a', 2, 60_000)).retryAfterSeconds).toBe(15);
    t += 15_000;
    expect((await store.hit('a', 2, 60_000)).allowed).toBe(true);
  });

  it('stays bounded under a flood of distinct keys', async () => {
    const store = new InMemoryRateLimitStore(() => 0);
    for (let i = 0; i < 50_010; i++) await store.hit(`k${i}`, 1, 60_000);
    const size = (store as unknown as { windows: Map<string, unknown> }).windows.size;
    expect(size).toBeLessThanOrEqual(50_001);
  });
});

describe('ValkeyRateLimitStore', () => {
  it('counts with one atomic script call under a namespaced key', async () => {
    const evalFn = vi.fn().mockResolvedValueOnce([1, 60_000]).mockResolvedValueOnce([3, 12_400]);
    const store = new ValkeyRateLimitStore({ eval: evalFn } as never);
    expect(await store.hit('ip:203.0.113.7', 2, 60_000)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(await store.hit('ip:203.0.113.7', 2, 60_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 13,
    });
    expect(evalFn).toHaveBeenCalledWith(
      expect.stringContaining('INCR'),
      1,
      'plan:rl:ip:203.0.113.7',
      '60000',
    );
  });

  it('falls back to per-process counting when Valkey fails (never unlimited, never an outage)', async () => {
    const fallback = new InMemoryRateLimitStore(() => 0);
    const store = new ValkeyRateLimitStore(
      { eval: vi.fn().mockRejectedValue(new Error('down')) } as never,
      fallback,
    );
    expect((await store.hit('k', 1, 60_000)).allowed).toBe(true);
    expect((await store.hit('k', 1, 60_000)).allowed).toBe(false);
  });
});

describe('loadRateLimitConfig', () => {
  it('is on by default with the documented limits', () => {
    expect(loadRateLimitConfig({})).toEqual({
      enabled: true,
      windowMs: 60_000,
      perIp: 1200,
      perUser: 600,
      perOrg: 6000,
      buckets: { ai: 30, export: 10 },
    });
  });

  it('is off under NODE_ENV=test unless enabled explicitly', () => {
    expect(loadRateLimitConfig({ NODE_ENV: 'test' }).enabled).toBe(false);
    expect(loadRateLimitConfig({ NODE_ENV: 'test', RATE_LIMIT_ENABLED: 'true' }).enabled).toBe(
      true,
    );
  });

  it('refuses to be switched off in production and rejects malformed values', () => {
    expect(() =>
      loadRateLimitConfig({ NODE_ENV: 'production', RATE_LIMIT_ENABLED: 'false' }),
    ).toThrow(/not allowed in production/);
    expect(() => loadRateLimitConfig({ RATE_LIMIT_ENABLED: 'yes' })).toThrow();
    expect(() => loadRateLimitConfig({ RATE_LIMIT_IP_PER_MINUTE: '0' })).toThrow();
    expect(() => loadRateLimitConfig({ RATE_LIMIT_AI_PER_MINUTE: '1.5' })).toThrow();
    expect(loadRateLimitConfig({ RATE_LIMIT_EXPORT_PER_MINUTE: '3' }).buckets.export).toBe(3);
  });

  it('refuses to start in production without the proxy trust set-up (one bucket for every visitor otherwise)', () => {
    const secret = 'a-production-proxy-secret-0123456789abcdef';
    const prod = { NODE_ENV: 'production' };
    expect(() => loadRateLimitConfig({ ...prod, TRUSTED_PROXY_HOPS: '1' })).toThrow(
      /INTERNAL_PROXY_SECRET/,
    );
    expect(() =>
      loadRateLimitConfig({ ...prod, TRUSTED_PROXY_HOPS: '1', INTERNAL_PROXY_SECRET: 'short' }),
    ).toThrow(/INTERNAL_PROXY_SECRET/);
    expect(() =>
      loadRateLimitConfig({
        ...prod,
        TRUSTED_PROXY_HOPS: '1',
        INTERNAL_PROXY_SECRET: 'dev-only-internal-proxy-secret-change-me-0123456789',
      }),
    ).toThrow(/INTERNAL_PROXY_SECRET/);
    for (const hops of [undefined, '', '0', '6', '1.5', 'x']) {
      expect(() =>
        loadRateLimitConfig({ ...prod, INTERNAL_PROXY_SECRET: secret, TRUSTED_PROXY_HOPS: hops }),
      ).toThrow(/TRUSTED_PROXY_HOPS/);
    }
    expect(
      loadRateLimitConfig({ ...prod, INTERNAL_PROXY_SECRET: secret, TRUSTED_PROXY_HOPS: '2' })
        .enabled,
    ).toBe(true);
    // Outside production the forwarding stays optional.
    expect(loadRateLimitConfig({ NODE_ENV: 'development' }).enabled).toBe(true);
  });
});

describe('rate limit 429 contract', () => {
  it('maps to RATE_LIMITED with scope and retry hint', () => {
    const { status, body } = toErrorResponse(rateLimitedError('user', 17), 'c-1');
    expect(status).toBe(429);
    expect(body.error).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      details: { scope: 'user', retryAfterSeconds: 17 },
      correlationId: 'c-1',
    });
  });

  it('exempts probes and the metrics scrape only', () => {
    expect(isRateLimitExempt('/health')).toBe(true);
    expect(isRateLimitExempt('/ready')).toBe(true);
    expect(isRateLimitExempt('/metrics?x=1')).toBe(true);
    expect(isRateLimitExempt('/api/v1/metrics')).toBe(false);
    expect(isRateLimitExempt('/api/v1/projects')).toBe(false);
    expect(isRateLimitExempt('/healthz')).toBe(false);
  });
});

function mwRes() {
  const headers: Record<string, string> = {};
  let status = 0;
  let body: unknown;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    setHeader: (k: string, v: string) => void (headers[k] = v),
    json: (b: unknown) => void (body = b),
  };
  return { res, headers, get: () => ({ status, body }) };
}

describe('ipRateLimitMiddleware', () => {
  const resolver = new ClientIpResolver();
  const req = (url: string, ip = '198.51.100.4') => ({
    originalUrl: url,
    headers: {},
    socket: { remoteAddress: ip },
    correlationId: 'corr-1',
  });

  it('answers 429 with Retry-After and the error contract once an address is over its limit', async () => {
    const mw = ipRateLimitMiddleware(
      config({ perIp: 1 }),
      new InMemoryRateLimitStore(() => 0),
      resolver,
    );
    const next = vi.fn();
    await new Promise<void>((r) => mw(req('/api/v1/me'), mwRes().res, () => (next(), r())));
    const out = mwRes();
    await new Promise<void>((r) => {
      out.res.json = (b: unknown) => {
        (out as unknown as { body: unknown }).body = b;
        r();
      };
      mw(req('/api/v1/me'), out.res, next);
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(out.headers['Retry-After']).toBe('60');
    expect(out.get().status).toBe(429);
    expect(
      (out as unknown as { body: { error: { code: string; details: unknown } } }).body.error,
    ).toMatchObject({
      code: 'RATE_LIMITED',
      details: { scope: 'ip', retryAfterSeconds: 60 },
      correlationId: 'corr-1',
    });
  });

  it('never counts probes or /metrics, and does nothing when disabled', async () => {
    const store = new InMemoryRateLimitStore(() => 0);
    const hit = vi.spyOn(store, 'hit');
    const mw = ipRateLimitMiddleware(config({ perIp: 1 }), store, resolver);
    for (const p of ['/health', '/ready', '/metrics']) mw(req(p), mwRes().res, () => undefined);
    const off = ipRateLimitMiddleware(config({ enabled: false }), store, resolver);
    off(req('/api/v1/me'), mwRes().res, () => undefined);
    expect(hit).not.toHaveBeenCalled();
  });

  it('a spoofed client-address header without the proxy secret does not get a fresh bucket', async () => {
    const store = new InMemoryRateLimitStore(() => 0);
    const hit = vi.spyOn(store, 'hit');
    const mw = ipRateLimitMiddleware(config(), store, new ClientIpResolver('s'.repeat(40)));
    mw(
      { ...req('/api/v1/me'), headers: { 'x-plan-client-ip': '192.0.2.99' } },
      mwRes().res,
      () => undefined,
    );
    expect(hit).toHaveBeenCalledWith('ip:198.51.100.4', 3, 60_000);
  });
});

function guardCtx(req: object, handler: object = {}, headers: Record<string, string> = {}) {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader: (k: string, v: string) => (headers[k] = v) }),
    }),
  } as unknown as ExecutionContext;
}

describe('RateLimitGuard', () => {
  const resolver = new ClientIpResolver();
  const authed = (user: string, org?: string) => ({
    headers: {},
    socket: { remoteAddress: '198.51.100.9' },
    auth: {
      user: { id: user },
      ...(org ? { organization: { organizationId: org } } : {}),
    },
  });

  it('limits per user and sets Retry-After', async () => {
    const guard = new RateLimitGuard(
      new Reflector(),
      config(),
      new InMemoryRateLimitStore(() => 0),
      resolver,
    );
    const headers: Record<string, string> = {};
    await guard.canActivate(guardCtx(authed('u1')));
    await guard.canActivate(guardCtx(authed('u1')));
    const error = await guard
      .canActivate(guardCtx(authed('u1'), {}, headers))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).getResponse()).toMatchObject({ details: { scope: 'user' } });
    expect(headers['Retry-After']).toBe('60');
    expect(await guard.canActivate(guardCtx(authed('u2')))).toBe(true);
  });

  it('limits all members of one organization together', async () => {
    const guard = new RateLimitGuard(
      new Reflector(),
      config({ perUser: 100, perOrg: 2 }),
      new InMemoryRateLimitStore(() => 0),
      resolver,
    );
    await guard.canActivate(guardCtx(authed('a', 'org-1')));
    await guard.canActivate(guardCtx(authed('b', 'org-1')));
    const error = (await guard
      .canActivate(guardCtx(authed('c', 'org-1')))
      .catch((e: unknown) => e)) as HttpException;
    expect(error.getResponse()).toMatchObject({ details: { scope: 'organization' } });
    expect(await guard.canActivate(guardCtx(authed('c', 'org-2')))).toBe(true);
  });

  it('applies the stricter bucket of a decorated route, per user (or per address when anonymous)', async () => {
    const handler = () => undefined;
    Reflect.defineMetadata(RATE_LIMIT_BUCKET_KEY, 'ai', handler);
    const guard = new RateLimitGuard(
      new Reflector(),
      config({ perUser: 100 }),
      new InMemoryRateLimitStore(() => 0),
      resolver,
    );
    expect(await guard.canActivate(guardCtx(authed('u'), handler))).toBe(true);
    const error = (await guard
      .canActivate(guardCtx(authed('u'), handler))
      .catch((e: unknown) => e)) as HttpException;
    expect(error.getResponse()).toMatchObject({ details: { scope: 'ai' } });
    // Undecorated routes are not in the bucket.
    expect(await guard.canActivate(guardCtx(authed('u')))).toBe(true);
    const anon = { headers: {}, socket: { remoteAddress: '192.0.2.1' } };
    expect(await guard.canActivate(guardCtx(anon, handler))).toBe(true);
    await expect(guard.canActivate(guardCtx(anon, handler))).rejects.toBeInstanceOf(HttpException);
  });

  it('does nothing when disabled or outside HTTP', async () => {
    const store = new InMemoryRateLimitStore();
    const hit = vi.spyOn(store, 'hit');
    const off = new RateLimitGuard(new Reflector(), config({ enabled: false }), store, resolver);
    expect(await off.canActivate(guardCtx(authed('u')))).toBe(true);
    const on = new RateLimitGuard(new Reflector(), config(), store, resolver);
    expect(await on.canActivate({ getType: () => 'ws' } as unknown as ExecutionContext)).toBe(true);
    expect(hit).not.toHaveBeenCalled();
  });
});

describe('security headers', () => {
  const run = (options: { hsts: boolean }, req: { secure?: boolean } = {}) => {
    const headers: Record<string, string> = { 'X-Powered-By': 'Express' };
    securityHeadersMiddleware(options)(
      req,
      {
        setHeader: (k, v) => void (headers[k] = v),
        removeHeader: (k) => void delete headers[k],
      },
      () => undefined,
    );
    return headers;
  };

  it('sets no-sniff, frame deny, a deny-all CSP, referrer and permissions policies, and drops the banner', () => {
    const h = run({ hsts: false });
    expect(h).toMatchObject(API_SECURITY_HEADERS);
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Content-Security-Policy']).toContain("default-src 'none'");
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(h['Referrer-Policy']).toBe('no-referrer');
    expect(h['Permissions-Policy']).toContain('camera=()');
    expect(h['Cache-Control']).toBe('no-store');
    expect(h['X-Powered-By']).toBeUndefined();
    expect(h['Strict-Transport-Security']).toBeUndefined();
  });

  it('adds HSTS when configured or when the request itself is TLS', () => {
    expect(run({ hsts: true })['Strict-Transport-Security']).toBe(HSTS_VALUE);
    expect(run({ hsts: false }, { secure: true })['Strict-Transport-Security']).toBe(HSTS_VALUE);
  });

  it('HSTS defaults to on in production only', () => {
    expect(loadSecurityHeadersOptions({ NODE_ENV: 'production' }).hsts).toBe(true);
    expect(loadSecurityHeadersOptions({}).hsts).toBe(false);
    expect(loadSecurityHeadersOptions({ HSTS_ENABLED: 'true' }).hsts).toBe(true);
    expect(loadSecurityHeadersOptions({ NODE_ENV: 'production', HSTS_ENABLED: 'false' }).hsts).toBe(
      false,
    );
    expect(() => loadSecurityHeadersOptions({ HSTS_ENABLED: '1' })).toThrow();
  });
});

describe('MFA policy', () => {
  it('is off by default; enforce is opt-in and malformed values are refused', () => {
    expect(loadMfaConfig({}).enforcement).toBe('off');
    expect(loadMfaConfig({ MFA_ENFORCEMENT: 'enforce' }).enforcement).toBe('enforce');
    expect(() => loadMfaConfig({ MFA_ENFORCEMENT: 'on' })).toThrow();
    const c = loadMfaConfig({});
    expect(c.privilegedRoles).toEqual(new Set(['owner']));
    expect(c.privilegedPermissions.has('support_access.manage')).toBe(true);
    expect(c.privilegedPermissions.has('role.manage')).toBe(true);
    expect(loadMfaConfig({ MFA_PRIVILEGED_ROLES: '' }).privilegedRoles.size).toBe(0);
  });

  it('accepts a second factor from amr, or from acr when configured', () => {
    const c = loadMfaConfig({ MFA_ACCEPTED_ACR: 'mfa,2' });
    expect(hasMfa({ amr: ['pwd', 'otp'] }, c)).toBe(true);
    expect(hasMfa({ amr: ['hwk'] }, c)).toBe(true);
    expect(hasMfa({ amr: ['pwd'] }, c)).toBe(false);
    // RFC 8176 swk is proof of a software key, not a second factor by itself.
    expect(hasMfa({ amr: ['pwd', 'swk'] }, c)).toBe(false);
    expect(hasMfa({ amr: 'otp' }, c)).toBe(false); // must be an array (RFC 8176)
    expect(hasMfa({ acr: 'mfa' }, c)).toBe(true);
    expect(hasMfa({ acr: '1' }, c)).toBe(false);
    expect(hasMfa({ acr: 'mfa' }, loadMfaConfig({}))).toBe(false);
    expect(hasMfa({}, c)).toBe(false);
  });

  const mfaCtx = (
    method: string,
    roles: string[],
    claims: Record<string, unknown>,
    handler: object,
  ) =>
    guardCtx(
      {
        method,
        auth: {
          identity: { claims },
          user: { id: 'u' },
          organization: { roles: roles.map((key) => ({ key, name: key })) },
        },
      },
      handler,
    );

  it('refuses privileged operations without MFA when enforced (403 MFA_REQUIRED)', () => {
    const guard = new MfaGuard(new Reflector(), loadMfaConfig({ MFA_ENFORCEMENT: 'enforce' }));
    const plain = () => undefined;
    const marked = () => undefined;
    Reflect.defineMetadata(REQUIRE_MFA_KEY, 'audit.export', marked);
    const perm = () => undefined;
    Reflect.defineMetadata(PERMISSION_REQUIREMENTS_KEY, [{ permission: 'role.manage' }], perm);

    const err = (() => {
      try {
        guard.canActivate(mfaCtx('GET', ['employee'], { amr: ['pwd'] }, marked));
      } catch (e) {
        return e as HttpException;
      }
      return null;
    })();
    expect(err?.getStatus()).toBe(403);
    expect(err?.getResponse()).toMatchObject({ code: 'MFA_REQUIRED' });
    expect(guard.canActivate(mfaCtx('GET', ['employee'], { amr: ['otp'] }, marked))).toBe(true);
    // Privileged permission: changes need MFA, reads do not.
    expect(() => guard.canActivate(mfaCtx('POST', ['employee'], {}, perm))).toThrow(HttpException);
    expect(guard.canActivate(mfaCtx('GET', ['employee'], {}, perm))).toBe(true);
    // Privileged role: every change needs MFA.
    expect(() => guard.canActivate(mfaCtx('PATCH', ['owner'], { amr: ['pwd'] }, plain))).toThrow(
      HttpException,
    );
    expect(guard.canActivate(mfaCtx('PATCH', ['owner'], { amr: ['pwd', 'otp'] }, plain))).toBe(
      true,
    );
    expect(guard.canActivate(mfaCtx('GET', ['owner'], {}, plain))).toBe(true);
    expect(guard.canActivate(mfaCtx('PATCH', ['employee'], {}, plain))).toBe(true);
  });

  it('a marked route is privileged only while its key is in MFA_PRIVILEGED_PERMISSIONS', () => {
    const guard = new MfaGuard(
      new Reflector(),
      loadMfaConfig({
        MFA_ENFORCEMENT: 'enforce',
        MFA_PRIVILEGED_PERMISSIONS: 'support_access.manage',
      }),
    );
    const marked = () => undefined;
    Reflect.defineMetadata(REQUIRE_MFA_KEY, 'audit.export', marked);
    expect(guard.canActivate(mfaCtx('GET', ['employee'], {}, marked))).toBe(true);
  });

  it('checks nothing when off', () => {
    const guard = new MfaGuard(new Reflector(), loadMfaConfig({}));
    const marked = () => undefined;
    Reflect.defineMetadata(REQUIRE_MFA_KEY, 'audit.export', marked);
    expect(guard.canActivate(mfaCtx('POST', ['owner'], {}, marked))).toBe(true);
  });
});
