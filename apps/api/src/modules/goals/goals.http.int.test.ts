import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { ActingClient, UserHandle } from '@plan/testing';
import { expectForbidden, expectNotFound, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { err, uuid0 } from '../sprints/planning.test-support.js';
import type { ObjectiveDetailDto, ObjectiveDto } from './goals.service.js';

// Task 3.13: goals / OKRs against the real module stack and PostgreSQL (RLS, checks, grants).

let h: OrgAccessHarness;
let orgId: string;
let d1: string;
let d2: string;
let owner: ActingClient;
let exec: ActingClient;
let dm1: ActingClient;
let dm2: ActingClient;
let emp: ActingClient;
let nobody: ActingClient;
let ownerMembership: string;
let empMembership: string;
let dm1Membership: string;
let other: ActingClient;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('Goals');
  orgId = t.org.id;
  d1 = (await h.factories.department(orgId, { name: 'D1' })).id;
  d2 = (await h.factories.department(orgId, { name: 'D2' })).id;
  const api = (u: { user: UserHandle }): ActingClient => h.api.as(u.user, orgId);
  owner = h.api.as(t.owner.user, orgId);
  ownerMembership = t.owner.membership.id;
  exec = api(await t.addMember('executive'));
  const dm1m = await t.addMember('department_manager', { scope: { type: 'department', id: d1 } });
  dm1 = api(dm1m);
  dm1Membership = dm1m.membership.id;
  dm2 = api(await t.addMember('department_manager', { scope: { type: 'department', id: d2 } }));
  const em = await t.addMember('employee');
  emp = api(em);
  empMembership = em.membership.id;
  nobody = api(await t.addMember('publisher'));
  const o2 = await h.freshOrg('GoalsOther');
  other = h.api.as(o2.owner.user, o2.org.id);
});
afterAll(async () => {
  await h?.close();
});

