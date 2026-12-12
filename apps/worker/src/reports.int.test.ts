import { randomUUID } from 'node:crypto';
import { createDb, withSystem, type PrismaClient, type Tx } from '@plan/database';
import { nextRunAfter } from '@plan/reports';
import { createObjectStore, exportKey, type ObjectStore } from '@plan/storage';
import { startSeaweedFs, type TestObjectStore } from '@plan/storage/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PermanentDeliveryError, TransientDeliveryError } from './errors.js';
import { silentLogger } from './logger.js';
import { createExportJobHandler, processExportJob, ReportSchedulesJob } from './reports/index.js';
import { deterministicId, MAX_RUN_ATTEMPTS } from './reports/schedules.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 3.12: the worker produces report exports and runs scheduled reports as plan_worker (column-level grants,
// RLS), re-evaluating the requester's / recipient's access at the moment it runs.

let h: Harness;
let s3: TestObjectStore;
let store: ObjectStore;
let secondWorkerDb: PrismaClient;

beforeAll(async () => {
  s3 = await startSeaweedFs();
  h = await createHarness(inject('infra'));
  store = createObjectStore(s3.config);
  secondWorkerDb = createDb({
    connectionString: h.infra.workerUrl,
    max: 4,
    applicationName: 'plan-worker-test-2',
  });
});
afterAll(async () => {
  await secondWorkerDb?.$disconnect();
  await h?.close();
  await s3?.stop();
});

const BOM = '\uFEFF';
const NY = 'America/New_York';
const deps = (over: Partial<Parameters<typeof processExportJob>[0]> = {}) => ({
  db: h.workerDb,
  store,
  logger: silentLogger,
  ...over,
});

interface World {
  orgId: string;
  exec: string; // executive at organization level: report.read + report.export everywhere
  scoped: string; // custom role granted on P1 only
  reader: string; // project_manager: report.read but NOT report.export
  p1: string; // USD
  p2: string; // EGP
  sys: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

async function world(timeZone = 'UTC'): Promise<World> {
  const f = h.factories;
  const orgId = await h.newOrg();
  await f.installDefaultRoles(orgId);
  const sys: World['sys'] = (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } });
  await sys(
    (tx) =>
      tx.$executeRaw`UPDATE organizations SET time_zone = ${timeZone} WHERE id = ${orgId}::uuid`,
  );
  const member = async (label: string): Promise<string> =>
    (await f.membership(orgId, (await f.user({ displayName: label })).id)).id;
  const exec = await member('Exec');
  const scoped = await member('Scoped');
  const reader = await member('Reader');
  await f.grantRole(orgId, exec, 'executive');
  await f.grantRole(orgId, reader, 'project_manager');
  const project = async (code: string, currency: string): Promise<string> =>
    (
      await sys(
        (tx) => tx.$queryRaw<{ id: string }[]>`
          INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, currency, budget)
          VALUES (${orgId}::uuid, ${code}, ${'Project ' + code}, ${exec}::uuid, '2026-01-01', '2027-06-30', 'active', 'org', ${exec}::uuid, ${currency}, 1000.00)
          RETURNING id::text AS id`,
      )
    )[0]!.id;
  const p1 = await project('PA', 'USD');
  const p2 = await project('PB', 'EGP');
  // A custom role (permissions come from role_permissions, not the built-in catalogue), granted on ONE project.
  await f.role(orgId, {
    key: 'report_exporter',
    permissions: ['project.read', 'task.read', 'report.read', 'report.export'],
  });
  await f.grantRole(orgId, scoped, 'report_exporter', { type: 'project', id: p1 });
  return { orgId, exec, scoped, reader, p1, p2, sys };
}

/** Budget fixture: planned and spent amounts as exact decimal strings. */
async function budget(
  w: World,
  projectId: string,
  currency: string,
  lines: string[],
  spent: string[],
) {
  await w.sys(async (tx) => {
    await tx.$executeRaw`INSERT INTO project_budget_settings (organization_id, project_id, currency, alert_threshold) VALUES (${w.orgId}::uuid, ${projectId}::uuid, ${currency}, 0.8)`;
    const ids: string[] = [];
    for (const [i, planned] of lines.entries()) {
      const r = await tx.$queryRaw<
        { id: string }[]
      >`INSERT INTO budget_lines (organization_id, project_id, name, planned, position, created_by_membership_id) VALUES (${w.orgId}::uuid, ${projectId}::uuid, ${'L' + i}, ${planned}::numeric, ${i}, ${w.exec}::uuid) RETURNING id::text AS id`;
      ids.push(r[0]!.id);
    }
    for (const [i, amount] of spent.entries()) {
      await tx.$executeRaw`INSERT INTO budget_expenses (organization_id, project_id, line_id, amount, incurred_on, created_by_membership_id) VALUES (${w.orgId}::uuid, ${projectId}::uuid, ${ids[i % ids.length]!}::uuid, ${amount}::numeric, '2026-03-05', ${w.exec}::uuid)`;
    }
  });
}

