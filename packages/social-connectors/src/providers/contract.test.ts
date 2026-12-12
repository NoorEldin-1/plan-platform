import { describe, expect, it } from 'vitest';
import { CAPABILITY_MATRIX } from '../capabilities.js';
import { ProviderError } from '../types.js';
import { FakeNet } from './fake-net.js';
import { SPECS, type Spec } from './specs.js';

const OPTS = {
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  sleep: async () => {},
};

function setup(spec: Spec) {
  const net = new FakeNet(spec.routes);
  return { net, adapter: spec.make({ ...OPTS, fetchImpl: net.fetch }) };
}

describe.each(SPECS)('$id adapter contract', (spec) => {
  it('builds an authorization URL without leaking the secret', () => {
    const { adapter } = setup(spec);
    const u = new URL(
      adapter.buildAuthorizationUrl({
        redirectUri: 'https://app.test/cb',
        state: 'st',
        codeChallenge: 'ch',
        scopes: [...adapter.defaultScopes],
      }),
    );
    expect(u.host).toBe(spec.authorizeHost);
    expect(u.searchParams.get(spec.clientIdParam)).toBe('test-client-id');
    expect(u.searchParams.get('state')).toBe('st');
    expect(u.searchParams.get('redirect_uri')).toBe('https://app.test/cb');
    expect(u.search).not.toContain('test-client-secret');
    if (adapter.usesPkce) {
      expect(u.searchParams.get('code_challenge')).toBe('ch');
      expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    } else {
      expect(u.searchParams.has('code_challenge')).toBe(false);
    }
  });

  it('exchanges a code for tokens and an identity', async () => {
    const { adapter } = setup(spec);
    const r = await adapter.exchangeCode({
      code: 'c',
      codeVerifier: 'v',
      redirectUri: 'https://app.test/cb',
    });
    expect(r.tokens.accessToken).toBeTruthy();
    expect(r.identity.providerAccountId).toBe(spec.expectIdentityId);
    expect(r.identity.accountType).toBe(spec.accountType);
    expect(r.tokens.scopes).toBeInstanceOf(Array);
    if (spec.hasRefreshToken) expect(r.tokens.refreshToken).toBeTruthy();
  });

  it('treats a rejected authorization code as invalid, not revoked', async () => {
    const { net, adapter } = setup(spec);
    net.override('token', { status: 400, json: { error: 'invalid_grant' } });
    await expect(
      adapter.exchangeCode({ code: 'bad', codeVerifier: 'v', redirectUri: 'https://app.test/cb' }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('refreshes and maps refresh failures', async () => {
    const route = spec.refreshRoute ?? 'token';
    const ok = setup(spec);
    const t = await ok.adapter.refresh('RT');
    expect(t.accessToken).toBeTruthy();

    const cases: [number, string, Record<string, string>?][] = [
      [400, 'revoked'],
      [401, 'revoked'],
      [503, 'transient'],
      [429, 'rate_limited', { 'retry-after': '9' }],
    ];
    for (const [status, kind, headers] of cases) {
      const { net, adapter } = setup(spec);
      net.override(route, {
        status,
        json: { error: 'invalid_grant' },
        ...(headers ? { headers } : {}),
      });
      const err = await adapter.refresh('RT').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe(kind);
      if (kind === 'rate_limited') expect((err as ProviderError).retryAfterMs).toBe(9000);
    }
    const { net, adapter } = setup(spec);
    net.override(route, { network: true });
    await expect(adapter.refresh('RT')).rejects.toMatchObject({ kind: 'transient' });
  });

  it('revoke never throws, even when the provider is unreachable', async () => {
    const net = new FakeNet([{ name: 'any', match: /./, reply: { network: true } }]);
    const adapter = spec.make({ ...OPTS, fetchImpl: net.fetch });
    await expect(adapter.revoke('AT')).resolves.toBeUndefined();
  });

  it('validates scopes, account type and content', () => {
    const { adapter } = setup(spec);
    const scopes = [...adapter.defaultScopes];
    expect(adapter.validate(spec.accountType, scopes, spec.req)).toEqual({ ok: true });
    const noScope = adapter.validate(spec.accountType, [], spec.req);
    expect(noScope.ok).toBe(false);
    if (!noScope.ok) expect(noScope.issues.map((i) => i.code)).toContain('scope_missing');
    const wrong = adapter.validate('nope', scopes, spec.req);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.issues.map((i) => i.code)).toContain('account_type_unsupported');
    const long = adapter.validate(spec.accountType, scopes, {
      ...spec.req,
      text: 'x'.repeat(70_000),
    });
    expect(long.ok).toBe(false);
  });

  it('publishes on the happy path', async () => {
    const { net, adapter } = setup(spec);
    const out = await adapter.publish('AT', spec.req);
    expect(out.status).toBe(spec.expectPublish);
    expect(net.called(spec.finalRoute)).toHaveLength(1);
  });

  const finalFailures: [string, object, unknown][] = [
    [
      '401',
      { status: 401, json: { error: { code: 'access_token_invalid', message: 'x' } } },
      { status: 'revoked' },
    ],
    [
      '429',
      { status: 429, json: {}, headers: { 'retry-after': '7' } },
      { status: 'rate_limited', retryAfterMs: 7000 },
    ],
    [
      '400',
      { status: 400, json: { error: { code: 'invalid_param', message: 'bad' } } },
      { status: 'invalid_content' },
    ],
    ['500', { status: 500, json: {} }, { status: 'uncertain' }],
    ['502', { status: 502, json: {} }, { status: 'uncertain' }],
    ['503', { status: 503, json: {} }, { status: 'uncertain' }],
    ['504', { status: 504 }, { status: 'uncertain' }],
    ['dropped connection', { network: true }, { status: 'uncertain' }],
  ];
  it.each(finalFailures)('maps %s on the final call', async (_n, reply, expected) => {
    const { net, adapter } = setup(spec);
    net.override(spec.finalRoute, reply);
    expect(await adapter.publish('AT', spec.req)).toMatchObject(expected as object);
  });

  const earlyFailures: [string, object, unknown][] = [
    ['dropped connection', { network: true }, { status: 'transient_failure', code: 'network' }],
    ['504', { status: 504 }, { status: 'transient_failure' }],
    ['401', { status: 401, json: {} }, { status: 'revoked' }],
  ];
  it.each(earlyFailures)(
    'maps %s before the post exists as safe to retry',
    async (_n, reply, expected) => {
      if (!spec.earlyRoute) return;
      const { net, adapter } = setup(spec);
      net.override(spec.earlyRoute, reply);
      const out = await adapter.publish('AT', spec.req);
      expect(out).toMatchObject(expected as object);
      expect(out.status).not.toBe('uncertain');
      expect(net.called(spec.finalRoute)).toHaveLength(0);
    },
  );

  it('never reports a verified capability for a real provider', () => {
    const p = CAPABILITY_MATRIX.find((m) => m.provider === spec.id);
    expect(p?.testMode).toBe(false);
    for (const a of p?.accountTypes ?? [])
      for (const v of Object.values(a.capabilities)) expect(v).not.toBe('verified');
  });

  it('reconcile without a job id never claims absence', async () => {
    const { adapter } = setup(spec);
    expect(await adapter.reconcile('AT', { idempotencyKey: 'k' })).toEqual({ status: 'unknown' });
  });

  it('rejects construction without credentials', () => {
    expect(() => spec.make({ clientId: '', clientSecret: '' })).toThrow();
  });
});
