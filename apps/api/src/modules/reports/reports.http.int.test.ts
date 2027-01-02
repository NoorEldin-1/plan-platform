import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import { createObjectStore, exportKey, type ObjectStore } from '@plan/storage';
import { startSeaweedFs, type TestObjectStore } from '@plan/storage/testing';
import { expectForbidden, expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import type { ExportJobDto, ScheduleDto } from './reports.service.js';

// Task 3.12: reports and exports against the real module stack, PostgreSQL (RLS, grants) and a real S3 (SeaweedFS).
// Figures are asserted as arithmetic over rows this file inserts; the download tests prove access is re-evaluated
// when the file is fetched, not when it was requested.

let h: OrgAccessHarness;
let s3: TestObjectStore;
let store: ObjectStore;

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
  h = await bootOrgAccess(inject('infra'));
  store = createObjectStore(s3.config);
});
afterAll(async () => {
  await h?.close();
  await s3?.stop();
});

const uuid0 = '00000000-0000-4000-8000-000000000000';
let seq = 0;
interface ErrBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
const code = (res: { body: unknown }): string => (res.body as ErrBody).error.code;

interface Person {
  user: Awaited<ReturnType<TestOrg['addMember']>>['user'];
  membershipId: string;
}
interface World {
  t: TestOrg;
  orgId: string;
  owner: ActingClient;
  exec: ActingClient;
  execId: string;
  pm: ActingClient;
  employee: ActingClient;
  deptManager: ActingClient;
  d1: string;
  d2: string;
  sys: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  project(over?: Record<string, unknown>): Promise<{ id: string; code: string }>;
  budget(projectId: string, currency: string, lines: string[], spent: string[]): Promise<void>;
  setZone(zone: string): Promise<void>;
  /** A member whose report access is a custom role granted on specific projects only. */
  scopedTo(
    projectIds: string[],
    permissions?: string[],
  ): Promise<{ api: ActingClient; membershipId: string; grantIds: string[] }>;
}

