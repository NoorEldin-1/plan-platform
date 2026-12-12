import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import { crossTenantMatrix, expectUnauthorized, type MatrixResource } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { TimeEntryDto } from './time.service.js';

// Task 3.8: time tracking against the real module stack and PostgreSQL (partial unique index, triggers, RLS, grants).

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
const emp = () => as('employee');

/** A different member so tests never share a live timer. */
const roles = ['employee', 'team_lead', 'project_manager'] as const;
let roleSeq = 0;
const nextRole = (): (typeof roles)[number] => roles[roleSeq++ % roles.length] as never;

async function stopAny(api: ReturnType<typeof as>): Promise<void> {
  await api.post('time/stop', {});
}
const minutesAgo = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();

describe('401 / 400 / 404', () => {
  it.each([
    ['GET', 'time/current'],
    ['POST', 'time/start'],
    ['POST', 'time/stop'],
    ['GET', 'time/entries'],
    ['POST', 'time/entries'],
    ['GET', `time/entries/${uuid0}`],
    ['PATCH', `time/entries/${uuid0}`],
    ['POST', `time/entries/${uuid0}/void`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404, bad bodies 422', async () => {
    const api = emp();
    await expectErr(await api.get('time/entries/nope'), 400, 'INVALID_ID');
    await expectErr(await api.get(`time/entries/${uuid0}`), 404, 'NOT_FOUND');
    for (const bad of [
      {},
      { note: 'x' },
      { taskId: 'nope' },
      { projectId: uuid0, extra: 1 },
      { projectId: uuid0, timeZone: 'Mars/Base' },
    ]) {
      const res = await api.post('time/start', bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
    }
    await expectErr(await api.post('time/start', { taskId: uuid0 }), 404, 'NOT_FOUND');
  });
});

describe('timer', () => {
  it('starts, reports current, stops with minutes in UTC + zone, and audits', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = emp();
    await stopAny(api);
    const s = await api.post<TimeEntryDto>('time/start', {
      taskId: t.id,
      note: 'work',
      timeZone: 'Africa/Cairo',
    });
    expect(s.status, s.text).toBe(201);
    expect(s.body).toMatchObject({
      source: 'timer',
      status: 'running',
      projectId: p.id,
      taskId: t.id,
      timeZone: 'Africa/Cairo',
      durationMinutes: null,
      endedAt: null,
      locked: false,
    });
    expect(s.body.startedAt?.endsWith('Z')).toBe(true);
    const cur = await api.get<{ entry: TimeEntryDto | null }>('time/current');
    expect(cur.body.entry?.id).toBe(s.body.id);
    const stop = await api.post<{ entry: TimeEntryDto; alreadyStopped: boolean }>('time/stop', {});
    expect(stop.status, stop.text).toBe(200);
    expect(stop.body.alreadyStopped).toBe(false);
    expect(stop.body.entry).toMatchObject({
      status: 'recorded',
      durationMinutes: 1,
      corrected: false,
    });
    expect(stop.body.entry.original.durationMinutes).toBe(1);
    expect((await api.get<{ entry: unknown }>('time/current')).body.entry).toBeNull();
    const ops = ['time.start', 'time.stop'];
    for (const op of ops) {
      expect((await audit(A(), op)).some((r) => r.resourceId === s.body.id)).toBe(true);
    }
  });

  it('a second start is 409 and names the running timer', async () => {
    const p = await mkProject();
    const api = as('team_lead');
    await stopAny(api);
    const first = await api.post<TimeEntryDto>('time/start', { projectId: p.id });
    expect(first.status, first.text).toBe(201);
    const second = await expectErr(
      await api.post('time/start', { projectId: p.id }),
      409,
      'TIMER_ALREADY_RUNNING',
    );
    expect((second.details as { entryId: string }).entryId).toBe(first.body.id);
    await stopAny(api);
  });

  it('stop is idempotent by id and without one it is 404 when nothing runs', async () => {
    const p = await mkProject();
    const api = as('project_manager');
    await stopAny(api);
    const s = await api.post<TimeEntryDto>('time/start', { projectId: p.id });
    const a = await api.post<{ entry: TimeEntryDto; alreadyStopped: boolean }>('time/stop', {
      entryId: s.body.id,
    });
    const b = await api.post<{ entry: TimeEntryDto; alreadyStopped: boolean }>('time/stop', {
      entryId: s.body.id,
    });
    expect(a.body.alreadyStopped).toBe(false);
    expect(b.status, b.text).toBe(200);
    expect(b.body.alreadyStopped).toBe(true);
    expect(b.body.entry).toEqual(a.body.entry);
    await expectErr(await api.post('time/stop', {}), 404, 'NOT_FOUND');
    const stops = await audit(A(), 'time.stop');
    expect(stops.filter((r) => r.resourceId === s.body.id)).toHaveLength(1);
  });

  it('racing starts: exactly one timer is created (two devices, then ten)', async () => {
    const p = await mkProject();
    for (const n of [2, 10]) {
      const api = as(nextRole());
      await stopAny(api);
      const results = await Promise.all(
        Array.from({ length: n }, () => api.post('time/start', { projectId: p.id })),
      );
      const ok = results.filter((r) => r.status === 201);
      const clash = results.filter((r) => r.status === 409);
      expect(ok, results.map((r) => r.text).join('|')).toHaveLength(1);
      expect(clash).toHaveLength(n - 1);
      for (const c of clash)
        expect((c.body as { error: { code: string } }).error.code).toBe('TIMER_ALREADY_RUNNING');
      await stopAny(api);
    }
  });

  it('racing stops: one stop wins, the others are idempotent replays', async () => {
    const p = await mkProject();
    const api = as('team_lead');
    await stopAny(api);
    const s = await api.post<TimeEntryDto>('time/start', { projectId: p.id });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        api.post<{ alreadyStopped: boolean }>('time/stop', { entryId: s.body.id }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => !r.body.alreadyStopped)).toHaveLength(1);
  });

  it('the database alone refuses a second live timer for a member', async () => {
    const p = await mkProject();
    const o = h.fx.orgA;
    const insert = () =>
      withSystem(
        (tx) =>
          tx.$executeRaw`INSERT INTO time_entries (organization_id, membership_id, project_id, source, status, started_at, work_date, time_zone)
            VALUES (${o.id}::uuid, ${o.memberships.owner.id}::uuid, ${p.id}::uuid, 'timer', 'running', now(), current_date, 'UTC')`,
        { db: h.systemDb, context: { orgId: o.id } },
      );
    await insert();
    await expect(insert()).rejects.toThrow(/time_entries_one_live_timer|unique/i);
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE time_entries SET status = 'voided' WHERE membership_id = ${o.memberships.owner.id}::uuid AND status = 'running'`,
      { db: h.systemDb, context: { orgId: o.id } },
    );
  });

  it('a task in another project or a non-member project is refused', async () => {
    const p = await mkProject();
    const q = await mkProject();
    const t = await mkTask(q.id);
    await expectErr(
      await emp().post('time/start', { projectId: p.id, taskId: t.id }),
      422,
      'TIME_TARGET_INVALID',
    );
  });
});

describe('manual entries and overlap policy', () => {
  it('records a dated duration and an interval, with the work date in the entry zone', async () => {
    const p = await mkProject();
    const api = emp();
    const d = await api.post<TimeEntryDto>('time/entries', {
      projectId: p.id,
      workDate: '2026-12-01',
      durationMinutes: 90,
      note: 'review',
    });
    expect(d.status, d.text).toBe(201);
    expect(d.body).toMatchObject({
      source: 'manual',
      status: 'recorded',
      durationMinutes: 90,
      workDate: '2026-12-01',
      startedAt: null,
    });
    const i = await api.post<TimeEntryDto>('time/entries', {
      projectId: p.id,
      startedAt: '2026-12-02T22:30:00Z',
      endedAt: '2026-12-02T23:45:00Z',
      timeZone: 'Africa/Cairo',
    });
    expect(i.status, i.text).toBe(201);
    expect(i.body.durationMinutes).toBe(75);
    // 22:30 UTC is already the next day in Cairo (UTC+2)
    expect(i.body.workDate).toBe('2026-12-03');
  });

  it('validates durations, order, future and shape', async () => {
    const p = await mkProject();
    const api = emp();
    for (const bad of [
      { projectId: p.id, workDate: '2026-12-01', durationMinutes: 0 },
      { projectId: p.id, workDate: '2026-12-01', durationMinutes: 1441 },
      { projectId: p.id, workDate: '2026-12-01' },
      { projectId: p.id, durationMinutes: 5 },
      {
        projectId: p.id,
        workDate: '2026-12-01',
        durationMinutes: 5,
        startedAt: '2026-12-01T10:00:00Z',
        endedAt: '2026-12-01T10:05:00Z',
      },
      { projectId: p.id, startedAt: '2026-12-01T10:00:00Z' },
      { workDate: '2026-12-01', durationMinutes: 5 },
    ]) {
      const res = await api.post('time/entries', bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
    }
    await expectErr(
      await api.post('time/entries', {
        projectId: p.id,
        startedAt: '2026-12-01T10:00:00Z',
        endedAt: '2026-12-01T09:00:00Z',
      }),
      422,
      'TIME_TARGET_INVALID',
    );
    await expectErr(
      await api.post('time/entries', {
        projectId: p.id,
        startedAt: '2026-12-01T00:00:00Z',
        endedAt: '2026-12-02T12:00:00Z',
      }),
      422,
      'TIME_TARGET_INVALID',
    );
    await expectErr(
      await api.post('time/entries', {
        projectId: p.id,
        workDate: '2999-01-01',
        durationMinutes: 5,
      }),
      422,
      'TIME_IN_FUTURE',
    );
  });

  it('refuses overlapping intervals (409) but allows touching ones, and ignores voided entries', async () => {
    const p = await mkProject();
    const api = as('team_lead');
    await stopAny(api);
    const mk = (from: string, to: string) =>
      api.post<TimeEntryDto>('time/entries', { projectId: p.id, startedAt: from, endedAt: to });
    const a = await mk('2026-11-01T10:00:00Z', '2026-11-01T11:00:00Z');
    expect(a.status, a.text).toBe(201);
    const o = await expectErr(
      await mk('2026-11-01T10:30:00Z', '2026-11-01T11:30:00Z'),
      409,
      'TIME_OVERLAP',
    );
    expect((o.details as { entryId: string }).entryId).toBe(a.body.id);
    expect((await mk('2026-11-01T11:00:00Z', '2026-11-01T11:30:00Z')).status).toBe(201);
    expect((await mk('2026-11-01T09:00:00Z', '2026-11-01T10:00:00Z')).status).toBe(201);
    const v = await api.post(`time/entries/${a.body.id}/void`, {
      expectedVersion: 1,
      reason: 'duplicate',
    });
    expect(v.status, v.text).toBe(200);
    expect((await mk('2026-11-01T10:15:00Z', '2026-11-01T10:45:00Z')).status).toBe(201);
  });

  it('a running timer blocks overlapping manual intervals and a start inside an entry', async () => {
    const p = await mkProject();
    const api = as('project_manager');
    await stopAny(api);
    const s = await api.post<TimeEntryDto>('time/start', { projectId: p.id });
    expect(s.status, s.text).toBe(201);
    await expectErr(
      await api.post('time/entries', {
        projectId: p.id,
        startedAt: minutesAgo(0.01),
        endedAt: new Date().toISOString(),
      }),
      409,
      'TIME_OVERLAP',
    );
    await stopAny(api);
    // A member with no other entries: a manual interval covering "now" makes a start overlap.
    const solo = as('owner');
    await stopAny(solo);
    const now = Date.now();
    const m = await solo.post('time/entries', {
      projectId: p.id,
      startedAt: new Date(now - 30 * 60_000).toISOString(),
      endedAt: new Date(now + 60_000).toISOString(),
    });
    expect(m.status, m.text).toBe(201);
    await expectErr(await solo.post('time/start', { projectId: p.id }), 409, 'TIME_OVERLAP');
    await solo.post(`time/entries/${(m.body as TimeEntryDto).id}/void`, {
      expectedVersion: 1,
      reason: 'cleanup',
    });
  });

  it('racing overlapping manual entries: only one lands', async () => {
    const p = await mkProject();
    const api = as('employee');
    await stopAny(api);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        api.post('time/entries', {
          projectId: p.id,
          startedAt: '2026-10-01T10:00:00Z',
          endedAt: '2026-10-01T11:00:00Z',
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });
});

describe('corrections keep the original', () => {
  it('corrects with a reason, keeps original + append-only history, optimistic version', async () => {
    const p = await mkProject();
    const api = emp();
    const e = (
      await api.post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        startedAt: '2026-09-01T10:00:00Z',
        endedAt: '2026-09-01T11:00:00Z',
      })
    ).body;
    await expectErr(
      await api.patch(`time/entries/${e.id}`, { expectedVersion: e.version, durationMinutes: 30 }),
      422,
      'VALIDATION_FAILED',
    );
    const c = await api.patch<TimeEntryDto>(`time/entries/${e.id}`, {
      expectedVersion: e.version,
      durationMinutes: 45,
      note: 'forgot a break',
      reason: 'lunch break',
    });
    expect(c.status, c.text).toBe(200);
    expect(c.body).toMatchObject({
      durationMinutes: 45,
      corrected: true,
      note: 'forgot a break',
      revision: 2,
    });
    expect(c.body.endedAt).toBe('2026-09-01T10:45:00.000Z');
    expect(c.body.original).toMatchObject({
      durationMinutes: 60,
      endedAt: '2026-09-01T11:00:00.000Z',
    });
    await expectErr(
      await api.patch(`time/entries/${e.id}`, {
        expectedVersion: e.version,
        durationMinutes: 50,
        reason: 'again',
      }),
      409,
      'STALE_VERSION',
    );
    const detail = await api.get<{
      revisions: { revision: number; kind: string; reason: string | null }[];
    }>(`time/entries/${e.id}`);
    expect(detail.body.revisions.map((r) => [r.revision, r.kind, r.reason])).toEqual([
      [1, 'captured', null],
      [2, 'correction', 'lunch break'],
    ]);
    expect((await audit(A(), 'time.correct')).some((r) => r.resourceId === e.id)).toBe(true);
  });

  it('a corrected interval is checked for overlap against the other entries', async () => {
    const p = await mkProject();
    const api = emp();
    const a = (
      await api.post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        startedAt: '2026-08-01T10:00:00Z',
        endedAt: '2026-08-01T11:00:00Z',
      })
    ).body;
    await api.post('time/entries', {
      projectId: p.id,
      startedAt: '2026-08-01T11:00:00Z',
      endedAt: '2026-08-01T12:00:00Z',
    });
    await expectErr(
      await api.patch(`time/entries/${a.id}`, {
        expectedVersion: a.version,
        durationMinutes: 90,
        reason: 'longer',
      }),
      409,
      'TIME_OVERLAP',
    );
  });

  it('void keeps the row and its history; a voided entry cannot be edited, and the timer must be stopped first', async () => {
    const p = await mkProject();
    const api = as('team_lead');
    await stopAny(api);
    const e = (
      await api.post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        workDate: '2026-07-01',
        durationMinutes: 20,
      })
    ).body;
    const v = await api.post<TimeEntryDto>(`time/entries/${e.id}/void`, {
      expectedVersion: e.version,
      reason: 'wrong project',
    });
    expect(v.body.status).toBe('voided');
    expect(v.body.original.durationMinutes).toBe(20);
    await expectErr(
      await api.patch(`time/entries/${e.id}`, {
        expectedVersion: v.body.version,
        note: 'x',
        reason: 'again',
      }),
      409,
      'TIME_ENTRY_VOIDED',
    );
    const t = await api.post<TimeEntryDto>('time/start', { projectId: p.id });
    await expectErr(
      await api.patch(`time/entries/${t.body.id}`, {
        expectedVersion: 1,
        note: 'x',
        reason: 'nope',
      }),
      409,
      'NO_RUNNING_TIMER',
    );
    await stopAny(api);
  });

  it('an entry linked to a timesheet is locked for standard edits', async () => {
    const p = await mkProject();
    const api = emp();
    const e = (
      await api.post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        workDate: '2026-06-01',
        durationMinutes: 20,
      })
    ).body;
    await withSystem(
      async (tx) => {
        // a submitted timesheet of the member covering the entry (the link is only valid to such a timesheet)
        const sheet = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, status, revision, submitted_at)
          VALUES (${A()}::uuid, ${h.fx.orgA.memberships.employee.id}::uuid, '2026-06-01'::date, '2026-06-07'::date, 'submitted', 1, now())
          RETURNING id`;
        await tx.$executeRaw`UPDATE time_entries SET timesheet_id = ${sheet[0]?.id}::uuid WHERE id = ${e.id}::uuid`;
      },
      { db: h.systemDb, context: { orgId: A() } },
    );
    const got = await api.get<{ entry: TimeEntryDto }>(`time/entries/${e.id}`);
    expect(got.body.entry.locked).toBe(true);
    await expectErr(
      await api.patch(`time/entries/${e.id}`, {
        expectedVersion: 2,
        note: 'x',
        reason: 'late fix',
      }),
      409,
      'TIME_ENTRY_LOCKED',
    );
    await expectErr(
      await api.post(`time/entries/${e.id}/void`, { expectedVersion: 2, reason: 'late fix' }),
      409,
      'TIME_ENTRY_LOCKED',
    );
  });

  it('the database refuses to rewrite the captured values, delete entries, or touch revisions', async () => {
    const p = await mkProject();
    const e = (
      await emp().post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        workDate: '2026-05-01',
        durationMinutes: 20,
      })
    ).body;
    const run = (sql: string) =>
      withTenant(A(), h.fx.orgA.users.owner.id, (tx) => tx.$executeRawUnsafe(sql), { db: h.db });
    await expect(
      run(`UPDATE time_entries SET original_duration_minutes = 99 WHERE id = '${e.id}'`),
    ).rejects.toThrow(/immutable/);
    await expect(run(`DELETE FROM time_entries WHERE id = '${e.id}'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      run(`UPDATE time_entry_revisions SET reason = 'x' WHERE entry_id = '${e.id}'`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      run(`DELETE FROM time_entry_revisions WHERE entry_id = '${e.id}'`),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('list and privacy', () => {
  it("lists only the caller's entries, filtered by date, and hides others' entries", async () => {
    const p = await mkProject();
    const mine = (
      await emp().post<TimeEntryDto>('time/entries', {
        projectId: p.id,
        workDate: '2026-04-10',
        durationMinutes: 10,
      })
    ).body;
    await emp().post('time/entries', {
      projectId: p.id,
      workDate: '2026-03-10',
      durationMinutes: 10,
    });
    const list = await emp().get<{ items: TimeEntryDto[] }>(
      'time/entries?from=2026-04-01&to=2026-04-30',
    );
    expect(list.body.items.map((i) => i.id)).toContain(mine.id);
    expect(
      list.body.items.every((i) => i.workDate >= '2026-04-01' && i.workDate <= '2026-04-30'),
    ).toBe(true);
    expect(
      (
        await as('team_lead').get<{ items: TimeEntryDto[] }>(
          'time/entries?from=2026-04-01&to=2026-04-30',
        )
      ).body.items.map((i) => i.id),
    ).not.toContain(mine.id);
    await expectErr(await as('team_lead').get(`time/entries/${mine.id}`), 404, 'NOT_FOUND');
    await expectErr(
      await as('team_lead').post(`time/entries/${mine.id}/void`, {
        expectedVersion: 1,
        reason: 'not mine',
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('cross-tenant', () => {
  let resources: MatrixResource[] = [];
  let entryB: TimeEntryDto;
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    const bApi = h.api.as(orgB.users.owner, orgB.id);
    const res = await bApi.post<TimeEntryDto>('time/entries', {
      projectId: bp.id,
      workDate: '2026-01-05',
      durationMinutes: 15,
    });
    expect(res.status, res.text).toBe(201);
    entryB = res.body;
    resources = [
      { name: 'time entry', orgId: orgB.id, path: `time/entries/${entryB.id}` },
      {
        name: 'time entry correct',
        orgId: orgB.id,
        path: `time/entries/${entryB.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, note: 'x', reason: 'abc' },
      },
      {
        name: 'time entry void',
        orgId: orgB.id,
        path: `time/entries/${entryB.id}/void`,
        method: 'POST',
        body: { expectedVersion: 1, reason: 'abc' },
      },
      {
        name: 'time start',
        orgId: orgB.id,
        path: 'time/start',
        method: 'POST',
        body: { projectId: bp.id },
      },
    ];
  });

  it('org A actors can neither see nor change org B entries', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS hides org B rows from org A', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.timeEntry.findMany({ where: { id: entryB.id } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const revs = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.timeEntryRevision.findMany({ where: { entryId: entryB.id } }),
      { db: h.db },
    );
    expect(revs).toEqual([]);
  });
});

