import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import { expectForbidden, expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import { addDays } from './dashboards.dates.js';
import type { DrilldownDto, ExecutiveDashboardDto } from './dashboards.dto.js';

// Task 2.13: the executive dashboard (spec p.10 metrics, p.4 progress and health) against seeded fixtures, the real
// module stack and PostgreSQL. Every metric is asserted as arithmetic over rows this file inserted.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const today = new Date().toISOString().slice(0, 10);
const d = (n: number): string => addDays(today, n);
const at = (day: string, time = '12:00:00.000'): Date => new Date(`${day}T${time}Z`);
const uuid0 = '00000000-0000-4000-8000-000000000000';
let seq = 0;

interface Person {
  user: Awaited<ReturnType<TestOrg['addMember']>>['user'];
  membershipId: string;
}
interface World {
  t: TestOrg;
  orgId: string;
  exec: ActingClient;
  owner: ActingClient;
  pm: ActingClient;
  employee: ActingClient;
  deptManager: ActingClient;
  pmMember: Person;
  d1: string;
  d2: string;
  sys: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  project(over?: Record<string, unknown>): Promise<{ id: string; code: string }>;
  setStatus(table: 'projects' | 'tasks', id: string, status: string): Promise<void>;
  task(
    projectId: string,
    over?: Record<string, unknown>,
    status?: string,
  ): Promise<{ id: string; code: string }>;
  history(taskId: string, projectId: string, when: Date): Promise<void>;
}

async function world(label: string): Promise<World> {
  const t = await h.freshOrg(label);
  const orgId = t.org.id;
  const d1 = (await h.factories.department(orgId, { name: 'D1' })).id;
  const d2 = (await h.factories.department(orgId, { name: 'D2' })).id;
  const mk = async (role: string, options?: Parameters<TestOrg['addMember']>[1]) => {
    const m = await t.addMember(role, options);
    return { user: m.user, membershipId: m.membership.id };
  };
  const pmMember = await mk('project_manager');
  const exec = await mk('executive');
  const emp = await mk('employee');
  const dm = await mk('department_manager', { scope: { type: 'department', id: d1 } });
  const api = (p: Person): ActingClient => h.api.as(p.user, orgId);
  const sys: World['sys'] = (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } });
  const owner = h.api.as(t.owner.user, orgId);

  const project: World['project'] = async (over = {}) => {
    const code = `D${String(++seq).padStart(3, '0')}`;
    const res = await owner.post<{ id: string; code: string }>('projects', {
      title: `Project ${code}`,
      code,
      ownerMembershipId: pmMember.membershipId,
      startDate: d(-60),
      targetDate: d(60),
      currency: 'EGP',
      budget: '1000.00',
      departmentId: d1,
      // readers see only the projects they are in; the department manager is on department 1's
      members: [exec, ...((over.departmentId ?? d1) === d1 ? [dm] : [])].map((m) => ({
        membershipId: m.membershipId,
        role: 'viewer',
      })),
      ...over,
    });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };
  const setStatus: World['setStatus'] = (table, id, status) =>
    sys(async (tx) => {
      if (table === 'projects')
        await tx.$executeRaw`UPDATE "projects" SET "status" = ${status}::project_status, "archived_at" = CASE WHEN ${status} = 'archived' THEN now() ELSE NULL END WHERE "id" = ${id}::uuid`;
      else
        await tx.$executeRaw`UPDATE "tasks" SET "status" = ${status}::task_status, "completed_at" = CASE WHEN ${status} = 'completed' THEN now() ELSE NULL END WHERE "id" = ${id}::uuid`;
    });
  const task: World['task'] = async (projectId, over = {}, status = 'todo') => {
    const res = await api(pmMember).post<{ id: string; code: string }>(
      `projects/${projectId}/tasks`,
      { title: 'Task', ...over },
    );
    expect(res.status, res.text).toBe(201);
    await setStatus('tasks', res.body.id, status);
    return res.body;
  };
  const history: World['history'] = (taskId, projectId, when) =>
    sys(async (tx) => {
      await tx.$executeRaw`INSERT INTO "task_status_history" ("organization_id","project_id","task_id","to_status","action","task_version","created_at")
        VALUES (${orgId}::uuid, ${projectId}::uuid, ${taskId}::uuid, 'completed'::task_status, 'approve', 1, ${when})`;
    });
  return {
    t,
    orgId,
    exec: api(exec),
    owner,
    pm: api(pmMember),
    employee: api(emp),
    deptManager: api(dm),
    pmMember,
    d1,
    d2,
    sys,
    project,
    setStatus,
    task,
    history,
  };
}