async function world(label: string): Promise<World> {
  const t = await h.freshOrg(label);
  const orgId = t.org.id;
  const d1 = (await h.factories.department(orgId, { name: 'D1' })).id;
  const d2 = (await h.factories.department(orgId, { name: 'D2' })).id;
  const mk = async (
    role: string,
    options?: Parameters<TestOrg['addMember']>[1],
  ): Promise<Person> => {
    const m = await t.addMember(role, options);
    return { user: m.user, membershipId: m.membership.id };
  };
  const pm = await mk('project_manager');
  const exec = await mk('executive');
  const emp = await mk('employee');
  const dm = await mk('department_manager', { scope: { type: 'department', id: d1 } });
  const api = (p: Person): ActingClient => h.api.as(p.user, orgId);
  const sys: World['sys'] = (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } });
  const owner = h.api.as(t.owner.user, orgId);
  const role = await h.factories.role(orgId, {
    key: `scoped_exporter_${++seq}`,
    permissions: ['project.read', 'task.read', 'report.read', 'report.export'],
  });
  return {
    t,
    orgId,
    owner,
    exec: api(exec),
    execId: exec.membershipId,
    pm: api(pm),
    employee: api(emp),
    deptManager: api(dm),
    d1,
    d2,
    sys,
    async project(over = {}) {
      const c = `R${String(++seq).padStart(3, '0')}`;
      const res = await owner.post<{ id: string; code: string }>('projects', {
        title: `Project ${c}`,
        code: c,
        ownerMembershipId: pm.membershipId,
        startDate: '2026-01-01',
        targetDate: '2027-12-31',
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
    },
    budget: (projectId, currency, lines, spent) =>
      sys(async (tx) => {
        await tx.$executeRaw`INSERT INTO project_budget_settings (organization_id, project_id, currency, alert_threshold) VALUES (${orgId}::uuid, ${projectId}::uuid, ${currency}, 0.8) ON CONFLICT DO NOTHING`;
        const ids: string[] = [];
        for (const [i, planned] of lines.entries()) {
          const r = await tx.$queryRaw<
            { id: string }[]
          >`INSERT INTO budget_lines (organization_id, project_id, name, planned, position, created_by_membership_id) VALUES (${orgId}::uuid, ${projectId}::uuid, ${'L' + i}, ${planned}::numeric, ${i}, ${pm.membershipId}::uuid) RETURNING id::text AS id`;
          ids.push(r[0]!.id);
        }
        for (const [i, amount] of spent.entries())
          await tx.$executeRaw`INSERT INTO budget_expenses (organization_id, project_id, line_id, amount, incurred_on, created_by_membership_id) VALUES (${orgId}::uuid, ${projectId}::uuid, ${ids[i % ids.length]!}::uuid, ${amount}::numeric, '2026-03-05', ${pm.membershipId}::uuid)`;
      }),
    async setZone(zone) {
      await sys(
        (tx) =>
          tx.$executeRaw`UPDATE organizations SET time_zone = ${zone} WHERE id = ${orgId}::uuid`,
      );
    },
    async scopedTo(projectIds, permissions) {
      const m = await mk('employee'); // its own grant has no report access
      const custom = permissions
        ? await h.factories.role(orgId, { key: `scoped_custom_${++seq}`, permissions })
        : role;
      const grantIds: string[] = [];
      for (const id of projectIds)
        grantIds.push(
          (await h.factories.grantRole(orgId, m.membershipId, custom.key, { type: 'project', id }))
            .id,
        );
      return { api: api(m), membershipId: m.membershipId, grantIds };
    },
  };
}

interface RunBody {
  type: string;
  timeZone: string;
  period: { from: string; to: string };
  granularity: string;
  columns: { key: string }[];
  rows: Record<string, string | number | null>[];
  totals: { currency: string | null; values: Record<string, string | number | null> }[];
  scopeProjectIds: string[];
  refs: ({ kind: string; id: string } | null)[];
  rowCount: number;
  truncated: boolean;
}
const run = async (api: ActingClient, query: string): Promise<RunBody> => {
  const res = await api.get<RunBody>(`reports/run?${query}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};

describe('access', () => {
  it('rejects anonymous callers on every route', async () => {
    const w = await world('Anon');
    const anon = h.api.anonymous(w.orgId);
    for (const [method, path] of [
      ['GET', 'reports/types'],
      ['GET', 'reports/run?type=projects_overview'],
      ['POST', 'reports/exports'],
      ['GET', 'reports/exports'],
      ['GET', `reports/exports/${uuid0}`],
      ['GET', `reports/exports/${uuid0}/download`],
      ['POST', 'reports/schedules'],
      ['GET', 'reports/schedules'],
      ['PATCH', `reports/schedules/${uuid0}`],
      ['GET', `reports/schedules/${uuid0}/runs`],
    ] as const)
      expectUnauthorized(
        await anon.request(method, path, { body: method === 'GET' ? undefined : {} }),
      );
  });

  it('needs report.read to view and report.export to export or schedule', async () => {
    const w = await world('Roles');
    expectForbidden(await w.employee.get('reports/types'));
    expectForbidden(await w.employee.get('reports/run?type=projects_overview'));
    expectForbidden(await w.employee.post('reports/exports', { type: 'projects_overview' }));
    // A project manager reads reports but may not export them.
    expect((await w.pm.get('reports/run?type=projects_overview')).status).toBe(200);
    expectForbidden(await w.pm.post('reports/exports', { type: 'projects_overview' }));
    expectForbidden(await w.pm.get('reports/exports'));
    expectForbidden(await w.pm.get(`reports/exports/${uuid0}/download`));
    expectForbidden(await w.pm.get('reports/schedules'));
    expectForbidden(
      await w.pm.post('reports/schedules', {
        name: 'x',
        type: 'projects_overview',
        window: 'last_7_days',
        cadence: 'daily',
        hour: 8,
        recipientMembershipIds: [w.execId],
      }),
    );
    expect((await w.exec.get('reports/types')).status).toBe(200);
  });

  it('lists the registered report types', async () => {
    const w = await world('Types');
    const res = await w.exec.get<{ items: { id: string }[] }>('reports/types');
    expect(res.body.items.map((i) => i.id).sort()).toEqual([
      'budget_variance',
      'campaigns_overview',
      'overdue_tasks',
      'projects_overview',
      'risks_overview',
      'task_throughput',
      'team_performance',
      'time_by_period',
    ]);
  });
});

describe('validation', () => {
  it('rejects bad types, periods and filters with 422, unknown ids with 404, malformed ids with 400', async () => {
    const w = await world('Validation');
    const bad = [
      'type=nope&from=2026-01-01',
      'type=projects_overview&from=2026-13-40',
      'type=projects_overview&from=2026-12-10&to=2026-12-01',
      'type=projects_overview&from=2024-01-01&to=2026-12-01',
      'type=projects_overview&granularity=hour',
      'type=projects_overview&projectId=zzz',
      'type=projects_overview&bogus=1',
      'type=projects_overview&currency=US',
      '',
    ];
    for (const q of bad) expect((await w.exec.get(`reports/run?${q}`)).status, q).toBe(422);
    expect(code(await w.exec.get('reports/run?type=nope'))).toBe('REPORT_UNKNOWN_TYPE');
    expect(
      code(await w.exec.get('reports/run?type=projects_overview&from=2024-01-01&to=2026-12-01')),
    ).toBe('REPORT_INVALID_PERIOD');
    expect((await w.exec.get(`reports/run?type=projects_overview&projectId=${uuid0}`)).status).toBe(
      404,
    );
    expect((await w.exec.get('reports/exports/nope')).status).toBe(400);
    expect((await w.exec.get(`reports/exports/${uuid0}`)).status).toBe(404);
    expect((await w.exec.get(`reports/exports/${uuid0}/download`)).status).toBe(404);
    expect((await w.exec.post('reports/exports', { type: 'nope' })).status).toBe(422);
    expect(
      (await w.exec.post('reports/exports', { type: 'projects_overview', extra: 1 })).status,
    ).toBe(422);
    expect(
      (await w.exec.post('reports/exports', { type: 'projects_overview', format: 'pdf' })).status,
    ).toBe(422);
    expect(
      (await w.exec.post('reports/exports', { type: 'projects_overview', projectId: uuid0 }))
        .status,
    ).toBe(404);
  });
});

describe('figures', () => {
  it('budget variance is exact, grouped by currency and never summed across currencies', async () => {
    const w = await world('Budget');
    const a = await w.project({ currency: 'EGP' });
    const b = await w.project({ currency: 'USD' });
    const c = await w.project({ currency: 'USD' });
    await w.budget(a.id, 'EGP', ['600.00', '400.50'], ['700.10', '149.90']);
    await w.budget(b.id, 'USD', ['0.10'], ['0.05']);
    await w.budget(c.id, 'USD', ['0.20'], ['0.10']);
    const r = await run(w.exec, 'type=budget_variance&from=2026-03-01&to=2026-03-31');
    expect(
      r.rows.map((x) => [x.code, x.currency, x.planned, x.actual, x.variance, x.utilization]),
    ).toEqual([
      [a.code, 'EGP', '1000.50', '850.00', '150.50', '0.8496'],
      [b.code, 'USD', '0.10', '0.05', '0.05', '0.5000'],
      [c.code, 'USD', '0.20', '0.10', '0.10', '0.5000'],
    ]);
    // Exactly one total per currency (0.10 + 0.20 = 0.30, no float drift); no grand total across currencies.
    expect(r.totals).toEqual([
      {
        currency: 'EGP',
        values: expect.objectContaining({
          planned: '1000.50',
          actual: '850.00',
          variance: '150.50',
          projects: 1,
        }),
      },
      {
        currency: 'USD',
        values: expect.objectContaining({
          planned: '0.30',
          actual: '0.15',
          variance: '0.15',
          utilization: '0.5000',
          projects: 2,
        }),
      },
    ]);
    expect([...r.scopeProjectIds].sort()).toEqual([a.id, b.id, c.id].sort());
    // A period without those expenses: actual to date stays, actualInPeriod is zero.
    const later = await run(
      w.exec,
      `type=budget_variance&from=2026-04-01&to=2026-04-30&projectId=${a.id}`,
    );
    expect(later.rows[0]).toMatchObject({ actual: '850.00', actualInPeriod: '0.00' });
    // Filtering one currency keeps only that currency's rows and totals.
    const usd = await run(w.exec, 'type=budget_variance&currency=usd');
    expect(usd.rows.map((x) => x.currency)).toEqual(['USD', 'USD']);
    expect(usd.totals.map((x) => x.currency)).toEqual(['USD']);
  });

  it('cuts task days in the tenant time zone, including the 23-hour DST day', async () => {
    const w = await world('Zone');
    await w.setZone('America/New_York');
    const p = await w.project();
    for (const at of [
      '2026-03-08T04:59:59Z',
      '2026-03-08T05:00:00Z',
      '2026-03-09T03:59:59Z',
      '2026-03-09T04:00:00Z',
    ]) {
      const res = await w.pm.post<{ id: string }>(`projects/${p.id}/tasks`, { title: 'Task' });
      expect(res.status, res.text).toBe(201);
      await w.sys(
        (tx) =>
          tx.$executeRaw`UPDATE tasks SET created_at = ${at}::timestamptz WHERE id = ${res.body.id}::uuid`,
      );
    }
    const r = await run(
      w.exec,
      `type=task_throughput&from=2026-03-07&to=2026-03-09&granularity=day&projectId=${p.id}`,
    );
    expect(r.timeZone).toBe('America/New_York');
    expect(r.rows).toEqual([
      { bucket: '2026-03-07', created: 1, completed: 0 },
      { bucket: '2026-03-08', created: 2, completed: 0 },
      { bucket: '2026-03-09', created: 1, completed: 0 },
    ]);
    expect(r.totals[0]!.values).toEqual({ created: 4, completed: 0 });
    const weekly = await run(
      w.exec,
      `type=task_throughput&from=2026-03-02&to=2026-03-15&granularity=week&projectId=${p.id}`,
    );
    expect(weekly.rows.map((x) => [x.bucket, x.created])).toEqual([
      ['2026-03-02', 3],
      ['2026-03-09', 1],
    ]);
  });

  it('projects overview counts open, overdue and completed tasks', async () => {
    const w = await world('Overview');
    const p = await w.project();
    const mk = async (status: string, due: string | null) => {
      const res = await w.pm.post<{ id: string }>(`projects/${p.id}/tasks`, { title: 'T' });
      expect(res.status, res.text).toBe(201);
      await w.sys(
        (tx) =>
          tx.$executeRaw`UPDATE tasks SET status = ${status}::task_status, due_date = ${due}::date WHERE id = ${res.body.id}::uuid`,
      );
    };
    await mk('todo', '2020-01-01'); // open and overdue
    await mk('in_progress', null); // open, no due day: never overdue
    await mk('cancelled', '2020-01-01'); // not open
    await mk('completed', '2020-01-01'); // not open
    const r = await run(w.exec, `type=projects_overview&projectId=${p.id}`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ code: p.code, tasksTotal: 4, tasksOpen: 2, tasksOverdue: 1 });
    expect(r.totals[0]!.values).toMatchObject({ tasksTotal: 4, tasksOpen: 2, tasksOverdue: 1 });
  });

  it('shows each role only the projects its grant covers; an invisible project filter is a 404', async () => {
    const w = await world('Scope');
    const p1 = await w.project({ departmentId: w.d1 });
    const p2 = await w.project({ departmentId: w.d2 });
    expect((await run(w.exec, 'type=projects_overview')).rows.map((x) => x.code).sort()).toEqual(
      [p1.code, p2.code].sort(),
    );
    expect((await run(w.deptManager, 'type=projects_overview')).rows.map((x) => x.code)).toEqual([
      p1.code,
    ]);
    expect(
      (await w.deptManager.get(`reports/run?type=projects_overview&projectId=${p2.id}`)).status,
    ).toBe(404);
    const scoped = await w.scopedTo([p2.id]);
    expect((await run(scoped.api, 'type=projects_overview')).rows.map((x) => x.code)).toEqual([
      p2.code,
    ]);
  });

  it('offers drill-down only to records the caller may read', async () => {
    const w = await world('Drill');
    const p1 = await w.project({});
    const p2 = await w.project({});
    await w.budget(p1.id, 'USD', ['10.00'], ['1.00']);
    const ov = await run(w.exec, 'type=projects_overview');
    expect(ov.refs).toHaveLength(ov.rows.length);
    expect(ov.refs.map((r) => r!.id).sort()).toEqual([p1.id, p2.id].sort());
    expect(ov.refs.every((r) => r?.kind === 'project')).toBe(true);
    const bv = await run(w.exec, 'type=budget_variance');
    expect(bv.refs).toEqual([{ kind: 'project', id: p1.id }]);
    // A member scoped to one project gets a link to that project only (a project outside the scope is not even a row).
    const scoped = await w.scopedTo([p1.id]);
    const own = await run(scoped.api, 'type=projects_overview');
    expect(own.rows).toHaveLength(1);
    expect(own.refs).toEqual([{ kind: 'project', id: p1.id }]);
  });

  it('campaign reports: brand filter, studio visibility rule, per-currency totals, forbidden without social.read', async () => {
    const w = await world('Brands');
    const mkBrand = (name: string, members: string[], camp: string, amount: string, cur: string) =>
      w.sys(async (tx) => {
        const b = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO brands (organization_id, name, timezone, created_by_membership_id)
          VALUES (${w.orgId}::uuid, ${name}, 'UTC', ${w.execId}::uuid) RETURNING id::text AS id`;
        await tx.$executeRaw`
          INSERT INTO campaigns (organization_id, brand_id, name, status, start_date, end_date, owner_membership_id, budget, currency, created_by_membership_id)
          VALUES (${w.orgId}::uuid, ${b[0]!.id}::uuid, ${camp}, 'active', '2026-03-01', '2026-03-31', ${w.execId}::uuid, ${amount}::numeric, ${cur}, ${w.execId}::uuid)`;
        for (const m of members)
          await tx.$executeRaw`INSERT INTO brand_members (organization_id, brand_id, membership_id, added_by_membership_id) VALUES (${w.orgId}::uuid, ${b[0]!.id}::uuid, ${m}::uuid, ${w.execId}::uuid)`;
        return b[0]!.id;
      });
    const a = await mkBrand('Alpha', [w.execId], 'Spring', '0.10', 'USD');
    await mkBrand('Beta', [w.execId], 'Summer', '0.20', 'USD');
    await mkBrand('Gamma', [w.execId], 'Autumn', '5.00', 'EGP');
    await mkBrand('Hidden', [], 'Secret', '9.00', 'USD');
    const q = 'type=campaigns_overview&from=2026-03-01&to=2026-03-31';
    const all = await run(w.exec, q);
    expect(all.rows.map((r) => r.name)).toEqual(['Spring', 'Summer', 'Autumn']);
    expect(all.totals).toEqual([
      { currency: 'EGP', values: { budget: '5.00', campaigns: 1 } },
      { currency: 'USD', values: { budget: '0.30', campaigns: 2 } },
    ]);
    expect(all.refs.every((r) => r?.kind === 'campaign')).toBe(true);
    const one = await run(w.exec, `${q}&brandId=${a}`);
    expect(one.rows.map((r) => r.name)).toEqual(['Spring']);
    // Managers see every brand; the period filters out campaigns that do not overlap it.
    expect((await run(w.owner, q)).rows).toHaveLength(4);
    expect(
      (await run(w.exec, 'type=campaigns_overview&from=2027-01-01&to=2027-01-31')).rows,
    ).toEqual([]);
    // No social.read: 403, whatever the report permission.
    const anyProject = await w.project({});
    const noSocial = await w.scopedTo(
      [anyProject.id],
      ['report.read', 'report.export', 'project.read'],
    );
    const denied = await noSocial.api.get(`reports/run?${q}`);
    expect(denied.status).toBe(403);
    expect(code(denied)).toBe('REPORT_TYPE_FORBIDDEN');
    // A malformed brand id is a 400/422 validation error, never a query.
    expect((await w.exec.get(`reports/run?${q}&brandId=nope`)).status).toBeGreaterThanOrEqual(400);
  });

  it('is empty (not an error) when there is nothing to report on', async () => {
    const w = await world('Empty');
    const r = await run(w.exec, 'type=projects_overview');
    expect(r.rows).toEqual([]);
    expect(r.truncated).toBe(false);
    expect(r.timeZone).toBe('UTC');
  });
});