describe('task actual time follows the entries', () => {
  const actual = async (taskId: string): Promise<{ actualMinutes: number; version: number }> => {
    const res = await as('owner').get<{ actualMinutes: number; version: number }>(
      `tasks/${taskId}`,
    );
    expect(res.status, res.text).toBe(200);
    return res.body;
  };

  it('manual, correction, void and stop keep tasks.actual_minutes equal to the recorded sum, without bumping the task version', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const t2 = await mkTask(p.id);
    const before = await actual(t.id);
    const api = emp();
    await stopAny(api);
    const a = (
      await api.post<TimeEntryDto>('time/entries', {
        taskId: t.id,
        workDate: '2026-02-01',
        durationMinutes: 30,
      })
    ).body;
    const b = (
      await api.post<TimeEntryDto>('time/entries', {
        taskId: t.id,
        workDate: '2026-02-02',
        durationMinutes: 45,
      })
    ).body;
    expect((await actual(t.id)).actualMinutes).toBe(75);
    // the roll-up is not a task edit: the optimistic-concurrency token stays
    expect((await actual(t.id)).version).toBe(before.version);
    const c = await api.patch<TimeEntryDto>(`time/entries/${a.id}`, {
      expectedVersion: a.version,
      durationMinutes: 10,
      reason: 'shorter',
    });
    expect(c.status, c.text).toBe(200);
    expect((await actual(t.id)).actualMinutes).toBe(55);
    // moving an entry to another task updates both
    const m = await api.patch<TimeEntryDto>(`time/entries/${b.id}`, {
      expectedVersion: b.version,
      taskId: t2.id,
      reason: 'wrong task',
    });
    expect(m.status, m.text).toBe(200);
    expect((await actual(t.id)).actualMinutes).toBe(10);
    expect((await actual(t2.id)).actualMinutes).toBe(45);
    await api.post(`time/entries/${a.id}/void`, { expectedVersion: c.body.version, reason: 'dup' });
    expect((await actual(t.id)).actualMinutes).toBe(0);
    // a stopped timer counts, a running one does not
    const s = await api.post<TimeEntryDto>('time/start', { taskId: t.id });
    expect((await actual(t.id)).actualMinutes).toBe(0);
    const stop = await api.post<{ entry: TimeEntryDto }>('time/stop', { entryId: s.body.id });
    expect((await actual(t.id)).actualMinutes).toBe(stop.body.entry.durationMinutes);
    // replaying the stop changes nothing
    await api.post('time/stop', { entryId: s.body.id });
    expect((await actual(t.id)).actualMinutes).toBe(stop.body.entry.durationMinutes);
  });

  it('concurrent stops by different members of one task add up exactly', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const apis = [as('employee'), as('team_lead'), as('project_manager'), as('owner')];
    for (const a of apis) await stopAny(a);
    const started = await Promise.all(
      apis.map((a) => a.post<TimeEntryDto>('time/start', { taskId: t.id })),
    );
    for (const s of started) expect(s.status, s.text).toBe(201);
    const stops = await Promise.all(
      apis.map((a, i) =>
        a.post<{ entry: TimeEntryDto }>('time/stop', {
          entryId: (started[i] as { body: TimeEntryDto }).body.id,
        }),
      ),
    );
    for (const s of stops) expect(s.status, s.text).toBe(200);
    const sum = stops.reduce((n, s) => n + (s.body.entry.durationMinutes ?? 0), 0);
    expect((await actual(t.id)).actualMinutes).toBe(sum);
  });

  it('a timer can still be stopped after its project is archived', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = as('team_lead');
    await stopAny(api);
    const s = await api.post<TimeEntryDto>('time/start', { taskId: t.id });
    expect(s.status, s.text).toBe(201);
    await k.archive(p.id);
    const stop = await api.post<{ entry: TimeEntryDto }>('time/stop', { entryId: s.body.id });
    expect(stop.status, stop.text).toBe(200);
    expect((await actual(t.id)).actualMinutes).toBe(stop.body.entry.durationMinutes);
  });
});