async function task(
  w: World,
  projectId: string,
  status: string,
  createdAt: string,
): Promise<string> {
  return w.sys(async (tx) => {
    const r = await tx.$queryRaw<{ id: string }[]>`
      WITH c AS (
        INSERT INTO project_task_counters (organization_id, project_id, last_number)
        VALUES (${w.orgId}::uuid, ${projectId}::uuid, 1)
        ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
        RETURNING last_number
      )
      INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, created_at)
      SELECT ${w.orgId}::uuid, ${projectId}::uuid, c.last_number, 'TK-' || c.last_number, 'Task', ${status}::task_status, 'normal', ${w.exec}::uuid, ${createdAt}::timestamptz FROM c
      RETURNING id::text AS id`;
    return r[0]!.id;
  });
}

async function exportJob(
  w: World,
  requester: string,
  type: string,
  params: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID();
  await w.sys(
    (tx) =>
      tx.$executeRaw`INSERT INTO export_jobs (id, organization_id, requested_by_membership_id, report_type, format, params) VALUES (${id}::uuid, ${w.orgId}::uuid, ${requester}::uuid, ${type}, 'csv', ${JSON.stringify(params)}::jsonb)`,
  );
  return id;
}

interface JobRow {
  status: string;
  error_code: string | null;
  attempts: number;
  row_count: number | null;
  size_bytes: bigint | null;
  storage_key: string | null;
  file_name: string | null;
  scope: string[];
}
const job = (w: World, id: string): Promise<JobRow> =>
  w.sys(
    async (tx) =>
      (
        await tx.$queryRaw<
          JobRow[]
        >`SELECT status, error_code, attempts, row_count, size_bytes, storage_key, file_name, scope_project_ids::text[] AS scope FROM export_jobs WHERE id = ${id}::uuid`
      )[0]!,
  );
const read = async (key: string): Promise<string> =>
  (await store.get(key, 1_000_000))!.toString('utf8');