const period = { periodStart: '2027-01-01', periodEnd: '2027-03-31' };
async function mkObjective(
  over: Record<string, unknown> = {},
  api: ActingClient = owner,
): Promise<ObjectiveDetailDto> {
  const res = await api.post<ObjectiveDetailDto>('goals/objectives', {
    title: 'Grow the studio',
    ...period,
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function mkKr(objectiveId: string, over: Record<string, unknown> = {}, api = owner) {
  const res = await api.post<{ id: string; version: number; progress: string }>(
    `goals/objectives/${objectiveId}/key-results`,
    { title: 'Leads', targetValue: 100, ...over },
  );
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function expectCode(
  res: { status: number; body: unknown; text: string },
  s: number,
  c: string,
) {
  expect(res.status, res.text).toBe(s);
  expect(err(res).code, res.text).toBe(c);
}

describe('401 / 403 / 400 / 404', () => {
  it.each([
    ['GET', 'goals/objectives'],
    ['POST', 'goals/objectives'],
    ['GET', `goals/objectives/${uuid0}`],
    ['POST', `goals/key-results/${uuid0}/check-ins`],
  ])('%s /%s without a token is 401', async (method, path) => {
    await expectUnauthorized(
      await h.api
        .anonymous(orgId)
        .request(method, path, { body: method === 'POST' ? {} : undefined }),
    );
  });

  it('a member without goal permissions is 403 everywhere', async () => {
    await expectForbidden(await emp.get('goals/objectives'));
    await expectForbidden(await nobody.get('goals/objectives'));
    await expectForbidden(await nobody.post('goals/objectives', { title: 'x', ...period }));
  });

  it('a reader without goal.manage cannot create or edit', async () => {
    await expectForbidden(
      await dm1.post('goals/objectives', { title: 'x', ...period, departmentId: d1 }),
    );
    const o = await mkObjective({ departmentId: d1 });
    await expectForbidden(
      await dm1.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, title: 'y' }),
    );
    await expectForbidden(
      await dm1.post(`goals/objectives/${o.id}/key-results`, { title: 'k', targetValue: 5 }),
    );
  });

  it('malformed ids are 400, unknown ids 404, bad bodies 422', async () => {
    await expectCode(await owner.get('goals/objectives/nope'), 400, 'INVALID_ID');
    await expectNotFound(await owner.get(`goals/objectives/${uuid0}`));
    await expectNotFound(await owner.post(`goals/key-results/${uuid0}/check-ins`, { value: 1 }));
    const bad = await owner.post('goals/objectives', {
      title: 'x',
      periodStart: '2027-02-01',
      periodEnd: '2027-01-01',
    });
    expect(bad.status).toBe(422);
  });
});

describe('objectives', () => {
  it('creates, audits, defaults the owner to the caller and rolls progress up from key results', async () => {
    const o = await mkObjective();
    expect(o).toMatchObject({
      status: 'draft',
      progress: null,
      keyResultCount: 0,
      canManage: true,
      version: 1,
    });
    const k1 = await mkKr(o.id, { targetValue: 100 });
    await mkKr(o.id, { title: 'NPS', startValue: 0, targetValue: 10 });
    const act = await owner.patch<ObjectiveDetailDto>(`goals/objectives/${o.id}`, {
      expectedVersion: 1,
      status: 'active',
    });
    expect(act.status, act.text).toBe(200);
    const ci = await owner.post<{ keyResult: { progress: string; currentValue: string } }>(
      `goals/key-results/${k1.id}/check-ins`,
      { value: 50, confidence: 'at_risk', note: 'slow start' },
    );
    expect(ci.status, ci.text).toBe(201);
    expect(ci.body.keyResult).toMatchObject({ progress: '0.5000', currentValue: '50.0000' });
    const got = await owner.get<ObjectiveDetailDto>(`goals/objectives/${o.id}`);
    expect(got.body.progress).toBe('0.2500'); // (0.5 + 0) / 2
    expect(got.body.confidence).toBe('at_risk');
    const log = await withSystem((tx) => tx.auditLog.findMany({ where: { resourceId: o.id } }), {
      db: h.systemDb,
      context: { orgId },
    });
    expect(log.map((l) => l.operation)).toContain('objective.create');
  });

  it('refuses activation without key results, stale versions and invalid references', async () => {
    const o = await mkObjective();
    await expectCode(
      await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, status: 'active' }),
      422,
      'OBJECTIVE_NEEDS_KEY_RESULT',
    );
    expect(
      (await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, title: 'a' })).status,
    ).toBe(200);
    await expectCode(
      await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, title: 'b' }),
      409,
      'STALE_VERSION',
    );
    await expectCode(
      await owner.post('goals/objectives', { title: 'x', ...period, ownerMembershipId: uuid0 }),
      422,
      'REFERENCE_INVALID',
    );
    await expectCode(
      await owner.post('goals/objectives', { title: 'x', ...period, departmentId: uuid0 }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('a goal without key results is measured from its linked projects, and can be activated', async () => {
    const project = (code: string) =>
      owner.post<{ id: string }>('projects', {
        title: `Goal project ${code}`,
        ownerMembershipId: ownerMembership,
        code,
        startDate: '2027-01-01',
        targetDate: '2027-03-31',
      });
    const [a, b] = [await project('GOLA'), await project('GOLB')];
    expect(a.status, a.text).toBe(201);
    expect(b.status, b.text).toBe(201);
    for (const title of ['One', 'Two']) {
      const task = await owner.post(`projects/${a.body.id}/tasks`, { title });
      expect(task.status, task.text).toBe(201);
    }
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE "tasks" SET "status" = 'completed'::task_status WHERE "project_id" = ${a.body.id}::uuid AND "title" = 'One'`,
      { db: h.systemDb, context: { orgId } },
    );

    const o = await mkObjective({ projectIds: [a.body.id] });
    expect(o.projects.map((p) => p.code)).toEqual(['GOLA']);
    expect(o.progressSource).toBe('projects');
    expect(Number(o.progress)).toBe(0.5);

    const active = await owner.patch<ObjectiveDto>(`goals/objectives/${o.id}`, {
      status: 'active',
      expectedVersion: o.version,
    });
    expect(active.status, active.text).toBe(200);

    // Replacing the list drops the old link; an unknown project is refused.
    const moved = await owner.patch<ObjectiveDto>(`goals/objectives/${o.id}`, {
      projectIds: [b.body.id],
      expectedVersion: active.body.version,
    });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.projects.map((p) => p.code)).toEqual(['GOLB']);
    await expectCode(
      await owner.post('goals/objectives', { title: 'x', ...period, projectIds: [uuid0] }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('nests objectives and rejects cycles', async () => {
    const a = await mkObjective({ title: 'A' });
    const b = await mkObjective({ title: 'B', parentObjectiveId: a.id });
    const c = await mkObjective({ title: 'C', parentObjectiveId: b.id });
    await expectCode(
      await owner.patch(`goals/objectives/${a.id}`, {
        expectedVersion: a.version,
        parentObjectiveId: c.id,
      }),
      422,
      'OBJECTIVE_CYCLE',
    );
    const detail = await owner.get<ObjectiveDetailDto>(`goals/objectives/${a.id}`);
    expect(detail.body.children.map((x) => x.id)).toEqual([b.id]);
  });

  it('a closed objective is frozen', async () => {
    const o = await mkObjective();
    const kr = await mkKr(o.id);
    const closed = await owner.patch<ObjectiveDetailDto>(`goals/objectives/${o.id}`, {
      expectedVersion: 1,
      status: 'closed',
    });
    expect(closed.status, closed.text).toBe(200);
    await expectCode(
      await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 2, title: 'z' }),
      409,
      'OBJECTIVE_CLOSED',
    );
    await expectCode(
      await owner.post(`goals/objectives/${o.id}/key-results`, { title: 'k', targetValue: 3 }),
      409,
      'OBJECTIVE_CLOSED',
    );
    await expectCode(
      await owner.post(`goals/key-results/${kr.id}/check-ins`, { value: 1 }),
      409,
      'OBJECTIVE_NOT_ACTIVE',
    );
  });
});

describe('key results and check-ins', () => {
  it('rejects a target equal to the start and lists check-ins newest first', async () => {
    const o = await mkObjective();
    await expectCode(
      await owner.post(`goals/objectives/${o.id}/key-results`, {
        title: 'k',
        startValue: 5,
        targetValue: 5,
      }),
      422,
      'VALIDATION_FAILED',
    );
    const kr = await mkKr(o.id);
    await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, status: 'active' });
    for (const v of [10, 20, 30])
      expect((await owner.post(`goals/key-results/${kr.id}/check-ins`, { value: v })).status).toBe(
        201,
      );
    const list = await owner.get<{ items: { value: string }[] }>(
      `goals/key-results/${kr.id}/check-ins`,
    );
    expect(list.body.items.map((i) => i.value)).toEqual(['30.0000', '20.0000', '10.0000']);
  });

  it('the key result owner may check in with goal.read alone; other readers may not', async () => {
    const o = await mkObjective({ departmentId: d1 });
    const kr = await mkKr(o.id, { ownerMembershipId: dm1Membership });
    await owner.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, status: 'active' });
    const mine = await dm1.post(`goals/key-results/${kr.id}/check-ins`, { value: 7 });
    expect(mine.status, mine.text).toBe(201);
    const kr2 = await mkKr(o.id, { title: 'Other', ownerMembershipId: empMembership });
    await expectForbidden(await dm1.post(`goals/key-results/${kr2.id}/check-ins`, { value: 1 }));
  });
});

describe('permission filters and tenant isolation', () => {
  it('lists only the objectives of the departments the caller may read', async () => {
    const a = await mkObjective({ title: 'Dept one goal', departmentId: d1 });
    const b = await mkObjective({ title: 'Dept two goal', departmentId: d2 });
    const c = await mkObjective({ title: 'Company goal' });
    const ids = async (api: ActingClient, q = '') =>
      (await api.get<{ items: ObjectiveDto[] }>(`goals/objectives${q}`)).body.items.map(
        (i) => i.id,
      );
    const all = await ids(owner);
    expect(all).toEqual(expect.arrayContaining([a.id, b.id, c.id]));
    expect(await ids(exec)).toEqual(expect.arrayContaining([a.id, b.id, c.id]));
    const one = await ids(dm1);
    expect(one).toContain(a.id);
    expect(one).not.toContain(b.id);
    expect(one).not.toContain(c.id);
    expect(await ids(dm2)).not.toContain(a.id);
  });

  it('a single record outside the caller scope is a 404, and so are its key results', async () => {
    const b = await mkObjective({ departmentId: d2 });
    const kr = await mkKr(b.id);
    await expectNotFound(await dm1.get(`goals/objectives/${b.id}`));
    await expectNotFound(await dm1.get(`goals/key-results/${kr.id}/check-ins`));
    await expectNotFound(await dm1.post(`goals/key-results/${kr.id}/check-ins`, { value: 1 }));
  });

  it('full-text search never returns what the caller cannot read', async () => {
    await mkObjective({ title: 'Zanzibar expansion', departmentId: d2 });
    const mineOnly = await mkObjective({ title: 'Zanzibar pilot', departmentId: d1 });
    const res = await dm1.get<{ items: ObjectiveDto[] }>('goals/objectives?q=zanzibar');
    expect(res.body.items.map((i) => i.id)).toEqual([mineOnly.id]);
    const all = await owner.get<{ items: ObjectiveDto[] }>('goals/objectives?q=zanzibar');
    expect(all.body.items).toHaveLength(2);
  });

  it('search results are cut after the permission filter: >200 unreadable matches cannot hide a readable one', async () => {
    const word = `crowd${Date.now()}`;
    // 205 objectives of department 2 that match better (the word twice) than the readable one in department 1.
    await withSystem(
      (tx) =>
        tx.$executeRaw`INSERT INTO "objectives" ("organization_id", "title", "description", "owner_membership_id", "department_id", "period_start", "period_end", "created_by_membership_id")
          SELECT ${orgId}::uuid, ${word} || ' ' || ${word} || ' ' || g, ${word}, m."id", ${d2}::uuid, '2027-01-01', '2027-03-31', m."id"
          FROM generate_series(1, 205) g, (SELECT "id" FROM "memberships" WHERE "organization_id" = ${orgId}::uuid LIMIT 1) m`,
      { db: h.systemDb, context: { orgId } },
    );
    const mine = await mkObjective({ title: `${word} readable`, departmentId: d1 });
    const res = await dm1.get<{ items: ObjectiveDto[] }>(`goals/objectives?q=${word}`);
    expect(res.body.items.map((i) => i.id)).toEqual([mine.id]);
    const all = await owner.get<{ items: ObjectiveDto[] }>(`goals/objectives?q=${word}`);
    expect(all.body.items).toHaveLength(200);
  });

  it('another organization sees nothing and cannot touch anything', async () => {
    const o = await mkObjective();
    const kr = await mkKr(o.id);
    await expectNotFound(await other.get(`goals/objectives/${o.id}`));
    await expectNotFound(
      await other.patch(`goals/objectives/${o.id}`, { expectedVersion: 1, title: 'x' }),
    );
    await expectNotFound(await other.post(`goals/key-results/${kr.id}/check-ins`, { value: 1 }));
    expect((await other.get<{ items: ObjectiveDto[] }>('goals/objectives')).body.items).toEqual([]);
    await expectNotFound(
      await other.post(`goals/objectives/${o.id}/key-results`, { title: 'k', targetValue: 3 }),
    );
  });
});