const get = async (api: ActingClient, query = ''): Promise<ExecutiveDashboardDto> => {
  const res = await api.get<ExecutiveDashboardDto>(`dashboards/executive${query}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const drill = async (api: ActingClient, metric: string, query = ''): Promise<DrilldownDto> => {
  const res = await api.get<DrilldownDto>(`dashboards/executive/drilldown/${metric}${query}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};

describe('access', () => {
  it('rejects anonymous callers and roles without report.read', async () => {
    const w = await world('Access');
    expectUnauthorized(await h.api.anonymous(w.orgId).request('GET', 'dashboards/executive'));
    expectUnauthorized(
      await h.api.anonymous(w.orgId).request('GET', 'dashboards/executive/drilldown/budget'),
    );
    expectForbidden(await w.employee.get('dashboards/executive'));
    expectForbidden(await w.employee.get('dashboards/executive/drilldown/overdue-tasks'));
  });

  it('validates filters (422) and the metric name (400)', async () => {
    const w = await world('Validation');
    for (const q of [
      '?from=2026-13-40',
      '?from=2026-12-10&to=2026-12-01',
      '?from=2024-01-01&to=2026-12-01',
      '?projectId=not-a-uuid',
      '?bogus=1',
    ])
      expect((await w.exec.get(`dashboards/executive${q}`)).status, q).toBe(422);
    expect((await w.exec.get('dashboards/executive/drilldown/nope')).status).toBe(400);
    expect((await w.exec.get('dashboards/executive/drilldown/budget?limit=0')).status).toBe(422);
    expect((await w.exec.get('dashboards/executive/drilldown/budget?limit=101')).status).toBe(422);
    // A project that does not exist (or is not visible) is a 404, never an empty dashboard.
    expect((await w.exec.get(`dashboards/executive?projectId=${uuid0}`)).status).toBe(404);
  });

  it('is an empty dashboard, not an error, when there is nothing to report on', async () => {
    const w = await world('Empty');
    const dash = await get(w.exec);
    expect(dash.visibleProjects).toBe(0);
    expect(dash.metrics.activeProjects).toEqual({ count: 0, atRisk: 0 });
    expect(dash.metrics.overdueTasks.count).toBe(0);
    expect(dash.metrics.completedTasks.count).toBe(0);
    expect(dash.metrics.onTimeDelivery).toEqual({
      onTime: 0,
      denominator: 0,
      sampleSize: 0,
      ratio: null,
    });
    expect(dash.metrics.budget).toEqual({ totals: [], projects: 0 });
    expect(dash.metrics.pendingApprovals).toMatchObject({ available: true, count: 0 });
    expect(dash.metrics.pendingApprovals.oldestAgeDays).toBeNull();
    expect(dash.metrics.workload).toMatchObject({
      assignedMinutes: 0,
      availableMinutes: null,
      utilizationBp: null,
      capacity: 'unavailable',
    });
    expect(dash.metrics.marketing).toEqual({ available: false, reason: 'studio_not_enabled' });
    expect(dash.projects).toEqual([]);
    expect(dash.exceptions).toEqual([]);
    expect(dash.period).toEqual({ from: d(-29), to: today });
    expect(dash.timeZone).toBe('UTC');
  });
});

describe('metrics over a seeded portfolio [p.10, p.4]', () => {
  let w: World;
  let pa: { id: string };
  let pb: { id: string };
  let pc: { id: string };
  let pd: { id: string };
  let pe: { id: string };

  beforeAll(async () => {
    w = await world('Fixture');
    pa = await w.project(); // active, D1, EGP: overdue milestone + blocking risk -> at risk
    pb = await w.project({ currency: 'USD' }); // active: budget threshold -> at risk
    pc = await w.project({ departmentId: w.d2 }); // active, other department, healthy
    pd = await w.project(); // archived: excluded from everything
    pe = await w.project(); // draft: visible, no health
    for (const p of [pa, pb, pc, pd]) await w.setStatus('projects', p.id, 'active');

    // PA tasks. Leaves: t1 done, t2 overdue, t3 due today, t5 unscheduled, t7 done child; t4 cancelled (excluded),
    // t6 is a parent (not a leaf), t8 deleted.
    const assignee = [w.pmMember.membershipId];
    const t1 = await w.task(pa.id, { dueDate: d(-3) }, 'completed');
    await w.task(
      pa.id,
      { dueDate: d(-1), estimateMinutes: 120, assigneeMembershipIds: assignee },
      'in_progress',
    );
    await w.task(
      pa.id,
      { dueDate: today, estimateMinutes: 60, assigneeMembershipIds: assignee },
      'todo',
    );
    await w.task(pa.id, { dueDate: d(-1) }, 'cancelled');
    await w.task(pa.id, {}, 'backlog');
    const t6 = await w.task(pa.id, { dueDate: d(-5) }, 'todo');
    await w.task(pa.id, { parentId: t6.id, dueDate: d(1) }, 'completed');
    const t8 = await w.task(pa.id, { dueDate: d(-1) }, 'todo');
    await w.sys(async (tx) => {
      await tx.$executeRaw`UPDATE "tasks" SET "deleted_at" = now() WHERE "id" = ${t8.id}::uuid`;
    });
    // A draft project's overdue task counts (every non-archived project is in scope); an archived one's never does.
    await w.task(pe.id, { dueDate: d(-1) }, 'todo');
    await w.task(pd.id, { dueDate: d(-9) }, 'todo');

    // Completion events (status history): PC holds the boundary cases.
    await w.history(t1.id, pa.id, at(d(-2)));
    const tc = await w.task(pc.id, {}, 'completed');
    await w.history(tc.id, pc.id, at(d(-3))); // a second completion event of the same task
    await w.history(tc.id, pc.id, at(d(-1)));
    const reopened = await w.task(pc.id, {}, 'in_progress');
    await w.history(reopened.id, pc.id, at(d(-1)));
    for (const when of [
      at(d(-1), '00:00:00.000'),
      at(d(-1), '23:59:59.999'),
      at(today, '00:00:00.000'),
      at(d(-2), '23:59:59.999'),
      at(d(-40)),
    ]) {
      const t = await w.task(pc.id, {}, 'completed');
      await w.history(t.id, pc.id, when);
    }
    const inArchived = await w.task(pd.id, {}, 'completed');
    await w.history(inArchived.id, pd.id, at(d(-1)));

    // Milestones.
    const ms = (projectId: string, name: string, dueDate: string, achievedAt?: Date) =>
      w.sys((tx) =>
        tx.milestone.create({
          data: {
            organizationId: w.orgId,
            projectId,
            name,
            dueDate: new Date(`${dueDate}T00:00:00Z`),
            ...(achievedAt ? { status: 'achieved' as const, achievedAt } : {}),
          },
        }),
      );
    await ms(pa.id, 'Overdue', d(-3));
    await ms(pa.id, 'Upcoming', d(1));
    await ms(pa.id, 'On the day', d(-5), at(d(-5)));
    await ms(pa.id, 'One day late', d(-5), at(d(-4), '00:00:00.000'));
    await ms(pc.id, 'Early', d(-3), at(d(-6)));
    await ms(pc.id, 'Long ago', d(-50), at(d(-40)));
    await ms(pd.id, 'Archived', d(-5), at(d(-5)));

    // Risks: PA has one open blocking risk, one closed blocking risk (does not count) and one non-blocking.
    const risk = (body: Record<string, unknown>) =>
      w.pm.post(`projects/${pa.id}/risks`, {
        title: 'Risk',
        probability: 3,
        impact: 4,
        ownerMembershipId: w.pmMember.membershipId,
        ...body,
      });
    expect((await risk({ isBlocking: true })).status).toBe(201);
    expect((await risk({ isBlocking: true, status: 'closed' })).status).toBe(201);
    expect((await risk({})).status).toBe(201);

    // Budgets: PA 1000.00 + 500.50 planned, 700.10 + 99.90 spent; PB 1000.00 / 850.00 (>= 80%); PC 200.00 / 0.
    const budget = async (projectId: string, lines: [string, string][], spend: string[] = []) => {
      const ids: string[] = [];
      for (const [name, planned] of lines) {
        const res = await w.pm.post<{ lines: { id: string; name: string }[] }>(
          `projects/${projectId}/budget/lines`,
          { name, planned },
        );
        expect(res.status, res.text).toBe(201);
        ids.push(res.body.lines.find((l) => l.name === name)!.id);
      }
      for (const [i, amount] of spend.entries()) {
        const res = await w.pm.post(`budget/lines/${ids[i] ?? ids[0]}/expenses`, { amount });
        expect(res.status, res.text).toBe(201);
      }
    };
    await budget(
      pa.id,
      [
        ['Design', '1000.00'],
        ['Build', '500.50'],
      ],
      ['700.10', '99.90'],
    );
    await budget(pb.id, [['All', '1000.00']], ['850.00']);
    await budget(pc.id, [['All', '200.00']]);
    await budget(pd.id, [['All', '9999.00']], ['9999.00']);

    // Active sprint and change requests of PA (two waiting for a decision, one draft).
    await w.sys(async (tx) => {
      await tx.sprint.create({
        data: {
          organizationId: w.orgId,
          projectId: pa.id,
          name: 'Sprint 1',
          status: 'active',
          startDate: new Date(`${d(-7)}T00:00:00Z`),
          endDate: new Date(`${d(7)}T00:00:00Z`),
          createdByMembershipId: w.pmMember.membershipId,
        },
      });
      for (const [number, status] of [
        [1, 'pending'],
        [2, 'pending'],
        [3, 'draft'],
      ] as const)
        await tx.changeRequest.create({
          data: {
            organizationId: w.orgId,
            projectId: pa.id,
            number,
            title: `CR ${number}`,
            status,
            requestedByMembershipId: w.pmMember.membershipId,
          },
        });
    });

    // Approvals: fresh (1 day), old + escalated + overdue (10 days), overdue (3 days), and one already decided.
    await w.sys(async (tx) => {
      const template = await tx.approvalTemplate.create({
        data: {
          organizationId: w.orgId,
          key: 'purchase',
          name: 'Purchase request',
          resourceType: 'purchase',
        },
      });
      const version = await tx.approvalTemplateVersion.create({
        data: { organizationId: w.orgId, templateId: template.id, version: 1, definition: {} },
      });
      const request = async (
        createdAt: Date,
        status: 'pending' | 'approved',
        step: { dueAt?: Date; escalatedAt?: Date } = {},
      ) => {
        const r = await tx.approvalRequest.create({
          data: {
            organizationId: w.orgId,
            templateId: template.id,
            templateVersionId: version.id,
            templateVersion: 1,
            templateKey: 'purchase',
            resourceType: 'purchase',
            resourceId: randomUUID(),
            resourceRevision: 1,
            submitterMembershipId: w.pmMember.membershipId,
            status,
            definition: {},
            createdAt,
            ...(status === 'pending' ? { currentStepIndex: 0 } : { closedAt: createdAt }),
          },
        });
        await tx.approvalRequestStep.create({
          data: {
            organizationId: w.orgId,
            requestId: r.id,
            stepIndex: 0,
            stepKey: 's1',
            name: 'Manager',
            status: status === 'pending' ? 'active' : 'approved',
            ruleMode: 'all',
            ...step,
          },
        });
      };
      const ago = (days: number): Date => new Date(Date.now() - days * 86_400_000);
      await request(ago(1), 'pending');
      await request(ago(10), 'pending', { dueAt: ago(5), escalatedAt: ago(4) });
      await request(ago(3), 'pending', { dueAt: new Date(Date.now() - 3_600_000) });
      await request(ago(20), 'approved');
    });

    // Archive PD last: an archived project is read-only (task 2.1), so it is filled with data first.
    await w.setStatus('projects', pd.id, 'archived');
  });

  it('counts active projects among the visible, non-archived ones', async () => {
    const dash = await get(w.exec);
    expect(dash.visibleProjects).toBe(4); // PA PB PC PE (PD is archived)
    expect(dash.metrics.activeProjects).toEqual({ count: 3, atRisk: 2 });
    expect((await drill(w.exec, 'active-projects')).total).toBe(3);
    const risky = await drill(w.exec, 'at-risk-projects');
    expect(risky.items.map((i) => i.id).sort()).toEqual([pa.id, pb.id].sort());
  });

  it('counts overdue tasks: open, due before today, not cancelled, not deleted, with a due date', async () => {
    const dash = await get(w.exec);
    // t2 (yesterday), t6 (parent, 5 days ago) and the draft project's task. Not: t3 (due today), t4 (cancelled),
    // t5 (no due date), t7 (done), t8 (deleted), the archived project's task.
    expect(dash.metrics.overdueTasks.count).toBe(3);
    const list = await drill(w.exec, 'overdue-tasks');
    expect(list.total).toBe(3);
    expect(list.items.map((i) => i.ageDays)).toEqual([5, 1, 1]); // oldest due date first
    for (const item of list.items) expect(item.href).toMatch(/^\/tasks\/[0-9a-f-]{36}$/);
  });

  it('counts completed tasks by completion events in the period (UTC day boundaries, once per task)', async () => {
    const dash = await get(w.exec);
    // t1 (-2d), tc (events -3d and -1d: once), the events at -1d 00:00, -1d 23:59:59.999, today 00:00 and
    // -2d 23:59:59.999. Not: reopened, the -40d one, the archived project's task.
    expect(dash.metrics.completedTasks.count).toBe(6);
    const yesterday = await get(w.exec, `?from=${d(-1)}&to=${d(-1)}`);
    expect(yesterday.metrics.completedTasks.count).toBe(3); // tc, 00:00 and 23:59:59.999: [start, next start)
    const wide = await get(w.exec, `?from=${d(-45)}&to=${today}`);
    expect(wide.metrics.completedTasks.count).toBe(7); // + the -40d one
    const list = await drill(w.exec, 'completed-tasks', `?from=${d(-1)}&to=${d(-1)}`);
    expect(list.total).toBe(3);
    expect(list.items).toHaveLength(3);
    const limited = await drill(w.exec, 'completed-tasks', '?limit=2');
    expect(limited.total).toBe(6);
    expect(limited.items).toHaveLength(2);
  });

  it('computes on-time delivery as on-time / completed milestones with the sample size', async () => {
    const dash = await get(w.exec);
    // In the period: On the day (on time), One day late (late), Early (on time). Not: Long ago, Archived.
    expect(dash.metrics.onTimeDelivery).toEqual({
      onTime: 2,
      denominator: 3,
      sampleSize: 3,
      ratio: '0.6667',
    });
    const list = await drill(w.exec, 'on-time-milestones');
    expect(list.total).toBe(3);
    expect(list.items.filter((i) => i.onTime)).toHaveLength(2);
    // Zero denominator: no result, never 0%.
    const none = await get(w.exec, '?from=2020-01-01&to=2020-01-31');
    expect(none.metrics.onTimeDelivery).toEqual({
      onTime: 0,
      denominator: 0,
      sampleSize: 0,
      ratio: null,
    });
  });

  it('counts pending approvals with oldest age, escalated and overdue requests', async () => {
    const dash = await get(w.exec);
    expect(dash.metrics.pendingApprovals).toMatchObject({
      available: true,
      count: 3,
      oldestAgeDays: 10,
      escalated: 1,
      overdue: 2, // the escalated one is also past its due date
    });
    const list = await drill(w.exec, 'pending-approvals');
    expect(list.total).toBe(3);
    expect(list.items.map((i) => i.ageDays)).toEqual([10, 3, 1]);
    expect(list.items.filter((i) => i.escalated)).toHaveLength(1);
    expect(dash.exceptions.filter((e) => e.kind === 'escalated_approval')).toHaveLength(1);
    expect(dash.exceptions.filter((e) => e.kind === 'overdue_approval')).toHaveLength(1);
  });

  it('shows planned, actual and the difference per currency, never mixed', async () => {
    const dash = await get(w.exec);
    expect(dash.metrics.budget.projects).toBe(3); // PA PB PC: the non-archived projects with a budget
    expect(dash.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '1700.50', actual: '800.00', variance: '900.50', projects: 2 },
      { currency: 'USD', planned: '1000.00', actual: '850.00', variance: '150.00', projects: 1 },
    ]);
    const rows = Object.fromEntries(dash.projects.map((p) => [p.id, p.budget]));
    expect(rows[pa.id]).toMatchObject({
      currency: 'EGP',
      planned: '1500.50',
      actual: '800.00',
      variance: '700.50',
      utilization: '0.5332',
      overThreshold: false,
    });
    expect(rows[pb.id]).toMatchObject({
      planned: '1000.00',
      actual: '850.00',
      overThreshold: true,
    });
    const list = await drill(w.exec, 'budget');
    expect(list.items.find((i) => i.projectId === pb.id)?.money).toEqual({
      currency: 'USD',
      planned: '1000.00',
      actual: '850.00',
      variance: '150.00',
    });
  });

  it('reports assigned effort against available time, and zero capacity as unavailable', async () => {
    // Open leaf tasks with an assignee: t2 (120) and t3 (60), both held by the project manager.
    const assigned = { assignedMinutes: 180, assignedTasks: 2, unestimatedTasks: 0 };
    // No work schedule yet: nothing is available, the state is explicit and there is no ratio.
    expect((await get(w.exec)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: 0,
      utilizationBp: null,
      capacity: 'unavailable',
    });
    // Monday-Friday 09:00-17:00 with a 60 minute break (UTC) = 420 minutes a working day, over the 30 day period.
    const sched = await w.owner.post('capacity/schedules', {
      name: 'Dashboard office',
      timeZone: 'UTC',
      isDefault: true,
      days: [1, 2, 3, 4, 5].map((weekday) => ({
        weekday,
        startMinute: 540,
        endMinute: 1020,
        breakMinutes: 60,
      })),
    });
    expect(sched.status, sched.text).toBe(201);
    const days = Array.from({ length: 30 }, (_, i) => d(i - 29));
    const weekday = (day: string): boolean => {
      const n = new Date(`${day}T00:00:00Z`).getUTCDay();
      return n >= 1 && n <= 5;
    };
    const working = days.filter(weekday);
    expect((await get(w.exec)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: working.length * 420,
      utilizationBp: Math.floor(
        (2 * 180 * 10_000 + working.length * 420) / (2 * working.length * 420),
      ),
      capacity: 'available',
    });
    // A holiday on the latest working day and a leave day for the project manager both come off the total.
    const last = working.at(-1) as string;
    const prev = working.at(-2) as string;
    expect((await w.owner.post('capacity/holidays', { date: last, name: 'Holiday' })).status).toBe(
      201,
    );
    const leave = await w.owner.post('capacity/leave', {
      membershipId: w.pmMember.membershipId,
      startDate: prev,
      endDate: prev,
      kind: 'annual',
    });
    expect(leave.status, leave.text).toBe(201);
    const available = (working.length - 2) * 420;
    expect((await get(w.exec)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: available,
      utilizationBp: Math.floor((2 * 180 * 10_000 + available) / (2 * available)),
      capacity: 'available',
    });
  });

  it('derives project progress and health', async () => {
    const dash = await get(w.exec);
    const row = (id: string) => dash.projects.find((p) => p.id === id)!;
    // PA leaves: t1 done, t2, t3, t5, t7 done (t4 cancelled, t6 has a child, t8 deleted) -> 2 / 5.
    expect(row(pa.id).progress).toEqual({ completed: 2, eligible: 5, ratio: '0.4000' });
    expect(row(pa.id)).toMatchObject({
      health: 'at_risk',
      reasons: ['overdue_milestones', 'blocking_risks'],
      overdueMilestones: 1,
      blockingRisks: 1,
      openRisks: 2,
      pendingChangeRequests: 2,
      activeSprint: { name: 'Sprint 1', completedPoints: 0, plannedPoints: 0 },
    });
    expect(row(pb.id)).toMatchObject({
      health: 'at_risk',
      reasons: ['budget_threshold'],
      progress: { completed: 0, eligible: 0, ratio: null }, // zero denominator: empty result
    });
    // PC: 6 completed leaves of 7 (the reopened one is in progress): healthy.
    expect(row(pc.id)).toMatchObject({ health: 'on_track', reasons: [] });
    expect(row(pc.id).progress).toEqual({ completed: 6, eligible: 7, ratio: '0.8571' });
    expect(row(pe.id)).toMatchObject({ status: 'draft', health: null, reasons: [] });
    expect(dash.projects.some((p) => p.id === pd.id)).toBe(false);
    // At-risk projects first.
    expect(dash.projects.slice(0, 2).every((p) => p.health === 'at_risk')).toBe(true);
    const kinds = dash.exceptions.map((e) => e.kind);
    expect(kinds).toContain('overdue_milestone');
    expect(kinds).toContain('blocking_risks');
    expect(kinds).toContain('budget_threshold');
    const late = dash.exceptions.find((e) => e.kind === 'overdue_milestone')!;
    expect(late).toMatchObject({ title: 'Overdue', dueDate: d(-3), daysLate: 3, projectId: pa.id });
  });

  it('filters by project and department, and reconciles drill-down totals with the metrics', async () => {
    const onlyPc = await get(w.exec, `?projectId=${pc.id}`);
    expect(onlyPc.visibleProjects).toBe(1);
    expect(onlyPc.metrics.overdueTasks.count).toBe(0);
    expect(onlyPc.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '200.00', actual: '0.00', variance: '200.00', projects: 1 },
    ]);
    expect((await get(w.exec, `?departmentId=${w.d2}`)).visibleProjects).toBe(1);
    expect((await get(w.exec, `?departmentId=${w.d1}`)).visibleProjects).toBe(3);
    const full = await get(w.exec);
    for (const [metric, value] of [
      ['overdue-tasks', full.metrics.overdueTasks.count],
      ['completed-tasks', full.metrics.completedTasks.count],
      ['on-time-milestones', full.metrics.onTimeDelivery.denominator],
      ['pending-approvals', full.metrics.pendingApprovals.count],
      ['active-projects', full.metrics.activeProjects.count],
    ] as const)
      expect((await drill(w.exec, metric)).total, metric).toBe(value);
  });

  it('shows a department-scoped report reader only the records of their department', async () => {
    const dash = await get(w.deptManager);
    expect(dash.visibleProjects).toBe(3); // D1: PA PB PE (not PC in D2)
    expect(dash.projects.map((p) => p.id).sort()).toEqual([pa.id, pb.id, pe.id].sort());
    expect(dash.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '1500.50', actual: '800.00', variance: '700.50', projects: 1 },
      { currency: 'USD', planned: '1000.00', actual: '850.00', variance: '150.00', projects: 1 },
    ]);
    // Only t1 completed inside their projects (PC's completions are not theirs).
    expect(dash.metrics.completedTasks.count).toBe(1);
    // Drill-down never lists a record of another department, and a filter on it is a 404.
    const tasks = await drill(w.deptManager, 'completed-tasks');
    expect(tasks.items.every((i) => i.projectId === pa.id)).toBe(true);
    expect((await w.deptManager.get(`dashboards/executive?projectId=${pc.id}`)).status).toBe(404);
    expect((await w.deptManager.get(`dashboards/executive?projectId=${pd.id}`)).status).toBe(404);
    // Organization-wide approvals are not theirs to see.
    expect(dash.metrics.pendingApprovals).toMatchObject({ available: false, count: null });
    expect(
      (await w.deptManager.get('dashboards/executive/drilldown/pending-approvals')).status,
    ).toBe(404);
  });
});