describe('a timer past 24 hours is flagged, never truncated', () => {
  it('keeps the real duration, sets needsReview, counts it, and a correction clears the flag', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = as('project_manager');
    await stopAny(api);
    const s = (await api.post<TimeEntryDto>('time/start', { taskId: t.id })).body;
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE time_entries SET started_at = now() - interval '30 hours', original_started_at = now() - interval '30 hours' WHERE id = ${s.id}::uuid`,
      { db: h.systemDb, context: { orgId: A() } },
    );
    const stop = await api.post<{ entry: TimeEntryDto }>('time/stop', { entryId: s.id });
    expect(stop.status, stop.text).toBe(200);
    const e = stop.body.entry;
    expect(e.needsReview).toBe(true);
    expect(e.durationMinutes).toBeGreaterThanOrEqual(1800);
    expect(e.original.durationMinutes).toBe(e.durationMinutes);
    const task = await as('owner').get<{ actualMinutes: number }>(`tasks/${t.id}`);
    expect(task.body.actualMinutes).toBe(e.durationMinutes);
    // a note-only correction keeps the real duration and the flag
    const n = await api.patch<TimeEntryDto>(`time/entries/${e.id}`, {
      expectedVersion: e.version,
      note: 'left it on',
      reason: 'context',
    });
    expect(n.status, n.text).toBe(200);
    expect(n.body).toMatchObject({ needsReview: true, durationMinutes: e.durationMinutes });
    // re-entering the time clears it
    const fixed = await api.patch<TimeEntryDto>(`time/entries/${e.id}`, {
      expectedVersion: n.body.version,
      durationMinutes: 480,
      reason: 'worked 8h',
    });
    expect(fixed.status, fixed.text).toBe(200);
    expect(fixed.body).toMatchObject({ needsReview: false, durationMinutes: 480, corrected: true });
    expect(fixed.body.original.durationMinutes).toBe(e.durationMinutes);
    expect(
      (await as('owner').get<{ actualMinutes: number }>(`tasks/${t.id}`)).body.actualMinutes,
    ).toBe(480);
  });
});

describe('roll-up hardening and void gate', () => {
  const task = async (id: string): Promise<{ actualMinutes: number; version: number }> =>
    (await as('owner').get<{ actualMinutes: number; version: number }>(`tasks/${id}`)).body;

  it('racing manual entries by different members on one task neither deadlock nor lose minutes', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const apis = [as('employee'), as('team_lead'), as('project_manager'), as('owner')];
    for (const round of [0, 1, 2]) {
      const res = await Promise.all(
        apis.map((a, i) =>
          a.post<TimeEntryDto>('time/entries', {
            taskId: t.id,
            workDate: `2026-01-0${round + 1}`,
            durationMinutes: 10 * (i + 1),
          }),
        ),
      );
      for (const r of res) expect(r.status, r.text).toBe(201);
    }
    expect((await task(t.id)).actualMinutes).toBe(3 * (10 + 20 + 30 + 40));
  });

  it('a note-only correction leaves the task untouched (version and total)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = emp();
    const e = (
      await api.post<TimeEntryDto>('time/entries', {
        taskId: t.id,
        workDate: '2026-01-10',
        durationMinutes: 25,
      })
    ).body;
    const before = await task(t.id);
    const c = await api.patch<TimeEntryDto>(`time/entries/${e.id}`, {
      expectedVersion: e.version,
      note: 'only a note',
      reason: 'typo',
    });
    expect(c.status, c.text).toBe(200);
    expect(await task(t.id)).toEqual(before);
  });

  it('void is refused once the project is archived, and for a member removed from the project', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = emp();
    const e = (
      await api.post<TimeEntryDto>('time/entries', {
        taskId: t.id,
        workDate: '2026-01-11',
        durationMinutes: 15,
      })
    ).body;
    await k.archive(p.id);
    await expectErr(
      await api.post(`time/entries/${e.id}/void`, { expectedVersion: e.version, reason: 'late' }),
      409,
      'PROJECT_ARCHIVED',
    );
    expect((await task(t.id)).actualMinutes).toBe(15);

    const q = await mkProject({ visibility: 'members' });
    const t2 = await mkTask(q.id);
    const e2 = (
      await api.post<TimeEntryDto>('time/entries', {
        taskId: t2.id,
        workDate: '2026-01-12',
        durationMinutes: 5,
      })
    ).body;
    await withSystem(
      (tx) =>
        tx.$executeRaw`DELETE FROM project_members WHERE project_id = ${q.id}::uuid AND membership_id = ${h.fx.orgA.memberships.employee.id}::uuid`,
      { db: h.systemDb, context: { orgId: A() } },
    );
    const res = await api.post(`time/entries/${e2.id}/void`, {
      expectedVersion: e2.version,
      reason: 'gone',
    });
    expect([403, 404], res.text).toContain(res.status);
    expect((await task(t2.id)).actualMinutes).toBe(5);
  });
});
