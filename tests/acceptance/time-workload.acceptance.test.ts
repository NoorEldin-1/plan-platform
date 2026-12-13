/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditRows,
  bodyOf,
  bootWorld,
  expectError,
  expectOk,
  type World,
} from './support/harness.js';
import {
  addPerson,
  dispatchOutbox,
  noonZone,
  setOrgTimeZone,
  createApprovalTemplate,
  createProject,
  createTask,
  decideRequest,
  OFFICE_DAYS,
  seeded,
  uniq,
  v1,
  type Person,
  type ProjectRef,
} from './support/work.js';

/**
 * Scenario "Time and workload":
 *   "Start and stop a timer, handle overlapping entries, submit and approve a timesheet, and reconcile approved
 *    totals and capacity against fixtures."
 * Every test title carries the criterion it proves (TW-n). Everything goes through HTTP; the only direct database
 * writes are fixtures the API has no route for (a past task creation date is not needed here).
 */
let w: World;
let t: TwoOrgsFixture; // timer, overlaps, weekly timesheets (A) and monthly timesheets (B)
let fresh: TwoOrgsFixture | undefined; // reconciliation
let cap: TwoOrgsFixture; // capacity, leave, workload views and the reconciliation (A)
beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
  cap = await w.freshTenants();
  // the organization's local day stays the same for the whole run
  await setOrgTimeZone(seeded(w, t.orgA, 'owner').client, t.orgA.id, clock.zone);
});
afterAll(async () => {
  if (w)
    await dispatchOutbox(w, [
      t.orgA.id,
      t.orgB.id,
      cap.orgA.id,
      cap.orgB.id,
      ...(fresh ? [fresh.orgA.id] : []),
    ]);
  await w?.close();
});

const entriesPath = v1('time/entries');
const clock = noonZone();
const today = (): string => clock.localDay();

async function projectWith(
  org: TwoOrgsFixture['orgA'],
  roles: Parameters<typeof seeded>[2][],
): Promise<{ project: ProjectRef; pm: Person; owner: Person }> {
  const owner = seeded(w, org, 'owner');
  const pm = seeded(w, org, 'project_manager');
  const project = await createProject(
    owner.client,
    pm.membershipId,
    roles.map((r) => org.memberships[r].id),
  );
  return { project, pm, owner };
}

const logDuration = async (
  api: Person['client'],
  projectId: string,
  day: string,
  minutes: number,
) => {
  const res = await api.post(entriesPath, { projectId, workDate: day, durationMinutes: minutes });
  expect(res.status, res.text).toBe(201);
  return bodyOf(res);
};

describe('TW-1 timer: start and stop', () => {
  let project: ProjectRef;
  let taskId: string;
  let pm: Person;
  beforeAll(async () => {
    const made = await projectWith(t.orgA, ['employee', 'team_lead']);
    project = made.project;
    pm = made.pm;
    taskId = (await createTask(pm.client, project.id)).id;
  });

  it('TW-1a starts a timer on a task, reports it as current, stops it into a recorded entry and audits both', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const started = await emp.client.post(v1('time/start'), {
      taskId,
      note: 'acceptance work',
      timeZone: 'Africa/Cairo',
    });
    const entry = expectOk(started, 201);
    expect(entry).toMatchObject({
      source: 'timer',
      status: 'running',
      projectId: project.id,
      taskId,
      timeZone: 'Africa/Cairo',
      durationMinutes: null,
      endedAt: null,
      locked: false,
    });
    expect(String(entry.startedAt).endsWith('Z')).toBe(true);

    const current = expectOk(await emp.client.get(v1('time/current')));
    expect(current.entry.id).toBe(entry.id);

    const stopped = expectOk(await emp.client.post(v1('time/stop'), {}));
    expect(stopped.alreadyStopped).toBe(false);
    expect(stopped.entry).toMatchObject({ status: 'recorded', corrected: false });
    expect(stopped.entry.durationMinutes).toBeGreaterThanOrEqual(1);
    expect(stopped.entry.endedAt).not.toBeNull();
    expect(expectOk(await emp.client.get(v1('time/current'))).entry).toBeNull();

    const starts = await auditRows(w, t.orgA.id, { operation: 'time.start', resourceId: entry.id });
    const stops = await auditRows(w, t.orgA.id, { operation: 'time.stop', resourceId: entry.id });
    expect(starts).toHaveLength(1);
    expect(stops).toHaveLength(1);
  });

  it('TW-1e stopping a timer stores the elapsed time rounded up to whole minutes', async () => {
    const solo = await addPerson(w, t.orgA, 'employee');
    const own = await createProject(
      seeded(w, t.orgA, 'owner').client,
      t.orgA.memberships.project_manager.id,
      [solo.membershipId],
    );
    const started = expectOk(await solo.client.post(v1('time/start'), { projectId: own.id }), 201);
    // time travel: the timer began 89.5 minutes ago
    await w.inOrg(
      t.orgA.id,
      (tx) =>
        tx.$executeRaw`UPDATE time_entries SET started_at = now() - interval '89 minutes 30 seconds', original_started_at = now() - interval '89 minutes 30 seconds' WHERE id = ${started.id}::uuid`,
    );
    const stopped = expectOk(await solo.client.post(v1('time/stop'), {}));
    expect(stopped.entry.durationMinutes).toBe(90);
    expect(stopped.entry.original.durationMinutes).toBe(90);
  });

  it('TW-1b a second timer is refused and names the running one; racing starts from several devices create exactly one', async () => {
    const lead = seeded(w, t.orgA, 'team_lead');
    const first = expectOk(
      await lead.client.post(v1('time/start'), { projectId: project.id }),
      201,
    );
    const second = await lead.client.post(v1('time/start'), { projectId: project.id });
    expectError(second, 409, 'TIMER_ALREADY_RUNNING');
    expect(bodyOf(second).error.details.entryId).toBe(first.id);
    expect(
      expectOk(await lead.client.post(v1('time/stop'), { entryId: first.id })).entry.status,
    ).toBe('recorded');

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        lead.client.post(v1('time/start'), { projectId: project.id }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const clashes = results.filter((r) => r.status === 409);
    expect(clashes).toHaveLength(5);
    for (const c of clashes) expect(bodyOf(c).error.code).toBe('TIMER_ALREADY_RUNNING');
    await lead.client.post(v1('time/stop'), {});
  });

  it('TW-1c stop is idempotent per entry, and stopping with nothing running is a 404', async () => {
    const pmClient = pm.client;
    await pmClient.post(v1('time/stop'), {});
    const s = expectOk(await pmClient.post(v1('time/start'), { projectId: project.id }), 201);
    const a = expectOk(await pmClient.post(v1('time/stop'), { entryId: s.id }));
    const b = expectOk(await pmClient.post(v1('time/stop'), { entryId: s.id }));
    expect(a.alreadyStopped).toBe(false);
    expect(b.alreadyStopped).toBe(true);
    expect(b.entry).toEqual(a.entry);
    expectError(await pmClient.post(v1('time/stop'), {}), 404, 'NOT_FOUND');
    const stops = await auditRows(w, t.orgA.id, { operation: 'time.stop', resourceId: s.id });
    expect(stops).toHaveLength(1);
  });

  it('TW-1d a timer needs a valid target, and another organization cannot reach it', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const otherProject = await projectWith(t.orgA, ['employee']);
    const foreignTask = await createTask(otherProject.pm.client, otherProject.project.id);
    expectError(
      await emp.client.post(v1('time/start'), { projectId: project.id, taskId: foreignTask.id }),
      422,
      'TIME_TARGET_INVALID',
    );
    expectError(await emp.client.post(v1('time/start'), {}), 422);
    const bEmployee = seeded(w, t.orgB, 'employee');
    expectError(
      await bEmployee.client.post(v1('time/start'), { projectId: project.id }),
      404,
      'NOT_FOUND',
    );
    const anonymous = await w.http.anonymous(t.orgA.id).post(v1('time/start'), {});
    expect(anonymous.status).toBe(401);
  });
});

