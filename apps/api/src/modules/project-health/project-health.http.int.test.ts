import 'reflect-metadata';
import { withTenant } from '@plan/database';
import { crossTenantMatrix, expectUnauthorized, type MatrixResource } from '@plan/testing';
import { withSystem } from '@plan/database';
import { moveProject } from '../../testing/move-project.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { ProjectHealthDto } from './project-health.service.js';

// Project health and its manual override against the real module stack and PostgreSQL (RLS, constraints, grants).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, mkTask, setStatus, audit } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const emp = () => as('employee');

/** An active project: only Active projects carry a calculated health. */
async function activeProject() {
  const p = await mkProject();
  const res = await moveProject(as('owner'), p.id, 'active');
  expect(res.status, res.text).toBe(200);
  return p;
}

const health = async (id: string, api = pm()): Promise<ProjectHealthDto> => {
  const res = await api.get<ProjectHealthDto>(`projects/${id}/health`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};

describe('401 / 400 / 404', () => {
  it('needs a token', async () => {
    for (const [method, path] of [
      ['GET', `projects/${uuid0}/health`],
      ['PUT', `projects/${uuid0}/health/override`],
      ['DELETE', `projects/${uuid0}/health/override?expectedVersion=1`],
    ] as const)
      expectUnauthorized(
        await h.api
          .anonymous(A())
          .request(method, path, { body: method === 'PUT' ? {} : undefined }),
      );
  });

  it('rejects malformed ids (400) and bad bodies (422), 404 for an unknown project', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/health'), 400, 'INVALID_ID');
    for (const b of [
      {},
      { value: 'at_risk', expectedVersion: 1 },
      { value: 'at_risk', reason: '  ', expectedVersion: 1 },
      { value: 'fine', reason: 'x', expectedVersion: 1 },
      { value: 'at_risk', reason: 'x' },
      { value: 'at_risk', reason: 'x', expectedVersion: 1, extra: true },
    ]) {
      const res = await o.put(`projects/${uuid0}/health/override`, b);
      expect(res.status, JSON.stringify(b)).toBe(422);
    }
    const bad = await o.delete(`projects/${uuid0}/health/override`);
    expect(bad.status).toBe(422);
    await expectErr(await o.get(`projects/${uuid0}/health`), 404, 'NOT_FOUND');
    await expectErr(
      await o.put(`projects/${uuid0}/health/override`, {
        value: 'at_risk',
        reason: 'x',
        expectedVersion: 1,
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('calculated health', () => {
  it('is on track for a clean Active project and absent for a Draft', async () => {
    const draft = await mkProject();
    expect((await health(draft.id)).calculated).toEqual({ value: null, reasons: [] });
    const p = await activeProject();
    const h1 = await health(p.id);
    expect(h1).toMatchObject({
      calculated: { value: 'on_track', reasons: [] },
      override: null,
      effective: 'on_track',
      canOverride: true,
    });
  });

  it('turns at risk for an overdue milestone and says why', async () => {
    const p = await activeProject();
    const ms = await pm().post(`projects/${p.id}/milestones`, {
      name: 'Design sign-off',
      dueDate: '2026-12-01',
    });
    expect(ms.status, ms.text).toBe(201);
    expect(await health(p.id)).toMatchObject({
      calculated: { value: 'at_risk', reasons: ['overdue_milestones'] },
      effective: 'at_risk',
    });
  });
});

describe('overdue counts (VIDEO-12)', () => {
  it('counts open tasks past their due date, also on a Draft project (the RAYAN shape)', async () => {
    const p = await mkProject(); // Draft, like RAYAN
    const due = async (dueDate: string, status?: string) => {
      const t = await mkTask(p.id, { title: `T ${dueDate}` });
      await withSystem(
        (tx) =>
          tx.$executeRaw`UPDATE "tasks" SET "due_date" = ${dueDate}::date WHERE "id" = ${t.id}::uuid`,
        { db: h.systemDb, context: { orgId: A() } },
      );
      if (status) await setStatus(t.id, status);
    };
    await due('2026-12-15');
    await due('2026-12-16');
    await due('2026-12-18');
    await due('2026-12-10', 'completed');
    await due('2099-01-01');
    expect(await health(p.id)).toMatchObject({ overdueTasks: 3, overdueMilestones: 0 });
  });
});

describe('override', () => {
  it('replaces the calculated value with a reason, the actor and the time, and can be reset', async () => {
    const p = await activeProject();
    const res = await pm().put<ProjectHealthDto>(`projects/${p.id}/health/override`, {
      value: 'off_track',
      reason: 'The client froze the scope',
      expectedVersion: (await health(p.id)).version,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      calculated: { value: 'on_track' },
      effective: 'off_track',
      override: {
        value: 'off_track',
        reason: 'The client froze the scope',
        by: { membershipId: h.fx.orgA.memberships.project_manager.id },
      },
    });
    expect(Date.parse(res.body.override?.at ?? '')).toBeGreaterThan(0);
    expect(res.body.override?.by.displayName).toBeTruthy();

    const rows = (await audit(A(), 'project.health_override')).filter((r) => r.resourceId === p.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.summary).toMatchObject({
      after: { health: 'off_track' },
      reason: 'The client froze the scope',
    });
    expect(rows[0]?.actorUserId).toBe(h.fx.orgA.users.project_manager.id);

    // everyone who sees the project sees the override
    expect(await health(p.id, emp())).toMatchObject({
      effective: 'off_track',
      canOverride: false,
    });

    const reset = await pm().delete<ProjectHealthDto>(
      `projects/${p.id}/health/override?expectedVersion=${res.body.version}`,
    );
    expect(reset.status, reset.text).toBe(200);
    expect(reset.body).toMatchObject({ override: null, effective: 'on_track' });
    const resets = (await audit(A(), 'project.health_reset')).filter((r) => r.resourceId === p.id);
    expect(resets).toHaveLength(1);
    expect(resets[0]?.summary).toMatchObject({ before: { reason: 'The client froze the scope' } });
  });

  it('a second override replaces the first one, and the reset of nothing changes nothing', async () => {
    const p = await activeProject();
    let v = (await health(p.id)).version;
    const set = async (value: string) => {
      const r = await pm().put<ProjectHealthDto>(`projects/${p.id}/health/override`, {
        value,
        reason: `Because ${value}`,
        expectedVersion: v,
      });
      expect(r.status, r.text).toBe(200);
      v = r.body.version;
      return r.body;
    };
    await set('at_risk');
    expect((await set('on_track')).override).toMatchObject({
      value: 'on_track',
      reason: 'Because on_track',
    });
    const reset = await pm().delete<ProjectHealthDto>(
      `projects/${p.id}/health/override?expectedVersion=${v}`,
    );
    expect(reset.status).toBe(200);
    const again = await pm().delete<ProjectHealthDto>(
      `projects/${p.id}/health/override?expectedVersion=${reset.body.version}`,
    );
    expect(again.status, again.text).toBe(200);
    expect(again.body.version).toBe(reset.body.version);
  });

  it('is refused on a stale version, without the permission and on an archived project', async () => {
    const p = await activeProject();
    const v = (await health(p.id)).version;
    await expectErr(
      await pm().put(`projects/${p.id}/health/override`, {
        value: 'at_risk',
        reason: 'x',
        expectedVersion: v + 5,
      }),
      409,
      'STALE_VERSION',
    );
    const denied = await emp().put(`projects/${p.id}/health/override`, {
      value: 'at_risk',
      reason: 'x',
      expectedVersion: v,
    });
    expect(denied.status, denied.text).toBe(403);
    expect(
      (await emp().delete(`projects/${p.id}/health/override?expectedVersion=${v}`)).status,
    ).toBe(403);
    expect((await health(p.id)).override).toBeNull();
    await k.archive(p.id);
    const fresh = (await health(p.id)).version;
    await expectErr(
      await pm().put(`projects/${p.id}/health/override`, {
        value: 'at_risk',
        reason: 'x',
        expectedVersion: fresh,
      }),
      409,
      'PROJECT_ARCHIVED',
    );
    expect((await health(p.id)).canOverride).toBe(false);
  });

  it('the database refuses an override without a reason or an actor', async () => {
    const p = await activeProject();
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.$executeRaw`UPDATE projects SET health_override = 'at_risk' WHERE id = ${p.id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow();
  });

  it('the executive dashboard counts an overridden project by its override', async () => {
    const p = await activeProject();
    const dash = async () =>
      (
        await as('owner').get<{ projects: { id: string; health: string | null }[] }>(
          `dashboards/executive?projectId=${p.id}`,
        )
      ).body.projects.find((r) => r.id === p.id)?.health;
    expect(await dash()).toBe('on_track');
    const v = (await health(p.id)).version;
    const res = await pm().put(`projects/${p.id}/health/override`, {
      value: 'off_track',
      reason: 'Escalated by the sponsor',
      expectedVersion: v,
    });
    expect(res.status, res.text).toBe(200);
    expect(await dash()).toBe('at_risk');
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[];
  let projectB: string;
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    projectB = bp.id;
    const owner = h.api.as(orgB.users.owner, orgB.id);
    expect((await moveProject(owner, bp.id, 'active')).status).toBe(200);
    const v = (await owner.get<ProjectHealthDto>(`projects/${bp.id}/health`)).body.version;
    resources = [
      { name: 'health read', orgId: orgB.id, path: `projects/${bp.id}/health` },
      {
        name: 'health override',
        orgId: orgB.id,
        path: `projects/${bp.id}/health/override`,
        method: 'PUT',
        body: { value: 'off_track', reason: 'x', expectedVersion: v },
      },
      {
        name: 'health reset',
        orgId: orgB.id,
        path: `projects/${bp.id}/health/override?expectedVersion=${v}`,
        method: 'DELETE',
      },
    ];
  });

  it('org A actors can neither read nor change the health of an org B project', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS keeps the override columns of org B out of org A, and the other tenant is unchanged', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.project.findMany({ where: { id: projectB } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const own = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.project.findFirst({ where: { id: projectB } }),
      { db: h.db },
    );
    expect(own?.healthOverride).toBeNull();
  });
});
