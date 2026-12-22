/* eslint-disable @typescript-eslint/no-explicit-any */
import { createObjectStore, type ObjectStore } from '@plan/storage';
import { startSeaweedFs, type TestObjectStore } from '@plan/storage/testing';
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processExportJob, ReportSchedulesJob } from '../../apps/worker/src/reports/index.js';
import { silentLogger } from '../../apps/worker/src/logger.js';
import {
  auditRows,
  bodyOf,
  bootWorld,
  expectError,
  expectOk,
  type World,
} from './support/harness.js';
import { routes } from './support/routes.js';
import {
  addPerson,
  dispatchOutbox,
  noonZone,
  setOrgTimeZone,
  createProject,
  createTask,
  OFFICE_DAYS,
  seeded,
  uniq,
  v1,
  type Person,
  type ProjectRef,
} from './support/work.js';

/**
 * Scenario "Dashboards and reports":
 *   "Verify arithmetic, filters, exports, dates, reporting timezone boundaries, currency handling, and permitted
 *    drill-downs using seeded data."
 * Every test title carries the criterion it proves (DR-n). The export file and the scheduled run are produced by the
 * real worker code (against a real S3), the way the worker process does it; everything else is HTTP.
 */
let w: World;
let s3: TestObjectStore;
let store: ObjectStore;
let t: TwoOrgsFixture; // portfolio, drill-downs, exports, schedules, brands
let zones: TwoOrgsFixture; // New York reporting zone
const extraOrgs: string[] = [];
let kiritimati: TwoOrgsFixture; // UTC+14 reporting zone

beforeAll(async () => {
  s3 = await startSeaweedFs();
  Object.assign(process.env, {
    S3_ENDPOINT: s3.config.endpoint,
    S3_REGION: s3.config.region,
    S3_BUCKET: s3.config.bucket,
    S3_ACCESS_KEY: s3.config.accessKey,
    S3_SECRET_KEY: s3.config.secretKey,
    S3_SIGNED_URL_TTL_SECONDS: '30',
  });
  w = await bootWorld();
  store = createObjectStore(s3.config);
  t = await w.freshTenants();
  zones = await w.freshTenants();
  kiritimati = await w.freshTenants();
}, 240_000);
afterAll(async () => {
  if (w)
    await dispatchOutbox(w, [
      t.orgA.id,
      t.orgB.id,
      zones.orgA.id,
      kiritimati.orgA.id,
      ...extraOrgs,
    ]);
  await w?.close();
  await s3?.stop();
});

// every organization that is sensitive to "today" reports in a zone where it is about noon, so the local day is stable
const clock = noonZone();
const day = (offset: number): string => clock.localDay(offset);
const today = day(0);

const setZone = (orgId: string, zone: string) =>
  setOrgTimeZone(
    seeded(w, orgId === zones.orgA.id ? zones.orgA : kiritimati.orgA, 'owner').client,
    orgId,
    zone,
  );

interface Portfolio {
  pa: ProjectRef; // EGP, department 1: 1000.00 + 500.50 planned, 700.10 + 99.90 spent
  pb: ProjectRef; // USD, department 1: 1000.00 planned, 850.00 spent
  pc: ProjectRef; // EGP, department 2: 200.00 planned, nothing spent
  pd: ProjectRef; // USD, department 1: 0.10 planned, 0.05 spent
  pe: ProjectRef; // USD, department 1: 0.20 planned, 0.10 spent
}
let pf: Portfolio;
let d2: string;
let pm: Person;
let owner: Person;
let exec: Person;
let employee: Person;
let deptManager: Person;

async function budget(
  projectId: string,
  lines: [string, string][],
  spend: string[] = [],
): Promise<void> {
  const ids: string[] = [];
  for (const [name, planned] of lines) {
    const res = await pm.client.post(v1(`projects/${projectId}/budget/lines`), { name, planned });
    expect(res.status, res.text).toBe(201);
    ids.push(bodyOf(res).lines.find((l: any) => l.name === name).id);
  }
  for (const [i, amount] of spend.entries()) {
    const res = await pm.client.post(v1(`budget/lines/${ids[i] ?? ids[0]}/expenses`), { amount });
    expect(res.status, res.text).toBe(201);
  }
}

const dashboard = async (api: Person['client'], query: Record<string, string> = {}) =>
  expectOk(await api.get(v1('dashboards/executive'), { query }));
const drill = async (api: Person['client'], metric: string, query: Record<string, string> = {}) =>
  expectOk(await api.get(v1(`dashboards/executive/drilldown/${metric}`), { query }));
const run = async (api: Person['client'], query: Record<string, string>) =>
  expectOk(await api.get(v1('reports/run'), { query }));

beforeAll(async () => {
  pm = seeded(w, t.orgA, 'project_manager');
  owner = seeded(w, t.orgA, 'owner');
  await setOrgTimeZone(owner.client, t.orgA.id, clock.zone);
  exec = seeded(w, t.orgA, 'executive');
  employee = seeded(w, t.orgA, 'employee');
  d2 = (await w.factories.department(t.orgA.id, { name: uniq('Second department') })).id;
  deptManager = await addPerson(w, t.orgA, 'department_manager', {
    departmentId: t.orgA.department.id,
    scope: { type: 'department', id: t.orgA.department.id },
  });
  // Readers see only the projects they are in: the executive is on all of them, the department manager on department 1's.
  const mk = (over: Record<string, unknown>, readers: Person[] = [exec, deptManager]) =>
    createProject(
      owner.client,
      pm.membershipId,
      [employee, ...readers].map((x) => x.membershipId),
      {
        departmentId: t.orgA.department.id,
        ...over,
      },
    );
  pf = {
    pa: await mk({ currency: 'EGP' }),
    pb: await mk({ currency: 'USD' }),
    pc: await mk({ currency: 'EGP', departmentId: d2 }, [exec]),
    pd: await mk({ currency: 'USD' }),
    pe: await mk({ currency: 'USD' }),
  };
  await budget(
    pf.pa.id,
    [
      ['Design', '1000.00'],
      ['Build', '500.50'],
    ],
    ['700.10', '99.90'],
  );
  await budget(pf.pb.id, [['All', '1000.00']], ['850.00']);
  await budget(pf.pc.id, [['All', '200.00']]);
  await budget(pf.pd.id, [['All', '0.10']], ['0.05']);
  await budget(pf.pe.id, [['All', '0.20']], ['0.10']);
}, 120_000);