describe('TW-2 overlapping entries', () => {
  let project: ProjectRef;
  beforeAll(async () => {
    project = (await projectWith(t.orgA, ['employee', 'team_lead'])).project;
  });
  const interval = (api: Person['client'], from: string, to: string) =>
    api.post(entriesPath, { projectId: project.id, startedAt: from, endedAt: to });

  it('TW-2a an overlapping interval is refused (409) naming the clashing entry; touching intervals and voided ones are fine', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    await emp.client.post(v1('time/stop'), {});
    const a = expectOk(
      await interval(emp.client, '2025-11-03T10:00:00Z', '2025-11-03T11:00:00Z'),
      201,
    );
    const clash = await interval(emp.client, '2025-11-03T10:30:00Z', '2025-11-03T11:30:00Z');
    expectError(clash, 409, 'TIME_OVERLAP');
    expect(bodyOf(clash).error.details.entryId).toBe(a.id);
    expect(
      (await interval(emp.client, '2025-11-03T11:00:00Z', '2025-11-03T11:30:00Z')).status,
    ).toBe(201);
    expect(
      (await interval(emp.client, '2025-11-03T09:00:00Z', '2025-11-03T10:00:00Z')).status,
    ).toBe(201);
    const voided = await emp.client.post(v1(`time/entries/${a.id}/void`), {
      expectedVersion: a.version,
      reason: 'duplicate',
    });
    expect(expectOk(voided).status).toBe('voided');
    expect(
      (await interval(emp.client, '2025-11-03T10:15:00Z', '2025-11-03T10:45:00Z')).status,
    ).toBe(201);
  });

  it('TW-2b a running timer blocks an overlapping manual interval, and an interval around now blocks a start', async () => {
    const lead = seeded(w, t.orgA, 'team_lead');
    await lead.client.post(v1('time/stop'), {});
    expectOk(await lead.client.post(v1('time/start'), { projectId: project.id }), 201);
    const now = Date.now();
    expectError(
      await interval(lead.client, new Date(now - 1000).toISOString(), new Date(now).toISOString()),
      409,
      'TIME_OVERLAP',
    );
    await lead.client.post(v1('time/stop'), {});

    // a member with no other entries, so nothing else of theirs sits around "now"
    const solo = await addPerson(w, t.orgA, 'employee');
    const own = await createProject(
      seeded(w, t.orgA, 'owner').client,
      t.orgA.memberships.project_manager.id,
      [solo.membershipId],
    );
    const around = await solo.client.post(entriesPath, {
      projectId: own.id,
      startedAt: new Date(now - 30 * 60_000).toISOString(),
      endedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const entry = expectOk(around, 201);
    expectError(
      await solo.client.post(v1('time/start'), { projectId: own.id }),
      409,
      'TIME_OVERLAP',
    );
    await solo.client.post(v1(`time/entries/${entry.id}/void`), {
      expectedVersion: entry.version,
      reason: 'cleanup',
    });
  });

  it('TW-2c racing overlapping entries: only one lands', async () => {
    const owner = seeded(w, t.orgA, 'owner');
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        interval(owner.client, '2025-10-01T10:00:00Z', '2025-10-01T11:00:00Z'),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });

  it('TW-2d a correction keeps the original and its history, is version checked and re-checked for overlap', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const e = expectOk(
      await interval(emp.client, '2025-09-01T10:00:00Z', '2025-09-01T11:00:00Z'),
      201,
    );
    expectOk(await interval(emp.client, '2025-09-01T11:00:00Z', '2025-09-01T12:00:00Z'), 201);
    // growing the entry into its neighbour is an overlap
    expectError(
      await emp.client.patch(v1(`time/entries/${e.id}`), {
        expectedVersion: e.version,
        durationMinutes: 90,
        reason: 'longer',
      }),
      409,
      'TIME_OVERLAP',
    );
    // a correction needs its reason
    expect(
      (
        await emp.client.patch(v1(`time/entries/${e.id}`), {
          expectedVersion: e.version,
          durationMinutes: 30,
        })
      ).status,
    ).toBe(422);
    const fixed = expectOk(
      await emp.client.patch(v1(`time/entries/${e.id}`), {
        expectedVersion: e.version,
        durationMinutes: 45,
        reason: 'lunch break',
      }),
    );
    expect(fixed).toMatchObject({ durationMinutes: 45, corrected: true, revision: 2 });
    expect(fixed.original.durationMinutes).toBe(60);
    expectError(
      await emp.client.patch(v1(`time/entries/${e.id}`), {
        expectedVersion: e.version,
        durationMinutes: 50,
        reason: 'again',
      }),
      409,
      'STALE_VERSION',
    );
    const detail = expectOk(await emp.client.get(v1(`time/entries/${e.id}`)));
    expect(detail.revisions.map((r: any) => [r.revision, r.kind, r.reason])).toEqual([
      [1, 'captured', null],
      [2, 'correction', 'lunch break'],
    ]);
    expect(
      (await auditRows(w, t.orgA.id, { operation: 'time.correct', resourceId: e.id })).length,
    ).toBe(1);
  });
});

