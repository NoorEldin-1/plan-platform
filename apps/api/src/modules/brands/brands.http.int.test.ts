import 'reflect-metadata';
import { withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { err, makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { BrandDetailDto, BrandDto } from './brands.service.js';

// Task 3.1: brands, brand membership and account assignment against the real module stack and PostgreSQL.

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
const brandBody = (over: Record<string, unknown> = {}) => ({
  name: `Acme ${Date.now()}-${++seq}`,
  description: 'Main brand',
  timezone: 'Africa/Cairo',
  ...over,
});
async function mkBrand(over: Record<string, unknown> = {}): Promise<BrandDetailDto> {
  const res = await mm().post<BrandDetailDto>('brands', brandBody(over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}
const newId = (): string => crypto.randomUUID();

/** A connected account of org A (the connector flow itself is task 3.4's; here only the row matters). */
async function mkAccount(org = h.fx.orgA): Promise<string> {
  const row = await withTenant(
    org.id,
    org.users.owner.id,
    (tx) =>
      tx.socialAccount.create({
        data: {
          organizationId: org.id,
          provider: 'mock',
          accountType: 'business',
          providerAccountId: `acct-${newId()}`,
          displayName: 'Test account',
          testMode: true,
          connectedByMembershipId: org.memberships.owner.id,
        },
      }),
    { db: h.db },
  );
  return row.id;
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', 'brands'],
    ['POST', 'brands'],
    ['GET', `brands/${uuid0}`],
    ['PATCH', `brands/${uuid0}`],
    ['POST', `brands/${uuid0}/members`],
    ['DELETE', `brands/${uuid0}/members/${uuid0}`],
    ['POST', `brands/${uuid0}/accounts`],
    ['DELETE', `brands/${uuid0}/accounts/${uuid0}`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('brands/nope'), 400, 'INVALID_ID');
    await expectErr(await o.patch('brands/nope', { expectedVersion: 1 }), 400, 'INVALID_ID');
    await expectErr(await o.get(`brands/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`brands/${uuid0}`, { expectedVersion: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await o.delete(`brands/${uuid0}/members/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.delete(`brands/${uuid0}/accounts/${uuid0}`), 404, 'NOT_FOUND');
  });

  it('a role without social.read cannot even list brands', async () => {
    expectForbidden(await as('employee').get('brands'));
  });

  it('writing needs social.manage_brand; a designer and an executive only read', async () => {
    const b = await mkBrand();
    for (const who of ['creator_designer', 'executive']) {
      const api = as(who);
      expect((await api.get('brands')).status).toBe(200);
      expectForbidden(await api.post('brands', brandBody()));
      expectForbidden(await api.patch(`brands/${b.id}`, { expectedVersion: 1, name: 'x' }));
      expectForbidden(await api.post(`brands/${b.id}/members`, { membershipId: newId() }));
      expectForbidden(await api.post(`brands/${b.id}/accounts`, { socialAccountId: newId() }));
    }
  });
});

describe('creating and reading brands', () => {
  it('stores name, description and timezone; the creator becomes a member; audit and outbox are written', async () => {
    const b = await mkBrand({ name: 'Zed Brand', timezone: 'Asia/Riyadh' });
    expect(b).toMatchObject({
      name: 'Zed Brand',
      description: 'Main brand',
      timezone: 'Asia/Riyadh',
      status: 'active',
      version: 1,
      canManage: true,
      memberCount: 1,
      accountCount: 0,
    });
    expect(b.members.map((m) => m.membershipId)).toEqual([
      h.fx.orgA.memberships.marketing_manager.id,
    ]);
    expect((await audit(A(), 'brand.create')).some((a) => a.resourceId === b.id)).toBe(true);
    expect((await outbox(A(), 'brand.created')).some((e) => e.resourceId === b.id)).toBe(true);
  });

  it('validates the body (422): blank name, unknown zone, missing zone, unknown fields', async () => {
    for (const over of [
      { name: '  ' },
      { timezone: 'Mars/Olympus' },
      { timezone: '+05:00' },
      { timezone: 'EST' },
      { timezone: undefined },
      { extra: 1 },
    ]) {
      await expectErr(await mm().post('brands', brandBody(over)), 422, 'VALIDATION_FAILED');
    }
  });

  it('brand names are unique per organization, ignoring case (409)', async () => {
    const b = await mkBrand();
    await expectErr(
      await mm().post('brands', brandBody({ name: b.name.toUpperCase() })),
      409,
      'BRAND_NAME_TAKEN',
    );
    // the same name in another organization is fine
    const other = await h.api
      .as(h.fx.orgB.users.owner, h.fx.orgB.id)
      .post<BrandDetailDto>('brands', brandBody({ name: b.name }));
    expect(other.status, other.text).toBe(201);
  });

  it('lists active brands by default, archived on request, and filters by name', async () => {
    const live = await mkBrand({ name: `Live ${Date.now()}` });
    const old = await mkBrand({ name: `Old ${Date.now()}` });
    expect(
      (await mm().patch(`brands/${old.id}`, { expectedVersion: 1, status: 'archived' })).status,
    ).toBe(200);
    const def = await mm().get<{ items: BrandDto[]; canManage: boolean }>('brands?limit=100');
    expect(def.body.canManage).toBe(true);
    expect(def.body.items.some((x) => x.id === live.id)).toBe(true);
    expect(def.body.items.some((x) => x.id === old.id)).toBe(false);
    const all = await mm().get<{ items: BrandDto[] }>('brands?status=all&limit=100');
    expect(all.body.items.some((x) => x.id === old.id)).toBe(true);
    const arch = await mm().get<{ items: BrandDto[] }>('brands?status=archived&limit=100');
    expect(arch.body.items.every((x) => x.status === 'archived')).toBe(true);
    const q = await mm().get<{ items: BrandDto[] }>(`brands?q=${encodeURIComponent('live ')}`);
    expect(q.body.items.map((x) => x.id)).toContain(live.id);
    expect((await mm().get('brands?status=weird')).status).toBe(422);
  });

  it('pages with an opaque cursor: every brand once, in name order, then no cursor', async () => {
    const tag = `Pg${Date.now().toString(36)}`;
    const made = [];
    for (const n of ['c', 'a', 'e', 'b', 'd']) made.push(await mkBrand({ name: `${tag}-${n}` }));
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs: string = `brands?q=${tag}&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await mm().get<{ items: BrandDto[]; nextCursor: string | null }>(qs);
      expect(res.status, res.text).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.items.map((x) => x.name));
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(['a', 'b', 'c', 'd', 'e'].map((n) => `${tag}-${n}`));
    expect(made).toHaveLength(5);
  });

  it('rejects a malformed cursor (400) and an out-of-range limit (422)', async () => {
    await expectErr(await mm().get('brands?cursor=not-a-cursor'), 400, 'INVALID_ID');
    expect((await mm().get('brands?limit=0')).status).toBe(422);
    expect((await mm().get('brands?limit=101')).status).toBe(422);
  });
});

describe('brand time zones', () => {
  it('stores the canonical id whatever the casing, on create and update', async () => {
    const b = await mkBrand({ timezone: ' africa/cairo ' });
    expect(b.timezone).toBe('Africa/Cairo');
    const res = await mm().patch<BrandDetailDto>(`brands/${b.id}`, {
      expectedVersion: 1,
      timezone: 'asia/riyadh',
    });
    expect(res.body.timezone).toBe('Asia/Riyadh');
    await expectErr(
      await mm().patch(`brands/${b.id}`, { expectedVersion: 2, timezone: 'UTC+3' }),
      422,
      'VALIDATION_FAILED',
    );
  });
});

describe('concurrent writes lose cleanly with 409, never 500', () => {
  it('two creates with the same name: one 201, one 409 BRAND_NAME_TAKEN', async () => {
    const name = `Race ${Date.now()}`;
    const rs = await Promise.all(
      Array.from({ length: 4 }, () => mm().post('brands', brandBody({ name }))),
    );
    expect(rs.map((r) => r.status).sort(), rs.map((r) => r.text).join(' ')).toEqual([
      201, 409, 409, 409,
    ]);
    for (const r of rs.filter((x) => x.status === 409))
      expect(err(r).code).toBe('BRAND_NAME_TAKEN');
  });

  it('two renames to the same name: one 200, one 409 BRAND_NAME_TAKEN', async () => {
    const a = await mkBrand();
    const b = await mkBrand();
    const name = `Renamed ${Date.now()}`;
    const rs = await Promise.all([
      mm().patch(`brands/${a.id}`, { expectedVersion: 1, name }),
      mm().patch(`brands/${b.id}`, { expectedVersion: 1, name }),
    ]);
    expect(rs.map((r) => r.status).sort(), rs.map((r) => r.text).join(' ')).toEqual([200, 409]);
    expect(err(rs.find((r) => r.status === 409)!).code).toBe('BRAND_NAME_TAKEN');
  });

  it('one account assigned to two brands at once: one 201, one 409', async () => {
    const b1 = await mkBrand();
    const b2 = await mkBrand();
    const account = await mkAccount();
    const rs = await Promise.all([
      mm().post(`brands/${b1.id}/accounts`, { socialAccountId: account }),
      mm().post(`brands/${b2.id}/accounts`, { socialAccountId: account }),
    ]);
    expect(rs.map((r) => r.status).sort(), rs.map((r) => r.text).join(' ')).toEqual([201, 409]);
    expect(err(rs.find((r) => r.status === 409)!).code).toBe('ACCOUNT_ALREADY_ASSIGNED');
  });
});

describe('updating brands', () => {
  it('updates fields, bumps the version, and audits', async () => {
    const b = await mkBrand();
    const res = await mm().patch<BrandDetailDto>(`brands/${b.id}`, {
      expectedVersion: 1,
      timezone: 'Europe/London',
      description: null,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ timezone: 'Europe/London', description: null, version: 2 });
    expect((await audit(A(), 'brand.update')).some((a) => a.resourceId === b.id)).toBe(true);
  });

  it('a stale version is 409, a duplicate name 409, a bad zone 422', async () => {
    const a = await mkBrand();
    const b = await mkBrand();
    await expectErr(
      await mm().patch(`brands/${a.id}`, { expectedVersion: 5, name: 'x' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await mm().patch(`brands/${a.id}`, { expectedVersion: 1, name: b.name }),
      409,
      'BRAND_NAME_TAKEN',
    );
    await expectErr(
      await mm().patch(`brands/${a.id}`, { expectedVersion: 1, timezone: 'Nope/Zone' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await mm().patch(`brands/${a.id}`, { name: 'x' }), 422, 'VALIDATION_FAILED');
  });

  it('two concurrent updates with the same version: exactly one wins', async () => {
    const b = await mkBrand();
    const rs = await Promise.all([
      mm().patch(`brands/${b.id}`, { expectedVersion: 1, name: `${b.name} one` }),
      mm().patch(`brands/${b.id}`, { expectedVersion: 1, name: `${b.name} two` }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('brand membership controls visibility', () => {
  it('a reader sees only the brands they belong to; others are 404 for them', async () => {
    const b = await mkBrand();
    const designer = as('creator_designer');
    const designerId = h.fx.orgA.memberships.creator_designer.id;
    expect(
      (await designer.get<{ items: BrandDto[] }>('brands?status=all')).body.items.map((x) => x.id),
    ).not.toContain(b.id);
    await expectErr(await designer.get(`brands/${b.id}`), 404, 'NOT_FOUND');

    const added = await mm().post<BrandDetailDto>(`brands/${b.id}/members`, {
      membershipId: designerId,
    });
    expect(added.status, added.text).toBe(201);
    expect(added.body.members.map((m) => m.membershipId)).toContain(designerId);
    expect(added.body.members.find((m) => m.membershipId === designerId)?.displayName).not.toBe('');
    // adding twice is idempotent
    const again = await mm().post<BrandDetailDto>(`brands/${b.id}/members`, {
      membershipId: designerId,
    });
    expect(again.body.memberCount).toBe(2);

    const seen = await designer.get<BrandDetailDto>(`brands/${b.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.canManage).toBe(false);
    expect(
      (await designer.get<{ items: BrandDto[] }>('brands')).body.items.map((x) => x.id),
    ).toContain(b.id);

    expect((await mm().delete(`brands/${b.id}/members/${designerId}`)).status).toBe(204);
    await expectErr(await designer.get(`brands/${b.id}`), 404, 'NOT_FOUND');
    await expectErr(await mm().delete(`brands/${b.id}/members/${designerId}`), 404, 'NOT_FOUND');
    expect((await audit(A(), 'brand.member_remove')).some((a) => a.resourceId === b.id)).toBe(true);
  });

  it('only an active member of the same organization can be added (422)', async () => {
    const b = await mkBrand();
    await expectErr(
      await mm().post(`brands/${b.id}/members`, { membershipId: newId() }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post(`brands/${b.id}/members`, {
        membershipId: h.fx.orgB.memberships.owner.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
  });
});

describe('account-to-brand assignment', () => {
  it('assigns an account to one brand, is idempotent, refuses a second brand, and unassigns', async () => {
    const b1 = await mkBrand();
    const b2 = await mkBrand();
    const account = await mkAccount();
    const r = await mm().post<BrandDetailDto>(`brands/${b1.id}/accounts`, {
      socialAccountId: account,
    });
    expect(r.status, r.text).toBe(201);
    expect(r.body.accounts).toEqual([
      {
        socialAccountId: account,
        provider: 'mock',
        displayName: 'Test account',
        status: 'connected',
      },
    ]);
    expect(r.body.accountCount).toBe(1);
    const again = await mm().post<BrandDetailDto>(`brands/${b1.id}/accounts`, {
      socialAccountId: account,
    });
    expect(again.body.accountCount).toBe(1);
    await expectErr(
      await mm().post(`brands/${b2.id}/accounts`, { socialAccountId: account }),
      409,
      'ACCOUNT_ALREADY_ASSIGNED',
    );
    expect((await mm().delete(`brands/${b1.id}/accounts/${account}`)).status).toBe(204);
    await expectErr(await mm().delete(`brands/${b1.id}/accounts/${account}`), 404, 'NOT_FOUND');
    expect((await mm().post(`brands/${b2.id}/accounts`, { socialAccountId: account })).status).toBe(
      201,
    );
    expect((await outbox(A(), 'brand.account_assigned')).length).toBeGreaterThanOrEqual(2);
  });

  it('an unknown account, or one of another organization, is 404', async () => {
    const b = await mkBrand();
    await expectErr(
      await mm().post(`brands/${b.id}/accounts`, { socialAccountId: newId() }),
      404,
      'NOT_FOUND',
    );
    const foreign = await mkAccount(h.fx.orgB);
    await expectErr(
      await mm().post(`brands/${b.id}/accounts`, { socialAccountId: foreign }),
      404,
      'NOT_FOUND',
    );
  });

  it('the assignment is stored in social_accounts.brand_id', async () => {
    const b = await mkBrand();
    const account = await mkAccount();
    await mm().post(`brands/${b.id}/accounts`, { socialAccountId: account });
    const row = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.socialAccount.findUniqueOrThrow({ where: { id: account } }),
      { db: h.db },
    );
    expect(row.brandId).toBe(b.id);
  });

  it('an archived brand takes no new accounts (409)', async () => {
    const b = await mkBrand();
    await mm().patch(`brands/${b.id}`, { expectedVersion: 1, status: 'archived' });
    await expectErr(
      await mm().post(`brands/${b.id}/accounts`, { socialAccountId: newId() }),
      409,
      'INVALID_STATE',
    );
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  let bBrandId = '';
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const res = await h.api
      .as(orgB.users.owner, orgB.id)
      .post<BrandDetailDto>('brands', brandBody());
    expect(res.status, res.text).toBe(201);
    bBrandId = res.body.id;
    resources = [
      { name: 'brand', orgId: orgB.id, path: `brands/${bBrandId}` },
      {
        name: 'brand update',
        orgId: orgB.id,
        path: `brands/${bBrandId}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
      {
        name: 'brand member add',
        orgId: orgB.id,
        path: `brands/${bBrandId}/members`,
        method: 'POST',
        body: { membershipId: orgB.memberships.owner.id },
      },
      {
        name: 'brand account assign',
        orgId: orgB.id,
        path: `brands/${bBrandId}/accounts`,
        method: 'POST',
        body: { socialAccountId: crypto.randomUUID() },
      },
    ];
  });

  it('org A actors can neither see nor change org B brands', async () => {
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

  it('a cursor from org A never leaks org B brands, and org B pages only its own', async () => {
    const tag = `Xt${Date.now().toString(36)}`;
    await mkBrand({ name: `${tag}-a1` });
    await mkBrand({ name: `${tag}-a2` });
    const first = await mm().get<{ nextCursor: string | null }>(`brands?q=${tag}&limit=1`);
    expect(first.body.nextCursor).toBeTruthy();
    const orgB = h.fx.orgB;
    const bApi = h.api.as(orgB.users.owner, orgB.id);
    const res = await bApi.get<{ items: BrandDto[] }>(
      `brands?q=${tag}&limit=5&cursor=${first.body.nextCursor}`,
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it('rows are hidden by RLS and an org B brand does not appear in org A lists', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.brand.findMany({ where: { id: bBrandId } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const list = await as('owner').get<{ items: BrandDto[] }>('brands?status=all');
    expect(list.body.items.some((x) => x.id === bBrandId)).toBe(false);
    expectNotFound(await as('owner').get(`brands/${bBrandId}`));
  });
});