describe('cross-tenant', () => {
  it("never reads another organization's figures, projects or exports", async () => {
    const a = await world('XA');
    const b = await world('XB');
    const pa = await a.project();
    const pb = await b.project();
    await b.budget(pb.id, 'EGP', ['5.00'], ['1.00']);
    expect((await run(a.exec, 'type=budget_variance')).rows).toEqual([]);
    expect((await run(a.exec, 'type=projects_overview')).rows.map((x) => x.code)).toEqual([
      pa.code,
    ]);
    expect((await a.exec.get(`reports/run?type=projects_overview&projectId=${pb.id}`)).status).toBe(
      404,
    );
    const job = await b.exec.post<ExportJobDto>('reports/exports', { type: 'projects_overview' });
    expect(job.status, job.text).toBe(202);
    expect((await a.exec.get(`reports/exports/${job.body.id}`)).status).toBe(404);
    expect((await a.exec.get(`reports/exports/${job.body.id}/download`)).status).toBe(404);
    expect((await a.exec.get<{ items: unknown[] }>('reports/exports')).body.items).toEqual([]);
    // A user of org A is not a member of org B, whatever header they send.
    const asB = h.api.as(a.t.owner.user, b.orgId);
    expect((await asB.get(`reports/exports/${job.body.id}`)).status).toBe(403);
  });
});