describe('TW-3 weekly timesheet: submit after the period, approval, lock', () => {
  let project: ProjectRef;
  let templateKey = '';
  const owner = (): Person => seeded(w, t.orgA, 'owner');
  const submit = (api: Person['client'], day: string, body: object = { templateKey }) =>
    api.post(v1(`timesheets/period/${day}/submit`), body);

  beforeAll(async () => {
    project = (await projectWith(t.orgA, ['employee', 'team_lead'])).project;
  });

  it('TW-3a the running period cannot be submitted (the period must have ended) and an empty past week is refused', async () => {
    const lead = seeded(w, t.orgA, 'team_lead');
    await logDuration(lead.client, project.id, today(), 15);
    const early = await submit(lead.client, today(), {});
    expectError(early, 422, 'TIMESHEET_PERIOD_NOT_ENDED');
    expect(JSON.stringify(bodyOf(early))).toContain('periodEnd');
    const view = expectOk(await lead.client.get(v1(`timesheets/period/${today()}`)));
    expect(view.timesheet.status).toBe('open');
    expectError(await submit(lead.client, '2025-02-03', {}), 422, 'TIMESHEET_EMPTY');
  });

  it('TW-3b without an approval template for timesheets the submit fails closed and leaves the week open', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    await logDuration(emp.client, project.id, '2025-03-03', 60);
    expectError(
      await submit(emp.client, '2025-03-03', {}),
      422,
      'TIMESHEET_APPROVAL_POLICY_MISSING',
    );
    const view = expectOk(await emp.client.get(v1('timesheets/period/2025-03-03')));
    expect(view.timesheet.status).toBe('open');
    templateKey = await createApprovalTemplate(
      owner().client,
      t.orgA.memberships.owner.id,
      'timesheet',
      t.orgA.memberships.owner.id,
    );
  });

  it('TW-3c submitting freezes the week: totals, linked entries, locked period and one approval request', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const friday = await logDuration(emp.client, project.id, '2025-03-07', 90);
    const res = await submit(emp.client, '2025-03-05');
    const view = expectOk(res);
    expect(view.timesheet).toMatchObject({
      status: 'submitted',
      revision: 1,
      periodStart: '2025-03-03',
      periodEnd: '2025-03-09',
      totalMinutes: 150,
      entryCount: 2,
      locked: true,
    });
    expect(view.timesheet.approvalRequestId).toBeTruthy();
    expect(view.events.map((e: any) => e.kind)).toEqual(['submitted']);

    const locked = expectOk(await emp.client.get(v1(`time/entries/${friday.id}`)));
    expect(locked.entry).toMatchObject({ locked: true, timesheetId: view.timesheet.id });
    expectError(
      await emp.client.patch(v1(`time/entries/${friday.id}`), {
        expectedVersion: locked.entry.version,
        durationMinutes: 5,
        reason: 'edit',
      }),
      409,
      'TIME_ENTRY_LOCKED',
    );
    expectError(
      await emp.client.post(entriesPath, {
        projectId: project.id,
        workDate: '2025-03-04',
        durationMinutes: 10,
      }),
      409,
      'TIMESHEET_PERIOD_LOCKED',
    );
    // another week is untouched, and a second submit does not open a second request
    expect(
      (
        await emp.client.post(entriesPath, {
          projectId: project.id,
          workDate: '2025-03-10',
          durationMinutes: 10,
        })
      ).status,
    ).toBe(201);
    expectError(await submit(emp.client, '2025-03-03'), 409, 'TIMESHEET_ALREADY_SUBMITTED');
    const request = expectOk(
      await owner().client.get(v1(`approvals/requests/${view.timesheet.approvalRequestId}`)),
    );
    expect(request).toMatchObject({
      resourceType: 'timesheet',
      resourceRevision: 1,
      status: 'pending',
    });
    expect(
      (
        await auditRows(w, t.orgA.id, {
          operation: 'timesheet.submit',
          resourceId: view.timesheet.id,
        })
      ).length,
    ).toBe(1);
  });

  it('TW-3d changes requested unlock the week; the resubmission is a new revision with a new request, and approval locks it for good', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const week = '2025-03-17';
    const e = await logDuration(emp.client, project.id, '2025-03-18', 50);
    const first = expectOk(await submit(emp.client, week)).timesheet;
    const asked = await decideRequest(
      owner().client,
      first.approvalRequestId,
      'request_changes',
      1,
    );
    expect(asked.status, asked.text).toBe(200);
    const open = expectOk(await emp.client.get(v1(`timesheets/period/${week}`)));
    expect(open.timesheet).toMatchObject({ status: 'changes_requested', locked: false });
    expect(open.actions.submit).toBe(true);

    const current = expectOk(await emp.client.get(v1(`time/entries/${e.id}`)));
    expect(current.entry.locked).toBe(false);
    expectOk(
      await emp.client.patch(v1(`time/entries/${e.id}`), {
        expectedVersion: current.entry.version,
        durationMinutes: 55,
        reason: 'fixed after review',
      }),
    );
    const second = expectOk(await submit(emp.client, week)).timesheet;
    expect(second).toMatchObject({ revision: 2, totalMinutes: 55, status: 'submitted' });
    expect(second.approvalRequestId).not.toBe(first.approvalRequestId);

    // a decision for the old submission cannot touch the new one
    const stale = await decideRequest(owner().client, first.approvalRequestId, 'approve', 1);
    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect(expectOk(await emp.client.get(v1(`timesheets/period/${week}`))).timesheet.status).toBe(
      'submitted',
    );

    expect(
      (await decideRequest(owner().client, second.approvalRequestId, 'approve', 2)).status,
    ).toBe(200);
    const done = expectOk(await emp.client.get(v1(`timesheets/period/${week}`)));
    expect(done.timesheet).toMatchObject({ status: 'approved', locked: true, totalMinutes: 55 });
    expect(done.timesheet.decidedBy.membershipId).toBe(t.orgA.memberships.owner.id);
    expect(done.events.map((x: any) => x.kind)).toEqual([
      'submitted',
      'changes_requested',
      'submitted',
      'approved',
    ]);
    expectError(
      await emp.client.post(entriesPath, {
        projectId: project.id,
        workDate: '2025-03-19',
        durationMinutes: 5,
      }),
      409,
      'TIMESHEET_PERIOD_LOCKED',
    );
    expectError(await submit(emp.client, week), 409, 'TIMESHEET_ALREADY_SUBMITTED');
    const mine = expectOk(await emp.client.get(v1('timesheets/mine')));
    expect(mine.items.some((i: any) => i.id === second.id)).toBe(true);
  });

  it('TW-3e a rejection also unlocks the week and ends in a visible history', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const week = '2025-03-24';
    await logDuration(emp.client, project.id, '2025-03-25', 40);
    const first = expectOk(await submit(emp.client, week)).timesheet;
    expect((await decideRequest(owner().client, first.approvalRequestId, 'reject', 1)).status).toBe(
      200,
    );
    const view = expectOk(await emp.client.get(v1(`timesheets/period/${week}`)));
    expect(view.timesheet).toMatchObject({ status: 'rejected', locked: false });
    expect(view.events.map((x: any) => x.kind)).toEqual(['submitted', 'rejected']);
  });

  it('TW-3f an approved week can be reopened only with a reason by a reviewer, and keeps the approved state in its history', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const week = '2025-03-31';
    await logDuration(emp.client, project.id, '2025-04-01', 80);
    const sub = expectOk(await submit(emp.client, week)).timesheet;
    expect((await decideRequest(owner().client, sub.approvalRequestId, 'approve', 1)).status).toBe(
      200,
    );
    // not for the member herself, and not without a reason
    expect(
      (await emp.client.post(v1(`timesheets/${sub.id}/reopen`), { reason: 'self' })).status,
    ).toBe(403);
    expect((await owner().client.post(v1(`timesheets/${sub.id}/reopen`), {})).status).toBe(422);
    const reopened = expectOk(
      await owner().client.post(v1(`timesheets/${sub.id}/reopen`), {
        reason: 'wrong hours booked',
      }),
    );
    expect(reopened.timesheet).toMatchObject({ status: 'reopened', locked: false });
    expect(reopened.events.map((x: any) => x.kind)).toEqual(['submitted', 'approved', 'reopened']);
    expect(reopened.events.at(-1)).toMatchObject({
      reason: 'wrong hours booked',
      totalMinutes: 80,
    });
    expectError(
      await owner().client.post(v1(`timesheets/${sub.id}/reopen`), { reason: 'again please' }),
      409,
      'TIMESHEET_NOT_APPROVED',
    );
  });

  it('TW-3g a colleague and another organization cannot read or submit this timesheet', async () => {
    const emp = seeded(w, t.orgA, 'employee');
    const mine = expectOk(await emp.client.get(v1('timesheets/mine')));
    const id = mine.items[0].id;
    expect((await seeded(w, t.orgB, 'owner').client.get(v1(`timesheets/${id}`))).status).toBe(404);
    expect(
      (await seeded(w, t.orgA, 'creator_designer').client.get(v1(`timesheets/${id}`))).status,
    ).toBeGreaterThanOrEqual(403);
  });
});

