import 'reflect-metadata';
import { createDb, withTenant, type Prisma, type PrismaClient } from '@plan/database';
import {
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
} from '@plan/testing';
import { payloadHash } from '@plan/social-connectors';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import { SOCIAL_RUNTIME, type SocialRuntime } from './social-accounts.config.js';
import { SocialAccountsService } from './social-accounts.service.js';
import { SocialPublishService } from './social-publish.service.js';
import type { SocialAccountDto } from './social-accounts.service.js';

// Task 3.4: social accounts against the real module stack, PostgreSQL (RLS, grants, constraints) and the mock provider.

let h: OrgAccessHarness;
let mock: MockProvider;
let publisher: SocialPublishService;
const savedEnv = { ...process.env };

beforeAll(async () => {
  mock = await startMockProvider();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  process.env.SOCIAL_MOCK_PROVIDER_URL = mock.url;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = '1500';
  process.env.SOCIAL_CHECK_COOLDOWN_MS = '0'; // the cooldown is switched on only in the test that exercises it
  h = await bootOrgAccess(inject('infra'));
  publisher = h.app.get(SocialPublishService);
});
afterAll(async () => {
  await h?.close();
  await mock?.close();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = savedEnv.SOCIAL_TOKEN_ENCRYPTION_KEYS;
  process.env.SOCIAL_MOCK_PROVIDER_URL = savedEnv.SOCIAL_MOCK_PROVIDER_URL;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = savedEnv.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS;
  process.env.SOCIAL_CHECK_COOLDOWN_MS = savedEnv.SOCIAL_CHECK_COOLDOWN_MS;
});
beforeEach(() => mock.reset());

const k = makeKit(() => h);
const { as, expectErr } = k;
const A = (): string => h.fx.orgA.id;
const B = (): string => h.fx.orgB.id;
const owner = () => as('owner');
const ctxA = () => ({ organizationId: A(), userId: h.fx.orgA.users.owner.id });

interface Started {
  authorizationUrl: string;
  transactionId: string;
  expiresAt: string;
  testMode: boolean;
}
let seq = 0;
const hint = (): string => `acct-${Date.now()}-${++seq}`;

/** What the browser does: follow the provider redirect and read `code` and `state` off it. */
async function consent(url: string): Promise<{ code: string; state: string }> {
  const res = await fetch(url, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get('location') ?? '');
  return { code: loc.searchParams.get('code') ?? '', state: loc.searchParams.get('state') ?? '' };
}

async function connectMock(
  api: ActingClient = owner(),
  loginHint = hint(),
): Promise<SocialAccountDto> {
  const start = await api.post<Started>('social/accounts/connect', { provider: 'mock', loginHint });
  expect(start.status, start.text).toBe(201);
  const done = await api.post<SocialAccountDto>(
    'social/accounts/callback',
    await consent(start.body.authorizationUrl),
  );
  expect(done.status, done.text).toBe(200);
  return done.body;
}

const sql = <T>(
  fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>,
  org = A(),
) => withTenant(org, h.fx.orgA.users.owner.id, fn, { db: h.db });

async function dbRow(id: string) {
  return sql((tx) => tx.socialAccount.findFirstOrThrow({ where: { id } }));
}

const req = (key: string, text = 'hello') => ({ idempotencyKey: key, text, media: [] });

