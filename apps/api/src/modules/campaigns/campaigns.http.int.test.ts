import 'reflect-metadata';
import { withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { BrandDetailDto } from '../brands/index.js';
import type { CampaignDto } from './campaigns.service.js';

// Task 3.1: campaigns against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const mm = () => as('marketing_manager');
let seq = 0;

async function mkBrand(api = mm(), name = `Brand ${Date.now()}-${++seq}`): Promise<BrandDetailDto> {
  const res = await api.post<BrandDetailDto>('brands', { name, timezone: 'Africa/Cairo' });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
const body = (brandId: string, over: Record<string, unknown> = {}) => ({
  brandId,
  name: 'Ramadan launch',
  objective: 'Awareness',
  startDate: '2027-02-01',
  endDate: '2027-03-01',
  budget: '12500.50',
  currency: 'EGP',
  channels: ['instagram', 'facebook'],
  kpis: [{ name: 'Reach', target: 500000, unit: 'people' }],
  ...over,
});
async function mkCampaign(
  brandId: string,
  over: Record<string, unknown> = {},
): Promise<CampaignDto> {
  const res = await mm().post<CampaignDto>('campaigns', body(brandId, over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', 'campaigns'],
    ['POST', 'campaigns'],
    ['GET', `campaigns/${uuid0}`],
    ['PATCH', `campaigns/${uuid0}`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('campaigns/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get(`campaigns/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`campaigns/${uuid0}`, { expectedVersion: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
  });

  it('employees cannot read; designers and executives read but cannot write', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    expectForbidden(await as('employee').get('campaigns'));
    expectForbidden(await as('creator_designer').post('campaigns', body(b.id)));
    expectForbidden(await as('executive').post('campaigns', body(b.id)));
    expectForbidden(
      await as('executive').patch(`campaigns/${c.id}`, { expectedVersion: 1, name: 'x' }),
    );
    // an executive sees every campaign through their org-wide read, but only through brand membership:
    const exec = await as('executive').get<{ items: CampaignDto[] }>('campaigns');
    expect(exec.status).toBe(200);
    expect(exec.body.items.some((x) => x.id === c.id)).toBe(false);
  });
});

describe('creating and reading campaigns', () => {
  it('stores objective, dates, owner, exact budget, currency, channels and KPIs; audit + outbox', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    expect(c).toMatchObject({
      brandId: b.id,
      brandName: b.name,
      name: 'Ramadan launch',
      objective: 'Awareness',
      status: 'draft',
      startDate: '2027-02-01',
      endDate: '2027-03-01',
      budget: '12500.50',
      currency: 'EGP',
      channels: ['instagram', 'facebook'],
      kpis: [{ name: 'Reach', target: 500000, unit: 'people' }],
      canManage: true,
      version: 1,
    });
    expect(c.owner.membershipId).toBe(h.fx.orgA.memberships.marketing_manager.id);
    expect((await audit(A(), 'campaign.create')).some((a) => a.resourceId === c.id)).toBe(true);
    expect((await outbox(A(), 'campaign.created')).some((e) => e.resourceId === c.id)).toBe(true);
    const got = await mm().get<CampaignDto>(`campaigns/${c.id}`);
    expect(got.body).toEqual(c);
  });

  it('keeps budgets exact at the NUMERIC(18,2) limit (no float rounding)', async () => {
    const b = await mkBrand();
    for (const v of ['9999999999999999.99', '10000000000000.01', '0.10']) {
      const c = await mkCampaign(b.id, { budget: v });
      expect(c.budget).toBe(v);
      expect((await mm().get<CampaignDto>(`campaigns/${c.id}`)).body.budget).toBe(v);
    }
    const c = await mkCampaign(b.id);
    const up = await mm().patch<CampaignDto>(`campaigns/${c.id}`, {
      expectedVersion: 1,
      budget: '9007199254740993.01',
    });
    expect(up.body.budget).toBe('9007199254740993.01');
  });

  it('a campaign needs no budget; an explicit owner is honoured', async () => {
    const b = await mkBrand();
    const owner = h.fx.orgA.memberships.creator_designer.id;
    const c = await mkCampaign(b.id, {
      budget: undefined,
      currency: undefined,
      ownerMembershipId: owner,
      channels: undefined,
      kpis: undefined,
    });
    expect(c).toMatchObject({ budget: null, currency: null, channels: [], kpis: [] });
    expect(c.owner.membershipId).toBe(owner);
  });

  it('validates the body (422)', async () => {
    const b = await mkBrand();
    for (const over of [
      { name: ' ' },
      { endDate: '2027-01-01' },
      { startDate: '2027-02-30' },
      { budget: '-5' },
      { budget: 12 },
      { budget: '1e3' },
      { budget: '1.234' },
      { currency: undefined },
      { currency: 'EG' },
      { channels: ['myspace'] },
      { kpis: [{ name: '' }] },
      { extra: 1 },
    ]) {
      await expectErr(await mm().post('campaigns', body(b.id, over)), 422, 'VALIDATION_FAILED');
    }
  });

  it('unknown brand and unknown owner are 422; an archived brand is 409', async () => {
    const b = await mkBrand();
    await expectErr(
      await mm().post('campaigns', body(crypto.randomUUID())),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post('campaigns', body(b.id, { ownerMembershipId: crypto.randomUUID() })),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post(
        'campaigns',
        body(b.id, { ownerMembershipId: h.fx.orgB.memberships.owner.id }),
      ),
      422,
      'REFERENCE_INVALID',
    );
    await mm().patch(`brands/${b.id}`, { expectedVersion: 1, status: 'archived' });
    await expectErr(await mm().post('campaigns', body(b.id)), 409, 'INVALID_STATE');
  });

  it('lists with brand, status and name filters', async () => {
    const b1 = await mkBrand();
    const b2 = await mkBrand();
    const c1 = await mkCampaign(b1.id, { name: `Alpha ${Date.now()}` });
    const c2 = await mkCampaign(b2.id, { name: `Beta ${Date.now()}`, status: 'active' });
    const ids = async (qs: string) =>
      (await mm().get<{ items: CampaignDto[] }>(`campaigns${qs}`)).body.items.map((x) => x.id);
    expect(await ids(`?brandId=${b1.id}`)).toEqual([c1.id]);
    expect(await ids(`?brandId=${b2.id}&status=active`)).toEqual([c2.id]);
    expect(await ids(`?brandId=${b2.id}&status=draft`)).toEqual([]);
    expect(await ids('?q=alpha')).toContain(c1.id);
    expect(await ids('?q=alpha')).not.toContain(c2.id);
    expect((await mm().get('campaigns?status=weird')).status).toBe(422);
  });

  it('pages with an opaque cursor: newest start first, every campaign once', async () => {
    const b = await mkBrand();
    const dates = ['2027-01-10', '2027-04-01', '2027-02-15', '2027-03-05', '2027-05-20'];
    const made = [];
    for (const [i, d] of dates.entries())
      made.push(await mkCampaign(b.id, { name: `Pg ${i}`, startDate: d, endDate: '2028-01-01' }));
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs: string = `campaigns?brandId=${b.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await mm().get<{ items: CampaignDto[]; nextCursor: string | null }>(qs);
      expect(res.status, res.text).toBe(200);
      seen.push(...res.body.items.map((x) => x.startDate));
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual([...dates].sort().reverse());
    expect(made).toHaveLength(5);
  });

  it('rejects a malformed cursor (400) and an out-of-range limit (422)', async () => {
    await expectErr(await mm().get('campaigns?cursor=not-a-cursor'), 400, 'INVALID_ID');
    expect((await mm().get('campaigns?limit=0')).status).toBe(422);
    expect((await mm().get('campaigns?limit=101')).status).toBe(422);
  });
});

describe('brand membership scopes campaign visibility', () => {
  it('a brand member sees the brand campaigns; a non-member gets 404 and an empty list', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    const designer = as('creator_designer');
    await expectErr(await designer.get(`campaigns/${c.id}`), 404, 'NOT_FOUND');
    expect(
      (await designer.get<{ items: CampaignDto[] }>(`campaigns?brandId=${b.id}`)).body.items,
    ).toEqual([]);
    await mm().post(`brands/${b.id}/members`, {
      membershipId: h.fx.orgA.memberships.creator_designer.id,
    });
    const seen = await designer.get<CampaignDto>(`campaigns/${c.id}`);
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body.canManage).toBe(false);
    expect(
      (await designer.get<{ items: CampaignDto[] }>('campaigns')).body.items.map((x) => x.id),
    ).toContain(c.id);
  });
});

describe('updating campaigns', () => {
  it('updates fields, bumps the version and audits', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    const res = await mm().patch<CampaignDto>(`campaigns/${c.id}`, {
      expectedVersion: 1,
      status: 'active',
      endDate: '2027-04-01',
      budget: '99',
      channels: ['x'],
      kpis: [],
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      status: 'active',
      endDate: '2027-04-01',
      budget: '99.00',
      channels: ['x'],
      kpis: [],
      version: 2,
    });
    expect((await audit(A(), 'campaign.update')).some((a) => a.resourceId === c.id)).toBe(true);
  });

  it('moves to another brand, but not to an unknown or archived one', async () => {
    const b1 = await mkBrand();
    const b2 = await mkBrand();
    const dead = await mkBrand();
    await mm().patch(`brands/${dead.id}`, { expectedVersion: 1, status: 'archived' });
    const c = await mkCampaign(b1.id);
    await expectErr(
      await mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, brandId: crypto.randomUUID() }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, brandId: dead.id }),
      409,
      'INVALID_STATE',
    );
    const moved = await mm().patch<CampaignDto>(`campaigns/${c.id}`, {
      expectedVersion: 1,
      brandId: b2.id,
    });
    expect(moved.body.brandId).toBe(b2.id);
  });

  it('stale versions are 409; date, budget and currency rules hold on update (422)', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    await expectErr(
      await mm().patch(`campaigns/${c.id}`, { expectedVersion: 7, name: 'x' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, endDate: '2027-01-01' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, currency: null }),
      422,
      'VALIDATION_FAILED',
    );
    const cleared = await mm().patch<CampaignDto>(`campaigns/${c.id}`, {
      expectedVersion: 1,
      budget: null,
      currency: null,
    });
    expect(cleared.body).toMatchObject({ budget: null, currency: null });
  });

  it('two concurrent updates with the same version: exactly one wins', async () => {
    const b = await mkBrand();
    const c = await mkCampaign(b.id);
    const rs = await Promise.all([
      mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, name: 'one' }),
      mm().patch(`campaigns/${c.id}`, { expectedVersion: 1, name: 'two' }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('cross-tenant isolation of paging', () => {
  it('org B paging with an org A cursor sees none of org A campaigns', async () => {
    const b = await mkBrand();
    await mkCampaign(b.id, { name: 'Xt 1', startDate: '2027-06-01', endDate: '2028-01-01' });
    await mkCampaign(b.id, { name: 'Xt 2', startDate: '2027-06-02', endDate: '2028-01-01' });
    const first = await mm().get<{ nextCursor: string | null }>(
      `campaigns?brandId=${b.id}&limit=1`,
    );
    expect(first.body.nextCursor).toBeTruthy();
    const orgB = h.fx.orgB;
    const res = await h.api
      .as(orgB.users.owner, orgB.id)
      .get<{ items: CampaignDto[] }>(`campaigns?limit=5&cursor=${first.body.nextCursor}`);
    expect(res.status, res.text).toBe(200);
    expect(res.body.items.some((x) => x.brandId === b.id)).toBe(false);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  let bCampaignId = '';
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bOwner = h.api.as(orgB.users.owner, orgB.id);
    const brand = await mkBrand(bOwner);
    const res = await bOwner.post<CampaignDto>('campaigns', body(brand.id));
    expect(res.status, res.text).toBe(201);
    bCampaignId = res.body.id;
    resources = [
      { name: 'campaign', orgId: orgB.id, path: `campaigns/${bCampaignId}` },
      {
        name: 'campaign update',
        orgId: orgB.id,
        path: `campaigns/${bCampaignId}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
    ];
  });

  it('org A actors can neither see nor change org B campaigns', async () => {
    const actors = [
      { name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() },
      { name: 'mmA', user: h.fx.orgA.users.marketing_manager, orgId: A() },
    ];
    let n = 0;
    for (const c of crossTenantMatrix(resources, actors)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * actors.length * 2);
  });

  it('org A cannot put a campaign on an org B brand (422), and RLS hides org B rows', async () => {
    const bBrand = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.brand.findFirstOrThrow({ where: { organizationId: h.fx.orgB.id } }),
      { db: h.db },
    );
    await expectErr(await mm().post('campaigns', body(bBrand.id)), 422, 'REFERENCE_INVALID');
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.campaign.findMany({ where: { id: bCampaignId } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
  });
});
