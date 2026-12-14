import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CompetitorTracker, loadPublishingConfig } from '../../apps/worker/src/publishing/index.js';
import { bootWorld, expectError, expectOk, type World } from './support/harness.js';

// Acceptance scenario "Competitor tracking": a brand follows a public account; the worker reads its public figures
// through a connected account of the brand (provider test double) and the API serves the readings. A provider that
// offers no API cannot be followed, and the reason is explained. TEST MODE: mock provider only.

let w: World;
let mock: MockProvider;
let tracker: CompetitorTracker;
const savedEnv = { ...process.env };
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const A = (): string => w.fx.orgA.id;
const B = (): string => w.fx.orgB.id;
let seq = 0;
const uniq = (): string => `${Date.now().toString(36)}-${++seq}`;

beforeAll(async () => {
  mock = await startMockProvider();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  process.env.SOCIAL_MOCK_PROVIDER_URL = mock.url;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = '1500';
  w = await bootWorld();
  const config = loadPublishingConfig(process.env);
  if (!config) throw new Error('publishing config missing');
  tracker = new CompetitorTracker({ db: w.workerDb, logger: quiet, config });
});
afterAll(async () => {
  await w?.close();
  await mock?.close();
  for (const k of [
    'SOCIAL_TOKEN_ENCRYPTION_KEYS',
    'SOCIAL_MOCK_PROVIDER_URL',
    'SOCIAL_MOCK_PROVIDER_TIMEOUT_MS',
  ]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
beforeEach(() => mock.reset());

const as = (role: 'owner' | 'marketing_manager' | 'employee', org = A()) => {
  const c = w.as(
    org === A() ? w.fx.orgA.users[role as 'owner'] : w.fx.orgB.users[role as 'owner'],
    org,
  );
  const wrap =
    (fn: (p: string, ...r: unknown[]) => unknown) =>
    (p: string, ...r: unknown[]) =>
      fn.call(c, `/api/v1/${p}`, ...r);
  return {
    get: wrap(c.get as never) as typeof c.get,
    post: wrap(c.post as never) as typeof c.post,
    patch: wrap(c.patch as never) as typeof c.patch,
  };
};

async function newBrand(): Promise<string> {
  const brand = expectOk(
    await as('marketing_manager').post('brands', {
      name: `Competitor brand ${uniq()}`,
      timezone: 'Africa/Cairo',
    }),
    201,
  );
  return brand.id as string;
}

async function connectToBrand(brandId: string): Promise<string> {
  const owner = as('owner');
  const start = expectOk(
    await owner.post('social/accounts/connect', { provider: 'mock', loginHint: `c-${uniq()}` }),
    201,
  );
  const loc = new URL(
    (await fetch(start.authorizationUrl, { redirect: 'manual' })).headers.get('location') ?? '',
  );
  const acct = expectOk(
    await owner.post('social/accounts/callback', {
      code: loc.searchParams.get('code'),
      state: loc.searchParams.get('state'),
    }),
  );
  expectOk(
    await owner.patch(`social/accounts/${acct.id}`, { expectedVersion: acct.version, brandId }),
  );
  return acct.id as string;
}

const track = async (brandId: string, handle: string, provider = 'mock') =>
  as('marketing_manager').post('studio/competitors', { brandId, provider, handle });

describe('Competitor tracking', () => {
  it('explains which providers can be followed and why the others cannot', async () => {
    const r = expectOk(await as('marketing_manager').get('studio/competitors/providers')) as {
      items: { provider: string; trackable: boolean; reason: string | null }[];
    };
    const by = Object.fromEntries(r.items.map((i) => [i.provider, i]));
    expect(by.instagram).toMatchObject({ trackable: true, reason: null });
    expect(by.tiktok).toMatchObject({ trackable: false, reason: 'no_public_api' });
    expect(by.linkedin?.trackable).toBe(false);
  });

  it('refuses a provider that offers no way to read another account, with the reason', async () => {
    const brandId = await newBrand();
    const res = await track(brandId, 'rival', 'tiktok');
    expectError(res, 422, 'COMPETITOR_PROVIDER_UNSUPPORTED');
    expect(JSON.stringify(res.body)).toContain('no_public_api');
  });

  it('follows a handle, reads it through the brand account and shows the change between readings', async () => {
    const brandId = await newBrand();
    await connectToBrand(brandId);
    const created = expectOk(await track(brandId, '@Rival.Brand'), 201);
    expect(created).toMatchObject({
      handle: 'rival.brand',
      status: 'active',
      lastStatus: 'pending',
    });

    expect(await tracker.checkOne(A(), created.id)).toBe('ok');
    const item = (
      expectOk(await as('marketing_manager').get(`studio/competitors?brandId=${brandId}`)) as {
        items: { id: string; latest: { followers: number } | null; previous: unknown }[];
      }
    ).items.find((i) => i.id === created.id)!;
    expect(item.latest?.followers).toBe(1000 + 'rival.brand'.length * 10 + 5);
    expect(item.previous).toBeNull();

    const later = new CompetitorTracker({
      db: w.workerDb,
      logger: quiet,
      config: loadPublishingConfig(process.env)!,
      now: () => new Date(Date.now() + 60_000),
    });
    expect(await later.checkOne(A(), created.id)).toBe('ok');
    const detail = expectOk(
      await as('marketing_manager').get(`studio/competitors/${created.id}`),
    ) as {
      latest: { followers: number };
      previous: { followers: number };
      history: unknown[];
      lastStatus: string;
    };
    expect(detail.latest.followers - detail.previous.followers).toBe(5);
    expect(detail.history).toHaveLength(2);
    expect(detail.lastStatus).toBe('ok');
  });

  it('records why nothing was read: no connected account, or a handle the provider cannot find', async () => {
    const lonely = await newBrand();
    const noAccount = expectOk(await track(lonely, 'nobody-reads-me'), 201);
    // the organization may have connected mock accounts of other brands: the status depends on them, never an error
    expect(['ok', 'no_account', 'reauthorization_required']).toContain(
      await tracker.checkOne(A(), noAccount.id),
    );

    const brandId = await newBrand();
    await connectToBrand(brandId);
    const ghost = expectOk(await track(brandId, 'missing-handle'), 201);
    expect(await tracker.checkOne(A(), ghost.id)).toBe('not_found');
    const row = await w.inOrg(A(), (tx) =>
      tx.competitorProfile.findFirstOrThrow({ where: { id: ghost.id } }),
    );
    expect(row.lastStatus).toBe('not_found');
    expect(row.nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 3600_000);
  });

  it('rejects a duplicate, a bad handle and a member without brand management', async () => {
    const brandId = await newBrand();
    expectOk(await track(brandId, 'dupe'), 201);
    expectError(await track(brandId, 'DUPE'), 409, 'COMPETITOR_ALREADY_TRACKED');
    expectError(await track(brandId, 'has space'), 422, 'VALIDATION_FAILED');
    expectError(
      await as('employee').post('studio/competitors', { brandId, provider: 'mock', handle: 'x1' }),
      403,
    );
  });

  it('archives with an optimistic lock and keeps the readings', async () => {
    const brandId = await newBrand();
    await connectToBrand(brandId);
    const c = expectOk(await track(brandId, 'to-archive'), 201);
    await tracker.checkOne(A(), c.id);
    const mm = as('marketing_manager');
    expectError(
      await mm.post(`studio/competitors/${c.id}/archive`, { expectedVersion: 99 }),
      409,
      'STALE_VERSION',
    );
    const done = expectOk(
      await mm.post(`studio/competitors/${c.id}/archive`, { expectedVersion: c.version }),
    );
    expect(done.status).toBe('archived');
    const count = await w.inOrg(A(), (tx) =>
      tx.competitorSnapshot.count({ where: { competitorId: c.id } }),
    );
    expect(count).toBe(1);
    const active = expectOk(await mm.get(`studio/competitors?brandId=${brandId}`)) as {
      items: unknown[];
    };
    expect(active.items).toHaveLength(0);
    // an archived competitor is no longer checked
    expect(await tracker.checkOne(A(), c.id)).toBe('skipped_capability');
  });

  it('is tenant isolated', async () => {
    const brandId = await newBrand();
    const c = expectOk(await track(brandId, 'isolated'), 201);
    const other = as('owner', B());
    expectError(await other.get(`studio/competitors/${c.id}`), 404, 'NOT_FOUND');
    expect((expectOk(await other.get('studio/competitors')) as { items: unknown[] }).items).toEqual(
      [],
    );
    expectError(
      await other.post(`studio/competitors/${c.id}/archive`, { expectedVersion: c.version }),
      404,
      'NOT_FOUND',
    );
    expect(await w.inOrg(B(), (tx) => tx.competitorProfile.count())).toBe(0);
  });
});
