import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectUnauthorized,
  type ActingClient,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { TimeEntryDto } from '../time/time.service.js';
import type { TimesheetViewDto } from './timesheets.service.js';

// Task 3.9: timesheets against the real module stack and PostgreSQL: the period lock trigger, the approval engine
// hook, corrections and the races (submit vs entry write, double submit, approve vs correction).

let h: OrgAccessHarness;
let tplOwner = ''; // template approved by the project manager (for the owner's own weeks)
let tplStaff = ''; // template approved by the owner (for everybody else's weeks)
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  tplStaff = await mkTemplate(h.fx.orgA, 'owner');
  tplOwner = await mkTemplate(h.fx.orgA, 'project_manager');
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, audit } = k;
const A = (): string => h.fx.orgA.id;

type Org = typeof h.fx.orgA;

async function mkTemplate(o: Org, approverRole: string): Promise<string> {
  const key = `ts-${approverRole}-${randomUUID().slice(0, 8)}`;
  const res = await as('owner', o).post('approvals/templates', {
    key,
    name: 'Timesheet approval',
    resourceType: 'timesheet',
    definition: {
      exceptionOwner: { type: 'person', membershipId: o.memberships.owner.id },
      steps: [
        {
          key: 'manager',
          name: 'Manager',
          approvers: [{ type: 'person', membershipId: o.memberships[approverRole as 'owner'].id }],
        },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
  return key;
}

const addDays = (d: string, n: number): string =>
  new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
let weekSeq = 0;
/** A Monday in the past nobody has used yet. */
const freshWeek = (): string => addDays('2020-01-06', 35 * weekSeq++);

async function log(
  api: ActingClient,
  projectId: string,
  date: string,
  minutes: number,
  note?: string,
) {
  const res = await api.post<TimeEntryDto>('time/entries', {
    projectId,
    workDate: date,
    durationMinutes: minutes,
    ...(note ? { note } : {}),
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const submit = (api: ActingClient, week: string, templateKey = tplStaff) =>
  api.post<TimesheetViewDto>(`timesheets/period/${week}/submit`, { templateKey });

const period = async (api: ActingClient, week: string): Promise<TimesheetViewDto> => {
  const res = await api.get<TimesheetViewDto>(`timesheets/period/${week}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};

interface RequestBody {
  id: string;
  status: string;
  steps: { id: string }[];
}
async function decide(
  approver: ActingClient,
  requestId: string,
  decision: 'approve' | 'reject' | 'request_changes',
  revision: number,
) {
  const req = await approver.get<RequestBody>(`approvals/requests/${requestId}`);
  expect(req.status, req.text).toBe(200);
  return approver.post<RequestBody>(`approvals/requests/${requestId}/decisions`, {
    decision,
    resourceRevision: revision,
    stepId: req.body.steps[0]?.id,
    ...(decision === 'approve' ? {} : { reason: 'please fix the hours' }),
  });
}

const sql = <T>(
  fn: (tx: Parameters<Parameters<typeof withSystem>[0]>[0]) => Promise<T>,
  orgId = A(),
) => withSystem(fn, { db: h.systemDb, context: { orgId } });

/** Entries of a member in a week, straight from the database. */
const dbEntries = (membershipId: string, week: string) =>
  sql((tx) =>
    tx.timeEntry.findMany({
      where: {
        membershipId,
        status: 'recorded',
        workDate: {
          gte: new Date(`${week}T00:00:00Z`),
          lte: new Date(`${addDays(week, 6)}T00:00:00Z`),
        },
      },
    }),
  );

describe('401 / 400 / 403 / 404 / 422', () => {
  it.each([
    ['GET', 'timesheets/mine'],
    ['GET', 'timesheets/period/2025-03-03'],
    ['POST', 'timesheets/period/2025-03-03/submit'],
    ['GET', 'timesheets'],
    ['GET', 'timesheets/export?from=2025-03-03&to=2025-03-09'],
    ['GET', `timesheets/${uuid0}`],
    ['POST', `timesheets/${uuid0}/withdraw`],
    ['POST', `timesheets/${uuid0}/reopen`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404, bad input 422', async () => {
    const api = as('employee');
    await expectErr(await api.get('timesheets/nope'), 400, 'INVALID_ID');
    await expectErr(await api.get(`timesheets/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await api.post(`timesheets/${uuid0}/withdraw`, {}), 404, 'NOT_FOUND');
    // any date inside the period resolves to it
    const mid = await api.get<TimesheetViewDto>('timesheets/period/2025-03-05');
    expect(mid.body.timesheet).toMatchObject({
      periodStart: '2025-03-03',
      periodEnd: '2025-03-09',
    });
    expect(mid.body.navigation).toEqual({ kind: 'weekly', prev: '2025-02-24', next: '2025-03-10' });
    expect((await api.get('timesheets/period/nope')).status).toBe(422);
    expect((await api.post('timesheets/period/2025-03-03/submit', { extra: 1 })).status).toBe(422);
    expect((await api.get('timesheets/mine', { query: { limit: '0' } })).status).toBe(422);
    const owner = as('owner');
    expect((await owner.post(`timesheets/${uuid0}/reopen`, {})).status).toBe(422);
    expect((await owner.post(`timesheets/${uuid0}/reopen`, { reason: 'x' })).status).toBe(422);
    expect((await owner.get('timesheets/export', { query: { from: '2025-03-03' } })).status).toBe(
      422,
    );
    expect(
      (await owner.get('timesheets/export', { query: { from: '2025-03-09', to: '2025-03-03' } }))
        .status,
    ).toBe(422);
    expect(
      (await owner.get('timesheets/export', { query: { from: '2020-01-01', to: '2025-03-03' } }))
        .status,
    ).toBe(422);
    await expectErr(
      await owner.post(`timesheets/${uuid0}/reopen`, { reason: 'valid reason' }),
      404,
      'NOT_FOUND',
    );
  });

  it('reviewing, reopening and exporting need their own permissions', async () => {
    const api = as('employee');
    await expectErr(await api.get('timesheets'), 403, 'FORBIDDEN');
    await expectErr(
      await api.post(`timesheets/${uuid0}/reopen`, { reason: 'valid reason' }),
      403,
      'FORBIDDEN',
    );
    await expectErr(
      await api.get('timesheets/export', { query: { from: '2025-03-03', to: '2025-03-09' } }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('submit', () => {
  it('refuses an empty week, a future week, a running timer and flagged entries', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await expectErr(await submit(api, w), 422, 'TIMESHEET_EMPTY');
    await expectErr(await submit(api, '2099-01-05'), 422, 'TIMESHEET_FUTURE_PERIOD');

    const e = await log(api, p.id, addDays(w, 1), 30);
    await sql(
      (tx) => tx.$executeRaw`UPDATE time_entries SET needs_review = true WHERE id = ${e.id}::uuid`,
    );
    const flagged = await expectErr(await submit(api, w), 422, 'TIMESHEET_ENTRIES_NEED_REVIEW');
    expect(JSON.stringify(flagged)).toContain(e.id);
    await sql(
      (tx) => tx.$executeRaw`UPDATE time_entries SET needs_review = false WHERE id = ${e.id}::uuid`,
    );

    // a timer left running with a work date inside the week blocks the submit
    await sql(
      (tx) => tx.$executeRaw`
        INSERT INTO time_entries (organization_id, membership_id, project_id, source, status, started_at, original_started_at, work_date, time_zone)
        VALUES (${A()}::uuid, ${h.fx.orgA.memberships.team_lead.id}::uuid, ${p.id}::uuid, 'timer', 'running', now(), now(), ${addDays(w, 2)}::date, 'UTC')`,
    );
    const other = as('team_lead');
    await log(other, p.id, addDays(w, 3), 20);
    await expectErr(await submit(other, w), 409, 'TIMESHEET_TIMER_RUNNING');
    await other.post('time/stop', {});
    expect((await submit(api, w)).status).toBe(200);
  });

  it('fails closed when the organization has no approval template for timesheets', async () => {
    const b = h.fx.orgB;
    const bp = await mkProject({}, b);
    const api = as('employee', b);
    const w = freshWeek();
    await log(api, bp.id, addDays(w, 0), 45);
    await expectErr(
      await api.post(`timesheets/period/${w}/submit`, {}),
      422,
      'TIMESHEET_APPROVAL_POLICY_MISSING',
    );
    expect((await period(api, w)).timesheet.status).toBe('open');
  });

  it('freezes the week: links the entries, locks the period in the database and opens one approval request', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    const e1 = await log(api, p.id, addDays(w, 0), 60, 'one');
    const e2 = await log(api, p.id, addDays(w, 4), 90, 'two');
    const res = await submit(api, w);
    expect(res.status, res.text).toBe(200);
    const ts = res.body.timesheet;
    expect(ts).toMatchObject({
      status: 'submitted',
      revision: 1,
      totalMinutes: 150,
      entryCount: 2,
      locked: true,
    });
    expect(ts.approvalRequestId).toBeTruthy();
    expect(res.body.actions).toMatchObject({ submit: false, withdraw: true });
    expect(res.body.events.map((x) => x.kind)).toEqual(['submitted']);

    // linked entries are locked for the standard edits
    const got = await api.get<{ entry: TimeEntryDto }>(`time/entries/${e1.id}`);
    expect(got.body.entry).toMatchObject({ locked: true, timesheetId: ts.id });
    await expectErr(
      await api.patch(`time/entries/${e1.id}`, {
        expectedVersion: got.body.entry.version,
        durationMinutes: 5,
        reason: 'edit',
      }),
      409,
      'TIME_ENTRY_LOCKED',
    );
    // a new entry in the locked period is refused
    const late = await api.post('time/entries', {
      projectId: p.id,
      workDate: addDays(w, 2),
      durationMinutes: 10,
    });
    await expectErr(late, 409, 'TIMESHEET_PERIOD_LOCKED');
    // entries outside the period are not affected
    await log(api, p.id, addDays(w, 7), 10);
    // the timesheet is on the approval engine
    const req = await as('owner').get<
      RequestBody & { resourceType: string; resourceRevision: number }
    >(`approvals/requests/${ts.approvalRequestId}`);
    expect(req.body).toMatchObject({
      resourceType: 'timesheet',
      resourceRevision: 1,
      status: 'pending',
    });
    expect((await audit(A(), 'timesheet.submit')).some((a) => a.resourceId === ts.id)).toBe(true);
    expect(e2.id).toBeTruthy();
  });

  it('the database trigger refuses writes even when the service is bypassed', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    const e = await log(api, p.id, addDays(w, 1), 20);
    expect((await submit(api, w)).status).toBe(200);
    const member = h.fx.orgA.memberships.employee.id;
    const insert = sql(
      (tx) => tx.$executeRaw`
        INSERT INTO time_entries (organization_id, membership_id, project_id, source, status, duration_minutes, original_duration_minutes, work_date, time_zone)
        VALUES (${A()}::uuid, ${member}::uuid, ${p.id}::uuid, 'manual', 'recorded', 30, 30, ${addDays(w, 3)}::date, 'UTC')`,
    );
    await expect(insert).rejects.toThrow(/timesheet_period_locked/);
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET duration_minutes = 99 WHERE id = ${e.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    await expect(
      sql(
        (tx) => tx.$executeRaw`UPDATE time_entries SET status = 'voided' WHERE id = ${e.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    // moving an entry INTO a locked period from outside is refused as well
    const outside = await log(api, p.id, addDays(w, 14), 5);
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET work_date = ${addDays(w, 2)}::date WHERE id = ${outside.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    // and moving one OUT of it
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET work_date = ${addDays(w, 20)}::date WHERE id = ${e.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
  });

  it('a double submit opens exactly one approval request', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 40);
    const [a, b] = await Promise.all([submit(api, w), submit(api, w)]);
    const codes = [a.status, b.status].sort();
    expect(codes).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect((loser.body as unknown as { error: { code: string } }).error.code).toBe(
      'TIMESHEET_ALREADY_SUBMITTED',
    );
    const view = await period(api, w);
    const requests = await sql((tx) =>
      tx.approvalRequest.findMany({
        where: { resourceType: 'timesheet', resourceId: view.timesheet.id as string },
      }),
    );
    expect(requests).toHaveLength(1);
    expect(view.timesheet.revision).toBe(1);
    // submitting again later is also refused
    await expectErr(await submit(api, w), 409, 'TIMESHEET_ALREADY_SUBMITTED');
  });

  it('a submit racing an entry write: the entry is either in the frozen week or refused, never in between', async () => {
    const p = await mkProject();
    const api = as('employee');
    const member = h.fx.orgA.memberships.employee.id;
    let included = 0;
    let refused = 0;
    for (let i = 0; i < 6; i++) {
      const w = freshWeek();
      await log(api, p.id, addDays(w, 0), 30);
      const [sub, ent] = await Promise.all([
        submit(api, w),
        api.post<TimeEntryDto>('time/entries', {
          projectId: p.id,
          workDate: addDays(w, 1),
          durationMinutes: 15,
        }),
      ]);
      expect(sub.status, sub.text).toBe(200);
      const rows = await dbEntries(member, w);
      const ts = (await period(api, w)).timesheet;
      // the invariant: every recorded entry of the week is linked to the timesheet and counted in the frozen total
      expect(rows.every((r) => r.timesheetId === ts.id)).toBe(true);
      expect(rows.reduce((n, r) => n + (r.durationMinutes ?? 0), 0)).toBe(ts.totalMinutes);
      expect(rows).toHaveLength(ts.entryCount);
      if (ent.status === 201) {
        included++;
        expect(ts.totalMinutes).toBe(45);
      } else {
        refused++;
        expect((ent.body as unknown as { error: { code: string } }).error.code).toBe(
          'TIMESHEET_PERIOD_LOCKED',
        );
        expect(ts.totalMinutes).toBe(30);
      }
    }
    expect(included + refused).toBe(6);
  });
});

describe('decisions and the unlocked states', () => {
  it('approval locks the week for good and records the history', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 120);
    const sub = (await submit(api, w)).body.timesheet;
    const dec = await decide(as('owner'), sub.approvalRequestId as string, 'approve', 1);
    expect(dec.status, dec.text).toBe(200);
    const view = await period(api, w);
    expect(view.timesheet).toMatchObject({ status: 'approved', locked: true, totalMinutes: 120 });
    expect(view.timesheet.decidedBy?.membershipId).toBe(h.fx.orgA.memberships.owner.id);
    expect(view.events.map((e) => e.kind)).toEqual(['submitted', 'approved']);
    await expectErr(
      await api.post('time/entries', {
        projectId: p.id,
        workDate: addDays(w, 3),
        durationMinutes: 5,
      }),
      409,
      'TIMESHEET_PERIOD_LOCKED',
    );
    await expectErr(await submit(api, w), 409, 'TIMESHEET_ALREADY_SUBMITTED');
    await expectErr(
      await api.post(`timesheets/${sub.id}/withdraw`, {}),
      409,
      'TIMESHEET_NOT_SUBMITTED',
    );
    expect(
      (await api.get<{ items: { id: string }[] }>('timesheets/mine')).body.items.some(
        (i) => i.id === sub.id,
      ),
    ).toBe(true);
  });

  it('changes requested and rejected unlock the week; a resubmission is a new revision and request', async () => {
    const p = await mkProject();
    const api = as('employee');
    for (const decision of ['request_changes', 'reject'] as const) {
      const w = freshWeek();
      const e = await log(api, p.id, addDays(w, 0), 50);
      const first = (await submit(api, w)).body.timesheet;
      const dec = await decide(as('owner'), first.approvalRequestId as string, decision, 1);
      expect(dec.status, dec.text).toBe(200);
      const view = await period(api, w);
      expect(view.timesheet.status).toBe(decision === 'reject' ? 'rejected' : 'changes_requested');
      expect(view.timesheet.locked).toBe(false);
      expect(view.actions.submit).toBe(true);
      // the member fixes the time and resubmits
      const cur = await api.get<{ entry: TimeEntryDto }>(`time/entries/${e.id}`);
      expect(cur.body.entry.locked).toBe(false);
      const fixed = await api.patch<TimeEntryDto>(`time/entries/${e.id}`, {
        expectedVersion: cur.body.entry.version,
        durationMinutes: 55,
        reason: 'fixed after review',
      });
      expect(fixed.status, fixed.text).toBe(200);
      const second = await submit(api, w);
      expect(second.status, second.text).toBe(200);
      expect(second.body.timesheet).toMatchObject({
        revision: 2,
        totalMinutes: 55,
        status: 'submitted',
      });
      expect(second.body.timesheet.approvalRequestId).not.toBe(first.approvalRequestId);
      const kinds = second.body.events.map((x) => x.kind);
      expect(kinds).toEqual([
        'submitted',
        decision === 'reject' ? 'rejected' : 'changes_requested',
        'submitted',
      ]);
      expect(
        (await decide(as('owner'), second.body.timesheet.approvalRequestId as string, 'approve', 2))
          .status,
      ).toBe(200);
      expect((await period(api, w)).timesheet.status).toBe('approved');
    }
  });

  it('a decision for an older submission cannot touch the newer one', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 25);
    const first = (await submit(api, w)).body.timesheet;
    expect(
      (await api.post(`timesheets/${first.id}/withdraw`, { reason: 'wrong week' })).status,
    ).toBe(200);
    const after = await period(api, w);
    expect(after.timesheet).toMatchObject({ status: 'open', locked: false });
    expect(after.events.map((e) => e.kind)).toEqual(['submitted', 'withdrawn']);
    const again = (await submit(api, w)).body.timesheet;
    expect(again.revision).toBe(2);
    const stale = await decide(as('owner'), first.approvalRequestId as string, 'approve', 1);
    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect((await period(api, w)).timesheet.status).toBe('submitted');
  });

  it('withdraw: only the owner, only while submitted', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 25);
    const ts = (await submit(api, w)).body.timesheet;
    await expectErr(
      await as('team_lead').post(`timesheets/${ts.id}/withdraw`, {}),
      404,
      'NOT_FOUND',
    );
    expect((await api.post(`timesheets/${ts.id}/withdraw`, {})).status).toBe(200);
    await expectErr(
      await api.post(`timesheets/${ts.id}/withdraw`, {}),
      409,
      'TIMESHEET_NOT_SUBMITTED',
    );
    // unlocked again: entries can change
    expect(
      (
        await api.post('time/entries', {
          projectId: p.id,
          workDate: addDays(w, 2),
          durationMinutes: 5,
        })
      ).status,
    ).toBe(201);
    expect((await audit(A(), 'timesheet.withdraw')).length).toBeGreaterThan(0);
  });
});

describe('correction of an approved week', () => {
  async function approvedWeek(role: 'employee' | 'owner' = 'employee') {
    const p = await mkProject();
    const api = as(role);
    const w = freshWeek();
    const e = await log(api, p.id, addDays(w, 1), 80, 'to correct');
    const ts =
      role === 'owner'
        ? (await submit(api, w, tplOwner)).body.timesheet
        : (await submit(api, w)).body.timesheet;
    const approver = as(role === 'owner' ? 'project_manager' : 'owner');
    expect((await decide(approver, ts.approvalRequestId as string, 'approve', 1)).status).toBe(200);
    return { p, api, w, e, id: ts.id as string };
  }

  it('reopens with a reason, keeps the approved state in history and relocks on resubmission', async () => {
    const { api, w, e, id, p } = await approvedWeek();
    const owner = as('owner');
    const detail = await owner.get<TimesheetViewDto>(`timesheets/${id}`);
    expect(detail.status, detail.text).toBe(200);
    expect(detail.body.actions.reopen).toBe(true);

    const stale = await owner.post(`timesheets/${id}/reopen`, {
      reason: 'wrong hours booked',
      expectedVersion: 1,
    });
    await expectErr(stale, 409, 'STALE_VERSION');
    const res = await owner.post<TimesheetViewDto>(`timesheets/${id}/reopen`, {
      reason: 'wrong hours booked',
      expectedVersion: detail.body.timesheet.version,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.timesheet).toMatchObject({ status: 'reopened', locked: false });
    const reopened = res.body.events.at(-1);
    expect(reopened).toMatchObject({
      kind: 'reopened',
      reason: 'wrong hours booked',
      totalMinutes: 80,
    });
    expect(reopened?.actor?.membershipId).toBe(h.fx.orgA.memberships.owner.id);
    expect(res.body.events.map((x) => x.kind)).toEqual(['submitted', 'approved', 'reopened']);
    const log2 = await audit(A(), 'timesheet.reopen');
    expect(log2.some((a) => a.resourceId === id)).toBe(true);

    await expectErr(
      await owner.post(`timesheets/${id}/reopen`, { reason: 'again please' }),
      409,
      'TIMESHEET_NOT_APPROVED',
    );

    // the member corrects (history of the entry is kept) and resubmits
    const cur = await api.get<{ entry: TimeEntryDto }>(`time/entries/${e.id}`);
    expect(cur.body.entry.locked).toBe(false);
    expect(
      (
        await api.patch(`time/entries/${e.id}`, {
          expectedVersion: cur.body.entry.version,
          durationMinutes: 60,
          reason: 'manager asked',
        })
      ).status,
    ).toBe(200);
    const again = await submit(api, w);
    expect(again.status, again.text).toBe(200);
    expect(again.body.timesheet).toMatchObject({
      revision: 2,
      totalMinutes: 60,
      status: 'submitted',
    });
    expect(
      (
        await api.post('time/entries', {
          projectId: p.id,
          workDate: addDays(w, 5),
          durationMinutes: 5,
        })
      ).status,
    ).toBe(409);
    expect(
      (await decide(owner, again.body.timesheet.approvalRequestId as string, 'approve', 2)).status,
    ).toBe(200);
    // the first approval is still in the history, with its own total
    const final = await period(api, w);
    expect(final.events.filter((x) => x.kind === 'approved').map((x) => x.totalMinutes)).toEqual([
      80, 60,
    ]);
  });

  it('is refused for a week that is not approved, for your own week and without the permission', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 10);
    const ts = (await submit(api, w)).body.timesheet;
    await expectErr(
      await as('owner').post(`timesheets/${ts.id}/reopen`, { reason: 'too early' }),
      409,
      'TIMESHEET_NOT_APPROVED',
    );
    await expectErr(
      await api.post(`timesheets/${ts.id}/reopen`, { reason: 'my own week' }),
      403,
      'FORBIDDEN',
    );

    const own = await approvedWeek('owner');
    await expectErr(
      await as('owner').post(`timesheets/${own.id}/reopen`, { reason: 'my own week' }),
      403,
      'FORBIDDEN',
    );
    expect(own.w).toBeTruthy();
  });

  it('approve racing a correction ends in one consistent state', async () => {
    const p = await mkProject();
    const api = as('employee');
    const owner = as('owner');
    for (let i = 0; i < 4; i++) {
      const w = freshWeek();
      await log(api, p.id, addDays(w, 0), 30);
      const ts = (await submit(api, w)).body.timesheet;
      const [approve, reopen] = await Promise.all([
        decide(owner, ts.approvalRequestId as string, 'approve', 1),
        owner.post(`timesheets/${ts.id}/reopen`, { reason: 'racing correction' }),
      ]);
      expect(approve.status, approve.text).toBe(200);
      const view = await period(api, w);
      if (reopen.status === 200) {
        // the approval landed first and the correction reopened it
        expect(view.timesheet.status).toBe('reopened');
        expect(view.events.map((e) => e.kind)).toEqual(['submitted', 'approved', 'reopened']);
        expect(view.timesheet.locked).toBe(false);
      } else {
        // the correction found the week still pending: refused, and the approval stands
        expect(reopen.status).toBe(409);
        expect(view.timesheet.status).toBe('approved');
        expect(view.events.map((e) => e.kind)).toEqual(['submitted', 'approved']);
        const rows = await dbEntries(h.fx.orgA.memberships.employee.id, w);
        expect(rows.every((r) => r.timesheetId === ts.id)).toBe(true);
      }
    }
  });

  it('two concurrent corrections: one wins, the other is refused', async () => {
    const { id } = await approvedWeek();
    const owner = as('owner');
    const [a, b] = await Promise.all([
      owner.post(`timesheets/${id}/reopen`, { reason: 'first correction' }),
      owner.post(`timesheets/${id}/reopen`, { reason: 'second correction' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const events = (await owner.get<TimesheetViewDto>(`timesheets/${id}`)).body.events;
    expect(events.filter((e) => e.kind === 'reopened')).toHaveLength(1);
  });
});

describe('review list and detail', () => {
  it('shows other members weeks to a reviewer only, with the entries they may see', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 35);
    const ts = (await submit(api, w)).body.timesheet;
    const owner = as('owner');
    const list = await owner.get<{ items: { id: string; status: string; totalMinutes: number }[] }>(
      'timesheets',
      {
        query: { status: 'submitted' },
      },
    );
    expect(list.status, list.text).toBe(200);
    const row = list.body.items.find((i) => i.id === ts.id);
    expect(row).toMatchObject({ status: 'submitted', totalMinutes: 35 });
    const detail = await owner.get<TimesheetViewDto>(`timesheets/${ts.id}`);
    expect(detail.body.entries).toHaveLength(1);
    expect(detail.body.partial).toBe(false);
    // peers without review rights do not see it
    await expectErr(await as('team_lead').get(`timesheets/${ts.id}`), 404, 'NOT_FOUND');
    // the owner of the week sees it too
    expect((await api.get(`timesheets/${ts.id}`)).status).toBe(200);
  });
});

describe('export', () => {
  it('writes only approved weeks, neutralises formulas and re-checks the permission on every download', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 90, '=HYPERLINK("x")');
    const ts = (await submit(api, w)).body.timesheet;
    const owner = as('owner');
    const q = { from: w, to: addDays(w, 6) };

    // submitted but not approved: not exported
    const before = await owner.get('timesheets/export', { query: q });
    expect(before.status, before.text).toBe(200);
    expect(before.text.trim().split(/\r?\n/)).toHaveLength(1); // header only

    expect((await decide(owner, ts.approvalRequestId as string, 'approve', 1)).status).toBe(200);
    const res = await owner.get('timesheets/export', { query: q });
    expect(res.status, res.text).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/csv/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const lines = res.text.trim().split(/\r?\n/);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('90,1.50');
    expect(lines[1]).toContain(`'=HYPERLINK`);
    expect((await audit(A(), 'timesheet.export')).length).toBeGreaterThan(0);

    // people without the export permission are refused on every call, whatever they did before
    await expectErr(await api.get('timesheets/export', { query: q }), 403, 'FORBIDDEN');
    await expectErr(await as('team_lead').get('timesheets/export', { query: q }), 403, 'FORBIDDEN');
    // a reopened week disappears from the export again
    expect(
      (await owner.post(`timesheets/${ts.id}/reopen`, { reason: 'export recheck' })).status,
    ).toBe(200);
    expect(
      (await owner.get('timesheets/export', { query: q })).text.trim().split(/\r?\n/),
    ).toHaveLength(1);
  });
});

describe('submit only after the period has ended (organization time zone)', () => {
  it('refuses the running period with 422 and accepts it once it is over', async () => {
    const p = await mkProject();
    const api = as('team_lead');
    const today = new Date().toISOString().slice(0, 10);
    await log(api, p.id, today, 15);
    const res = await submit(api, today);
    const body = await expectErr(res, 422, 'TIMESHEET_PERIOD_NOT_ENDED');
    expect(JSON.stringify(body)).toContain('periodEnd');
    expect((await period(api, today)).timesheet.status).toBe('open');
    // a stored placeholder never appears: nothing was created by the refused submit
    const rows = await sql((tx) =>
      tx.timesheet.findMany({
        where: { membershipId: h.fx.orgA.memberships.team_lead.id, status: { not: 'open' } },
      }),
    );
    expect(
      rows.filter(
        (r) =>
          r.periodStart.toISOString().slice(0, 10) <= today &&
          r.periodEnd.toISOString().slice(0, 10) >= today,
      ),
    ).toHaveLength(0);
  });
});

describe('reviewers only see what their projects show', () => {
  it('counts, minutes and entries cover visible projects only; hidden-only weeks are absent', async () => {
    const dept = h.fx.orgA.department.id;
    const visible = await mkProject({ departmentId: dept });
    const hidden = await mkProject();
    const owner = as('owner');
    const reviewer = h.fx.orgA.memberships.team_lead.id;
    const grant = await owner.post(`memberships/${reviewer}/grants`, {
      roleId: h.fx.orgA.roles.department_manager.id,
      scopeType: 'department',
      scopeId: dept,
    });
    expect(grant.status, grant.text).toBe(201);

    const api = as('employee');
    const w = freshWeek();
    await log(api, visible.id, addDays(w, 0), 30);
    await log(api, hidden.id, addDays(w, 1), 45);
    await log(api, hidden.id, addDays(w, 2), 15);
    const ts = (await submit(api, w)).body.timesheet;
    expect(ts).toMatchObject({ totalMinutes: 90, entryCount: 3 });

    const lead = as('team_lead');
    const list = await lead.get<{
      items: { id: string; totalMinutes: number; entryCount: number }[];
    }>('timesheets', {
      query: { status: 'submitted' },
    });
    expect(list.status, list.text).toBe(200);
    const row = list.body.items.find((i) => i.id === ts.id);
    expect(row).toMatchObject({ totalMinutes: 30, entryCount: 1 });
    expect(JSON.stringify(list.body)).not.toContain('"totalMinutes":90');

    const detail = await lead.get<TimesheetViewDto>(`timesheets/${ts.id}`);
    expect(detail.body.partial).toBe(true);
    expect(detail.body.entries).toHaveLength(1);
    expect(detail.body.timesheet).toMatchObject({ totalMinutes: 30, entryCount: 1 });
    expect(detail.body.events.every((e) => e.totalMinutes === null && e.entryCount === null)).toBe(
      true,
    );

    // a week that only has hidden-project time is not listed at all, and not readable
    const pm = as('project_manager');
    const w2 = freshWeek();
    await log(pm, hidden.id, addDays(w2, 0), 20);
    const other = (await submit(pm, w2, tplOwner)).body.timesheet;
    const list2 = await lead.get<{ items: { id: string }[] }>('timesheets');
    expect(list2.body.items.some((i) => i.id === other.id)).toBe(false);
    await expectErr(await lead.get(`timesheets/${other.id}`), 404, 'NOT_FOUND');

    // approved: a reviewer who cannot see every project may not reopen it
    expect((await decide(owner, ts.approvalRequestId as string, 'approve', 1)).status).toBe(200);
    await expectErr(
      await lead.post(`timesheets/${ts.id}/reopen`, { reason: 'partial reviewer' }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('notifications and domain events', () => {
  it('tell the member about a decision and a reopen, and write timesheet.* outbox events', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w = freshWeek();
    await log(api, p.id, addDays(w, 0), 20);
    const ts = (await submit(api, w)).body.timesheet;
    expect((await decide(as('owner'), ts.approvalRequestId as string, 'approve', 1)).status).toBe(
      200,
    );
    expect(
      (await as('owner').post(`timesheets/${ts.id}/reopen`, { reason: 'notify the member' }))
        .status,
    ).toBe(200);
    const events = await sql((tx) =>
      tx.outboxEvent.findMany({ where: { resourceId: ts.id as string } }),
    );
    expect(events.map((e) => e.eventType).sort()).toEqual(
      expect.arrayContaining(['timesheet.approved', 'timesheet.reopened']),
    );
    const requests = await sql((tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
    );
    const mine = requests
      .map(
        (r) =>
          r.payload as {
            eventType?: string;
            data?: { timesheetId?: string };
            recipients?: { userId: string }[];
          },
      )
      .filter((r) => r.data?.timesheetId === ts.id);
    expect(mine.map((r) => r.eventType).sort()).toEqual([
      'timesheet.approved',
      'timesheet.reopened',
    ]);
    expect(mine.every((r) => r.recipients?.[0]?.userId === h.fx.orgA.users.employee.id)).toBe(true);
  });
});

describe('monthly periods (organization setting)', () => {
  const b = () => h.fx.orgB;
  let bp = '';
  let tplB = '';
  beforeAll(async () => {
    bp = (await mkProject({}, b())).id;
    tplB = await mkTemplate(b(), 'project_manager');
  });

  it('only an administrator can choose the period; weekly is the default', async () => {
    const owner = as('owner', b());
    expect((await owner.get<{ period: string }>('timesheets/settings')).body.period).toBe('weekly');
    await expectErr(
      await as('employee', b()).put('timesheets/settings', { period: 'monthly' }),
      403,
      'FORBIDDEN',
    );
    expect((await owner.put('timesheets/settings', { period: 'daily' })).status).toBe(422);
    const res = await owner.put<{ period: string }>('timesheets/settings', { period: 'monthly' });
    expect(res.status, res.text).toBe(200);
    expect((await owner.get<{ period: string }>('timesheets/settings')).body.period).toBe(
      'monthly',
    );
    expect((await audit(b().id, 'timesheet.settings')).length).toBeGreaterThan(0);
  });

  it('cuts calendar months (month end, leap year) and navigates between them', async () => {
    const api = as('employee', b());
    const feb = await period(api, '2023-02-14');
    expect(feb.timesheet).toMatchObject({ periodStart: '2023-02-01', periodEnd: '2023-02-28' });
    expect(feb.navigation).toEqual({ kind: 'monthly', prev: '2023-01-01', next: '2023-03-01' });
    expect((await period(api, '2024-02-29')).timesheet).toMatchObject({
      periodStart: '2024-02-01',
      periodEnd: '2024-02-29',
    });
    expect((await period(api, '2023-12-31')).navigation.next).toBe('2024-01-01');
  });

  it('submits, locks and approves a month; the next month stays open', async () => {
    const api = as('employee', b());
    await log(api, bp, '2023-02-03', 60);
    await log(api, bp, '2023-02-28', 30); // last day of the month
    await log(api, bp, '2023-03-01', 45); // next period
    const res = await api.post<TimesheetViewDto>('timesheets/period/2023-02-10/submit', {
      templateKey: tplB,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.timesheet).toMatchObject({
      status: 'submitted',
      periodStart: '2023-02-01',
      periodEnd: '2023-02-28',
      totalMinutes: 90,
      entryCount: 2,
    });
    const late = await api.post('time/entries', {
      projectId: bp,
      workDate: '2023-02-15',
      durationMinutes: 5,
    });
    await expectErr(late, 409, 'TIMESHEET_PERIOD_LOCKED');
    expect(
      (
        await api.post('time/entries', {
          projectId: bp,
          workDate: '2023-03-02',
          durationMinutes: 5,
        })
      ).status,
    ).toBe(201);
    expect((await period(api, '2023-03-10')).timesheet.status).toBe('open');
    const approve = await decide(
      as('project_manager', b()),
      res.body.timesheet.approvalRequestId as string,
      'approve',
      1,
    );
    expect(approve.status, approve.text).toBe(200);
    expect((await period(api, '2023-02-20')).timesheet.status).toBe('approved');
    // any date of the frozen month resolves to the stored timesheet, even after a settings change attempt
    await expectErr(await submit(api, '2023-02-27', tplB), 409, 'TIMESHEET_ALREADY_SUBMITTED');
  });

  it('the kind cannot change once timesheets were submitted, and the database refuses overlapping periods', async () => {
    await expectErr(
      await as('owner', b()).put('timesheets/settings', { period: 'weekly' }),
      409,
      'TIMESHEET_PERIOD_IN_USE',
    );
    const member = b().memberships.employee.id;
    await expect(
      sql(
        (tx) => tx.$executeRaw`
          INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, period_kind, status, revision, submitted_at)
          VALUES (${b().id}::uuid, ${member}::uuid, '2023-02-20'::date, '2023-02-26'::date, 'weekly', 'submitted', 1, now())`,
        b().id,
      ),
    ).rejects.toThrow(/timesheet_period_overlap/);
    // a period that is neither a Monday week nor a calendar month is refused
    await expect(
      sql(
        (tx) => tx.$executeRaw`
          INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, period_kind)
          VALUES (${b().id}::uuid, ${member}::uuid, '2024-05-02'::date, '2024-06-01'::date, 'monthly')`,
        b().id,
      ),
    ).rejects.toThrow(/timesheets_period_shape/);
  });
});

describe('a withdrawn weekly sheet cannot leak into a monthly setting', () => {
  const b = () => h.fx.orgB;
  it('refuses the switch while a sheet has history, even when it is open again', async () => {
    const t = await h.freshOrg('SwitchGuard');
    const member = t.owner.membership.id;
    await sql(
      (tx) => tx.$executeRaw`
        INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, period_kind, status, revision)
        VALUES (${t.org.id}::uuid, ${member}::uuid, '2023-05-01'::date, '2023-05-07'::date, 'weekly', 'open', 1)`,
      t.org.id,
    );
    const owner = h.api.as(t.owner.user, t.org.id);
    await expectErr(
      await owner.put('timesheets/settings', { period: 'monthly' }),
      409,
      'TIMESHEET_PERIOD_IN_USE',
    );
    expect((await owner.get<{ period: string }>('timesheets/settings')).body.period).toBe('weekly');
  });

  it('never reuses a stored row whose period does not match the computed one', async () => {
    const api = as('employee', b());
    const member = b().memberships.employee.id;
    const proj = (await mkProject({}, b())).id;
    const tpl = await mkTemplate(b(), 'project_manager');
    await sql(
      (tx) => tx.$executeRaw`
        INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, period_kind, status, revision)
        VALUES (${b().id}::uuid, ${member}::uuid, '2023-05-01'::date, '2023-05-07'::date, 'weekly', 'open', 1)`,
      b().id,
    );
    await log(api, proj, '2023-05-20', 30);
    await expectErr(
      await api.post('timesheets/period/2023-05-20/submit', { templateKey: tpl }),
      409,
      'TIMESHEET_PERIOD_IN_USE',
    );
    const linked = await sql(
      (tx) =>
        tx.$queryRaw<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM time_entries WHERE membership_id = ${member}::uuid AND work_date = '2023-05-20'::date AND timesheet_id IS NOT NULL`,
      b().id,
    );
    expect(linked[0]?.n).toBe(0);
  });
});

describe('the lock trigger guards the timesheet link', () => {
  it('refuses to link, re-point or release frozen entries from outside the service', async () => {
    const p = await mkProject();
    const api = as('employee');
    const w1 = freshWeek();
    const w2 = freshWeek();
    const e1 = await log(api, p.id, addDays(w1, 0), 10);
    const e2 = await log(api, p.id, addDays(w2, 0), 10);
    const t1 = (await submit(api, w1)).body.timesheet;
    // linking an unfrozen entry to a submitted timesheet is allowed only for that owner (it is here), but re-pointing is not
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET timesheet_id = NULL WHERE id = ${e1.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    const t2 = (await submit(api, w2)).body.timesheet;
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET timesheet_id = ${t2.id}::uuid WHERE id = ${e1.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    // another member's timesheet is not a valid target for this member's entry
    const pm = as('project_manager');
    const w3 = freshWeek();
    await log(pm, p.id, addDays(w3, 0), 10);
    const t3 = (await submit(pm, w3, tplOwner)).body.timesheet;
    const loose = await log(api, p.id, addDays(w3, 14), 5);
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET timesheet_id = ${t3.id}::uuid WHERE id = ${loose.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    // an approved timesheet keeps its entries linked
    expect((await decide(as('owner'), t1.approvalRequestId as string, 'approve', 1)).status).toBe(
      200,
    );
    await expect(
      sql(
        (tx) =>
          tx.$executeRaw`UPDATE time_entries SET timesheet_id = NULL WHERE id = ${e1.id}::uuid`,
      ),
    ).rejects.toThrow(/timesheet_period_locked/);
    expect(e2.id).toBeTruthy();
  });
});

describe('cross-tenant', () => {
  let resources: MatrixResource[] = [];
  let sheetB = '';
  beforeAll(async () => {
    const b = h.fx.orgB;
    const keyB = await mkTemplate(b, 'project_manager');
    const bp = await mkProject({}, b);
    const bApi = as('employee', b);
    const w = freshWeek();
    await log(bApi, bp.id, addDays(w, 0), 20);
    const res = await bApi.post<TimesheetViewDto>(`timesheets/period/${w}/submit`, {
      templateKey: keyB,
    });
    expect(res.status, res.text).toBe(200);
    sheetB = res.body.timesheet.id as string;
    resources = [
      { name: 'timesheet', orgId: b.id, path: `timesheets/${sheetB}` },
      {
        name: 'timesheet withdraw',
        orgId: b.id,
        path: `timesheets/${sheetB}/withdraw`,
        method: 'POST',
        body: {},
      },
      {
        name: 'timesheet reopen',
        orgId: b.id,
        path: `timesheets/${sheetB}/reopen`,
        method: 'POST',
        body: { reason: 'cross tenant' },
      },
    ];
  });

  it('org A actors can neither see nor change org B timesheets', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS hides org B rows from org A and the export never crosses', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.timesheet.findMany({ where: { id: sheetB } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const events = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.timesheetEvent.findMany({ where: { timesheetId: sheetB } }),
      { db: h.db },
    );
    expect(events).toEqual([]);
    // org A cannot link its entries to an org B timesheet (composite foreign key)
    const entry = await sql((tx) =>
      tx.timeEntry.findFirst({ where: { membershipId: h.fx.orgA.memberships.employee.id } }),
    );
    if (entry) {
      await expect(
        sql(
          (tx) =>
            tx.$executeRaw`UPDATE time_entries SET timesheet_id = ${sheetB}::uuid WHERE id = ${entry.id}::uuid`,
        ),
      ).rejects.toThrow();
    }
  });
});