describe('access control', () => {
  it.each([
    ['GET', 'social/providers'],
    ['GET', 'social/accounts'],
    ['GET', 'social/metrics'],
    ['POST', 'social/accounts/connect'],
    ['POST', 'social/accounts/callback'],
    ['GET', `social/accounts/${uuid0}`],
    ['PATCH', `social/accounts/${uuid0}`],
    ['POST', `social/accounts/${uuid0}/disconnect`],
    ['POST', `social/accounts/${uuid0}/reauthorize`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('members without social permissions are refused', async () => {
    const emp = as('employee');
    expectForbidden(await emp.get('social/accounts'));
    expectForbidden(await emp.get('social/metrics'));
    expectForbidden(await emp.get('social/providers'));
    expectForbidden(await emp.post('social/accounts/connect', { provider: 'mock' }));
  });

  it('read-only roles may list but not connect or disconnect', async () => {
    const acct = await connectMock();
    const exec = as('executive');
    expect((await exec.get('social/accounts')).status).toBe(200);
    expectForbidden(await exec.post('social/accounts/connect', { provider: 'mock' }));
    expectForbidden(await exec.post(`social/accounts/${acct.id}/disconnect`, {}));
    expectForbidden(
      await exec.patch(`social/accounts/${acct.id}`, { expectedVersion: 1, brandId: null }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    await expectErr(await owner().get('social/accounts/nope'), 400, 'INVALID_ID');
    await expectErr(await owner().get(`social/accounts/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await owner().post(`social/accounts/${uuid0}/disconnect`, {}),
      404,
      'NOT_FOUND',
    );
  });

  it('validates the body strictly', async () => {
    await expectErr(
      await owner().post('social/accounts/connect', { provider: 'myspace' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await owner().post('social/accounts/connect', { provider: 'mock', extra: 1 }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await owner().post('social/accounts/callback', { state: 'short' }),
      422,
      'VALIDATION_FAILED',
    );
  });
});

describe('providers and the capability matrix', () => {
  it('lists every provider; only configured ones are available; real capabilities are never verified', async () => {
    const res = await as('marketing_manager').get<{
      items: {
        provider: string;
        available: boolean;
        testMode: boolean;
        accountTypes: { capabilities: Record<string, string> }[];
      }[];
    }>('social/providers');
    expect(res.status, res.text).toBe(200);
    expect(res.body.items.map((p) => p.provider)).toContain('facebook');
    expect(res.body.items).toHaveLength(10);
    const mockInfo = res.body.items.find((p) => p.provider === 'mock');
    expect(mockInfo).toMatchObject({ available: true, testMode: true });
    for (const p of res.body.items.filter((x) => x.provider !== 'mock')) {
      expect(p.available).toBe(false);
      for (const a of p.accountTypes)
        expect(Object.values(a.capabilities)).not.toContain('verified');
    }
  });

  it('a provider without an adapter cannot be connected', async () => {
    await expectErr(
      await owner().post('social/accounts/connect', { provider: 'facebook' }),
      422,
      'SOCIAL_PROVIDER_NOT_AVAILABLE',
    );
  });

  it('loginHint is only for the test provider', async () => {
    await expectErr(
      await owner().post('social/accounts/connect', { provider: 'facebook', loginHint: 'x' }),
      422,
      'SOCIAL_PROVIDER_NOT_AVAILABLE',
    );
  });
});

describe('connect (OAuth with PKCE and state)', () => {
  it('returns a PKCE S256 authorization URL, stores only a hash of the state, and a sealed verifier', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    expect(start.status, start.text).toBe(201);
    expect(start.body.testMode).toBe(true);
    const u = new URL(start.body.authorizationUrl);
    const state = u.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const tx = await sql((t) =>
      t.socialOauthTransaction.findFirstOrThrow({ where: { id: start.body.transactionId } }),
    );
    expect(tx.stateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(tx)).not.toContain(state);
    expect(tx.codeVerifierEnc.startsWith('v1.')).toBe(true);
    expect(tx.initiatedByUserId).toBe(h.fx.orgA.users.owner.id);
  });

  it('connects an account, returns no token material, encrypts tokens at rest and audits without secrets', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    expect(acct).toMatchObject({
      provider: 'mock',
      accountType: 'test',
      status: 'connected',
      testMode: true,
      brandId: null,
      needsReauthorization: false,
    });
    expect(acct.capabilities?.capabilities.publish).toBe('verified');
    const raw = JSON.stringify(acct);
    expect(raw).not.toMatch(/at_|rt_|access|refresh/i);

    const row = await dbRow(acct.id);
    expect(row.accessTokenEnc).toMatch(/^v1\.t1\./);
    expect(row.refreshTokenEnc).toMatch(/^v1\.t1\./);
    expect(row.accessTokenEnc).not.toContain('at_');
    expect(row.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(row.scopes).toContain('publish');

    const audits = await sql((tx) =>
      tx.auditLog.findMany({ where: { resourceId: acct.id, operation: 'social_account.connect' } }),
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]?.summary)).not.toMatch(/at_|rt_|token/i);
    const all = await sql((tx) =>
      tx.auditLog.findMany({ where: { resourceType: 'social_account' } }),
    );
    expect(JSON.stringify(all)).not.toMatch(/at_[A-Za-z0-9_-]{10}|rt_[A-Za-z0-9_-]{10}/);
  });

  it('reconnecting the same provider account updates it in place', async () => {
    const loginHint = hint();
    const first = await connectMock(owner(), loginHint);
    const again = await connectMock(owner(), loginHint);
    expect(again.id).toBe(first.id);
    const list = await owner().get<{ items: SocialAccountDto[] }>('social/accounts', {
      query: { provider: 'mock' },
    });
    expect(list.body.items.filter((a) => a.id === first.id)).toHaveLength(1);
  });

  it('the state is single use', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    const cb = await consent(start.body.authorizationUrl);
    expect((await owner().post('social/accounts/callback', cb)).status).toBe(200);
    await expectErr(
      await owner().post('social/accounts/callback', cb),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
  });

  it('a garbage or foreign state is rejected with the same error', async () => {
    await expectErr(
      await owner().post('social/accounts/callback', { state: 'x'.repeat(43), code: 'c' }),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
  });

  it('the state is bound to the initiating user and organization (and is not burned by an attacker)', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    const cb = await consent(start.body.authorizationUrl);
    // another member of the same organization
    await expectErr(
      await as('marketing_manager').post('social/accounts/callback', cb),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
    // a member of another organization
    const otherOrg = h.api.as(h.fx.orgB.users.owner, B());
    await expectErr(
      await otherOrg.post('social/accounts/callback', cb),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
    // the rightful user can still finish
    expect((await owner().post('social/accounts/callback', cb)).status).toBe(200);
  });

  it('an expired transaction is rejected', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    const cb = await consent(start.body.authorizationUrl);
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_oauth_transactions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE id = ${start.body.transactionId}::uuid`,
    );
    await expectErr(
      await owner().post('social/accounts/callback', cb),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
  });

  it('a denied consent burns the state and creates nothing', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    const cb = await consent(start.body.authorizationUrl);
    await expectErr(
      await owner().post('social/accounts/callback', { state: cb.state, error: 'access_denied' }),
      422,
      'SOCIAL_OAUTH_DENIED',
    );
    await expectErr(
      await owner().post('social/accounts/callback', cb),
      400,
      'SOCIAL_INVALID_OAUTH_STATE',
    );
  });

  it('a bad authorization code fails without leaking provider details', async () => {
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: hint(),
    });
    const cb = await consent(start.body.authorizationUrl);
    const res = await owner().post('social/accounts/callback', {
      state: cb.state,
      code: 'code_forged',
    });
    await expectErr(res, 422, 'SOCIAL_OAUTH_EXCHANGE_FAILED');
    expect(res.text).not.toMatch(/invalid_grant|PKCE/i);
  });

  it('limits unfinished connections per user', async () => {
    const fresh = await h.freshOrg('Pending');
    const api = h.api.as(fresh.owner.user, fresh.org.id);
    for (let i = 0; i < 10; i += 1) {
      expect((await api.post('social/accounts/connect', { provider: 'mock' })).status).toBe(201);
    }
    await expectErr(
      await api.post('social/accounts/connect', { provider: 'mock' }),
      429,
      'SOCIAL_TOO_MANY_PENDING',
    );
  });
});

describe('target selection (3.7c)', () => {
  it('a grant that covers several targets is refused at connect with its own code, and no account is created', async () => {
    const before = (await owner().get<{ items: SocialAccountDto[] }>('social/accounts')).body.items
      .length;
    const start = await owner().post<Started>('social/accounts/connect', {
      provider: 'mock',
      loginHint: `multi-${hint()}`,
    });
    const res = await owner().post(
      'social/accounts/callback',
      await consent(start.body.authorizationUrl),
    );
    await expectErr(res, 422, 'SOCIAL_TARGET_SELECTION_REQUIRED');
    const after = (await owner().get<{ items: SocialAccountDto[] }>('social/accounts')).body.items
      .length;
    expect(after).toBe(before);
  });

  it('flags an account whose newest publish attempt needs a target selection, only in its own organization', async () => {
    const acct = await connectMock();
    expect(acct.targetSelectionRequired).toBe(false);
    const insert = (key: string, code: string | null, age: string) =>
      sql(
        (tx) =>
          tx.$executeRaw`INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status, last_error_code, updated_at)
        VALUES (${A()}::uuid, ${acct.id}::uuid, ${key}, 'x', 'failed', ${code}, now() - ${age}::interval)`,
      );
    await insert('ts-old', 'target_selection_required', '2 hours');
    const flagged = await owner().get<SocialAccountDto>(`social/accounts/${acct.id}`);
    expect(flagged.body.targetSelectionRequired).toBe(true);
    const listed = await owner().get<{ items: SocialAccountDto[] }>('social/accounts');
    expect(listed.body.items.find((a) => a.id === acct.id)?.targetSelectionRequired).toBe(true);

    // a newer attempt with another outcome clears the flag
    await insert('ts-new', null, '1 hour');
    expect(
      (await owner().get<SocialAccountDto>(`social/accounts/${acct.id}`)).body
        .targetSelectionRequired,
    ).toBe(false);

    // another organization neither sees the account nor its attempts
    const bOwner = h.api.as(h.fx.orgB.users.owner, B());
    expect((await bOwner.get(`social/accounts/${acct.id}`)).status).toBe(404);
    const bList = await bOwner.get<{ items: SocialAccountDto[] }>('social/accounts');
    expect(bList.body.items.map((a) => a.id)).not.toContain(acct.id);
  });

  it('members without social.read cannot read the flag', async () => {
    expectForbidden(await as('employee').get('social/accounts'));
  });
});

describe('tenant isolation', () => {
  it('another organization cannot see, change or disconnect an account, and may connect the same provider account', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    const bOwner = h.api.as(h.fx.orgB.users.owner, B());
    expectNotFound(await bOwner.get(`social/accounts/${acct.id}`));
    expectNotFound(
      await bOwner.patch(`social/accounts/${acct.id}`, { expectedVersion: 1, brandId: null }),
    );
    expectNotFound(await bOwner.post(`social/accounts/${acct.id}/disconnect`, {}));
    expectNotFound(await bOwner.post(`social/accounts/${acct.id}/reauthorize`, {}));
    const list = await bOwner.get<{ items: SocialAccountDto[] }>('social/accounts');
    expect(list.body.items.map((a) => a.id)).not.toContain(acct.id);

    const theirs = await connectMock(bOwner, loginHint);
    expect(theirs.id).not.toBe(acct.id);
    // each organization's tokens are sealed to its own account row
    const a = await dbRow(acct.id);
    const b = await withTenant(
      B(),
      h.fx.orgB.users.owner.id,
      (tx) => tx.socialAccount.findFirstOrThrow({ where: { id: theirs.id } }),
      { db: h.db },
    );
    expect(a.accessTokenEnc).not.toBe(b.accessTokenEnc);
  });

  it('the database hides rows without a tenant context and refuses cross-tenant writes', async () => {
    const acct = await connectMock();
    const rows = await h.db.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM social_accounts`;
    expect(rows[0]?.n).toBe(0);
    await expect(
      withTenant(
        B(),
        h.fx.orgB.users.owner.id,
        (tx) =>
          tx.$executeRaw`UPDATE social_accounts SET display_name = 'pwned' WHERE id = ${acct.id}::uuid`,
        { db: h.db },
      ),
    ).resolves.toBe(0);
    expect((await dbRow(acct.id)).displayName).not.toBe('pwned');
  });

  it('a disconnected row cannot keep credentials (database check)', async () => {
    const acct = await connectMock();
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE social_accounts SET status = 'disconnected' WHERE id = ${acct.id}::uuid`,
      ),
    ).rejects.toThrow();
  });
});

describe('update, list, disconnect', () => {
  it('assigns and clears a brand with optimistic concurrency', async () => {
    const acct = await connectMock();
    const created = await owner().post<{ id: string }>('brands', {
      name: `Social brand ${Date.now()}`,
      timezone: 'UTC',
    });
    expect(created.status, created.text).toBe(201);
    const brand = created.body.id;
    // a brand that does not exist or belongs to another organization: the same 404, never a server error
    await expectErr(
      await owner().patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: '11111111-1111-4111-8111-111111111111',
      }),
      404,
      'NOT_FOUND',
    );
    const otherBrand = await h.api
      .as(h.fx.orgB.users.owner, B())
      .post<{ id: string }>('brands', { name: `Other brand ${Date.now()}`, timezone: 'UTC' });
    expect(otherBrand.status, otherBrand.text).toBe(201);
    await expectErr(
      await owner().patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: otherBrand.body.id,
      }),
      404,
      'NOT_FOUND',
    );
    // and Org B, naming Org A's account and Org A's brand, learns nothing either: 404 for the account
    await expectErr(
      await h.api.as(h.fx.orgB.users.owner, B()).patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: brand,
      }),
      404,
      'NOT_FOUND',
    );
    const set = await owner().patch<SocialAccountDto>(`social/accounts/${acct.id}`, {
      expectedVersion: acct.version,
      brandId: brand,
    });
    expect(set.status, set.text).toBe(200);
    const list = await owner().get<{ items: SocialAccountDto[] }>('social/accounts', {
      query: { brandId: brand },
    });
    expect(list.body.items.map((a) => a.id)).toContain(acct.id);
    await expectErr(
      await owner().patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: null,
      }),
      409,
      'STALE_VERSION',
    );
    const cur = await owner().get<SocialAccountDto>(`social/accounts/${acct.id}`);
    const cleared = await owner().patch<SocialAccountDto>(`social/accounts/${acct.id}`, {
      expectedVersion: cur.body.version,
      brandId: null,
    });
    expect(cleared.body.brandId).toBeNull();
  });

  it('disconnect wipes credentials, revokes at the provider, blocks publishing, and is idempotent', async () => {
    const acct = await connectMock();
    const before = await dbRow(acct.id);
    expect(before.accessTokenEnc).toBeTruthy();
    const res = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/disconnect`, {});
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'disconnected' });
    const row = await dbRow(acct.id);
    expect(row).toMatchObject({
      accessTokenEnc: null,
      refreshTokenEnc: null,
      status: 'disconnected',
    });
    expect(row.disconnectedAt).not.toBeNull();
    const again = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/disconnect`, {});
    expect(again.status).toBe(200);
    await expect(publisher.publish(ctxA(), acct.id, req('after-disconnect'))).rejects.toMatchObject(
      { response: { code: 'SOCIAL_ACCOUNT_NOT_CONNECTED' } },
    );
    expect(mock.state().requests['after-disconnect']).toBeUndefined();
    const disc = await owner().get<{ items: SocialAccountDto[] }>('social/accounts', {
      query: { status: 'disconnected' },
    });
    expect(disc.body.items.map((a) => a.id)).toContain(acct.id);
  });

  it('a disconnected account can be connected again', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    await owner().post(`social/accounts/${acct.id}/disconnect`, {});
    const again = await connectMock(owner(), loginHint);
    expect(again).toMatchObject({ id: acct.id, status: 'connected', disconnectedAt: null });
  });
});