describe('TW-4 monthly timesheets (organization setting)', () => {
  let project: ProjectRef;
  let templateKey = '';
  const owner = (): Person => seeded(w, t.orgB, 'owner');
  beforeAll(async () => {
    project = (await projectWith(t.orgB, ['employee'])).project;
    templateKey = await createApprovalTemplate(
      owner().client,
      t.orgB.memberships.owner.id,
      'timesheet',
      t.orgB.memberships.project_manager.id,
    );
  });

  it('TW-4a only an administrator chooses the period; weekly is the default', async () => {
    expect(expectOk(await owner().client.get(v1('timesheets/settings'))).period).toBe('weekly');
    expect(
      (
        await seeded(w, t.orgB, 'employee').client.put(v1('timesheets/settings'), {
          period: 'monthly',
        })
      ).status,
    ).toBe(403);
    expect((await owner().client.put(v1('timesheets/settings'), { period: 'daily' })).status).toBe(
      422,
    );
    expectOk(await owner().client.put(v1('timesheets/settings'), { period: 'monthly' }));
    expect(expectOk(await owner().client.get(v1('timesheets/settings'))).period).toBe('monthly');
  });

  it('TW-4b calendar months are cut correctly (month end, leap year) with navigation', async () => {
    const emp = seeded(w, t.orgB, 'employee');
    const feb = expectOk(await emp.client.get(v1('timesheets/period/2023-02-14')));
    expect(feb.timesheet).toMatchObject({ periodStart: '2023-02-01', periodEnd: '2023-02-28' });
    expect(feb.navigation).toEqual({ kind: 'monthly', prev: '2023-01-01', next: '2023-03-01' });
    expect(
      expectOk(await emp.client.get(v1('timesheets/period/2024-02-29'))).timesheet,
    ).toMatchObject({
      periodStart: '2024-02-01',
      periodEnd: '2024-02-29',
    });
  });

  it('TW-4c a month is submitted after it ended, locks, is approved; the next month stays open; the kind can no longer change', async () => {
    const emp = seeded(w, t.orgB, 'employee');
    await logDuration(emp.client, project.id, '2023-02-03', 60);
    await logDuration(emp.client, project.id, '2023-02-28', 30);
    await logDuration(emp.client, project.id, '2023-03-01', 45);
    const res = expectOk(
      await emp.client.post(v1('timesheets/period/2023-02-10/submit'), { templateKey }),
    );
    expect(res.timesheet).toMatchObject({
      status: 'submitted',
      periodStart: '2023-02-01',
      periodEnd: '2023-02-28',
      totalMinutes: 90,
      entryCount: 2,
    });
    expectError(
      await emp.client.post(entriesPath, {
        projectId: project.id,
        workDate: '2023-02-15',
        durationMinutes: 5,
      }),
      409,
      'TIMESHEET_PERIOD_LOCKED',
    );
    expect(
      (
        await emp.client.post(entriesPath, {
          projectId: project.id,
          workDate: '2023-03-02',
          durationMinutes: 5,
        })
      ).status,
    ).toBe(201);
    expect(
      expectOk(await emp.client.get(v1('timesheets/period/2023-03-10'))).timesheet.status,
    ).toBe('open');

    const approved = await decideRequest(
      seeded(w, t.orgB, 'project_manager').client,
      res.timesheet.approvalRequestId,
      'approve',
      1,
    );
    expect(approved.status, approved.text).toBe(200);
    expect(
      expectOk(await emp.client.get(v1('timesheets/period/2023-02-20'))).timesheet.status,
    ).toBe('approved');
    expectError(
      await emp.client.post(v1('timesheets/period/2023-02-27/submit'), { templateKey }),
      409,
      'TIMESHEET_ALREADY_SUBMITTED',
    );
    expectError(
      await owner().client.put(v1('timesheets/settings'), { period: 'weekly' }),
      409,
      'TIMESHEET_PERIOD_IN_USE',
    );
  });
});