describe('DR-1 arithmetic and currency handling', () => {
  it('DR-1a the dashboard totals are exact decimals per currency and never mixed across currencies', async () => {
    const dash = await dashboard(exec.client);
    expect(dash.visibleProjects).toBe(5);
    expect(dash.metrics.budget.projects).toBe(5);
    expect(dash.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '1700.50', actual: '800.00', variance: '900.50', projects: 2 },
      // 1000.00 + 0.10 + 0.20 and 850.00 + 0.05 + 0.10: no floating point drift
      { currency: 'USD', planned: '1000.30', actual: '850.15', variance: '150.15', projects: 3 },
    ]);
    const rows = Object.fromEntries(dash.projects.map((p: any) => [p.id, p.budget]));
    expect(rows[pf.pa.id]).toMatchObject({
      currency: 'EGP',
      planned: '1500.50',
      actual: '800.00',
      variance: '700.50',
      utilization: '0.5332',
      overThreshold: false,
    });
    expect(rows[pf.pb.id]).toMatchObject({
      planned: '1000.00',
      actual: '850.00',
      overThreshold: true,
    });
  });

  it('DR-1b the budget report agrees with the dashboard row by row and total by total', async () => {
    const report = await run(exec.client, { type: 'budget_variance', from: day(-30), to: today });
    const byCode = new Map(report.rows.map((r: any) => [r.code, r]));
    expect(byCode.get(pf.pa.code)).toMatchObject({
      currency: 'EGP',
      planned: '1500.50',
      actual: '800.00',
      variance: '700.50',
      utilization: '0.5332',
    });
    expect(byCode.get(pf.pd.code)).toMatchObject({
      planned: '0.10',
      actual: '0.05',
      variance: '0.05',
    });
    expect(report.totals).toEqual([
      {
        currency: 'EGP',
        values: expect.objectContaining({
          planned: '1700.50',
          actual: '800.00',
          variance: '900.50',
          projects: 2,
        }),
      },
      {
        currency: 'USD',
        values: expect.objectContaining({
          planned: '1000.30',
          actual: '850.15',
          variance: '150.15',
          projects: 3,
        }),
      },
    ]);
    const dash = await dashboard(exec.client);
    for (const total of dash.metrics.budget.totals) {
      const reported = report.totals.find((x: any) => x.currency === total.currency);
      expect(reported.values).toMatchObject({
        planned: total.planned,
        actual: total.actual,
        variance: total.variance,
      });
    }
  });

  it('DR-1c a currency filter keeps only that currency rows and totals, and a bad currency is refused', async () => {
    const usd = await run(exec.client, { type: 'budget_variance', currency: 'usd' });
    expect(usd.rows.map((r: any) => r.currency)).toEqual(['USD', 'USD', 'USD']);
    expect(usd.totals.map((x: any) => x.currency)).toEqual(['USD']);
    expect(
      (
        await exec.client.get(v1('reports/run'), {
          query: { type: 'budget_variance', currency: 'dollars' },
        })
      ).status,
    ).toBe(422);
  });
});

describe('DR-2 filters', () => {
  it('DR-2a project and department filters narrow the dashboard and the totals follow', async () => {
    const onlyPc = await dashboard(exec.client, { projectId: pf.pc.id });
    expect(onlyPc.visibleProjects).toBe(1);
    expect(onlyPc.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '200.00', actual: '0.00', variance: '200.00', projects: 1 },
    ]);
    expect((await dashboard(exec.client, { departmentId: d2 })).visibleProjects).toBe(1);
    expect(
      (await dashboard(exec.client, { departmentId: t.orgA.department.id })).visibleProjects,
    ).toBe(4);
  });

  it('DR-2b report filters (project, department) apply to the rows and an unknown or foreign project is a 404', async () => {
    const byDept = await run(exec.client, {
      type: 'projects_overview',
      departmentId: t.orgA.department.id,
    });
    expect(byDept.rows.map((r: any) => r.code).sort()).toEqual(
      [pf.pa.code, pf.pb.code, pf.pd.code, pf.pe.code].sort(),
    );
    const one = await run(exec.client, { type: 'projects_overview', projectId: pf.pc.id });
    expect(one.rows.map((r: any) => r.code)).toEqual([pf.pc.code]);
    expect(
      (
        await exec.client.get(v1('reports/run'), {
          query: { type: 'projects_overview', projectId: '00000000-0000-4000-8000-000000000000' },
        })
      ).status,
    ).toBe(404);
  });

  it('DR-2c malformed filters are validation errors, never a query', async () => {
    for (const query of [
      { from: '2026-13-40' },
      { from: '2026-12-10', to: '2026-12-01' },
      { projectId: 'not-a-uuid' },
      { bogus: '1' },
    ]) {
      const res = await exec.client.get(v1('dashboards/executive'), { query });
      expect(res.status, JSON.stringify(query)).toBe(422);
    }
    expect(
      (await exec.client.get(v1('reports/run'), { query: { type: 'no_such_report' } })).status,
    ).toBe(422);
    expectError(await exec.client.get(v1('dashboards/executive/drilldown/not-a-metric')), 400);
    expect(
      (await exec.client.get(v1('dashboards/executive/drilldown/budget'), { query: { limit: 0 } }))
        .status,
    ).toBe(422);
  });

  it('DR-2d an empty organization is an empty dashboard, not an error', async () => {
    const empty = await w.freshTenants();
    const dash = await dashboard(seeded(w, empty.orgA, 'executive').client);
    expect(dash.visibleProjects).toBe(0);
    expect(dash.metrics.budget).toEqual({ totals: [], projects: 0 });
    expect(
      (await run(seeded(w, empty.orgA, 'executive').client, { type: 'projects_overview' })).rows,
    ).toEqual([]);
  });
});