describe('export requests', () => {
  it('queues a job with concrete dates, audits it and emits the event for the worker', async () => {
    const w = await world('Request');
    const res = await w.exec.post<ExportJobDto>('reports/exports', {
      type: 'budget_variance',
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(res.status, res.text).toBe(202);
    expect(res.body).toMatchObject({
      type: 'budget_variance',
      format: 'csv',
      status: 'queued',
      downloadable: false,
    });
    expect(res.body.params).toMatchObject({
      from: '2026-03-01',
      to: '2026-03-31',
      granularity: 'day', // 31 days: up to a month is cut in days
    });
    const events = await w.sys((tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'report.export_requested' } }),
    );
    expect(events.map((e) => e.payload)).toEqual([{ exportJobId: res.body.id }]);
    const audit = await w.sys((tx) =>
      tx.auditLog.findMany({ where: { operation: 'report.export.request' } }),
    );
    expect(audit.map((a) => a.resourceId)).toEqual([res.body.id]);
    // The default period is resolved when requested, so the file always matches what the user saw.
    const dflt = await w.exec.post<ExportJobDto>('reports/exports', { type: 'projects_overview' });
    const p = dflt.body.params as { from: string; to: string };
    expect(p.from < p.to).toBe(true);
    expect(
      (await w.exec.get<{ items: ExportJobDto[] }>('reports/exports')).body.items,
    ).toHaveLength(2);
    expect((await w.exec.get<ExportJobDto>(`reports/exports/${res.body.id}`)).body.id).toBe(
      res.body.id,
    );
  });

  it('allows a few exports at a time per member', async () => {
    const w = await world('Limit');
    for (let i = 0; i < 5; i++)
      expect((await w.exec.post('reports/exports', { type: 'projects_overview' })).status).toBe(
        202,
      );
    const sixth = await w.exec.post('reports/exports', { type: 'projects_overview' });
    expect(sixth.status).toBe(409);
    expect(code(sixth)).toBe('TOO_MANY_EXPORTS');
  });
});