describe('TW-5 capacity: schedules, holidays and approved leave', () => {
  const org = (): TwoOrgsFixture['orgA'] => cap.orgA;
  const owner = (): Person => seeded(w, org(), 'owner');
  const WEEK = { from: '2027-01-04', to: '2027-01-10' };
  let project: ProjectRef;
  let pm: Person;
  let emp1: Person;
  let emp2: Person;
  let emp3: Person;

  const workload = async (api: Person['client'], query: Record<string, string> = {}) =>
    expectOk(await api.get(v1('capacity/workload'), { query: { ...WEEK, ...query } }));
  const rowOf = (view: any, membershipId: string) => {
    const m = view.members.find((x: any) => x.membershipId === membershipId);
    expect(m, `member ${membershipId} in the workload view`).toBeDefined();
    return m;
  };

  beforeAll(async () => {
    pm = seeded(w, org(), 'project_manager');
    emp1 = seeded(w, org(), 'employee');
    emp2 = seeded(w, org(), 'team_lead');
    emp3 = seeded(w, org(), 'creator_designer');
    project = await createProject(owner().client, pm.membershipId, [
      emp1.membershipId,
      emp2.membershipId,
      emp3.membershipId,
    ]);
  });

  it('TW-5a a work schedule, a mid-week and a weekend holiday set the available time of everyone', async () => {
    const created = await owner().client.post(v1('capacity/schedules'), {
      name: 'Default office',
      timeZone: 'UTC',
      isDefault: true,
      days: OFFICE_DAYS,
    });
    expect(created.status, created.text).toBe(201);
    expect(
      (await owner().client.post(v1('capacity/holidays'), { date: '2027-01-06', name: 'Midweek' }))
        .status,
    ).toBe(201);
    // a holiday on a weekend removes nothing; a second holiday on the same day is refused
    expect(
      (await owner().client.post(v1('capacity/holidays'), { date: '2027-01-09', name: 'Weekend' }))
        .status,
    ).toBe(201);
    expect(
      (await owner().client.post(v1('capacity/holidays'), { date: '2027-01-06', name: 'Again' }))
        .status,
    ).toBe(409);
    // an employee cannot change capacity
    expect(
      (await emp1.client.post(v1('capacity/holidays'), { date: '2027-02-01', name: 'x' })).status,
    ).toBe(403);

    const view = await workload(owner().client);
    const m = rowOf(view, emp3.membershipId);
    // 5 x 420 = 2100 scheduled, minus the Wednesday holiday = 1680
    expect(m.totals).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 420,
      leaveMinutes: 0,
      availableMinutes: 1680,
      assignedMinutes: 0,
      utilizationBp: 0,
      state: 'within',
    });
    expect(m.weeks[0].holidays).toEqual([
      { day: '2027-01-06', name: 'Midweek' },
      { day: '2027-01-09', name: 'Weekend' },
    ]);
  });

  it('TW-5b assigned effort over available time gives exact utilization, split per task and per member', async () => {
    const one = [emp1.membershipId];
    await createTask(pm.client, project.id, {
      title: 'A',
      startDate: '2027-01-04',
      dueDate: '2027-01-08',
      estimateMinutes: 1050,
      assigneeMembershipIds: one,
    });
    await createTask(pm.client, project.id, {
      title: 'B',
      startDate: '2027-01-05',
      dueDate: '2027-01-07',
      estimateMinutes: 100,
      assigneeMembershipIds: [emp1.membershipId, emp2.membershipId],
    });
    await createTask(pm.client, project.id, {
      title: 'No estimate',
      startDate: '2027-01-04',
      dueDate: '2027-01-05',
      assigneeMembershipIds: one,
    });
    await createTask(pm.client, project.id, {
      title: 'No dates',
      estimateMinutes: 60,
      assigneeMembershipIds: one,
    });

    const view = await workload(owner().client);
    const a = rowOf(view, emp1.membershipId);
    // A 1050 + half of B (50) = 1100 against 1680 available: 65.48 %
    expect(a.totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 1100,
      unestimatedTasks: 1,
      utilizationBp: 6548,
      state: 'within',
    });
    expect(a.unscheduled).toEqual({ tasks: 1, unestimatedTasks: 0, minutes: 60 });
    expect(a.weeks[0].contributors.map((c: any) => c.minutes)).toEqual([1050, 50]);
    // the shared task is split in half: 50 / 1680 = 2.98 %
    expect(rowOf(view, emp2.membershipId).totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 50,
      utilizationBp: 298,
    });
    expect(view.totals.availableMinutes).toBe(
      view.members.reduce((sum: number, x: any) => sum + x.totals.availableMinutes, 0),
    );
    expect(view.totals.assignedMinutes).toBe(
      view.members.reduce((sum: number, x: any) => sum + x.totals.assignedMinutes, 0),
    );
  });

  it('TW-5c a leave request is pending and counts for nothing; its approval (recorded in the approval engine) takes the time off and queues a notification', async () => {
    const request = await emp1.client.post(v1('capacity/leave/request'), {
      startDate: '2027-01-07',
      endDate: '2027-01-07',
      kind: 'annual',
    });
    const leave = expectOk(request, 201);
    expect(leave).toMatchObject({ status: 'pending', source: 'requested' });
    expect(leave.approvalRequestId).not.toBeNull();
    expect(rowOf(await workload(owner().client), emp1.membershipId).totals.availableMinutes).toBe(
      1680,
    );
    // colleagues do not see it, the requester cannot decide it
    expect(
      (await emp3.client.get(v1('capacity/leave'), { query: { membershipId: emp1.membershipId } }))
        .status,
    ).toBe(403);
    expect(
      (await emp1.client.post(v1(`capacity/leave/${leave.id}/decision`), { decision: 'approve' }))
        .status,
    ).toBe(403);

    const approved = expectOk(
      await owner().client.post(v1(`capacity/leave/${leave.id}/decision`), { decision: 'approve' }),
    );
    expect(approved).toMatchObject({ status: 'approved', source: 'requested' });
    expect(approved.decidedAt).not.toBeNull();
    // a decided request is final
    expect(
      (
        await owner().client.post(v1(`capacity/leave/${leave.id}/decision`), {
          decision: 'approve',
        })
      ).status,
    ).toBe(409);

    const a = rowOf(await workload(owner().client), emp1.membershipId);
    // Thursday is on leave as well: 2100 - 420 holiday - 420 leave = 1260; 1100 / 1260 = 87.30 %
    expect(a.totals).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 420,
      leaveMinutes: 420,
      availableMinutes: 1260,
      assignedMinutes: 1100,
      unavailableEffortMinutes: 453,
      utilizationBp: 8730,
      state: 'within',
    });
    const ops = (await auditRows(w, org().id))
      .filter((r) => r.resourceId === leave.id)
      .map((r) => r.operation);
    expect(ops).toEqual(
      expect.arrayContaining(['capacity.leave.request', 'capacity.leave.approved']),
    );
    // the engine asks for the notification through the outbox (the worker turns it into the in-app notice)
    const events = await w.inOrg(org().id, (tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
    );
    const mine = events.filter((e) => JSON.stringify(e.payload).includes(leave.id));
    expect(mine.length).toBeGreaterThan(0);
    expect(JSON.stringify(mine.map((e) => e.payload))).toContain(emp1.user.id);
    // the decision is recorded in the approval engine
    const engine = expectOk(
      await owner().client.get(v1(`approvals/requests/${leave.approvalRequestId}`)),
    );
    expect(engine.status).toBe('approved');
  });

  it('TW-5d a rejection needs a reason and leaves the available time untouched; a withdrawn request cannot be approved', async () => {
    const request = expectOk(
      await emp2.client.post(v1('capacity/leave/request'), {
        startDate: '2027-01-05',
        endDate: '2027-01-06',
        kind: 'annual',
      }),
      201,
    );
    const decide = (body: object) =>
      owner().client.post(v1(`capacity/leave/${request.id}/decision`), body);
    expect((await decide({ decision: 'reject' })).status).toBe(422);
    expect(expectOk(await decide({ decision: 'reject', reason: 'Release week' })).status).toBe(
      'rejected',
    );
    expect(rowOf(await workload(owner().client), emp2.membershipId).totals.availableMinutes).toBe(
      1680,
    );

    const second = expectOk(
      await emp2.client.post(v1('capacity/leave/request'), {
        startDate: '2027-01-08',
        endDate: '2027-01-08',
        kind: 'annual',
      }),
      201,
    );
    const cancelled = await emp2.client.post(v1(`capacity/leave/${second.id}/cancel`), {
      expectedVersion: second.version,
    });
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(
      (
        await owner().client.post(v1(`capacity/leave/${second.id}/decision`), {
          decision: 'approve',
        })
      ).status,
    ).toBeGreaterThanOrEqual(409);
    expect(rowOf(await workload(owner().client), emp2.membershipId).totals.availableMinutes).toBe(
      1680,
    );
  });

  it('TW-5e an overbooked week is an explicit conflict explained by its tasks', async () => {
    const x = await addPerson(w, org(), 'employee');
    const q = await createProject(owner().client, pm.membershipId, [x.membershipId]);
    const mine = [x.membershipId];
    await createTask(pm.client, q.id, {
      title: 'Big',
      startDate: '2027-01-08',
      dueDate: '2027-01-08',
      estimateMinutes: 2000,
      assigneeMembershipIds: mine,
    });
    await createTask(pm.client, q.id, {
      title: 'Small',
      startDate: '2027-01-04',
      dueDate: '2027-01-04',
      estimateMinutes: 300,
      assigneeMembershipIds: mine,
    });
    const m = rowOf(await workload(owner().client), x.membershipId);
    // 2300 / 1680 = 136.90 %
    expect(m.totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 2300,
      utilizationBp: 13690,
      state: 'over',
      conflictWeeks: 1,
    });
    expect(m.weeks[0].conflict).toBe(true);
    expect(m.weeks[0].contributors.map((c: any) => c.minutes)).toEqual([2000, 300]);
  });

  it('TW-5f a member with no schedule has explicit zero capacity, never a ratio', async () => {
    const lonely = await createOrgWithoutSchedule();
    const m = rowOf(lonely.view, lonely.memberId);
    expect(m.totals).toMatchObject({
      availableMinutes: 0,
      assignedMinutes: 120,
      utilizationBp: null,
      state: 'unavailable',
      unavailableReason: 'no_schedule',
    });
  });

  async function createOrgWithoutSchedule(): Promise<{ view: any; memberId: string }> {
    const fresh = await w.freshTenants();
    const o = seeded(w, fresh.orgA, 'owner');
    const e = seeded(w, fresh.orgA, 'employee');
    const p = seeded(w, fresh.orgA, 'project_manager');
    const proj = await createProject(o.client, p.membershipId, [e.membershipId]);
    await createTask(p.client, proj.id, {
      title: 'Scheduled work',
      startDate: '2027-01-04',
      dueDate: '2027-01-05',
      estimateMinutes: 120,
      assigneeMembershipIds: [e.membershipId],
    });
    const view = expectOk(await o.client.get(v1('capacity/workload'), { query: WEEK }));
    return { view, memberId: e.membershipId };
  }
});

