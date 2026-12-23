import 'reflect-metadata';
import { withTenant } from '@plan/database';
import { crossTenantMatrix, expectUnauthorized, type MatrixResource } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../../sprints/planning.test-support.js';
import type { BulkResultDto } from './task-bulk.service.js';

// Bulk edit against the real module stack and PostgreSQL (RLS, triggers, grants).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, mkTask, audit } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const emp = () => as('employee');

interface TaskView {
  id: string;
  version: number;
  status: string;
  priority: string;
  tags: string[];
  dueDate: string | null;
  assignees: { membershipId: string }[];
}
const getTask = async (id: string): Promise<TaskView> => {
  const res = await as('owner').get<TaskView>(`tasks/${id}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const items = (...ts: { id: string; version: number }[]) =>
  ts.map((t) => ({ id: t.id, expectedVersion: t.version }));

describe('401 / 400 / 404', () => {
  it('needs a token', async () => {
    expectUnauthorized(
      await h.api.anonymous(A()).request('POST', `projects/${uuid0}/tasks/bulk`, { body: {} }),
    );
  });

  it('rejects malformed ids (400) and bad bodies (422), 404 for an unknown project', async () => {
    const o = as('owner');
    await expectErr(
      await o.post('projects/nope/tasks/bulk', {
        items: [{ id: uuid0, expectedVersion: 1 }],
        changes: { priority: 'low' },
      }),
      400,
      'INVALID_ID',
    );
    const bad = [
      {},
      { items: [], changes: { priority: 'low' } },
      { items: [{ id: uuid0, expectedVersion: 1 }], changes: {} },
      { items: [{ id: uuid0, expectedVersion: 1 }], changes: { title: 'x' } },
      { items: [{ id: uuid0, expectedVersion: 1 }], changes: { priority: 'urgent-ish' } },
      {
        items: [
          { id: uuid0, expectedVersion: 1 },
          { id: uuid0, expectedVersion: 1 },
        ],
        changes: { priority: 'low' },
      },
      {
        items: Array.from({ length: 101 }, (_, i) => ({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          expectedVersion: 1,
        })),
        changes: { priority: 'low' },
      },
    ];
    for (const b of bad) {
      const res = await o.post(`projects/${uuid0}/tasks/bulk`, b);
      expect(res.status, JSON.stringify(b)).toBe(422);
    }
    await expectErr(
      await o.post(`projects/${uuid0}/tasks/bulk`, {
        items: [{ id: uuid0, expectedVersion: 1 }],
        changes: { priority: 'low' },
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('changes', () => {
  it('sets priority, dates and labels on every task, one audit row each plus one for the batch', async () => {
    const p = await mkProject();
    const t1 = await mkTask(p.id, { tags: ['ops', 'Keep'] });
    const t2 = await mkTask(p.id);
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(t1, t2),
      changes: {
        priority: 'urgent',
        dueDate: '2027-01-20',
        addTags: ['Launch', 'keep'],
        removeTags: ['OPS'],
      },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ succeeded: 2, failed: 0 });
    for (const r of res.body.results) {
      expect(r.ok).toBe(true);
      expect(r.version).toBe(2);
      expect(r.applied).toContain('priority');
    }
    const one = await getTask(t1.id);
    expect(one).toMatchObject({ priority: 'urgent', dueDate: '2027-01-20', version: 2 });
    expect(one.tags).toEqual(['Keep', 'Launch']);
    expect((await getTask(t2.id)).tags).toEqual(['Launch', 'keep']);

    const rows = await audit(A(), 'task.bulk_update');
    const mine = rows.filter((r) => r.resourceId === p.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.summary).toMatchObject({ requested: 2, succeeded: 2, failed: 0 });
    const updates = (await audit(A(), 'task.update')).filter(
      (r) => r.resourceId === t1.id || r.resourceId === t2.id,
    );
    expect(updates).toHaveLength(2);
  });

  it('adds, removes and replaces assignees (project members only)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const emId = h.fx.orgA.memberships.employee.id;
    const leadId = h.fx.orgA.memberships.team_lead.id;
    let v = t.version;
    const post = async (changes: Record<string, unknown>) => {
      const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
        items: [{ id: t.id, expectedVersion: v }],
        changes,
      });
      expect(res.status, res.text).toBe(200);
      v = res.body.results[0]?.version ?? v;
      return res.body;
    };
    await post({ assignees: { mode: 'add', membershipIds: [emId] } });
    expect((await getTask(t.id)).assignees.map((a) => a.membershipId)).toEqual([emId]);
    await post({ assignees: { mode: 'add', membershipIds: [leadId] } });
    expect((await getTask(t.id)).assignees.map((a) => a.membershipId).sort()).toEqual(
      [emId, leadId].sort(),
    );
    await post({ assignees: { mode: 'remove', membershipIds: [emId] } });
    expect((await getTask(t.id)).assignees.map((a) => a.membershipId)).toEqual([leadId]);
    await post({ assignees: { mode: 'set', membershipIds: [emId] } });
    expect((await getTask(t.id)).assignees.map((a) => a.membershipId)).toEqual([emId]);
    const stranger = h.fx.orgA.memberships.marketing_manager?.id ?? uuid0;
    const out = await post({ assignees: { mode: 'add', membershipIds: [stranger] } });
    expect(out.results[0]).toMatchObject({ ok: false, error: { status: 422 } });
  });

  it('moves every task through the state machine and reports the ones that cannot move', async () => {
    const p = await mkProject();
    const emId = h.fx.orgA.memberships.employee.id;
    const a = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [emId] });
    const b = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [emId] });
    const done = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [emId] });
    await k.setStatus(done.id, 'completed');
    const fresh = await getTask(done.id);
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: [...items(a, b), { id: done.id, expectedVersion: fresh.version }],
      changes: { status: 'in_progress' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.succeeded).toBe(2);
    expect(res.body.failed).toBe(1);
    expect(res.body.results.find((r) => r.id === done.id)?.error?.status).toBeGreaterThanOrEqual(
      400,
    );
    expect((await getTask(a.id)).status).toBe('in_progress');
    expect((await getTask(b.id)).status).toBe('in_progress');
    expect((await getTask(done.id)).status).toBe('completed');
  });

  it('hands work in with one note, and completes it in one move with its review on the way', async () => {
    const p = await mkProject();
    const mine = h.fx.orgA.memberships.project_manager.id;
    const a = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [mine] });
    const b = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [mine] });
    const waiting = await mkTask(p.id, { status: 'todo' });
    const bulk = async (changes: Record<string, unknown>, ...ids: string[]) => {
      const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
        items: items(...(await Promise.all(ids.map(getTask)))),
        changes,
      });
      expect(res.status, res.text).toBe(200);
      return res.body;
    };
    await bulk({ status: 'in_progress' }, a.id, b.id);

    // Without a word about the work it is not handed in, and nothing moves.
    const silent = await bulk({ status: 'submitted' }, a.id);
    expect(silent.results[0]).toMatchObject({
      ok: false,
      applied: [],
      error: { status: 422, code: 'TASK_DELIVERABLE_REQUIRED' },
    });

    const sent = await bulk({ status: 'submitted', reason: 'All done' }, a.id, b.id, waiting.id);
    expect(sent).toMatchObject({ succeeded: 2, failed: 1 });
    expect(sent.results[2]?.error?.code).toBe('TASK_TRANSITION_ILLEGAL');
    const handedIn = await getTask(a.id);
    expect(handedIn.status).toBe('submitted');
    expect(sent.results[0]?.version).toBe(handedIn.version);
    const flow = await as('owner').get<{ submissions: { note: string | null }[] }>(
      `tasks/${a.id}/workflow`,
    );
    expect(flow.body.submissions.map((s) => s.note)).toEqual(['All done']);

    const finished = await bulk({ status: 'completed' }, a.id, b.id, waiting.id);
    expect(finished).toMatchObject({ succeeded: 2, failed: 1 });
    const complete = await getTask(b.id);
    expect(complete.status).toBe('completed');
    expect(finished.results[1]?.version).toBe(complete.version);
    expect((await getTask(waiting.id)).status).toBe('todo');
  });

  it('does not complete the own work of an employee, nor start its review', async () => {
    const p = await mkProject();
    const emId = h.fx.orgA.memberships.employee.id;
    const t = await mkTask(p.id, { status: 'todo', assigneeMembershipIds: [emId] });
    for (const changes of [{ status: 'in_progress' }, { status: 'submitted', reason: 'Done' }]) {
      const res = await emp().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
        items: items(await getTask(t.id)),
        changes,
      });
      expect(res.body, res.text).toMatchObject({ succeeded: 1, failed: 0 });
    }
    const res = await emp().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(await getTask(t.id)),
      changes: { status: 'completed' },
    });
    expect(res.body.results[0]).toMatchObject({ ok: false, error: { status: 403 } });
    expect((await getTask(t.id)).status).toBe('submitted');
  });

  it('a stale version fails only that task', async () => {
    const p = await mkProject();
    const t1 = await mkTask(p.id);
    const t2 = await mkTask(p.id);
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: [
        { id: t1.id, expectedVersion: 1 },
        { id: t2.id, expectedVersion: 7 },
      ],
      changes: { priority: 'high' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[0]).toMatchObject({ ok: true });
    expect(res.body.results[1]).toMatchObject({
      ok: false,
      error: { status: 409, code: 'STALE_VERSION' },
    });
    expect((await getTask(t2.id)).priority).not.toBe('high');
  });

  it('a task of another project is not found, and nothing is changed', async () => {
    const p = await mkProject();
    const q = await mkProject();
    const mine = await mkTask(p.id);
    const other = await mkTask(q.id);
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(mine, other),
      changes: { priority: 'low' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[1]).toMatchObject({ ok: false, error: { status: 404 } });
    expect((await getTask(other.id)).priority).toBe('normal');
  });

  it('an archived project refuses the whole batch task by task', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await k.archive(p.id);
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(t),
      changes: { priority: 'high' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[0]).toMatchObject({
      ok: false,
      error: { status: 409, code: 'PROJECT_ARCHIVED' },
    });
  });
});

describe('permissions', () => {
  it('an employee changes only the tasks they take part in; the rest are refused one by one', async () => {
    const p = await mkProject();
    const emId = h.fx.orgA.memberships.employee.id;
    const mine = await mkTask(p.id, { assigneeMembershipIds: [emId] });
    const notMine = await mkTask(p.id);
    const res = await emp().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(mine, notMine),
      changes: { priority: 'high' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[0]).toMatchObject({ ok: true });
    expect(res.body.results[1]).toMatchObject({ ok: false, error: { status: 403 } });
    expect((await getTask(notMine.id)).priority).toBe('normal');
  });

  it('assigning needs task.assign even in a bulk edit', async () => {
    const p = await mkProject();
    const emId = h.fx.orgA.memberships.employee.id;
    const mine = await mkTask(p.id, { assigneeMembershipIds: [emId] });
    const res = await emp().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(mine),
      changes: { assignees: { mode: 'set', membershipIds: [] } },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[0]).toMatchObject({ ok: false, error: { status: 403 } });
    expect((await getTask(mine.id)).assignees).toHaveLength(1);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[];
  let taskB: { id: string; version: number };
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    taskB = await mkTask(bp.id, {}, h.api.as(orgB.users.owner, orgB.id));
    resources = [
      {
        name: 'bulk edit',
        orgId: orgB.id,
        path: `projects/${bp.id}/tasks/bulk`,
        method: 'POST',
        body: { items: items(taskB), changes: { priority: 'urgent' } },
      },
    ];
  });

  it('org A actors can neither reach org B projects nor change org B tasks', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('an org B task id inside an org A project batch is not found, and stays unchanged', async () => {
    const p = await mkProject();
    const res = await pm().post<BulkResultDto>(`projects/${p.id}/tasks/bulk`, {
      items: items(taskB),
      changes: { priority: 'low' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.results[0]).toMatchObject({ ok: false, error: { status: 404 } });
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.task.findFirst({ where: { id: taskB.id } }),
      { db: h.db },
    );
    expect(seen?.priority).toBe('normal');
    expect(seen?.version).toBe(taskB.version);
  });
});