describe('DR-3 permitted drill-downs', () => {
  let lateAssigned: { id: string };
  let cancelled: { id: string; version: number };
  beforeAll(async () => {
    lateAssigned = await createTask(pm.client, pf.pa.id, {
      title: 'Late one',
      dueDate: day(-1),
      estimateMinutes: 120,
      assigneeMembershipIds: [pm.membershipId],
    });
    await createTask(pm.client, pf.pa.id, {
      title: 'Due today',
      dueDate: today,
      estimateMinutes: 60,
      assigneeMembershipIds: [pm.membershipId],
    });
    await createTask(pm.client, pf.pc.id, { title: 'Late in dept 2', dueDate: day(-3) });
    cancelled = await createTask(pm.client, pf.pa.id, {
      title: 'Cancelled',
      dueDate: day(-2),
    });
    const moved = await pm.client.post(v1(`tasks/${cancelled.id}/transitions`), {
      to: 'cancelled',
      expectedVersion: cancelled.version,
      reason: 'not needed',
    });
    expect(moved.status, moved.text).toBe(200);
    await createTask(pm.client, pf.pa.id, { title: 'No due date' });
  });

  it('DR-3a overdue counts reconcile with their drill-down and exclude what must not count', async () => {
    const dash = await dashboard(exec.client);
    expect(dash.metrics.overdueTasks.count).toBe(2);
    const list = await drill(exec.client, 'overdue-tasks');
    expect(list.total).toBe(2);
    expect(list.items.map((i: any) => i.ageDays)).toEqual([3, 1]); // oldest first
    for (const item of list.items) expect(item.href).toMatch(/^\/tasks\/[0-9a-f-]{36}$/);
    const hrefs = list.items.map((i: any) => i.href);
    expect(hrefs).toContain(`/tasks/${lateAssigned.id}`);
    expect(hrefs).not.toContain(`/tasks/${cancelled.id}`);
    const limited = await drill(exec.client, 'overdue-tasks', { limit: '1' });
    expect(limited.total).toBe(2);
    expect(limited.items).toHaveLength(1);
  });

  it('DR-3b a department-scoped reader sees only the projects they are in, and cannot reach others by filter', async () => {
    const dash = await dashboard(deptManager.client);
    expect(dash.visibleProjects).toBe(4);
    expect(dash.projects.map((p: any) => p.id).sort()).toEqual(
      [pf.pa.id, pf.pb.id, pf.pd.id, pf.pe.id].sort(),
    );
    expect(dash.metrics.overdueTasks.count).toBe(1); // dept 2's late task is not theirs
    const list = await drill(deptManager.client, 'overdue-tasks');
    expect(list.total).toBe(1);
    expect(list.items.every((i: any) => i.projectId === pf.pa.id)).toBe(true);
    expect(
      (await deptManager.client.get(v1('dashboards/executive'), { query: { projectId: pf.pc.id } }))
        .status,
    ).toBe(404);
    // organization-wide approvals are not theirs to see
    expect(dash.metrics.pendingApprovals).toMatchObject({ available: false, count: null });
    expect(
      (await deptManager.client.get(v1('dashboards/executive/drilldown/pending-approvals'))).status,
    ).toBe(404);
    // budget totals cover their projects only
    expect(dash.metrics.budget.totals).toEqual([
      { currency: 'EGP', planned: '1500.50', actual: '800.00', variance: '700.50', projects: 1 },
      { currency: 'USD', planned: '1000.30', actual: '850.15', variance: '150.15', projects: 3 },
    ]);
  });

  it('DR-3c a member without report access is refused, and so is a caller without a token', async () => {
    expect((await employee.client.get(v1('dashboards/executive'))).status).toBe(403);
    expect(
      (await employee.client.get(v1('dashboards/executive/drilldown/overdue-tasks'))).status,
    ).toBe(403);
    expect((await w.http.anonymous(t.orgA.id).get(v1('dashboards/executive'))).status).toBe(401);
  });

  it('DR-3d a report offers a drill-down link only for records the caller may read', async () => {
    const scoped = await scopedReporter(
      [pf.pa.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const own = await run(scoped.client, { type: 'projects_overview' });
    expect(own.rows).toHaveLength(1);
    expect(own.refs).toEqual([{ kind: 'project', id: pf.pa.id }]);
    const all = await run(exec.client, { type: 'projects_overview' });
    expect(all.refs.every((r: any) => r?.kind === 'project')).toBe(true);
    expect(all.refs.map((r: any) => r.id).sort()).toEqual(
      [pf.pa.id, pf.pb.id, pf.pc.id, pf.pd.id, pf.pe.id].sort(),
    );
  });
});

/** A member whose report access is a custom role granted on specific projects only. */
async function scopedReporter(
  projectIds: string[],
  permissions: string[],
): Promise<Person & { grantIds: string[] }> {
  const role = expectOk(
    await owner.client.post(routes.roles, { name: uniq('Scoped reporter'), permissions }),
    201,
  );
  const person = await addPerson(w, t.orgA, 'employee'); // its own grant carries no report access
  const grantIds: string[] = [];
  for (const id of projectIds) {
    const grant = await w.factories.grantRole(t.orgA.id, person.membershipId, role.id, {
      type: 'project',
      id,
    } as never);
    grantIds.push(grant.id);
  }
  return { ...person, grantIds };
}

describe('DR-4 available time from capacity feeds the dashboard', () => {
  it('DR-4a assigned effort over available minutes; no schedule is the explicit state unavailable', async () => {
    const own = await w.freshTenants();
    extraOrgs.push(own.orgA.id);
    const fx = {
      owner: seeded(w, own.orgA, 'owner'),
      pm: seeded(w, own.orgA, 'project_manager'),
      exec: seeded(w, own.orgA, 'executive'),
    };
    await setOrgTimeZone(fx.owner.client, own.orgA.id, clock.zone);
    const proj = await createProject(fx.owner.client, fx.pm.membershipId, [fx.exec.membershipId]);
    await createTask(fx.pm.client, proj.id, {
      title: 'Late',
      dueDate: day(-1),
      estimateMinutes: 120,
      assigneeMembershipIds: [fx.pm.membershipId],
    });
    await createTask(fx.pm.client, proj.id, {
      title: 'Soon',
      dueDate: day(1),
      estimateMinutes: 60,
      assigneeMembershipIds: [fx.pm.membershipId],
    });
    const assigned = { assignedMinutes: 180, assignedTasks: 2, unestimatedTasks: 0 };
    expect((await dashboard(fx.exec.client)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: 0,
      utilizationBp: null,
      capacity: 'unavailable',
    });
    const schedule = await fx.owner.client.post(v1('capacity/schedules'), {
      name: 'Dashboard office',
      timeZone: clock.zone,
      isDefault: true,
      days: OFFICE_DAYS,
    });
    expect(schedule.status, schedule.text).toBe(201);
    // the default period is the last 30 days: 420 minutes for every Monday-Friday of it
    const days = Array.from({ length: 30 }, (_, i) => day(i - 29));
    const working = days.filter((d) => {
      const n = new Date(`${d}T00:00:00Z`).getUTCDay();
      return n >= 1 && n <= 5;
    });
    const ratio = (available: number): number =>
      Math.floor((2 * 180 * 10_000 + available) / (2 * available));
    expect((await dashboard(fx.exec.client)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: working.length * 420,
      utilizationBp: ratio(working.length * 420),
      capacity: 'available',
    });

    // a holiday on the latest working day and approved leave of the assignee both come off the total
    const last = working.at(-1) as string;
    const prev = working.at(-2) as string;
    expect(
      (await fx.owner.client.post(v1('capacity/holidays'), { date: last, name: 'Holiday' })).status,
    ).toBe(201);
    const leave = await fx.owner.client.post(v1('capacity/leave'), {
      membershipId: fx.pm.membershipId,
      startDate: prev,
      endDate: prev,
      kind: 'annual',
    });
    expect(leave.status, leave.text).toBe(201);
    const available = (working.length - 2) * 420;
    expect((await dashboard(fx.exec.client)).metrics.workload).toEqual({
      ...assigned,
      availableMinutes: available,
      utilizationBp: ratio(available),
      capacity: 'available',
    });
  });
});

describe('DR-5 dates and reporting time zone boundaries', () => {
  it('DR-5a tasks are bucketed by the reporting zone, including the 23-hour spring-forward day', async () => {
    const o = seeded(w, zones.orgA, 'owner');
    const manager = seeded(w, zones.orgA, 'project_manager');
    const reader = seeded(w, zones.orgA, 'executive');
    await setZone(zones.orgA.id, 'America/New_York');
    const p = await createProject(o.client, manager.membershipId, [reader.membershipId]);
    for (const at of [
      '2026-03-08T04:59:59Z',
      '2026-03-08T05:00:00Z',
      '2026-03-09T03:59:59Z',
      '2026-03-09T04:00:00Z',
    ]) {
      const task = await createTask(manager.client, p.id);
      // time travel: the creation instant is the fixture, there is no API to set it
      await w.inOrg(
        zones.orgA.id,
        (tx) =>
          tx.$executeRaw`UPDATE tasks SET created_at = ${at}::timestamptz WHERE id = ${task.id}::uuid`,
      );
    }
    const r = await run(reader.client, {
      type: 'task_throughput',
      from: '2026-03-07',
      to: '2026-03-09',
      granularity: 'day',
      projectId: p.id,
    });
    expect(r.timeZone).toBe('America/New_York');
    expect(r.rows).toEqual([
      { bucket: '2026-03-07', created: 1, completed: 0 },
      { bucket: '2026-03-08', created: 2, completed: 0 },
      { bucket: '2026-03-09', created: 1, completed: 0 },
    ]);
    expect(r.totals[0].values).toEqual({ created: 4, completed: 0 });
    const weekly = await run(reader.client, {
      type: 'task_throughput',
      from: '2026-03-02',
      to: '2026-03-15',
      granularity: 'week',
      projectId: p.id,
    });
    expect(weekly.rows.map((x: any) => [x.bucket, x.created])).toEqual([
      ['2026-03-02', 3],
      ['2026-03-09', 1],
    ]);
  });

  it('DR-5a2 the 25-hour fall-back day is one bucket, and its neighbours keep their own', async () => {
    const own = await w.freshTenants();
    extraOrgs.push(own.orgA.id);
    const o = seeded(w, own.orgA, 'owner');
    const manager = seeded(w, own.orgA, 'project_manager');
    const reader = seeded(w, own.orgA, 'executive');
    await setOrgTimeZone(o.client, own.orgA.id, 'America/New_York');
    const p = await createProject(o.client, manager.membershipId, [reader.membershipId]);
    for (const at of [
      '2026-11-01T03:59:59Z', // 23:59:59 on 31 October (EDT)
      '2026-11-01T04:00:00Z', // 00:00 on 1 November (EDT)
      '2026-11-02T04:59:59Z', // 23:59:59 on 1 November (EST), 25 hours later
      '2026-11-02T05:00:00Z', // 00:00 on 2 November (EST)
    ]) {
      const task = await createTask(manager.client, p.id);
      // time travel: the creation instant is the fixture
      await w.inOrg(
        own.orgA.id,
        (tx) =>
          tx.$executeRaw`UPDATE tasks SET created_at = ${at}::timestamptz WHERE id = ${task.id}::uuid`,
      );
    }
    const r = await run(reader.client, {
      type: 'task_throughput',
      from: '2026-10-31',
      to: '2026-11-02',
      granularity: 'day',
      projectId: p.id,
    });
    expect(r.rows).toEqual([
      { bucket: '2026-10-31', created: 1, completed: 0 },
      { bucket: '2026-11-01', created: 2, completed: 0 },
      { bucket: '2026-11-02', created: 1, completed: 0 },
    ]);
  });

  it('DR-5b recorded time lands on the local day of its start, and the hours come from the summed minutes', async () => {
    const o = seeded(w, zones.orgA, 'owner');
    const manager = seeded(w, zones.orgA, 'project_manager');
    const emp = seeded(w, zones.orgA, 'employee');
    const lead = seeded(w, zones.orgA, 'team_lead');
    const reader = seeded(w, zones.orgA, 'executive');
    const p = await createProject(o.client, manager.membershipId, [
      emp.membershipId,
      lead.membershipId,
      reader.membershipId,
    ]);
    // 04:30Z is 23:30 on 7 March in New York; 05:30Z is 00:30 on 8 March
    const first = await emp.client.post(v1('time/entries'), {
      projectId: p.id,
      startedAt: '2026-03-08T04:30:00Z',
      endedAt: '2026-03-08T06:10:00Z',
      timeZone: 'UTC',
    });
    expect(first.status, first.text).toBe(201);
    const second = await lead.client.post(v1('time/entries'), {
      projectId: p.id,
      startedAt: '2026-03-08T05:30:00Z',
      endedAt: '2026-03-08T07:10:00Z',
      timeZone: 'UTC',
    });
    expect(second.status, second.text).toBe(201);
    const voided = await lead.client.post(v1('time/entries'), {
      projectId: p.id,
      startedAt: '2026-03-08T08:00:00Z',
      endedAt: '2026-03-08T09:00:00Z',
      timeZone: 'UTC',
    });
    expect(
      (
        await lead.client.post(v1(`time/entries/${bodyOf(voided).id}/void`), {
          expectedVersion: bodyOf(voided).version,
          reason: 'not worked',
        })
      ).status,
    ).toBe(200);
    const r = await run(reader.client, {
      type: 'time_by_period',
      from: '2026-03-07',
      to: '2026-03-08',
      granularity: 'day',
      projectId: p.id,
    });
    expect(r.rows.map((x: any) => [x.bucket, x.minutes, String(x.hours)])).toEqual([
      ['2026-03-07', 100, '1.67'],
      ['2026-03-08', 100, '1.67'],
    ]);
    expect(r.totals[0].values.minutes).toBe(200);
    expect(String(r.totals[0].values.hours)).toBe('3.33');
  });

  it('DR-5c the dashboard evaluates today and the overdue boundary in the organization zone', async () => {
    const zone = clock.zone;
    await setZone(kiritimati.orgA.id, zone);
    const o = seeded(w, kiritimati.orgA, 'owner');
    const manager = seeded(w, kiritimati.orgA, 'project_manager');
    const reader = seeded(w, kiritimati.orgA, 'executive');
    const p = await createProject(o.client, manager.membershipId, [reader.membershipId]);
    const local = clock.localDay();
    await createTask(manager.client, p.id, { title: 'Due today locally', dueDate: local });
    const yesterday = clock.localDay(-1);
    await createTask(manager.client, p.id, { title: 'Due yesterday locally', dueDate: yesterday });
    const dash = await dashboard(reader.client);
    expect(dash.timeZone).toBe(zone);
    expect(dash.today).toBe(local);
    expect(dash.period.to).toBe(local);
    expect(dash.metrics.overdueTasks.count).toBe(1);
  });
});

describe('DR-6 campaign reports: brand filter', () => {
  const mm = (): Person => seeded(w, t.orgA, 'marketing_manager');
  let alpha = '';

  async function brandWith(
    name: string,
    members: string[],
    campaign: string,
    amount: string,
    currency: string,
  ) {
    const created = expectOk(await mm().client.post(v1('brands'), { name, timezone: 'UTC' }), 201);
    for (const m of members) {
      expect(
        (await mm().client.post(v1(`brands/${created.id}/members`), { membershipId: m })).status,
      ).toBeLessThan(300);
    }
    const c = await mm().client.post(v1('campaigns'), {
      brandId: created.id,
      name: campaign,
      status: 'active',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      budget: amount,
      currency,
    });
    expect(c.status, c.text).toBe(201);
    return created.id as string;
  }

  beforeAll(async () => {
    alpha = await brandWith(uniq('Alpha'), [exec.membershipId], 'Spring', '0.10', 'USD');
    await brandWith(uniq('Beta'), [exec.membershipId], 'Summer', '0.20', 'USD');
    await brandWith(uniq('Gamma'), [exec.membershipId], 'Autumn', '5.00', 'EGP');
    await brandWith(uniq('Hidden'), [], 'Secret', '9.00', 'USD');
  });

  const q = { type: 'campaigns_overview', from: '2026-03-01', to: '2026-03-31' };

  it('DR-6a a member sees the campaigns of their brands, with exact totals per currency', async () => {
    const all = await run(exec.client, q);
    expect(all.rows.map((r: any) => r.name)).toEqual(['Spring', 'Summer', 'Autumn']);
    expect(all.totals).toEqual([
      { currency: 'EGP', values: { budget: '5.00', campaigns: 1 } },
      { currency: 'USD', values: { budget: '0.30', campaigns: 2 } },
    ]);
    expect(all.refs.every((r: any) => r?.kind === 'campaign')).toBe(true);
  });

  it('DR-6b the brand filter narrows the report, managers see every brand and the period filters campaigns', async () => {
    const one = await run(exec.client, { ...q, brandId: alpha });
    expect(one.rows.map((r: any) => r.name)).toEqual(['Spring']);
    expect((await run(owner.client, q)).rows).toHaveLength(4);
    expect(
      (await run(exec.client, { type: 'campaigns_overview', from: '2027-01-01', to: '2027-01-31' }))
        .rows,
    ).toEqual([]);
    expect(
      (await exec.client.get(v1('reports/run'), { query: { ...q, brandId: 'nope' } })).status,
    ).toBe(422);
  });

  it('DR-6c without social.read the campaign report is forbidden whatever the report permission', async () => {
    const reporter = await scopedReporter(
      [pf.pa.id],
      ['project.read', 'report.read', 'report.export'],
    );
    const denied = await reporter.client.get(v1('reports/run'), { query: q });
    expect(denied.status).toBe(403);
    expect(bodyOf(denied).error.code).toBe('REPORT_TYPE_FORBIDDEN');
  });
});

/** Runs the export the way the worker does: the event the API wrote, then the job. */
async function produceExport(orgId: string, exportJobId: string): Promise<string> {
  const events = await w.inOrg(orgId, (tx) =>
    tx.outboxEvent.findMany({ where: { eventType: 'report.export_requested' } }),
  );
  expect(events.some((e) => (e.payload as any)?.exportJobId === exportJobId)).toBe(true);
  return processExportJob({ db: w.workerDb, store, logger: silentLogger }, orgId, exportJobId);
}

describe('DR-7 exports and the access re-check on download', () => {
  it('DR-7a a requested export is queued, produced by the worker, and downloads as the exact CSV; the file is private to its requester', async () => {
    const queued = await exec.client.post(v1('reports/exports'), {
      type: 'budget_variance',
      from: day(-30),
      to: today,
    });
    const job = expectOk(queued, 202);
    expect(job).toMatchObject({
      type: 'budget_variance',
      format: 'csv',
      status: 'queued',
      downloadable: false,
    });
    expect(job.params).toMatchObject({ from: day(-30), to: today });
    expect(
      (await auditRows(w, t.orgA.id, { operation: 'report.export.request', resourceId: job.id }))
        .length,
    ).toBe(1);
    // not ready yet
    const early = await exec.client.get(v1(`reports/exports/${job.id}/download`));
    expectError(early, 409, 'EXPORT_NOT_READY');

    expect(await produceExport(t.orgA.id, job.id)).toBe('completed');
    const done = expectOk(await exec.client.get(v1(`reports/exports/${job.id}`)));
    expect(done).toMatchObject({ status: 'completed', downloadable: true });
    expect(done.rowCount).toBeGreaterThan(0);

    const link = expectOk(await exec.client.get(v1(`reports/exports/${job.id}/download`)));
    expect(link.fileName).toMatch(/\.csv$/);
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
    const file = await fetch(link.url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    const bytes = Buffer.from(await file.arrayBuffer()).toString('utf8');
    expect(bytes.startsWith('\uFEFF')).toBe(true);
    // money per currency, exact decimals, never mixed
    expect(bytes).toContain(`${pf.pa.code},`);
    expect(bytes).toContain('EGP,1500.50,800.00,');
    expect(bytes).toContain('USD,1000.00,850.00,');
    expect(bytes).toContain('USD,0.10,0.05,');
    const outcomes = await auditRows(w, t.orgA.id, {
      operation: 'report.export.download',
      resourceId: job.id,
    });
    expect(outcomes.map((a) => a.outcome)).toEqual(['success']);

    // somebody else's export is invisible, even to the organization owner
    expect((await owner.client.get(v1(`reports/exports/${job.id}`))).status).toBe(404);
    expect((await owner.client.get(v1(`reports/exports/${job.id}/download`))).status).toBe(404);
    // and another organization cannot see it at all
    expect(
      (await seeded(w, t.orgB, 'executive').client.get(v1(`reports/exports/${job.id}`))).status,
    ).toBe(404);
  });

  it('DR-7b revoking access to one project of the file refuses the download (403, audited as denied, no link) and keeps the rest working', async () => {
    const member = await scopedReporter(
      [pf.pa.id, pf.pb.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const req = expectOk(
      await member.client.post(v1('reports/exports'), {
        type: 'budget_variance',
        from: day(-30),
        to: today,
      }),
      202,
    );
    expect(await produceExport(t.orgA.id, req.id)).toBe('completed');
    expect((await member.client.get(v1(`reports/exports/${req.id}/download`))).status).toBe(200);

    // lose ONE of the two projects after the file was made
    const revoked = await owner.client.delete(
      routes.grant(member.membershipId, member.grantIds[1] as string),
    );
    expect(revoked.status, revoked.text).toBe(204);
    const denied = await member.client.get(v1(`reports/exports/${req.id}/download`));
    expectError(denied, 403, 'EXPORT_ACCESS_REVOKED');
    expect(JSON.stringify(bodyOf(denied))).not.toContain('http');
    const outcomes = await auditRows(w, t.orgA.id, {
      operation: 'report.export.download',
      resourceId: req.id,
    });
    expect(outcomes.map((a) => a.outcome)).toEqual(['success', 'denied']);

    // an export limited to what the member still sees downloads fine
    const narrow = expectOk(
      await member.client.post(v1('reports/exports'), {
        type: 'budget_variance',
        from: day(-30),
        to: today,
        projectId: pf.pa.id,
      }),
      202,
    );
    expect(await produceExport(t.orgA.id, narrow.id)).toBe('completed');
    expect((await member.client.get(v1(`reports/exports/${narrow.id}/download`))).status).toBe(200);

    // losing every report grant is refused before the export is even looked at
    expect(
      (await owner.client.delete(routes.grant(member.membershipId, member.grantIds[0] as string)))
        .status,
    ).toBe(204);
    expect((await member.client.get(v1(`reports/exports/${narrow.id}/download`))).status).toBe(403);
  });

  it('DR-7c a suspended member and an expired file are refused', async () => {
    const member = await scopedReporter(
      [pf.pa.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const req = expectOk(
      await member.client.post(v1('reports/exports'), { type: 'projects_overview' }),
      202,
    );
    expect(await produceExport(t.orgA.id, req.id)).toBe('completed');
    expect((await member.client.get(v1(`reports/exports/${req.id}/download`))).status).toBe(200);
    // time travel: the file outlived its retention
    await w.inOrg(
      t.orgA.id,
      (tx) =>
        tx.$executeRaw`UPDATE export_jobs SET expires_at = now() - interval '1 second' WHERE id = ${req.id}::uuid`,
    );
    expectError(
      await member.client.get(v1(`reports/exports/${req.id}/download`)),
      410,
      'EXPORT_EXPIRED',
    );

    const fresh = expectOk(
      await member.client.post(v1('reports/exports'), { type: 'projects_overview' }),
      202,
    );
    expect(await produceExport(t.orgA.id, fresh.id)).toBe('completed');
    expect((await owner.client.post(routes.suspend(member.membershipId), {})).status).toBe(200);
    expect((await member.client.get(v1(`reports/exports/${fresh.id}/download`))).status).toBe(403);
  });

  it('DR-7d a requester who lost access before the worker ran gets no file', async () => {
    const member = await scopedReporter(
      [pf.pa.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const req = expectOk(
      await member.client.post(v1('reports/exports'), { type: 'projects_overview' }),
      202,
    );
    expect(
      (await owner.client.delete(routes.grant(member.membershipId, member.grantIds[0] as string)))
        .status,
    ).toBe(204);
    expect(await produceExport(t.orgA.id, req.id)).toBe('denied');
    const job = await w.inOrg(t.orgA.id, (tx) =>
      tx.exportJob.findUniqueOrThrow({ where: { id: req.id } }),
    );
    expect(job.storageKey).toBeNull();
    expect(job.status).toBe('denied');
  });

  it('DR-7e only a few exports may be queued at a time per member', async () => {
    const member = await addPerson(w, t.orgA, 'executive');
    for (let i = 0; i < 5; i++)
      expect(
        (await member.client.post(v1('reports/exports'), { type: 'projects_overview' })).status,
      ).toBe(202);
    expectError(
      await member.client.post(v1('reports/exports'), { type: 'projects_overview' }),
      409,
      'TOO_MANY_EXPORTS',
    );
  });
});

describe('DR-8 scheduled report and its ready notification', () => {
  it('DR-8a a schedule runs at its time, delivers to the recipients who still have access, withholds from the rest and notifies the ready ones', async () => {
    const kept = await scopedReporter(
      [pf.pa.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const lost = await scopedReporter(
      [pf.pb.id],
      ['project.read', 'task.read', 'report.read', 'report.export'],
    );
    const created = await exec.client.post(v1('reports/schedules'), {
      name: 'Weekly budget',
      type: 'budget_variance',
      window: 'last_7_days',
      cadence: 'daily',
      hour: 8,
      recipientMembershipIds: [exec.membershipId, kept.membershipId, lost.membershipId],
    });
    const schedule = expectOk(created, 201);
    expect(schedule).toMatchObject({ active: true, cadence: 'daily', version: 1 });
    expect(new Date(schedule.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // schedules are private to their owner
    expect((await owner.client.get(v1(`reports/schedules/${schedule.id}/runs`))).status).toBe(404);
    expect(
      expectOk(await exec.client.get(v1(`reports/schedules/${schedule.id}/runs`))).items,
    ).toEqual([]);

    // access changes AFTER the schedule was created, BEFORE it runs
    expect(
      (await owner.client.delete(routes.grant(lost.membershipId, lost.grantIds[0] as string)))
        .status,
    ).toBe(204);

    // time travel: the worker ticks a day and a half later
    const later = new Date(Date.now() + 36 * 3_600_000);
    const job = () =>
      new ReportSchedulesJob({
        db: w.workerDb,
        store,
        logger: silentLogger,
        options: { intervalMs: 60_000, batchSize: 50 },
        clock: () => later,
      });
    await job().tick();

    const runs = expectOk(await exec.client.get(v1(`reports/schedules/${schedule.id}/runs`))).items;
    const outcome = (membershipId: string) =>
      runs.find((r: any) => r.recipientMembershipId === membershipId);
    expect(outcome(exec.membershipId)).toMatchObject({ outcome: 'delivered', reason: null });
    expect(outcome(kept.membershipId)).toMatchObject({ outcome: 'delivered' });
    expect(outcome(lost.membershipId)).toMatchObject({
      outcome: 'denied',
      reason: 'access_revoked',
      exportJobId: null,
    });

    // the recipients who kept access find the file in their exports and are told it is ready, once
    const exports = expectOk(await exec.client.get(v1('reports/exports'))).items.filter(
      (e: any) => e.scheduleId === schedule.id,
    );
    expect(exports).toHaveLength(1);
    expect(exports[0]).toMatchObject({ status: 'completed', downloadable: true });
    expect((await exec.client.get(v1(`reports/exports/${exports[0].id}/download`))).status).toBe(
      200,
    );
    const ready = (api: Person['client'], exportId: string) =>
      api
        .get(v1('notifications'))
        .then((res) =>
          expectOk(res).items.filter(
            (n: any) => n.eventType === 'report.ready' && n.resourceId === exportId,
          ),
        );
    const notices = await ready(exec.client, exports[0].id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ link: '/reports', resourceType: 'export_job' });
    expect(notices[0].title.en).toBe('Your scheduled report is ready');
    expect(await ready(lost.client, exports[0].id)).toEqual([]);
    const keptExports = expectOk(await kept.client.get(v1('reports/exports'))).items.filter(
      (e: any) => e.scheduleId === schedule.id,
    );
    expect(keptExports).toHaveLength(1);
    expect(await ready(kept.client, keptExports[0].id)).toHaveLength(1);
    expect(await ready(lost.client, keptExports[0].id)).toEqual([]);

    // nothing is due again: no second file and no second notification
    await job().tick();
    expect(await ready(exec.client, exports[0].id)).toHaveLength(1);
    expect(
      expectOk(await exec.client.get(v1(`reports/schedules/${schedule.id}/runs`))).items,
    ).toHaveLength(3);
    const again = expectOk(await exec.client.get(v1('reports/exports'))).items.filter(
      (e: any) => e.scheduleId === schedule.id,
    );
    expect(again).toHaveLength(1);
    const listed = expectOk(await exec.client.get(v1('reports/schedules'))).items;
    expect(listed.find((s: any) => s.id === schedule.id).lastRunAt).not.toBeNull();
    // leave the shared database without a schedule that would be due again
    expect(
      (await exec.client.patch(v1(`reports/schedules/${schedule.id}`), { active: false })).status,
    ).toBe(200);
  });

  it('DR-8b schedules validate their timing, are paused and re-targeted, and keep the owner as the only manager', async () => {
    const body = (over: Record<string, unknown> = {}) => ({
      name: 'Daily projects',
      type: 'projects_overview',
      window: 'last_7_days',
      cadence: 'daily',
      hour: 8,
      recipientMembershipIds: [exec.membershipId],
      ...over,
    });
    for (const bad of [
      body({ hour: 24 }),
      body({ cadence: 'weekly' }), // needs its weekday
      body({ cadence: 'monthly' }), // needs its day
      body({ type: 'no_such_report' }),
      body({ recipientMembershipIds: [] }),
      body({ window: 'last_century' }),
    ]) {
      expect(
        (await exec.client.post(v1('reports/schedules'), bad)).status,
        JSON.stringify(bad),
      ).toBe(422);
    }
    const s = expectOk(await exec.client.post(v1('reports/schedules'), body()), 201);
    const paused = expectOk(
      await exec.client.patch(v1(`reports/schedules/${s.id}`), { active: false, name: 'Paused' }),
    );
    expect(paused).toMatchObject({ active: false, name: 'Paused', version: 2 });
    const weekly = expectOk(
      await exec.client.patch(v1(`reports/schedules/${s.id}`), {
        cadence: 'weekly',
        weekday: 1,
        hour: 9,
        active: true,
      }),
    );
    expect(weekly).toMatchObject({ cadence: 'weekly', weekday: 1, hour: 9, active: true });
    // 09:00 on a Monday in the organization zone
    const local = new Intl.DateTimeFormat('en-US', {
      timeZone: clock.zone,
      weekday: 'short',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(weekly.nextRunAt));
    const part = (type: string) => local.find((x) => x.type === type)?.value;
    expect(part('weekday')).toBe('Mon');
    expect(part('hour')).toBe('09');
    expect(
      (await owner.client.patch(v1(`reports/schedules/${s.id}`), { active: false })).status,
    ).toBe(404);
    // a paused schedule is not run
    expect(
      (await exec.client.patch(v1(`reports/schedules/${s.id}`), { active: false })).status,
    ).toBe(200);
    await new ReportSchedulesJob({
      db: w.workerDb,
      store,
      logger: silentLogger,
      options: { intervalMs: 60_000, batchSize: 50 },
      clock: () => new Date(Date.now() + 20 * 86_400_000),
    }).tick();
    expect(expectOk(await exec.client.get(v1(`reports/schedules/${s.id}/runs`))).items).toEqual([]);
  });
});

describe('DR-9 isolation between organizations', () => {
  it('DR-9a another organization never reads these figures, projects or exports', async () => {
    const outsider = seeded(w, t.orgB, 'executive');
    const dash = await dashboard(outsider.client);
    expect(dash.visibleProjects).toBe(0);
    expect(dash.metrics.budget.totals).toEqual([]);
    expect(
      (await outsider.client.get(v1('dashboards/executive'), { query: { projectId: pf.pa.id } }))
        .status,
    ).toBe(404);
    const report = await run(outsider.client, { type: 'budget_variance' });
    expect(report.rows).toEqual([]);
    expect(
      (
        await outsider.client.get(v1('reports/run'), {
          query: { type: 'projects_overview', projectId: pf.pa.id },
        })
      ).status,
    ).toBe(404);
    const crossing = w.as(t.orgA.users.executive, t.orgB.id);
    expect([401, 403]).toContain((await crossing.get(v1('dashboards/executive'))).status);
  });
});
