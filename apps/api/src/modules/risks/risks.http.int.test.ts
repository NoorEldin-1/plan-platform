import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import { RisksService } from './risks.service.js';
import type { RiskDto, RiskListDto } from './risks.service.js';

// Task 2.6: the risk register against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, archive, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const ownerId = () => h.fx.orgA.memberships.project_manager.id;

const body = (over: Record<string, unknown> = {}) => ({
  title: 'Vendor delay',
  probability: 4,
  impact: 5,
  ownerMembershipId: ownerId(),
  response: 'Order early',
  dueDate: '2027-01-10',
  ...over,
});

async function mkRisk(projectId: string, over: Record<string, unknown> = {}): Promise<RiskDto> {
  const res = await pm().post<RiskDto>(`projects/${projectId}/risks`, body(over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', `projects/${uuid0}/risks`],
    ['POST', `projects/${uuid0}/risks`],
    ['GET', `risks/${uuid0}`],
    ['PATCH', `risks/${uuid0}`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/risks'), 400, 'INVALID_ID');
    await expectErr(await o.get('risks/nope'), 400, 'INVALID_ID');
    await expectErr(await o.patch('risks/nope', { expectedVersion: 1 }), 400, 'INVALID_ID');
    await expectErr(await o.get(`projects/${uuid0}/risks`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`risks/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`risks/${uuid0}`, { expectedVersion: 1, title: 'x' }),
      404,
      'NOT_FOUND',
    );
  });

  it('writing needs project.update; an employee and a team lead read only', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    for (const who of ['employee', 'team_lead']) {
      const api = as(who);
      expect((await api.get(`projects/${p.id}/risks`)).status).toBe(200);
      expect((await api.get(`risks/${r.id}`)).status).toBe(200);
      expectForbidden(await api.post(`projects/${p.id}/risks`, body()));
      expectForbidden(await api.patch(`risks/${r.id}`, { expectedVersion: 1, title: 'x' }));
    }
    const list = await as('employee').get<RiskListDto>(`projects/${p.id}/risks`);
    expect(list.body.canEdit).toBe(false);
  });
});

describe('creating and reading risks', () => {
  it('stores probability, impact, owner, response, due date and status; the database computes the score', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    expect(r).toMatchObject({
      number: 1,
      code: `${p.code}-R1`,
      title: 'Vendor delay',
      probability: 4,
      impact: 5,
      score: 20,
      zone: 'high',
      response: 'Order early',
      dueDate: '2027-01-10',
      status: 'open',
      isBlocking: false,
      version: 1,
    });
    expect(r.owner.membershipId).toBe(ownerId());
    expect(r.owner.displayName).not.toBe('');
    expect((await audit(A(), 'risk.create')).some((a) => a.resourceId === r.id)).toBe(true);
    expect((await outbox(A(), 'risk.created')).some((e) => e.resourceId === r.id)).toBe(true);
  });

  it('numbers risks per project without gaps, even when created at the same time', async () => {
    const p = await mkProject();
    const created = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        pm().post<RiskDto>(`projects/${p.id}/risks`, body({ title: `R${i}` })),
      ),
    );
    for (const c of created) expect(c.status, c.text).toBe(201);
    expect(created.map((c) => c.body.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    const other = await mkProject();
    expect((await mkRisk(other.id)).number).toBe(1);
  });

  it('validates the body (422): ranges, blanks, unknown owner, bad dates, unknown fields', async () => {
    const p = await mkProject();
    for (const over of [
      { title: '  ' },
      { probability: 0 },
      { probability: 6 },
      { impact: 2.5 },
      { dueDate: '2027-02-30' },
      { status: 'weird' },
      { extra: 1 },
    ]) {
      await expectErr(
        await pm().post(`projects/${p.id}/risks`, body(over)),
        422,
        'VALIDATION_FAILED',
      );
    }
    await expectErr(
      await pm().post(`projects/${p.id}/risks`, body({ ownerMembershipId: uuid0 })),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await pm().post(
        `projects/${p.id}/risks`,
        body({ ownerMembershipId: h.fx.orgB.memberships.owner.id }),
      ),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('lists sorted by score with filters and stats', async () => {
    const p = await mkProject();
    const low = await mkRisk(p.id, { title: 'low', probability: 1, impact: 2 });
    const high = await mkRisk(p.id, {
      title: 'high',
      probability: 5,
      impact: 5,
      isBlocking: true,
      dueDate: '2020-01-01',
    });
    const mid = await mkRisk(p.id, {
      title: 'mid',
      probability: 3,
      impact: 3,
      status: 'mitigated',
    });
    const list = await pm().get<RiskListDto>(`projects/${p.id}/risks`);
    expect(list.body.items.map((r) => r.id)).toEqual([high.id, mid.id, low.id]);
    expect(list.body.stats).toEqual({ open: 2, blocking: 1, overdue: 1, topScore: 25 });
    expect(list.body.items[0]?.overdue).toBe(true);
    const open = await pm().get<RiskListDto>(`projects/${p.id}/risks`, {
      query: { status: 'open' },
    });
    expect(open.body.items.map((r) => r.id)).toEqual([high.id, low.id]);
    const cell = await pm().get<RiskListDto>(`projects/${p.id}/risks`, {
      query: { probability: '3', impact: '3' },
    });
    expect(cell.body.items.map((r) => r.id)).toEqual([mid.id]);
    await expectErr(
      await pm().get(`projects/${p.id}/risks`, { query: { status: 'nope' } }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().get(`projects/${p.id}/risks`, { query: { probability: '9' } }),
      422,
      'VALIDATION_FAILED',
    );
    // stats are not limited by the filter
    expect(cell.body.stats.open).toBe(2);
  });
});

describe('updating risks', () => {
  it('changes fields, recomputes the score, tracks closing and keeps an audit trail', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    const up = await pm().patch<RiskDto>(`risks/${r.id}`, {
      expectedVersion: 1,
      probability: 2,
      impact: 2,
      response: null,
      dueDate: null,
      isBlocking: true,
    });
    expect(up.status, up.text).toBe(200);
    expect(up.body).toMatchObject({
      score: 4,
      zone: 'low',
      response: null,
      dueDate: null,
      isBlocking: true,
      version: 2,
    });
    const closed = await pm().patch<RiskDto>(`risks/${r.id}`, {
      expectedVersion: 2,
      status: 'closed',
    });
    expect(closed.body.status).toBe('closed');
    expect(closed.body.closedAt).not.toBeNull();
    const reopened = await pm().patch<RiskDto>(`risks/${r.id}`, {
      expectedVersion: 3,
      status: 'open',
    });
    expect(reopened.body.closedAt).toBeNull();
    const log = await audit(A(), 'risk.update');
    const mine = log.filter((a) => a.resourceId === r.id);
    expect(mine).toHaveLength(3);
    expect(mine[0]?.summary).toMatchObject({ after: { score: 4 } });
  });

  it('is optimistic: a stale version is 409 and the value is unchanged', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    await pm().patch(`risks/${r.id}`, { expectedVersion: 1, title: 'first' });
    await expectErr(
      await pm().patch(`risks/${r.id}`, { expectedVersion: 1, title: 'second' }),
      409,
      'STALE_VERSION',
    );
    expect((await pm().get<RiskDto>(`risks/${r.id}`)).body.title).toBe('first');
  });

  it('validates updates and the new owner', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    await expectErr(await pm().patch(`risks/${r.id}`, { title: 'x' }), 422, 'VALIDATION_FAILED');
    await expectErr(
      await pm().patch(`risks/${r.id}`, { expectedVersion: 1, impact: 9 }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().patch(`risks/${r.id}`, { expectedVersion: 1, ownerMembershipId: uuid0 }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('a suspended member cannot own a risk', async () => {
    const t = await h.freshOrg('Risk');
    const sus = await t.addMember('employee', { status: 'suspended' });
    const api = h.api.as(t.owner.user, t.org.id);
    const pr = await api.post<{ id: string }>('projects', {
      title: 'P',
      code: k.code(),
      ownerMembershipId: t.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
    });
    expect(pr.status, pr.text).toBe(201);
    await expectErr(
      await api.post(
        `projects/${pr.body.id}/risks`,
        body({ ownerMembershipId: sus.membership.id }),
      ),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('an archived project is read-only for risks (409), reads still work', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    await archive(p.id);
    await expectErr(await pm().post(`projects/${p.id}/risks`, body()), 409, 'PROJECT_ARCHIVED');
    await expectErr(
      await pm().patch(`risks/${r.id}`, { expectedVersion: 1, title: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    const list = await pm().get<RiskListDto>(`projects/${p.id}/risks`);
    expect(list.body).toMatchObject({ readOnly: true, canEdit: false });
    expect(list.body.items).toHaveLength(1);
    // the database refuses too, whatever the API says
    await expect(
      withSystem((tx) => tx.risk.update({ where: { id: r.id }, data: { title: 'sneaky' } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow(/archived/);
  });

  it('the score column cannot be written, and ranges are enforced by the database', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    await expect(
      withSystem(
        (tx) => tx.$executeRaw`UPDATE "risks" SET "score" = 1 WHERE "id" = ${r.id}::uuid`,
        {
          db: h.systemDb,
          context: { orgId: A() },
        },
      ),
    ).rejects.toThrow();
    await expect(
      withSystem(
        (tx) => tx.$executeRaw`UPDATE "risks" SET "probability" = 6 WHERE "id" = ${r.id}::uuid`,
        {
          db: h.systemDb,
          context: { orgId: A() },
        },
      ),
    ).rejects.toThrow();
  });
});

describe('dashboard read model', () => {
  it('projectRiskStats reports open, blocking, overdue and the top open score per project', async () => {
    const p = await mkProject();
    const quiet = await mkProject();
    await mkRisk(p.id, { probability: 5, impact: 4, isBlocking: true, dueDate: '2020-01-01' });
    await mkRisk(p.id, { probability: 1, impact: 1, status: 'closed' });
    const svc = h.app.get(RisksService, { strict: false });
    const stats = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => svc.projectRiskStats(tx, A(), [p.id, quiet.id]),
      {
        db: h.db,
      },
    );
    expect(stats).toEqual([
      { projectId: p.id, open: 1, blocking: 1, overdue: 1, topScore: 20 },
      { projectId: quiet.id, open: 0, blocking: 0, overdue: 0, topScore: 0 },
    ]);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bOwner = h.api.as(orgB.users.owner, orgB.id);
    const bp = await mkProject({}, orgB);
    const br = await bOwner.post<RiskDto>(
      `projects/${bp.id}/risks`,
      body({ ownerMembershipId: orgB.memberships.project_manager.id }),
    );
    expect(br.status, br.text).toBe(201);
    resources = [
      { name: 'risks', orgId: orgB.id, path: `projects/${bp.id}/risks` },
      {
        name: 'risk create',
        orgId: orgB.id,
        path: `projects/${bp.id}/risks`,
        method: 'POST',
        body: body(),
      },
      { name: 'risk', orgId: orgB.id, path: `risks/${br.body.id}` },
      {
        name: 'risk update',
        orgId: orgB.id,
        path: `risks/${br.body.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, title: 'x' },
      },
    ];
  });

  it('org A actors can neither see nor change org B risks', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    const readers = [{ name: 'pmA', user: h.fx.orgA.users.project_manager, orgId: A() }];
    const reads = resources.filter((r) => (r.method ?? 'GET') === 'GET');
    let n = 0;
    for (const c of [
      ...crossTenantMatrix(resources, owners),
      ...crossTenantMatrix(reads, readers),
    ]) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe((resources.length + reads.length) * 2);
  });

  it('an organization B member cannot own an organization A risk (422), and rows are hidden by RLS', async () => {
    const p = await mkProject();
    const r = await mkRisk(p.id);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.risk.findMany({ where: { id: r.id } }),
      {
        db: h.db,
      },
    );
    expect(seen).toEqual([]);
    expectNotFound(await h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id).get(`risks/${r.id}`));
  });
});