describe('TW-6 workload views and scoping', () => {
  const org = (): TwoOrgsFixture['orgA'] => cap.orgA;
  const WEEK = { from: '2027-01-04', to: '2027-01-10' };
  let pm: Person;
  const view = async (api: Person['client'], query: Record<string, string> = {}) => {
    const res = await api.get(v1('capacity/workload'), { query: { ...WEEK, ...query } });
    return res;
  };
  beforeAll(() => {
    pm = seeded(w, org(), 'project_manager');
  });

  it('TW-6a a member sees only themselves; another member or a project they do not manage is 403', async () => {
    const emp = seeded(w, org(), 'employee');
    const other = seeded(w, org(), 'creator_designer');
    const own = expectOk(await view(emp.client));
    expect(own.members.map((m: any) => m.membershipId)).toEqual([emp.membershipId]);
    expect((await view(emp.client, { membershipId: other.membershipId })).status).toBe(403);
    expect(
      (await view(emp.client, { projectId: '00000000-0000-4000-8000-000000000000' })).status,
    ).toBe(403);
    expect(
      expectOk(await view(emp.client, { membershipId: emp.membershipId })).members,
    ).toHaveLength(1);
  });

  it('TW-6b a project-scoped manager sees the people of that project only; work on other projects shows as hidden minutes', async () => {
    const owner = seeded(w, org(), 'owner');
    const inBoth = await addPerson(w, org(), 'employee');
    const inOther = await addPerson(w, org(), 'employee');
    const mine = await createProject(owner.client, pm.membershipId, [inBoth.membershipId]);
    const other = await createProject(owner.client, pm.membershipId, [
      inBoth.membershipId,
      inOther.membershipId,
    ]);
    const scoped = await addPerson(w, org(), 'project_manager', {
      scope: { type: 'project', id: mine.id },
    });
    const day = { startDate: '2027-01-04', dueDate: '2027-01-04' };
    await createTask(pm.client, mine.id, {
      title: 'Visible',
      ...day,
      estimateMinutes: 100,
      assigneeMembershipIds: [inBoth.membershipId],
    });
    await createTask(pm.client, other.id, {
      title: 'Secret plan',
      ...day,
      estimateMinutes: 200,
      assigneeMembershipIds: [inBoth.membershipId],
    });
    const seen = expectOk(await view(scoped.client));
    const ids = seen.members.map((m: any) => m.membershipId);
    expect(ids).toContain(inBoth.membershipId);
    expect(ids).not.toContain(inOther.membershipId);
    const row = seen.members.find((m: any) => m.membershipId === inBoth.membershipId);
    // the total still counts all the work (utilization must be true) but the hidden task is only minutes
    expect(row.totals.assignedMinutes).toBe(300);
    expect(row.weeks[0].contributors).toEqual([
      expect.objectContaining({ minutes: 100, projectId: mine.id }),
      { taskId: null, projectId: null, minutes: 200 },
    ]);
    expect(JSON.stringify(seen)).not.toContain('Secret plan');
    expect(Object.keys(seen.projects)).toEqual([mine.id]);
    expect((await view(scoped.client, { membershipId: inOther.membershipId })).status).toBe(403);
    expect((await view(scoped.client, { projectId: other.id })).status).toBe(403);
    const byProject = expectOk(await view(scoped.client, { projectId: mine.id }));
    expect(byProject.members.map((m: any) => m.membershipId)).toContain(inBoth.membershipId);
  });

  it('TW-6c a department manager sees the people of the department; the department filter narrows an administrator view', async () => {
    const d1 = (await w.factories.department(org().id, { name: uniq('Workload department') })).id;
    const inD1 = await addPerson(w, org(), 'employee', { departmentId: d1 });
    const dm = await addPerson(w, org(), 'department_manager', {
      scope: { type: 'department', id: d1 },
    });
    const seen = expectOk(await view(dm.client));
    const ids = seen.members.map((m: any) => m.membershipId);
    expect(ids).toContain(inD1.membershipId);
    expect(ids).not.toContain(seeded(w, org(), 'employee').membershipId);
    const owner = seeded(w, org(), 'owner');
    const byDept = expectOk(await view(owner.client, { departmentId: d1 }));
    expect(byDept.members.map((m: any) => m.membershipId)).toContain(inD1.membershipId);
    expect(byDept.members.every((m: any) => m.departmentId === d1)).toBe(true);
  });

  it('TW-6d another organization sees nothing of this workload', async () => {
    const outsider = seeded(w, cap.orgB, 'owner');
    const res = await outsider.client.get(v1('capacity/workload'), { query: WEEK });
    const body = expectOk(res);
    const mine = new Set(Object.values(org().memberships).map((m) => m.id));
    expect(body.members.every((m: any) => !mine.has(m.membershipId))).toBe(true);
    const crossing = w.as(org().users.owner, cap.orgB.id);
    expect([401, 403]).toContain(
      (await crossing.get(v1('capacity/workload'), { query: WEEK })).status,
    );
  });
});