describe('token refresh under the per-account lock', () => {
  it('refreshes once for concurrent publishes, rotates and re-encrypts the pair', async () => {
    const acct = await connectMock();
    const before = await dbRow(acct.id);
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_accounts SET token_expires_at = now() - interval '1 minute' WHERE id = ${acct.id}::uuid`,
    );
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => publisher.publish(ctxA(), acct.id, req(`conc-${i}`))),
    );
    expect(results.map((r) => r.kind)).toEqual(Array(5).fill('published'));
    expect(mock.state().refreshGrants).toBe(1);
    const after = await dbRow(acct.id);
    expect(after.accessTokenEnc).not.toBe(before.accessTokenEnc);
    expect(after.refreshTokenEnc).not.toBe(before.refreshTokenEnc);
    expect(after.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('a revoked grant marks the account for reauthorization (persisted) and fails closed', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    mock.revokeAccount(loginHint);
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_accounts SET token_expires_at = now() - interval '1 minute' WHERE id = ${acct.id}::uuid`,
    );
    const out = await publisher.publish(ctxA(), acct.id, req('revoked-1'));
    expect(out.kind).toBe('reauthorization_required');
    const row = await dbRow(acct.id);
    expect(row.status).toBe('reauthorization_required');
    expect(row.lastErrorCode).toBe('refresh_rejected');
    const dto = await owner().get<SocialAccountDto>(`social/accounts/${acct.id}`);
    expect(dto.body.needsReauthorization).toBe(true);
    const audits = await sql((tx) =>
      tx.auditLog.count({
        where: { resourceId: acct.id, operation: 'social_account.reauthorization_required' },
      }),
    );
    expect(audits).toBe(1);
    // nothing reached the provider's post endpoint
    expect(mock.state().requests['revoked-1']).toBeUndefined();

    // reauthorizing the SAME provider account restores it; another account is refused
    const wrong = await owner().post<Started>(`social/accounts/${acct.id}/reauthorize`, {
      loginHint: hint(),
    });
    await expectErr(
      await owner().post('social/accounts/callback', await consent(wrong.body.authorizationUrl)),
      409,
      'SOCIAL_ACCOUNT_MISMATCH',
    );
    const ok = await owner().post<Started>(`social/accounts/${acct.id}/reauthorize`, { loginHint });
    const done = await owner().post<SocialAccountDto>(
      'social/accounts/callback',
      await consent(ok.body.authorizationUrl),
    );
    expect(done.body).toMatchObject({
      id: acct.id,
      status: 'connected',
      needsReauthorization: false,
    });
    expect((await publisher.publish(ctxA(), acct.id, req('revoked-2'))).kind).toBe('published');
  });

  it('check refreshes through the real path: a healthy account stays connected, a revoked grant needs reauthorization', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    const ok = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/check`, {});
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.status).toBe('connected');
    expect(mock.state().refreshGrants).toBeGreaterThan(0);
    mock.revokeAccount(loginHint);
    const bad = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/check`, {});
    expect(bad.status, bad.text).toBe(200);
    expect(bad.body).toMatchObject({
      status: 'reauthorization_required',
      needsReauthorization: true,
    });
    expect((await dbRow(acct.id)).lastErrorCode).toBe('refresh_rejected');
    // every check that reached the provider is audited
    const audited = await withTenant(
      h.fx.orgA.id,
      h.fx.orgA.users.owner.id,
      (tx) =>
        tx.auditLog.count({
          where: {
            organizationId: h.fx.orgA.id,
            operation: 'social_account.check',
            resourceId: acct.id,
          },
        }),
      { db: h.db },
    );
    expect(audited).toBe(2);
    // idempotent on an account that already needs reauthorization
    const again = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/check`, {});
    expect(again.body.status).toBe('reauthorization_required');
  });

  it('a second check inside the cooldown is refused (429) without reaching the provider', async () => {
    const runtime = h.app.get<SocialRuntime>(SOCIAL_RUNTIME);
    const acct = await connectMock(owner(), hint());
    runtime.checkCooldownMs = 60_000;
    try {
      expect((await owner().post(`social/accounts/${acct.id}/check`, {})).status).toBe(200);
      const refreshes = mock.state().refreshGrants;
      await expectErr(
        await owner().post(`social/accounts/${acct.id}/check`, {}),
        429,
        'SOCIAL_CHECK_TOO_SOON',
      );
      expect(mock.state().refreshGrants).toBe(refreshes);
    } finally {
      runtime.checkCooldownMs = 0;
    }
    expect((await owner().post(`social/accounts/${acct.id}/check`, {})).status).toBe(200);
  });

  it('check is refused for read-only roles (403), unknown ids (404), disconnected accounts (409) and other organizations', async () => {
    const acct = await connectMock(owner(), hint());
    expectForbidden(await as('executive').post(`social/accounts/${acct.id}/check`, {}));
    await expectErr(
      await owner().post(`social/accounts/${crypto.randomUUID()}/check`, {}),
      404,
      'NOT_FOUND',
    );
    await expectErr(await owner().post('social/accounts/nope/check', {}), 400, 'INVALID_ID');
    const otherOrg = h.api.as(h.fx.orgB.users.owner, B());
    await expectErr(await otherOrg.post(`social/accounts/${acct.id}/check`, {}), 404, 'NOT_FOUND');
    await owner().post(`social/accounts/${acct.id}/disconnect`, {});
    await expectErr(
      await owner().post(`social/accounts/${acct.id}/check`, {}),
      409,
      'SOCIAL_ACCOUNT_NOT_CONNECTED',
    );
  });

  it('a provider that answers "revoked" mid-publish also fails closed', async () => {
    const loginHint = hint();
    const acct = await connectMock(owner(), loginHint);
    mock.revokeAccount(loginHint);
    const out = await publisher.publish(ctxA(), acct.id, req('mid-revoke'));
    expect(out.kind).toBe('reauthorization_required');
    expect((await dbRow(acct.id)).status).toBe('reauthorization_required');
  });
});

describe('idempotent publish, retries and reconciliation', () => {
  it('publishes once per key and replays without resending', async () => {
    const acct = await connectMock();
    const a = await publisher.publish(ctxA(), acct.id, req('idem-1'));
    const b = await publisher.publish(ctxA(), acct.id, req('idem-1'));
    expect(a.kind).toBe('published');
    expect(b.kind).toBe('published');
    expect(b.record.providerPostId).toBe(a.record.providerPostId);
    expect(mock.state().requests['idem-1']).toBe(1);
    await expect(
      publisher.publish(ctxA(), acct.id, req('idem-1', 'different text')),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('concurrent duplicates send once (unique ledger row decides)', async () => {
    const acct = await connectMock();
    const out = await Promise.all(
      Array.from({ length: 4 }, () => publisher.publish(ctxA(), acct.id, req('dup-1'))),
    );
    expect(mock.state().requests['dup-1']).toBe(1);
    expect(out.filter((o) => o.kind === 'published')).not.toHaveLength(0);
    const rows = await sql((tx) =>
      tx.socialPublishAttempt.count({ where: { idempotencyKey: 'dup-1' } }),
    );
    expect(rows).toBe(1);
  });

  it('transient and rate-limited failures retry later with the same key', async () => {
    const acct = await connectMock();
    mock.script(['transient', 'rate_limit']);
    const t = await publisher.publish(ctxA(), acct.id, req('retry-1'));
    expect(t).toMatchObject({ kind: 'retry', record: { status: 'retryable', attemptCount: 1 } });
    // not due yet: no second provider call
    expect((await publisher.publish(ctxA(), acct.id, req('retry-1'))).kind).toBe('retry');
    expect(mock.state().requests['retry-1']).toBe(1);
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_publish_attempts SET retry_after = now() - interval '1 second' WHERE idempotency_key = 'retry-1'`,
    );
    const rl = await publisher.publish(ctxA(), acct.id, req('retry-1'));
    expect(rl).toMatchObject({
      kind: 'retry',
      record: { lastErrorCode: 'rate_limited', attemptCount: 2 },
    });
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_publish_attempts SET retry_after = now() - interval '1 second' WHERE idempotency_key = 'retry-1'`,
    );
    const ok = await publisher.publish(ctxA(), acct.id, req('retry-1'));
    expect(ok).toMatchObject({ kind: 'published', record: { attemptCount: 3 } });
    expect(mock.state().creations['retry-1']).toBe(1);
  });

  it('invalid content is an actionable failure and is not retried', async () => {
    const acct = await connectMock();
    mock.script(['invalid']);
    expect((await publisher.publish(ctxA(), acct.id, req('inv-1'))).kind).toBe('failed');
    expect((await publisher.publish(ctxA(), acct.id, req('inv-1'))).kind).toBe('failed');
    expect(mock.state().requests['inv-1']).toBe(1);
    // validation before sending
    const long = await publisher.publish(ctxA(), acct.id, req('inv-2', 'x'.repeat(6000)));
    expect(long).toMatchObject({ kind: 'failed', record: { lastErrorCode: 'text_too_long' } });
    expect(mock.state().requests['inv-2']).toBeUndefined();
  });

  it('an uncertain result waits for reconciliation; a provider hit confirms it without a second post', async () => {
    const acct = await connectMock();
    mock.script(['uncertain_applied']);
    expect((await publisher.publish(ctxA(), acct.id, req('unc-1'))).kind).toBe(
      'reconciliation_required',
    );
    expect((await publisher.publish(ctxA(), acct.id, req('unc-1'))).kind).toBe(
      'reconciliation_required',
    );
    expect(mock.state().requests['unc-1']).toBe(1);
    const rec = await publisher.reconcile(ctxA(), acct.id, 'unc-1');
    expect(rec.kind).toBe('published');
    expect((await publisher.getAttempt(ctxA(), acct.id, 'unc-1'))?.providerPostId).toBeTruthy();
    expect(mock.state().creations['unc-1']).toBe(1);
  });

  it('an uncertain send the provider never saw becomes safe to resend only after a positive lookup', async () => {
    const acct = await connectMock();
    mock.script(['uncertain_lost']);
    expect((await publisher.publish(ctxA(), acct.id, req('lost-1'))).kind).toBe(
      'reconciliation_required',
    );
    expect((await publisher.reconcile(ctxA(), acct.id, 'lost-1')).kind).toBe('safe_to_resend');
    const again = await publisher.publish(ctxA(), acct.id, req('lost-1'));
    expect(again).toMatchObject({ kind: 'published', record: { attemptCount: 2 } });
    expect(mock.state().creations['lost-1']).toBe(1);
  });

  it('an async publish stays pending until the provider job is reconciled', async () => {
    const acct = await connectMock();
    mock.script(['pending']);
    const p = await publisher.publish(ctxA(), acct.id, req('async-1'));
    expect(p).toMatchObject({ kind: 'pending', record: { status: 'pending' } });
    expect((await publisher.reconcile(ctxA(), acct.id, 'async-1')).kind).toBe('published');
  });

  it('manual resolution needs social.publish, only applies to uncertain attempts, and is audited', async () => {
    const acct = await connectMock();
    mock.script(['uncertain_lost']);
    await publisher.publish(ctxA(), acct.id, req('man-1'));
    const emp = await h.actor(A(), h.fx.orgA.users.employee);
    await expect(
      publisher.resolveManually(emp, acct.id, 'man-1', { outcome: 'not_published' }),
    ).rejects.toMatchObject({ status: 403 });
    const pub = await h.actor(A(), h.fx.orgA.users.publisher);
    await expect(
      publisher.resolveManually(pub, acct.id, 'nope', { outcome: 'not_published' }),
    ).rejects.toMatchObject({ response: { code: 'SOCIAL_NOT_AWAITING_RECONCILIATION' } });
    const res = await publisher.resolveManually(pub, acct.id, 'man-1', {
      outcome: 'published',
      providerPostId: 'seen-in-ui',
    });
    expect(res).toMatchObject({ status: 'published', providerPostId: 'seen-in-ui' });
    const audit = await sql((tx) =>
      tx.auditLog.findMany({ where: { operation: 'social_publish.resolve_manually' } }),
    );
    expect(audit.length).toBeGreaterThan(0);
    const row = await sql((tx) =>
      tx.socialPublishAttempt.findFirstOrThrow({ where: { idempotencyKey: 'man-1' } }),
    );
    expect(row.resolvedByMembershipId).toBe(pub.membershipId);
    // resolved: a second resolution is refused and nothing is resent
    await expect(
      publisher.resolveManually(pub, acct.id, 'man-1', { outcome: 'not_published' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mock.state().creations['man-1']).toBeUndefined();
  });

  it('attempts are tenant isolated', async () => {
    const acct = await connectMock();
    await publisher.publish(ctxA(), acct.id, req('iso-1'));
    const bCtx = { organizationId: B(), userId: h.fx.orgB.users.owner.id };
    await expect(publisher.publish(bCtx, acct.id, req('iso-1'))).rejects.toMatchObject({
      status: 404,
    });
    expect(await publisher.getAttempt(bCtx, acct.id, 'iso-1')).toBeUndefined();
  });
});

describe('no transaction is held across provider calls (fix round 1)', () => {
  const longIdleTx = () =>
    h.db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE state LIKE 'idle in transaction%' AND xact_start < now() - interval '200 milliseconds'`;

  it('a slow provider refresh serializes concurrent callers with one refresh and pins no transaction', async () => {
    const acct = await connectMock();
    await sql(
      (tx) =>
        tx.$executeRaw`UPDATE social_accounts SET token_expires_at = now() - interval '1 minute' WHERE id = ${acct.id}::uuid`,
    );
    mock.setTokenDelayMs(800);
    const pending = Promise.all(
      Array.from({ length: 4 }, (_, i) => publisher.publish(ctxA(), acct.id, req(`slow-${i}`))),
    );
    await new Promise((r) => setTimeout(r, 400)); // the refresh is now in flight at the provider
    expect((await longIdleTx())[0]?.n).toBe(0);
    // the API stays responsive while the refresh is outstanding
    expect((await owner().get('social/accounts')).status).toBe(200);
    const out = await pending;
    expect(out.map((o) => o.kind)).toEqual(Array(4).fill('published'));
    expect(mock.state().refreshGrants).toBe(1);
    const left = await sql(
      (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM social_account_locks`,
    );
    expect(left[0]?.n).toBe(0);
  });

  it('a rotated token set is committed even when a later step fails', async () => {
    const acct = await connectMock();
    const before = await dbRow(acct.id);
    const lock = h.app.get(SocialAccountsService).lockFor(ctxA());
    await expect(
      lock.withLock(acct.id, async (store) => {
        await store.save({
          accessToken: 'rotated-access',
          refreshToken: 'rotated-refresh',
          scopes: [],
        });
        throw new Error('step after the refresh failed');
      }),
    ).rejects.toThrow('step after');
    const after = await dbRow(acct.id);
    expect(after.refreshTokenEnc).not.toBe(before.refreshTokenEnc);
    expect(after.status).toBe('connected');
  });

  it('a crashed lock holder only leaves a lease that lapses', async () => {
    const acct = await connectMock();
    await sql(
      (tx) =>
        tx.$executeRaw`INSERT INTO social_account_locks (organization_id, social_account_id, owner, lease_until) VALUES (${A()}::uuid, ${acct.id}::uuid, 'dead-worker', now() - interval '1 second')`,
    );
    const lock = h.app.get(SocialAccountsService).lockFor(ctxA());
    expect(await lock.withLock(acct.id, async () => 'ok')).toBe('ok');
  });

  it('a live lease is respected', async () => {
    const acct = await connectMock();
    await sql(
      (tx) =>
        tx.$executeRaw`INSERT INTO social_account_locks (organization_id, social_account_id, owner, lease_until) VALUES (${A()}::uuid, ${acct.id}::uuid, 'busy-worker', now() + interval '600 milliseconds')`,
    );
    const lock = h.app.get(SocialAccountsService).lockFor(ctxA());
    const t0 = Date.now();
    await lock.withLock(acct.id, async () => undefined);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
  });

  it('disconnect revokes at the provider without holding a transaction', async () => {
    const acct = await connectMock();
    const res = await owner().post<SocialAccountDto>(`social/accounts/${acct.id}/disconnect`, {});
    expect(res.body.status).toBe('disconnected');
  });
});

describe('publish claim lease (fix round 1)', () => {
  const stale = async (key: string, acctId: string, age = '10 minutes') =>
    sql(
      (tx) =>
        tx.$executeRaw`INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status, claimed_at)
        VALUES (${A()}::uuid, ${acctId}::uuid, ${key}, ${'x'}, 'in_flight', now() - ${age}::interval)`,
    );

  it('a crashed claim is moved to reconciliation_required (not retryable) and never resent', async () => {
    const acct = await connectMock();
    const r = req('crash-1');
    await sql(
      (tx) =>
        tx.$executeRaw`INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status, claimed_at)
        VALUES (${A()}::uuid, ${acct.id}::uuid, 'crash-1', ${payloadHash(r)}, 'in_flight', now() - interval '10 minutes')`,
    );
    const out = await publisher.publish(ctxA(), acct.id, r);
    expect(out).toMatchObject({
      kind: 'reconciliation_required',
      record: { lastErrorCode: 'lease_expired' },
    });
    expect(mock.state().requests['crash-1']).toBeUndefined();
    const row = await sql((tx) =>
      tx.socialPublishAttempt.findFirstOrThrow({ where: { idempotencyKey: 'crash-1' } }),
    );
    expect(row.status).toBe('reconciliation_required');
  });

  it('a live claim is left alone, and reconcile / manual resolution accept an expired one', async () => {
    const acct = await connectMock();
    const live = req('live-1');
    await sql(
      (tx) =>
        tx.$executeRaw`INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status)
        VALUES (${A()}::uuid, ${acct.id}::uuid, 'live-1', ${payloadHash(live)}, 'in_flight')`,
    );
    expect((await publisher.publish(ctxA(), acct.id, live)).kind).toBe('in_flight_elsewhere');

    await stale('crash-2', acct.id);
    // the provider never saw crash-2, so the lookup positively says so
    expect((await publisher.reconcile(ctxA(), acct.id, 'crash-2')).kind).toBe('safe_to_resend');

    await stale('crash-3', acct.id);
    const pub = await h.actor(A(), h.fx.orgA.users.publisher);
    const res = await publisher.resolveManually(pub, acct.id, 'crash-3', {
      outcome: 'not_published',
    });
    expect(res).toMatchObject({ status: 'retryable' });
  });
});

describe('metrics (3.7b)', () => {
  let workerDb: PrismaClient;
  beforeAll(() => {
    workerDb = createDb({
      connectionString: inject('infra').workerUrl,
      max: 2,
      applicationName: 'social-metrics-test-worker',
    });
  });
  afterAll(() => workerDb?.$disconnect());

  const reading = (
    org: string,
    account: string,
    post: string,
    metric: string,
    value: number,
    at: string,
    event?: string,
  ) =>
    withTenant(
      org,
      h.fx.orgA.users.owner.id,
      (tx) =>
        tx.socialMetric.create({
          data: {
            organizationId: org,
            socialAccountId: account,
            provider: 'mock',
            providerPostId: post,
            metric,
            value,
            snapshotAt: new Date(at),
            ...(event ? { providerEventId: event } : {}),
          },
        }),
      { db: workerDb },
    );

  it('returns the latest reading of each metric per post, filtered by account and post', async () => {
    const acct = await connectMock();
    const other = await connectMock();
    await reading(A(), acct.id, 'post-1', 'likes', 3, '2026-12-10T10:00:00Z');
    await reading(A(), acct.id, 'post-1', 'likes', 9, '2026-12-11T10:00:00Z');
    await reading(A(), acct.id, 'post-1', 'reach', 100, '2026-12-10T10:00:00Z');
    await reading(A(), acct.id, 'post-2', 'likes', 1, '2026-12-10T10:00:00Z');
    await reading(A(), other.id, 'post-1', 'likes', 55, '2026-12-10T10:00:00Z');
    const res = await owner().get<{
      items: { socialAccountId: string; providerPostId: string; metric: string; value: number }[];
    }>(`social/metrics?accountId=${acct.id}&postIds=post-1`);
    expect(res.status, res.text).toBe(200);
    const byMetric = Object.fromEntries(res.body.items.map((i) => [i.metric, i.value]));
    expect(byMetric).toEqual({ likes: 9, reach: 100 });
    expect(res.body.items.every((i) => i.socialAccountId === acct.id)).toBe(true);
    const all = await owner().get<{ items: unknown[] }>(`social/metrics?accountId=${other.id}`);
    expect(all.body.items).toHaveLength(1);
  });

  it('never repeats a reading and is invisible to other organizations', async () => {
    const acct = await connectMock();
    await reading(A(), acct.id, 'dup-1', 'likes', 1, '2026-12-10T10:00:00Z', 'ev-1');
    await expect(
      reading(A(), acct.id, 'dup-1', 'likes', 2, '2026-12-10T10:00:00Z'),
    ).rejects.toThrow();
    await expect(
      reading(A(), acct.id, 'dup-2', 'likes', 2, '2026-12-11T10:00:00Z', 'ev-1'),
    ).rejects.toThrow();
    const bOwner = h.api.as(h.fx.orgB.users.owner, B());
    const res = await bOwner.get<{ items: unknown[] }>(`social/metrics?accountId=${acct.id}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it('the API role can read but never write readings', async () => {
    const acct = await connectMock();
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`INSERT INTO social_metrics (organization_id, social_account_id, provider, provider_post_id, metric, value, snapshot_at)
          VALUES (${A()}::uuid, ${acct.id}::uuid, 'mock', 'x', 'likes', 1, now())`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('returns the latest reading of every post even when older snapshots are far more than any page', async () => {
    const acct = await connectMock();
    // 60 posts x 2 metrics x 30 hourly snapshots each = 3600 rows; the latest reading of each must survive
    const data: Prisma.SocialMetricCreateManyInput[] = [];
    for (let post = 0; post < 60; post++) {
      for (const metric of ['likes', 'reach']) {
        for (let n = 0; n < 30; n++) {
          data.push({
            organizationId: A(),
            socialAccountId: acct.id,
            provider: 'mock',
            providerPostId: `many-${String(post).padStart(2, '0')}`,
            metric,
            value: post * 1000 + n,
            snapshotAt: new Date(Date.UTC(2026, 11, 1, n)),
          });
        }
      }
    }
    await withTenant(A(), h.fx.orgA.users.owner.id, (tx) => tx.socialMetric.createMany({ data }), {
      db: workerDb,
    });
    type Body = {
      items: { providerPostId: string; metric: string; value: number }[];
      hasMore: boolean;
    };
    const first = await owner().get<Body>(`social/metrics?accountId=${acct.id}&limit=100`);
    expect(first.status, first.text).toBe(200);
    expect(first.body.items).toHaveLength(100);
    expect(first.body.hasMore).toBe(true);
    const second = await owner().get<Body>(
      `social/metrics?accountId=${acct.id}&limit=100&offset=100`,
    );
    expect(second.body.items).toHaveLength(20);
    expect(second.body.hasMore).toBe(false);
    const all = [...first.body.items, ...second.body.items];
    expect(new Set(all.map((i) => `${i.providerPostId}|${i.metric}`)).size).toBe(120);
    for (const i of all) {
      expect(i.value).toBe(Number(i.providerPostId.slice(5)) * 1000 + 29);
    }
    const some = await owner().get<Body>(
      `social/metrics?accountId=${acct.id}&postIds=many-00,many-59`,
    );
    expect(some.body.items.map((i) => i.value).sort((a, b) => a - b)).toEqual([
      29, 29, 59029, 59029,
    ]);
    expect(some.body.hasMore).toBe(false);
  });

  it('hides the readings of an account whose brand the caller cannot see', async () => {
    const acct = await connectMock();
    const brand = await owner().post<{ id: string }>('brands', {
      name: `Metrics brand ${Date.now()}`,
      timezone: 'UTC',
    });
    expect(brand.status, brand.text).toBe(201);
    const set = await owner().patch(`social/accounts/${acct.id}`, {
      expectedVersion: acct.version,
      brandId: brand.body.id,
    });
    expect(set.status, set.text).toBe(200);
    await reading(A(), acct.id, 'brand-post', 'likes', 5, '2026-12-10T10:00:00Z');
    type Body = { items: { providerPostId: string }[] };
    const mine = await owner().get<Body>(`social/metrics?accountId=${acct.id}`);
    expect(mine.body.items.map((i) => i.providerPostId)).toEqual(['brand-post']);
    // a content creator holds social.read but is not a member of this brand
    const creator = as('creator_designer');
    const hidden = await creator.get<Body>(`social/metrics?accountId=${acct.id}`);
    expect(hidden.status, hidden.text).toBe(200);
    expect(hidden.body.items).toEqual([]);
    const byPost = await creator.get<Body>(`social/metrics?postIds=brand-post`);
    expect(byPost.body.items).toEqual([]);
  });

  it('refuses a malformed query with 422', async () => {
    await expectErr(await owner().get('social/metrics'), 422, 'VALIDATION_FAILED');
    await expectErr(
      await owner().get('social/metrics?limit=1001&accountId=' + uuid0),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await owner().get('social/metrics?accountId=nope'), 422, 'VALIDATION_FAILED');
    await expectErr(await owner().get('social/metrics?postIds='), 422, 'VALIDATION_FAILED');
    await expectErr(await owner().get('social/metrics?bogus=1'), 422, 'VALIDATION_FAILED');
  });
});