describe('export jobs', () => {
  it('writes the exact CSV: money per currency, never mixed, exact decimals', async () => {
    const w = await world();
    await budget(w, w.p1, 'USD', ['600.00', '400.50'], ['700.10', '149.90']);
    await budget(w, w.p2, 'EGP', ['0.10', '0.20'], ['0.05']);
    const id = await exportJob(w, w.exec, 'budget_variance', {
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(await processExportJob(deps(), w.orgId, id)).toBe('completed');
    const row = await job(w, id);
    expect(row).toMatchObject({ status: 'completed', error_code: null, attempts: 1, row_count: 2 });
    expect(row.file_name).toBe('budget_variance_2026-03-01_2026-03-31.csv');
    expect([...row.scope].sort()).toEqual([w.p1, w.p2].sort());
    const csv = await read(row.storage_key!);
    expect(csv).toBe(
      BOM +
        'code,title,titleAr,currency,planned,actual,actualInPeriod,variance,utilization\r\n' +
        // EGP before USD; 0.10 + 0.20 is exactly 0.30 (no float drift); 0.30 - 0.05 = 0.25
        'PB,Project PB,,EGP,0.30,0.05,0.05,0.25,0.1667\r\n' +
        'PA,Project PA,,USD,1000.50,850.00,850.00,150.50,0.8496\r\n' +
        'TOTAL,,,EGP,0.30,0.05,0.05,0.25,0.1667\r\n' +
        'TOTAL,,,USD,1000.50,850.00,850.00,150.50,0.8496\r\n',
    );
    expect(Number(row.size_bytes)).toBe(Buffer.byteLength(csv));
    // A redelivered event does nothing.
    expect(await processExportJob(deps(), w.orgId, id)).toBe('skipped');
  });

  it('cuts days in the tenant zone, including the 23-hour spring-forward day', async () => {
    const w = await world(NY);
    // New York changed to summer time on 2026-03-08: that local day runs 05:00Z -> 2026-03-09T04:00Z.
    await task(w, w.p1, 'todo', '2026-03-08T04:59:59Z'); // 7 March 23:59:59 local
    await task(w, w.p1, 'todo', '2026-03-08T05:00:00Z'); // 8 March 00:00:00 local
    await task(w, w.p1, 'todo', '2026-03-09T03:59:59Z'); // 8 March 23:59:59 local
    await task(w, w.p1, 'todo', '2026-03-09T04:00:00Z'); // 9 March 00:00:00 local
    const id = await exportJob(w, w.exec, 'task_throughput', {
      from: '2026-03-07',
      to: '2026-03-09',
      granularity: 'day',
      projectId: w.p1,
    });
    expect(await processExportJob(deps(), w.orgId, id)).toBe('completed');
    expect(await read((await job(w, id)).storage_key!)).toBe(
      BOM +
        'bucket,created,completed\r\n2026-03-07,1,0\r\n2026-03-08,2,0\r\n2026-03-09,1,0\r\n' +
        'TOTAL,4,0\r\n',
    );
    // Weekly buckets start on Monday: 2 March and 9 March.
    const weekly = await exportJob(w, w.exec, 'task_throughput', {
      from: '2026-03-02',
      to: '2026-03-15',
      granularity: 'week',
      projectId: w.p1,
    });
    await processExportJob(deps(), w.orgId, weekly);
    expect(await read((await job(w, weekly)).storage_key!)).toBe(
      BOM + 'bucket,created,completed\r\n2026-03-02,3,0\r\n2026-03-09,1,0\r\nTOTAL,4,0\r\n',
    );
  });

  it('counts a task completed once, only while it stays completed, on its local completion day', async () => {
    const w = await world(NY);
    const done = await task(w, w.p1, 'completed', '2026-03-01T12:00:00Z');
    const reopened = await task(w, w.p1, 'in_progress', '2026-03-01T12:00:00Z');
    await w.sys(async (tx) => {
      for (const [t, at] of [
        [done, '2026-03-09T03:00:00Z'], // 8 March 23:00 local
        [done, '2026-03-09T04:30:00Z'], // completed again on 9 March local: counted once, on the latest day
        [reopened, '2026-03-09T05:00:00Z'], // later reopened: not counted
      ] as const)
        await tx.$executeRaw`INSERT INTO task_status_history (organization_id, project_id, task_id, to_status, action, task_version, created_at) VALUES (${w.orgId}::uuid, ${w.p1}::uuid, ${t}::uuid, 'completed', 'approve', 1, ${at}::timestamptz)`;
    });
    const id = await exportJob(w, w.exec, 'task_throughput', {
      from: '2026-03-08',
      to: '2026-03-09',
      granularity: 'day',
      projectId: w.p1,
    });
    await processExportJob(deps(), w.orgId, id);
    expect(await read((await job(w, id)).storage_key!)).toBe(
      BOM + 'bucket,created,completed\r\n2026-03-08,0,0\r\n2026-03-09,0,1\r\nTOTAL,0,1\r\n',
    );
  });

  it('time totals come from the summed minutes, not from rounded rows; voided and running entries are excluded', async () => {
    const w = await world(NY);
    await w.sys(async (tx) => {
      const entry = (status: string, startedAt: string, minutes: number | null) =>
        tx.$executeRaw`INSERT INTO time_entries (organization_id, membership_id, project_id, source, status, started_at, ended_at, duration_minutes, work_date, time_zone)
          VALUES (${w.orgId}::uuid, ${w.exec}::uuid, ${w.p1}::uuid, ${status === 'running' ? 'timer' : 'manual'}, ${status},
                  ${startedAt}::timestamptz, ${minutes === null ? null : new Date(new Date(startedAt).getTime() + minutes * 60_000)}::timestamptz,
                  ${minutes}, ${startedAt.slice(0, 10)}::date, 'UTC')`;
      await entry('recorded', '2026-03-08T04:30:00Z', 100); // 7 March 23:30 local
      await entry('recorded', '2026-03-08T05:30:00Z', 100); // 8 March 00:30 local
      await entry('voided', '2026-03-08T06:00:00Z', 60);
      await entry('running', '2026-03-08T07:00:00Z', null);
    });
    const id = await exportJob(w, w.exec, 'time_by_period', {
      from: '2026-03-07',
      to: '2026-03-08',
      granularity: 'day',
    });
    await processExportJob(deps(), w.orgId, id);
    expect(await read((await job(w, id)).storage_key!)).toBe(
      BOM +
        'bucket,code,title,titleAr,minutes,hours\r\n2026-03-07,PA,Project PA,,100,1.67\r\n2026-03-08,PA,Project PA,,100,1.67\r\n' +
        'TOTAL,,,,200,3.33\r\n',
    );
  });

  it('re-checks the requester at run time: revoked grant, suspended member, hidden project -> no file', async () => {
    const w = await world();
    await budget(w, w.p1, 'USD', ['10.00'], []);
    // 1. a grant revoked after the request was made
    const revoked = await h.factories.user({ displayName: 'Soon revoked' });
    const m1 = (await h.factories.membership(w.orgId, revoked.id)).id;
    const grant = await h.factories.grantRole(w.orgId, m1, 'executive');
    const a = await exportJob(w, m1, 'budget_variance', {});
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE membership_role_grants SET revoked_at = now() WHERE id = ${grant.id}::uuid`,
    );
    expect(await processExportJob(deps(), w.orgId, a)).toBe('denied');
    expect(await job(w, a)).toMatchObject({
      status: 'denied',
      error_code: 'access_revoked',
      storage_key: null,
    });
    expect(await store.head(exportKey(w.orgId, a))).toBeNull();
    // 2. a suspended member
    const suspended = await h.factories.user({ displayName: 'Suspended' });
    const m2 = (await h.factories.membership(w.orgId, suspended.id)).id;
    await h.factories.grantRole(w.orgId, m2, 'executive');
    const b = await exportJob(w, m2, 'budget_variance', {});
    await w.sys(
      (tx) => tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${m2}::uuid`,
    );
    expect(await processExportJob(deps(), w.orgId, b)).toBe('denied');
    expect((await job(w, b)).error_code).toBe('membership_inactive');
    // 3. a role that reads but may not export
    const c = await exportJob(w, w.reader, 'budget_variance', {});
    expect(await processExportJob(deps(), w.orgId, c)).toBe('denied');
    expect((await job(w, c)).error_code).toBe('access_revoked');
    // 4. a project filter outside the member's scope looks like a project that does not exist
    const d = await exportJob(w, w.scoped, 'budget_variance', { projectId: w.p2 });
    expect(await processExportJob(deps(), w.orgId, d)).toBe('denied');
    expect((await job(w, d)).error_code).toBe('scope_not_visible');
  });

  it('a scoped member exports only the projects the grant covers', async () => {
    const w = await world();
    await budget(w, w.p1, 'USD', ['10.00'], ['1.00']);
    await budget(w, w.p2, 'EGP', ['20.00'], ['2.00']);
    const id = await exportJob(w, w.scoped, 'budget_variance', {});
    expect(await processExportJob(deps(), w.orgId, id)).toBe('completed');
    const row = await job(w, id);
    expect(row.scope).toEqual([w.p1]);
    const csv = await read(row.storage_key!);
    expect(csv).toContain('PA,');
    expect(csv).not.toContain('PB');
    expect(csv).not.toContain('EGP');
  });

  it('retries a storage failure, then fails the job after the last attempt', async () => {
    const w = await world();
    const broken: ObjectStore = { ...store, put: () => Promise.reject(new Error('store down')) };
    const id = await exportJob(w, w.exec, 'projects_overview', {});
    await expect(processExportJob(deps({ store: broken }), w.orgId, id)).rejects.toBeInstanceOf(
      TransientDeliveryError,
    );
    expect(await job(w, id)).toMatchObject({ status: 'running', attempts: 1 });
    await expect(processExportJob(deps({ store: broken }), w.orgId, id)).rejects.toBeInstanceOf(
      TransientDeliveryError,
    );
    expect(await processExportJob(deps({ store: broken }), w.orgId, id)).toBe('failed');
    expect(await job(w, id)).toMatchObject({
      status: 'failed',
      error_code: 'generation_failed',
      attempts: 3,
    });
  });

  it('a request that can never succeed fails at once; a malformed event is dead-lettered', async () => {
    const w = await world();
    const id = await exportJob(w, w.exec, 'no_such_report', {});
    expect(await processExportJob(deps(), w.orgId, id)).toBe('failed');
    expect((await job(w, id)).error_code).toBe('unknown_report_type');
    const handler = createExportJobHandler(deps());
    await expect(
      handler.handle({ organizationId: w.orgId, payload: { exportJobId: 'nope' } } as never),
    ).rejects.toBeInstanceOf(PermanentDeliveryError);
  });

  it("never touches another tenant's job (cross-tenant)", async () => {
    const a = await world();
    const b = await world();
    const id = await exportJob(b, b.exec, 'projects_overview', {});
    expect(await processExportJob(deps(), a.orgId, id)).toBe('skipped'); // RLS hides it
    expect((await job(b, id)).status).toBe('queued');
  });
});

describe('scheduled reports', () => {
  interface Schedule {
    id: string;
  }
  async function schedule(
    w: World,
    recipients: string[],
    over: { hour?: number; window?: string; active?: boolean; nextRunAt?: string } = {},
  ): Promise<Schedule> {
    const id = randomUUID();
    await w.sys(async (tx) => {
      await tx.$executeRaw`INSERT INTO report_schedules (id, organization_id, owner_membership_id, name, report_type, params, cadence, hour, active, next_run_at)
        VALUES (${id}::uuid, ${w.orgId}::uuid, ${w.exec}::uuid, 'Weekly budget', 'budget_variance', ${JSON.stringify({ window: over.window ?? 'last_7_days' })}::jsonb,
                'daily', ${over.hour ?? 8}, ${over.active ?? true}, ${over.nextRunAt ?? '2026-03-07T13:00:00Z'}::timestamptz)`;
      for (const r of recipients)
        await tx.$executeRaw`INSERT INTO report_schedule_recipients (organization_id, schedule_id, membership_id) VALUES (${w.orgId}::uuid, ${id}::uuid, ${r}::uuid)`;
    });
    return { id };
  }
  const ledger = (w: World, id: string) =>
    w.sys(
      (tx) =>
        tx.$queryRaw<
          { member: string; outcome: string; reason: string | null; job: string | null }[]
        >`
        SELECT recipient_membership_id::text AS member, outcome, reason, export_job_id::text AS job
          FROM report_schedule_runs WHERE schedule_id = ${id}::uuid ORDER BY outcome, member`,
    );
  const jobsOf = (w: World, id: string) =>
    w.sys(
      (tx) =>
        tx.$queryRaw<{ requested_by: string; params: Record<string, string>; status: string }[]>`
        SELECT requested_by_membership_id::text AS requested_by, params, status FROM export_jobs WHERE schedule_id = ${id}::uuid`,
    );
  const job2 = (w: World, clock: () => Date, db = h.workerDb) =>
    new ReportSchedulesJob({
      db,
      store,
      logger: silentLogger,
      options: { intervalMs: 60_000, batchSize: 50 },
      clock,
    });
  const at = (iso: string) => () => new Date(iso);

  it('delivers to recipients who still have access and withholds from those who lost it', async () => {
    const w = await world(NY);
    await budget(w, w.p1, 'USD', ['100.00'], ['25.00']);
    const lost = (
      await h.factories.membership(w.orgId, (await h.factories.user({ displayName: 'Lost' })).id)
    ).id;
    const lostGrant = await h.factories.grantRole(w.orgId, lost, 'executive');
    const gone = (
      await h.factories.membership(w.orgId, (await h.factories.user({ displayName: 'Gone' })).id)
    ).id;
    await h.factories.grantRole(w.orgId, gone, 'executive');
    const s = await schedule(w, [w.exec, w.scoped, w.reader, lost, gone]);
    // Access changes AFTER the schedule was created, BEFORE it runs.
    await w.sys(async (tx) => {
      await tx.$executeRaw`UPDATE membership_role_grants SET revoked_at = now() WHERE id = ${lostGrant.id}::uuid`;
      await tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${gone}::uuid`;
    });
    // 03:30Z on 8 March is still 7 March (22:30) in New York: the window ends on the tenant's today, not UTC's.
    const result = await job2(w, at('2026-03-08T03:30:00Z')).tick();
    expect(result).toMatchObject({ due: 1, ran: 1, delivered: 2, denied: 3, failed: 0 });

    const rows = await ledger(w, s.id);
    const by = new Map(rows.map((r) => [r.member, r]));
    expect(by.get(w.exec)).toMatchObject({ outcome: 'delivered', reason: null });
    expect(by.get(w.scoped)).toMatchObject({ outcome: 'delivered' });
    expect(by.get(w.reader)).toMatchObject({
      outcome: 'denied',
      reason: 'access_revoked',
      job: null,
    });
    expect(by.get(lost)).toMatchObject({ outcome: 'denied', reason: 'access_revoked', job: null });
    expect(by.get(gone)).toMatchObject({
      outcome: 'denied',
      reason: 'membership_inactive',
      job: null,
    });
    expect(rows.every((r) => r.outcome !== 'pending')).toBe(true);

    // Only the two who kept access got a file, and the window was resolved on the tenant-local day (7 March).
    const jobs = await jobsOf(w, s.id);
    expect(jobs.map((j) => j.requested_by).sort()).toEqual([w.exec, w.scoped].sort());
    for (const j of jobs) {
      expect(j.status).toBe('completed');
      expect(j.params).toMatchObject({ from: '2026-03-01', to: '2026-03-07' });
    }
    // The scoped recipient's file holds only their project.
    const scopedJob = await w.sys(
      (tx) =>
        tx.$queryRaw<
          { scope: string[] }[]
        >`SELECT scope_project_ids::text[] AS scope FROM export_jobs WHERE id = ${by.get(w.scoped)!.job}::uuid`,
    );
    expect(scopedJob[0]!.scope).toEqual([w.p1]);

    // The next run is the next 08:00 New York instant (EST->EDT change on the 8th): 12:00Z on 8 March.
    const next = await w.sys(
      (tx) =>
        tx.$queryRaw<
          { n: Date; l: Date }[]
        >`SELECT next_run_at AS n, last_run_at AS l FROM report_schedules WHERE id = ${s.id}::uuid`,
    );
    expect(next[0]!.n.toISOString()).toBe(
      nextRunAfter(
        new Date('2026-03-08T03:30:00Z'),
        { cadence: 'daily', hour: 8 },
        NY,
      ).toISOString(),
    );
    expect(next[0]!.n.toISOString()).toBe('2026-03-08T12:00:00.000Z');
    expect(next[0]!.l.toISOString()).toBe('2026-03-08T03:30:00.000Z');

    // Nothing is due again: no second delivery for the same run.
    expect(await job2(w, at('2026-03-08T03:31:00Z')).tick()).toMatchObject({ due: 0, ran: 0 });
    expect((await jobsOf(w, s.id)).length).toBe(2);
  });

  it('two workers racing for the same schedule produce each delivery once', async () => {
    const w = await world();
    const s = await schedule(w, [w.exec, w.scoped], { nextRunAt: '2026-03-07T08:00:00Z' });
    const clock = at('2026-03-07T09:00:00Z');
    const [r1, r2] = await Promise.all([
      job2(w, clock).tick(),
      job2(w, clock, secondWorkerDb).tick(),
    ]);
    expect(r1.ran + r2.ran).toBe(1);
    expect((await jobsOf(w, s.id)).length).toBe(2);
    expect((await ledger(w, s.id)).filter((r) => r.outcome === 'delivered').length).toBe(2);
  });

  it('skips paused schedules and does not replay runs missed during an outage', async () => {
    const w = await world();
    const paused = await schedule(w, [w.exec], {
      active: false,
      nextRunAt: '2026-03-01T08:00:00Z',
    });
    const stale = await schedule(w, [w.exec], { nextRunAt: '2026-03-01T08:00:00Z' });
    const result = await job2(w, at('2026-03-07T09:00:00Z')).tick();
    expect(result).toMatchObject({ due: 1, ran: 1 });
    expect(await ledger(w, paused.id)).toEqual([]);
    expect((await jobsOf(w, stale.id)).length).toBe(1); // one run, not six
    const next = await w.sys(
      (tx) =>
        tx.$queryRaw<
          { n: Date }[]
        >`SELECT next_run_at AS n FROM report_schedules WHERE id = ${stale.id}::uuid`,
    );
    expect(next[0]!.n.toISOString()).toBe('2026-03-08T08:00:00.000Z');
  });

  it("one scan runs every tenant's schedule under that tenant only", async () => {
    const a = await world();
    const b = await world();
    const sb = await schedule(b, [b.exec], { nextRunAt: '2026-03-07T08:00:00Z' });
    await schedule(a, [a.exec], { nextRunAt: '2026-03-07T08:00:00Z' });
    await job2(a, at('2026-03-07T09:00:00Z')).tick();
    // Each schedule ran under its own tenant: every export belongs to its schedule's organization.
    const cross = await a.sys(
      (tx) =>
        tx.$queryRaw<
          { n: bigint }[]
        >`SELECT count(*) AS n FROM export_jobs WHERE schedule_id = ${sb.id}::uuid`,
    );
    expect(Number(cross[0]!.n)).toBe(0);
    expect((await jobsOf(b, sb.id)).length).toBe(1);
  });
  describe('crash recovery, retries and notifications', () => {
    const pendingRun = async (
      w: World,
      scheduleId: string,
      member: string,
      claimedAt: string,
      attempts = 1,
    ): Promise<string> => {
      const id = randomUUID();
      await w.sys(
        (
          tx,
        ) => tx.$executeRaw`INSERT INTO report_schedule_runs (id, organization_id, schedule_id, recipient_membership_id, run_at, outcome, claimed_at, attempts)
          VALUES (${id}::uuid, ${w.orgId}::uuid, ${scheduleId}::uuid, ${member}::uuid, '2026-03-07T07:00:00Z', 'pending', ${claimedAt}::timestamptz, ${attempts})`,
      );
      return id;
    };
    const userOf = (w: World, member: string) =>
      w.sys(
        async (tx) =>
          (
            await tx.$queryRaw<
              { u: string }[]
            >`SELECT user_id::text AS u FROM memberships WHERE id = ${member}::uuid`
          )[0]!.u,
      );
    const notifications = (w: World, userId: string) =>
      // Notifications are visible to their recipient only: read them in that user's context.
      withSystem(
        (tx) =>
          tx.$queryRaw<{ event_type: string; link: string; resource_type: string }[]>`
            SELECT event_type, link, resource_type FROM notifications
             WHERE organization_id = ${w.orgId}::uuid AND recipient_user_id = ${userId}::uuid`,
        { db: h.systemDb, context: { orgId: w.orgId, userId } },
      );
    /** Wraps the store: `put` fails `failures` times first. */
    const flaky = (state: { failures: number; puts: number }): ObjectStore =>
      new Proxy(store, {
        get(target, prop) {
          if (prop === 'put')
            return async (...args: Parameters<ObjectStore['put']>) => {
              state.puts += 1;
              if (state.failures > 0) {
                state.failures -= 1;
                throw new Error('object store timeout');
              }
              return target.put(...args);
            };
          const v = (target as never as Record<string | symbol, unknown>)[prop];
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      });
    const jobWith = (
      clock: () => Date,
      over: Partial<ConstructorParameters<typeof ReportSchedulesJob>[0]> = {},
    ) =>
      new ReportSchedulesJob({
        db: h.workerDb,
        store,
        logger: silentLogger,
        options: { intervalMs: 60_000, batchSize: 50 },
        clock,
        sleep: async () => undefined,
        ...over,
      });

    it('takes over a run a dead worker left pending, delivers it once, and notifies the recipient', async () => {
      const w = await world();
      await budget(w, w.p1, 'USD', ['100.00'], ['25.00']);
      const s = await schedule(w, [w.exec], { nextRunAt: '2026-04-01T08:00:00Z' });
      await pendingRun(w, s.id, w.exec, '2026-03-07T08:00:00Z');
      const first = await jobWith(at('2026-03-07T09:00:00Z')).tick();
      expect(first.recovered).toBeGreaterThanOrEqual(1); // ticks are global: other worlds' stale runs may be taken too
      expect(await ledger(w, s.id)).toEqual([
        expect.objectContaining({ member: w.exec, outcome: 'delivered', reason: null }),
      ]);
      expect((await jobsOf(w, s.id)).length).toBe(1);
      const mine = await notifications(w, await userOf(w, w.exec));
      expect(mine).toEqual([
        { event_type: 'report.ready', link: '/reports', resource_type: 'export_job' },
      ]);
      // Another tick finds nothing stale: no second file, no second notification.
      await jobWith(at('2026-03-07T09:30:00Z')).tick();
      expect((await jobsOf(w, s.id)).length).toBe(1);
      expect((await notifications(w, await userOf(w, w.exec))).length).toBe(1);
    });

    it('leaves a run alone while its lease is fresh, and abandons one that was tried too often', async () => {
      const w = await world();
      const s = await schedule(w, [w.exec, w.scoped], { nextRunAt: '2026-04-01T08:00:00Z' });
      await pendingRun(w, s.id, w.exec, '2026-03-07T08:58:00Z');
      await pendingRun(w, s.id, w.scoped, '2026-03-07T08:00:00Z', MAX_RUN_ATTEMPTS);
      const r = await jobWith(at('2026-03-07T09:00:00Z')).tick();
      expect(r).toMatchObject({ recovered: 0, failed: 1 });
      const by = new Map((await ledger(w, s.id)).map((x) => [x.member, x]));
      expect(by.get(w.exec)).toMatchObject({ outcome: 'pending' });
      expect(by.get(w.scoped)).toMatchObject({ outcome: 'failed', reason: 'abandoned' });
      expect((await jobsOf(w, s.id)).length).toBe(0);
    });

    it('a run whose file and record already exist is only marked delivered (no duplicate)', async () => {
      const w = await world();
      const s = await schedule(w, [w.exec], { nextRunAt: '2026-04-01T08:00:00Z' });
      const runId = await pendingRun(w, s.id, w.exec, '2026-03-07T08:00:00Z');
      const jobId = deterministicId(`report-run:${runId}`);
      await w.sys(
        (
          tx,
        ) => tx.$executeRaw`INSERT INTO export_jobs (id, organization_id, requested_by_membership_id, report_type, format, params, status, schedule_id, storage_key, size_bytes, sha256, completed_at, expires_at)
          VALUES (${jobId}::uuid, ${w.orgId}::uuid, ${w.exec}::uuid, 'budget_variance', 'csv', '{}'::jsonb, 'completed', ${s.id}::uuid, 'exports/x', 1, 'x', now(), now() + interval '1 day')`,
      );
      const r = await jobWith(at('2026-03-07T09:00:00Z')).tick();
      expect(r).toMatchObject({ recovered: 1, delivered: 1 });
      expect((await jobsOf(w, s.id)).length).toBe(1);
      expect((await ledger(w, s.id))[0]).toMatchObject({ outcome: 'delivered', job: jobId });
    });

    it('retries a transient storage error with backoff and jitter, then delivers exactly once', async () => {
      const w = await world();
      await budget(w, w.p1, 'USD', ['100.00'], ['25.00']);
      const s = await schedule(w, [w.exec], { nextRunAt: '2026-03-07T08:00:00Z' });
      const state = { failures: 2, puts: 0 };
      const waits: number[] = [];
      const r = await jobWith(at('2026-03-07T09:00:00Z'), {
        store: flaky(state),
        sleep: async (ms) => void waits.push(ms),
        random: () => 0.5,
      }).tick();
      expect(r).toMatchObject({ ran: 1, delivered: 1, failed: 0, retry: 0 });
      expect(state.puts).toBe(3);
      // base 200ms doubling, "equal jitter" with random = 0.5: 150 then 300
      expect(waits).toEqual([150, 300]);
      expect((await jobsOf(w, s.id)).length).toBe(1);
      expect((await ledger(w, s.id))[0]).toMatchObject({ outcome: 'delivered' });
    });

    it('keeps retrying across leases, then fails with retries_exhausted (never forever)', async () => {
      const w = await world();
      await budget(w, w.p1, 'USD', ['100.00'], ['25.00']);
      const s = await schedule(w, [w.exec], { nextRunAt: '2026-03-07T08:00:00Z' });
      const down = flaky({ failures: 1_000, puts: 0 });
      const run = (iso: string) => jobWith(at(iso), { store: down }).tick();
      const attempts = async () =>
        (
          await w.sys(
            (tx) =>
              tx.$queryRaw<
                { attempts: number }[]
              >`SELECT attempts FROM report_schedule_runs WHERE schedule_id = ${s.id}::uuid`,
          )
        )[0]!.attempts;
      // Ticks are global (other worlds' stale runs are taken too), so assert on this schedule's own ledger.
      await run('2026-03-07T09:00:00Z');
      expect((await ledger(w, s.id))[0]).toMatchObject({ outcome: 'pending' });
      expect(await attempts()).toBe(1);
      await run('2026-03-07T09:06:00Z');
      expect((await ledger(w, s.id))[0]).toMatchObject({ outcome: 'pending' });
      expect(await attempts()).toBe(2);
      await run('2026-03-07T09:12:00Z');
      expect((await ledger(w, s.id))[0]).toMatchObject({
        outcome: 'failed',
        reason: 'retries_exhausted',
      });
      expect((await jobsOf(w, s.id)).length).toBe(0);
    });

    it('a permanent error (unknown report type) fails at once without retrying', async () => {
      const w = await world();
      const id = randomUUID();
      await w.sys(async (tx) => {
        await tx.$executeRaw`INSERT INTO report_schedules (id, organization_id, owner_membership_id, name, report_type, params, cadence, hour, active, next_run_at)
          VALUES (${id}::uuid, ${w.orgId}::uuid, ${w.exec}::uuid, 'Bad', 'no_such_report', '{"window":"last_7_days"}'::jsonb, 'daily', 8, true, '2026-03-07T08:00:00Z')`;
        await tx.$executeRaw`INSERT INTO report_schedule_recipients (organization_id, schedule_id, membership_id) VALUES (${w.orgId}::uuid, ${id}::uuid, ${w.exec}::uuid)`;
      });
      const waits: number[] = [];
      const r = await jobWith(at('2026-03-07T09:00:00Z'), {
        sleep: async (ms) => void waits.push(ms),
      }).tick();
      expect(r).toMatchObject({ failed: 1, retry: 0 });
      expect(waits).toEqual([]);
      expect((await ledger(w, id))[0]).toMatchObject({
        outcome: 'failed',
        reason: 'generation_failed',
      });
    });

    it('removes the stored file when its record cannot be written, and a later try succeeds', async () => {
      const w = await world();
      await budget(w, w.p1, 'USD', ['100.00'], ['25.00']);
      const s = await schedule(w, [w.exec], { nextRunAt: '2026-03-07T08:00:00Z' });
      const trigger = `reports_fail_${w.orgId.replace(/-/g, '')}`;
      await w.sys(async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated database outage'; END $$`,
        );
        await tx.$executeRawUnsafe(
          `CREATE TRIGGER ${trigger} BEFORE INSERT ON export_jobs FOR EACH ROW WHEN (NEW.organization_id = '${w.orgId}') EXECUTE FUNCTION ${trigger}()`,
        );
      });
      const keys: string[] = [];
      const spy = new Proxy(store, {
        get(target, prop) {
          if (prop === 'put')
            return async (...a: Parameters<ObjectStore['put']>) => {
              keys.push(a[0]);
              return target.put(...a);
            };
          const v = (target as never as Record<string | symbol, unknown>)[prop];
          return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
        },
      });
      const r = await jobWith(at('2026-03-07T09:00:00Z'), { store: spy }).tick();
      expect(r).toMatchObject({ retry: 1, delivered: 0 });
      expect(keys.length).toBe(3); // three inline tries, every one rewrote the same key
      expect(new Set(keys).size).toBe(1);
      expect(await store.head(keys[0]!)).toBeNull(); // no file without its record
      expect((await jobsOf(w, s.id)).length).toBe(0);
      await w.sys(async (tx) => {
        await tx.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON export_jobs`);
        await tx.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
      });
      const again = await jobWith(at('2026-03-07T09:10:00Z')).tick();
      expect(again).toMatchObject({ recovered: 1, delivered: 1 });
      expect(await store.head(keys[0]!)).not.toBeNull();
      expect((await jobsOf(w, s.id)).length).toBe(1);
    });
  });
});

describe('campaign reports (brand filter)', () => {
  async function brandWithCampaign(
    w: World,
    brandName: string,
    campaign: string,
    budgetAmount: string,
    currency: string,
    memberOf: string[],
  ): Promise<string> {
    return w.sys(async (tx) => {
      const b = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO brands (organization_id, name, timezone, created_by_membership_id)
        VALUES (${w.orgId}::uuid, ${brandName}, 'UTC', ${w.exec}::uuid) RETURNING id::text AS id`;
      const brandId = b[0]!.id;
      await tx.$executeRaw`
        INSERT INTO campaigns (organization_id, brand_id, name, status, start_date, end_date, owner_membership_id, budget, currency, created_by_membership_id)
        VALUES (${w.orgId}::uuid, ${brandId}::uuid, ${campaign}, 'active', '2026-03-01', '2026-03-31', ${w.exec}::uuid, ${budgetAmount}::numeric, ${currency}, ${w.exec}::uuid)`;
      for (const m of memberOf)
        await tx.$executeRaw`INSERT INTO brand_members (organization_id, brand_id, membership_id, added_by_membership_id) VALUES (${w.orgId}::uuid, ${brandId}::uuid, ${m}::uuid, ${w.exec}::uuid)`;
      return brandId;
    });
  }

  it("lists only the recipient's brands, filters by brand, totals per currency and neutralises formulas", async () => {
    const w = await world();
    const a = await brandWithCampaign(w, 'Alpha', '=HYPERLINK("x")', '100.10', 'USD', [w.exec]);
    await brandWithCampaign(w, 'Beta', 'Beta launch', '0.20', 'USD', [w.exec]);
    await brandWithCampaign(w, 'Hidden', 'Secret', '999.00', 'USD', []); // exec is not a member
    const all = await exportJob(w, w.exec, 'campaigns_overview', {
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(await processExportJob(deps(), w.orgId, all)).toBe('completed');
    const csv = await read((await job(w, all)).storage_key!);
    expect(csv).toContain('Alpha,"\'=HYPERLINK(""x"")"');
    expect(csv).toContain('Beta,Beta launch');
    expect(csv).not.toContain('Secret');
    expect(csv).toContain('TOTAL,,,,,USD,100.30'); // 100.10 + 0.20, exact
    const one = await exportJob(w, w.exec, 'campaigns_overview', {
      from: '2026-03-01',
      to: '2026-03-31',
      brandId: a,
    });
    await processExportJob(deps(), w.orgId, one);
    const filtered = await read((await job(w, one)).storage_key!);
    expect(filtered).toContain('Alpha');
    expect(filtered).not.toContain('Beta launch');
    expect(filtered).toContain('TOTAL,,,,,USD,100.10');
  });

  it('a requester without social.read gets a refusal and no file', async () => {
    const w = await world();
    await brandWithCampaign(w, 'Alpha', 'Spring', '10.00', 'USD', [w.reader]);
    const id = await exportJob(w, w.scoped, 'campaigns_overview', {});
    await processExportJob(deps(), w.orgId, id);
    const row = await job(w, id);
    expect(row.storage_key).toBeNull();
    expect(row.status).not.toBe('completed');
  });
});