describe('download re-checks access when the file is fetched', () => {
  /** A finished export, as the worker would have left it: a real object in the store and a completed row. */
  async function finished(
    w: World,
    owner: string,
    scope: string[],
    over: { expiresAt?: Date; type?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const key = exportKey(w.orgId, id);
    await store.put(key, Buffer.from('\uFEFFcode\r\nR1\r\n'), 'text/csv; charset=utf-8');
    const expires = over.expiresAt ?? new Date(Date.now() + 86_400_000);
    await w.sys(
      (tx) =>
        tx.$executeRaw`INSERT INTO export_jobs (id, organization_id, requested_by_membership_id, report_type, format, params, status, scope_project_ids, row_count, size_bytes, sha256, storage_key, file_name, completed_at, expires_at)
        VALUES (${id}::uuid, ${w.orgId}::uuid, ${owner}::uuid, ${over.type ?? 'projects_overview'}, 'csv', '{}'::jsonb, 'completed', ${scope}::uuid[], 1, 12, 'x', ${key}, 'projects_overview.csv', now(), ${expires}::timestamptz)`,
    );
    return id;
  }

  it('hands out a short-lived signed URL that serves the file', async () => {
    const w = await world('Download');
    const p = await w.project();
    const id = await finished(w, w.execId, [p.id]);
    const res = await w.exec.get<{ url: string; expiresAt: string; fileName: string }>(
      `reports/exports/${id}/download`,
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.fileName).toBe('projects_overview.csv');
    expect(new Date(res.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
    const file = await fetch(res.body.url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    // Response.text() strips a BOM, so compare the bytes.
    expect(Buffer.from(await file.arrayBuffer()).toString('utf8')).toBe('\uFEFFcode\r\nR1\r\n');
    const audit = await w.sys((tx) =>
      tx.auditLog.findMany({ where: { operation: 'report.export.download' } }),
    );
    expect(audit.map((a) => [a.resourceId, a.outcome])).toEqual([[id, 'success']]);
  });

  it('is refused (403, audited as denied, no URL) once access to any project in the file is revoked', async () => {
    const w = await world('Revoked');
    const p1 = await w.project();
    const p2 = await w.project();
    const m = await w.scopedTo([p1.id, p2.id]);
    const id = await finished(w, m.membershipId, [p1.id, p2.id]);
    expect((await m.api.get(`reports/exports/${id}/download`)).status).toBe(200);
    // Lose ONE of the two projects after the export was made.
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE membership_role_grants SET revoked_at = now() WHERE id = ${m.grantIds[1]!}::uuid`,
    );
    const denied = await m.api.get(`reports/exports/${id}/download`);
    expect(denied.status, denied.text).toBe(403);
    expect(code(denied)).toBe('EXPORT_ACCESS_REVOKED');
    expect(JSON.stringify(denied.body)).not.toContain('http');
    const audit = await w.sys((tx) =>
      tx.auditLog.findMany({
        where: { operation: 'report.export.download' },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audit.map((a) => a.outcome)).toEqual(['success', 'denied']);
    // An export limited to what the member can still see downloads fine.
    const fresh = await finished(w, m.membershipId, [p1.id]);
    expect((await m.api.get(`reports/exports/${fresh}/download`)).status).toBe(200);
    // Losing every report grant is refused before the export is even looked at.
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE membership_role_grants SET revoked_at = now() WHERE id = ${m.grantIds[0]!}::uuid`,
    );
    expectForbidden(await m.api.get(`reports/exports/${fresh}/download`));
  });

  it('a campaign export is refused once social.read is revoked (the file itself is not the authority)', async () => {
    const w = await world('CampaignRevoke');
    const p = await w.project();
    const m = await w.scopedTo([p.id]);
    // social.read arrives through a separate organization-level grant, which is the one that gets revoked.
    const social = await h.factories.role(w.orgId, {
      key: `social_reader_${++seq}`,
      permissions: ['social.read'],
    });
    const socialGrant = await h.factories.grantRole(w.orgId, m.membershipId, social.key);
    const id = await finished(w, m.membershipId, [], { type: 'campaigns_overview' });
    expect((await m.api.get(`reports/exports/${id}/download`)).status).toBe(200);
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE membership_role_grants SET revoked_at = now() WHERE id = ${socialGrant.id}::uuid`,
    );
    const denied = await m.api.get(`reports/exports/${id}/download`);
    expect(denied.status, denied.text).toBe(403);
    expect(code(denied)).toBe('EXPORT_ACCESS_REVOKED');
    expect(JSON.stringify(denied.body)).not.toContain('http');
    // Another export of the same member that needs nothing beyond report.export is unaffected.
    const plain = await finished(w, m.membershipId, [p.id]);
    expect((await m.api.get(`reports/exports/${plain}/download`)).status).toBe(200);
  });

  it('is refused when the member is suspended', async () => {
    const w = await world('Suspended');
    const m = await w.scopedTo([(await w.project()).id]);
    const id = await finished(w, m.membershipId, []);
    expect((await m.api.get(`reports/exports/${id}/download`)).status).toBe(200);
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${m.membershipId}::uuid`,
    );
    expect((await m.api.get(`reports/exports/${id}/download`)).status).toBe(403);
  });

  it('answers 409 while not ready, 410 once expired, 404 to anyone but the requester', async () => {
    const w = await world('States');
    const queued = await w.exec.post<ExportJobDto>('reports/exports', {
      type: 'projects_overview',
    });
    const notReady = await w.exec.get(`reports/exports/${queued.body.id}/download`);
    expect(notReady.status).toBe(409);
    expect(code(notReady)).toBe('EXPORT_NOT_READY');
    const old = await finished(w, w.execId, [], { expiresAt: new Date(Date.now() - 1000) });
    const expired = await w.exec.get(`reports/exports/${old}/download`);
    expect(expired.status).toBe(410);
    expect(code(expired)).toBe('EXPORT_EXPIRED');
    // the same once the worker has removed the file and its key
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE export_jobs SET storage_key = NULL, purged_at = now() WHERE id = ${old}::uuid`,
    );
    const purged = await w.exec.get(`reports/exports/${old}/download`);
    expect([purged.status, code(purged)]).toEqual([410, 'EXPORT_EXPIRED']);
    const mine = await finished(w, w.execId, []);
    // Even the organization owner cannot download somebody else's export.
    expect((await w.owner.get(`reports/exports/${mine}/download`)).status).toBe(404);
    expect((await w.owner.get(`reports/exports/${mine}`)).status).toBe(404);
  });
});

describe('schedules', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    name: 'Weekly budget',
    type: 'budget_variance',
    window: 'last_7_days',
    cadence: 'daily',
    hour: 8,
    ...over,
  });

  it('validates the timing, the type, the recipients and the project filter', async () => {
    const w = await world('SchedVal');
    const to = [w.execId];
    for (const bad of [
      body({ recipientMembershipIds: to, cadence: 'weekly' }), // needs weekday
      body({ recipientMembershipIds: to, cadence: 'monthly', dayOfMonth: 31 }),
      body({ recipientMembershipIds: to, weekday: 3 }), // daily takes no day
      body({ recipientMembershipIds: to, hour: 24 }),
      body({ recipientMembershipIds: to, window: 'forever' }),
      body({ recipientMembershipIds: [] }),
      body({ recipientMembershipIds: to, name: '' }),
      body({ recipientMembershipIds: to, extra: 1 }),
    ])
      expect((await w.exec.post('reports/schedules', bad)).status, JSON.stringify(bad)).toBe(422);
    expect(
      (await w.exec.post('reports/schedules', body({ recipientMembershipIds: to, type: 'nope' })))
        .status,
    ).toBe(422);
    expect(
      (
        await w.exec.post(
          'reports/schedules',
          body({ recipientMembershipIds: to, projectId: uuid0 }),
        )
      ).status,
    ).toBe(404);
    // Recipients must be active members of THIS organization.
    const other = await world('SchedOther');
    const foreign = await w.exec.post(
      'reports/schedules',
      body({ recipientMembershipIds: [other.execId] }),
    );
    expect(foreign.status).toBe(422);
    expect(code(foreign)).toBe('REPORT_RECIPIENT_INVALID');
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${w.execId}::uuid`,
    );
    expect(
      code(await w.owner.post('reports/schedules', body({ recipientMembershipIds: [w.execId] }))),
    ).toBe('REPORT_RECIPIENT_INVALID');
  });

  it('computes the next run in the tenant zone and keeps schedules private to their owner', async () => {
    const w = await world('SchedZone');
    await w.setZone('Asia/Dubai'); // UTC+4, no DST
    const created = await w.exec.post<ScheduleDto>(
      'reports/schedules',
      body({ recipientMembershipIds: [w.execId] }),
    );
    expect(created.status, created.text).toBe(201);
    const next = new Date(created.body.nextRunAt);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000);
    expect(next.getUTCHours()).toBe(4); // 08:00 in Dubai
    expect(created.body).toMatchObject({
      active: true,
      cadence: 'daily',
      recipientMembershipIds: [w.execId],
      version: 1,
    });
    expect(
      (await w.exec.get<{ items: ScheduleDto[] }>('reports/schedules')).body.items.map((s) => s.id),
    ).toEqual([created.body.id]);
    // Somebody else's schedule is a 404, and so are its runs.
    expect((await w.owner.get<{ items: ScheduleDto[] }>('reports/schedules')).body.items).toEqual(
      [],
    );
    expect(
      (await w.owner.patch(`reports/schedules/${created.body.id}`, { active: false })).status,
    ).toBe(404);
    expect((await w.owner.get(`reports/schedules/${created.body.id}/runs`)).status).toBe(404);
    expect(
      (await w.exec.get<{ items: unknown[] }>(`reports/schedules/${created.body.id}/runs`)).body
        .items,
    ).toEqual([]);
  });

  it('updates, pauses and re-targets a schedule', async () => {
    const w = await world('SchedEdit');
    const s = (
      await w.exec.post<ScheduleDto>(
        'reports/schedules',
        body({ recipientMembershipIds: [w.execId] }),
      )
    ).body;
    const paused = await w.exec.patch<ScheduleDto>(`reports/schedules/${s.id}`, {
      active: false,
      name: 'Paused',
    });
    expect(paused.body).toMatchObject({ active: false, name: 'Paused', version: 2 });
    const weekly = await w.exec.patch<ScheduleDto>(`reports/schedules/${s.id}`, {
      cadence: 'weekly',
      weekday: 1,
      hour: 9,
      active: true,
    });
    expect(weekly.status, weekly.text).toBe(200);
    expect(weekly.body).toMatchObject({ cadence: 'weekly', weekday: 1, hour: 9, active: true });
    expect(new Date(weekly.body.nextRunAt).getUTCDay()).toBe(1); // a Monday (UTC tenant)
    expect((await w.exec.patch(`reports/schedules/${s.id}`, { cadence: 'monthly' })).status).toBe(
      422,
    ); // needs its day
    expect((await w.exec.patch(`reports/schedules/${s.id}`, {})).status).toBe(422);
    const to = await w.exec.patch<ScheduleDto>(`reports/schedules/${s.id}`, {
      recipientMembershipIds: [w.execId, w.t.owner.membership.id],
    });
    expect([...to.body.recipientMembershipIds].sort()).toEqual(
      [w.execId, w.t.owner.membership.id].sort(),
    );
    expect((await w.exec.patch(`reports/schedules/${uuid0}`, { active: false })).status).toBe(404);
  });
});