describe('TW-7 reconcile approved totals and capacity against fixtures', () => {
  const org = (): TwoOrgsFixture['orgA'] => (fresh as TwoOrgsFixture).orgA;
  const WEEK = { from: '2026-03-02', to: '2026-03-08' };
  beforeAll(async () => {
    fresh = await w.freshTenants();
  });

  it('TW-7a the approved timesheet total equals the time report, the timesheet export and the actual time of the workload view', async () => {
    const owner = seeded(w, org(), 'owner');
    const emp = seeded(w, org(), 'employee');
    const pm = seeded(w, org(), 'project_manager');
    const p = await createProject(owner.client, pm.membershipId, [emp.membershipId]);
    const key = await createApprovalTemplate(
      owner.client,
      org().memberships.owner.id,
      'timesheet',
      org().memberships.owner.id,
    );
    const office = await owner.client.post(v1('capacity/schedules'), {
      name: 'Reconciliation office',
      timeZone: 'UTC',
      isDefault: true,
      days: OFFICE_DAYS,
    });
    expect(office.status, office.text).toBe(201);

    await logDuration(emp.client, p.id, '2026-03-03', 120);
    const wed = await logDuration(emp.client, p.id, '2026-03-04', 45);
    await logDuration(emp.client, p.id, '2026-03-05', 90);
    // a voided entry never counts anywhere
    expectOk(
      await emp.client.post(v1(`time/entries/${wed.id}/void`), {
        expectedVersion: wed.version,
        reason: 'booked on the wrong day',
      }),
    );
    const sub = expectOk(
      await emp.client.post(v1('timesheets/period/2026-03-04/submit'), { templateKey: key }),
    ).timesheet;
    expect(sub).toMatchObject({ totalMinutes: 210, entryCount: 2 });

    // before approval the export is empty (header only); after it, exactly the approved week
    const exportQuery = { from: WEEK.from, to: WEEK.to };
    const before = await owner.client.get(v1('timesheets/export'), { query: exportQuery });
    expect(before.status, before.text).toBe(200);
    expect(before.text.trim().split(/\r?\n/)).toHaveLength(1);
    expect((await decideRequest(owner.client, sub.approvalRequestId, 'approve', 1)).status).toBe(
      200,
    );
    const exported = await owner.client.get(v1('timesheets/export'), { query: exportQuery });
    expect(exported.headers.get('content-type')).toMatch(/text\/csv/);
    const lines = exported.text.trim().split(/\r?\n/);
    // one row per approved entry: 120 and 90 minutes, 210 in all
    expect(lines).toHaveLength(3);
    const rows = lines.slice(1);
    expect(rows.some((l) => l.includes(',120,2.00'))).toBe(true);
    expect(rows.some((l) => l.includes(',90,1.50'))).toBe(true);
    // people without export permission are refused on every call
    expect((await emp.client.get(v1('timesheets/export'), { query: exportQuery })).status).toBe(
      403,
    );

    const report = expectOk(
      await owner.client.get(v1('reports/run'), {
        query: { type: 'time_by_period', ...WEEK, granularity: 'day', projectId: p.id },
      }),
    );
    expect(report.rows.map((r: any) => [r.bucket, r.minutes])).toEqual([
      ['2026-03-03', 120],
      ['2026-03-05', 90],
    ]);
    expect(report.totals[0].values.minutes).toBe(210);
    expect(String(report.totals[0].values.hours)).toBe('3.50');

    // capacity: a default schedule exists in this organization (TW-5a), no holiday or leave in this March week
    const workload = expectOk(
      await owner.client.get(v1('capacity/workload'), {
        query: { ...WEEK, membershipId: emp.membershipId },
      }),
    );
    const row = workload.members.find((m: any) => m.membershipId === emp.membershipId);
    expect(row.totals).toMatchObject({
      scheduledMinutes: 2100,
      availableMinutes: 2100,
      actualMinutes: 210,
    });
  });
});
