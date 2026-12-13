import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isCapabilityAvailable } from '../src/capabilities.js';
import { collectPages, dedupeEvents } from '../src/inbox.js';
import { codeChallengeS256, createCodeVerifier, createState } from '../src/pkce.js';
import { MockProviderAdapter } from '../src/providers/mock.js';
import {
  InMemoryAttemptStore,
  publishIdempotent,
  reconcileAttempt,
  type PublishDeps,
} from '../src/publish.js';
import { InMemoryTokenAccounts, TokenManager } from '../src/tokens.js';
import { ProviderError } from '../src/types.js';
import { startMockProvider, type MockProvider } from './mock-provider.js';

let mock: MockProvider;
let adapter: MockProviderAdapter;
const redirectUri = 'http://localhost:3000/cb';

beforeAll(async () => {
  mock = await startMockProvider();
  adapter = new MockProviderAdapter({ baseUrl: mock.url, timeoutMs: 2000 });
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => mock.reset());

async function connect(loginHint = 'acct-1', verifier = createCodeVerifier()) {
  const state = createState();
  const url = adapter.buildAuthorizationUrl({
    redirectUri,
    state,
    codeChallenge: codeChallengeS256(verifier),
    scopes: ['profile', 'publish'],
    loginHint,
  });
  const res = await fetch(url, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get('location') ?? '');
  expect(loc.searchParams.get('state')).toBe(state);
  const code = loc.searchParams.get('code') ?? '';
  return {
    code,
    verifier,
    ...(await adapter.exchangeCode({ code, codeVerifier: verifier, redirectUri })),
  };
}

const req = (key = 'k1') => ({ idempotencyKey: key, text: 'hi', media: [] });

describe('oauth', () => {
  it('requires PKCE and state', async () => {
    const base = adapter.buildAuthorizationUrl({
      redirectUri,
      state: 's',
      codeChallenge: 'c',
      scopes: [],
    });
    const noPkce = new URL(base);
    noPkce.searchParams.delete('code_challenge');
    expect((await fetch(noPkce, { redirect: 'manual' })).status).toBe(400);
    const noState = new URL(base);
    noState.searchParams.delete('state');
    expect((await fetch(noState, { redirect: 'manual' })).status).toBe(400);
  });

  it('exchanges the code and reads the identity', async () => {
    const c = await connect('acct-7');
    expect(c.identity).toMatchObject({ providerAccountId: 'acct-7', accountType: 'test' });
    expect(c.tokens.refreshToken).toBeTruthy();
    expect(c.tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('an account with the unverified-metrics login hint has an account type whose metrics are not verified', async () => {
    const c = await connect('unverified-metrics-1');
    expect(c.identity.accountType).toBe('metrics_unverified');
    expect(isCapabilityAvailable('mock', 'metrics_unverified', 'publish')).toBe(true);
    expect(isCapabilityAvailable('mock', 'metrics_unverified', 'analytics')).toBe(false);
  });

  it('rejects a wrong verifier and a replayed code', async () => {
    const verifier = createCodeVerifier();
    const url = adapter.buildAuthorizationUrl({
      redirectUri,
      state: createState(),
      codeChallenge: codeChallengeS256(verifier),
      scopes: [],
    });
    const loc = (await fetch(url, { redirect: 'manual' })).headers.get('location') ?? '';
    const code = new URL(loc).searchParams.get('code') ?? '';
    await expect(
      adapter.exchangeCode({ code, codeVerifier: createCodeVerifier(), redirectUri }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(
      adapter.exchangeCode({ code, codeVerifier: verifier, redirectUri }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('rotates refresh tokens: reuse of the old one fails', async () => {
    const c = await connect();
    const fresh = await adapter.refresh(c.tokens.refreshToken!);
    expect(fresh.refreshToken).not.toBe(c.tokens.refreshToken);
    await expect(adapter.refresh(c.tokens.refreshToken!)).rejects.toMatchObject({
      kind: 'revoked',
    });
  });

  it('revocation: refresh and API calls fail as revoked', async () => {
    const c = await connect('acct-r');
    mock.revokeAccount('acct-r');
    await expect(adapter.refresh(c.tokens.refreshToken!)).rejects.toMatchObject({
      kind: 'revoked',
    });
    expect(await adapter.publish(c.tokens.accessToken, req())).toEqual({ status: 'revoked' });
  });
});

describe('publishing scenarios', () => {
  it('success, and the same key creates one post only', async () => {
    const { tokens } = await connect();
    const a = await adapter.publish(tokens.accessToken, req());
    const b = await adapter.publish(tokens.accessToken, req());
    expect(a).toMatchObject({ status: 'published' });
    expect(b).toEqual(a);
    expect(mock.state().creations).toEqual({ k1: 1 });
  });

  it('transient, rate limit (with Retry-After), invalid', async () => {
    const { tokens } = await connect();
    mock.script(['transient', 'rate_limit', 'invalid']);
    expect(await adapter.publish(tokens.accessToken, req())).toMatchObject({
      status: 'transient_failure',
      code: 'http_503',
    });
    expect(await adapter.publish(tokens.accessToken, req())).toEqual({
      status: 'rate_limited',
      retryAfterMs: 2000,
    });
    expect(await adapter.publish(tokens.accessToken, req())).toMatchObject({
      status: 'invalid_content',
      code: 'invalid_content',
    });
    expect(mock.state().creations).toEqual({});
  });

  it('target selection: the provider cannot tell which Page to publish to', async () => {
    const { tokens } = await connect();
    mock.script(['target_selection']);
    expect(await adapter.publish(tokens.accessToken, req())).toMatchObject({
      status: 'invalid_content',
      code: 'target_selection_required',
    });
    expect(mock.state().creations).toEqual({});
  });

  it('a script scoped to one account is not consumed by another account', async () => {
    const other = await connect();
    mock.script(['target_selection'], 'someone-else');
    expect(await adapter.publish(other.tokens.accessToken, req())).toMatchObject({
      status: 'published',
    });
  });

  it('uncertain: a dropped connection is uncertain; the lookup tells applied from lost', async () => {
    const { tokens } = await connect();
    mock.script(['uncertain_applied', 'uncertain_lost']);
    expect(await adapter.publish(tokens.accessToken, req('applied'))).toEqual({
      status: 'uncertain',
    });
    expect(await adapter.publish(tokens.accessToken, req('lost'))).toEqual({ status: 'uncertain' });
    expect(
      await adapter.reconcile(tokens.accessToken, { idempotencyKey: 'applied' }),
    ).toMatchObject({ status: 'published' });
    expect(await adapter.reconcile(tokens.accessToken, { idempotencyKey: 'lost' })).toEqual({
      status: 'not_found',
    });
  });

  it('async publish completes on reconcile', async () => {
    const { tokens } = await connect();
    mock.script(['pending']);
    const out = await adapter.publish(tokens.accessToken, req());
    if (out.status !== 'pending') throw new Error(out.status);
    expect(
      await adapter.reconcile(tokens.accessToken, {
        idempotencyKey: 'k1',
        providerJobId: out.providerJobId,
      }),
    ).toMatchObject({ status: 'published' });
  });

  it('end to end: an applied-but-uncertain send is reconciled and never double-posted', async () => {
    const c = await connect('acct-e2e');
    const accounts = new InMemoryTokenAccounts();
    accounts.set('x', {
      status: 'connected',
      accessToken: c.tokens.accessToken,
      refreshToken: c.tokens.refreshToken!,
      expiresAt: c.tokens.expiresAt!,
    });
    const deps: PublishDeps = {
      store: new InMemoryAttemptStore(),
      adapter,
      tokens: new TokenManager({ lock: accounts }),
    };
    mock.script(['uncertain_applied']);
    const acct = { accountId: 'x', accountType: 'test', scopes: ['publish'] };
    expect((await publishIdempotent(deps, acct, req('e2e'))).kind).toBe('reconciliation_required');
    expect((await publishIdempotent(deps, acct, req('e2e'))).kind).toBe('reconciliation_required');
    expect((await reconcileAttempt(deps, 'x', 'e2e')).kind).toBe('published');
    expect(mock.state().requests['e2e']).toBe(1);
    expect(mock.state().creations['e2e']).toBe(1);
  });

  it('an expired access token is refreshed on demand under the lock (one refresh grant)', async () => {
    mock.setAccessTokenTtlSeconds(1);
    const c = await connect('acct-ttl');
    mock.setAccessTokenTtlSeconds(3600);
    const accounts = new InMemoryTokenAccounts();
    accounts.set('x', {
      status: 'connected',
      accessToken: c.tokens.accessToken,
      refreshToken: c.tokens.refreshToken!,
      expiresAt: c.tokens.expiresAt!,
    });
    const mgr = new TokenManager({ lock: accounts, skewMs: 5000 });
    const tokens = await Promise.all(
      Array.from({ length: 5 }, () => mgr.getAccessToken('x', adapter)),
    );
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).not.toBe(c.tokens.accessToken);
    expect(mock.state().refreshGrants).toBe(1);
  });
});

describe('metrics and inbox', () => {
  it('paginates and dedupes events', async () => {
    const { tokens } = await connect();
    const events = await collectPages((c) => adapter.fetchInbox(tokens.accessToken, c));
    expect(events).toHaveLength(6);
    const unique = dedupeEvents(events);
    expect(unique).toHaveLength(5);
    expect(dedupeEvents(events, new Set(unique.map((e) => e.id)))).toHaveLength(0);
    const metrics = await collectPages((c) => adapter.fetchMetrics(tokens.accessToken, c));
    expect(metrics).toHaveLength(6);
  });

  it('reports the metrics of the posts an account really published, with test-controlled values', async () => {
    const { tokens } = await connect('acct-posts');
    const other = await connect('acct-other');
    const out = await adapter.publish(tokens.accessToken, req());
    expect(out.status).toBe('published');
    mock.setMetricValues({ impressions: 4321, likes: 87 });
    const mine = await collectPages((c) => adapter.fetchMetrics(tokens.accessToken, c));
    const id = out.status === 'published' ? out.providerPostId : undefined;
    expect(mine.map((m) => [m.providerPostId, m.metric, m.value])).toEqual([
      [id, 'impressions', 4321],
      [id, 'likes', 87],
    ]);
    // another account never sees them (it has no posts: the legacy fixed pages)
    const theirs = await collectPages((c) => adapter.fetchMetrics(other.tokens.accessToken, c));
    expect(theirs.some((m) => m.providerPostId === id)).toBe(false);
  });

  it('can script a rate limit and a transient failure of the metrics endpoint', async () => {
    const { tokens } = await connect('acct-limit');
    mock.scriptMetrics(['rate_limit', 'transient']);
    await expect(adapter.fetchMetrics(tokens.accessToken)).rejects.toMatchObject({
      kind: 'rate_limited',
      retryAfterMs: 90_000,
    });
    await expect(adapter.fetchMetrics(tokens.accessToken)).rejects.toMatchObject({
      kind: 'transient',
    });
    await expect(adapter.fetchMetrics(tokens.accessToken)).resolves.toBeDefined();
  });

  it('maps revoked access to a ProviderError', async () => {
    const { tokens } = await connect('acct-m');
    mock.revokeAccount('acct-m');
    await expect(adapter.fetchMetrics(tokens.accessToken)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('guard', () => {
  it('refuses to start in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(startMockProvider()).rejects.toThrow(/never run in production/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});