describe('isolation and time zones', () => {
  it('never mixes organizations', async () => {
    const a = await world('IsoA');
    const b = await world('IsoB');
    const pa = await a.project();
    const pb = await b.project();
    await a.setStatus('projects', pa.id, 'active');
    await b.setStatus('projects', pb.id, 'active');
    await a.task(pa.id, { dueDate: d(-1) });
    await b.task(pb.id, { dueDate: d(-1) });
    await b.task(pb.id, { dueDate: d(-2) });
    const resA = await get(a.exec);
    expect(resA.visibleProjects).toBe(1);
    expect(resA.metrics.overdueTasks.count).toBe(1);
    expect((await get(b.exec)).metrics.overdueTasks.count).toBe(2);
    // B's project id through A's dashboard: 404; A's user against B's organization: refused.
    expect((await a.exec.get(`dashboards/executive?projectId=${pb.id}`)).status).toBe(404);
    const cross = h.api.as(a.t.owner.user, b.orgId);
    expect([401, 403]).toContain((await cross.get('dashboards/executive')).status);
  });

  it('evaluates today and the overdue boundary in the organization time zone', async () => {
    const w = await world('Zone');
    const zone = 'Pacific/Kiritimati'; // UTC+14: its calendar day differs from UTC for 14 hours a day
    await w.sys(async (tx) => {
      await tx.$executeRaw`UPDATE "organizations" SET "time_zone" = ${zone} WHERE "id" = ${w.orgId}::uuid`;
    });
    const p = await w.project();
    await w.setStatus('projects', p.id, 'active');
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
    await w.task(p.id, { dueDate: local });
    await w.task(p.id, { dueDate: addDays(local, -1) });
    const dash = await get(w.exec);
    expect(dash.timeZone).toBe(zone);
    expect(dash.today).toBe(local);
    expect(dash.metrics.overdueTasks.count).toBe(1);
    expect(dash.period.to).toBe(local);
  });
});
