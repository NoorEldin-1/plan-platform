import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withSystem, withTenant, type Tx } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type ActingClient,
  type MatrixResource,
} from '@plan/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import type { WorkloadDto } from './workload.service.js';

// Task 3.10: capacity and workload against seeded fixtures, the real module stack and PostgreSQL. Every figure is
// asserted as exact arithmetic over rows this file inserted. The period is the week Monday 2027-01-04 .. Sunday 01-10.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const uuid0 = '00000000-0000-4000-8000-000000000000';
const WEEK = 'from=2027-01-04&to=2027-01-10';
const OFFICE = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 540,
  endMinute: 1020,
  breakMinutes: 60,
}));
let seq = 0;

interface Person {
  user: Awaited<ReturnType<TestOrg['addMember']>>['user'];
  id: string;
  api: ActingClient;
}
interface World {
  t: TestOrg;
  orgId: string;
  owner: ActingClient;
  pm: Person;
  emp1: Person;
  emp2: Person;
  emp3: Person;
  sys: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  project(members: Person[], over?: Record<string, unknown>): Promise<{ id: string; code: string }>;
  task(projectId: string, over: Record<string, unknown>): Promise<{ id: string; code: string }>;
  person(role: string, options?: Parameters<TestOrg['addMember']>[1]): Promise<Person>;
  schedule(over?: Record<string, unknown>): Promise<{ id: string; version: number }>;
}

async function world(label: string, withDefault = true): Promise<World> {
  const t = await h.freshOrg(label);
  const orgId = t.org.id;
  const person: World['person'] = async (role, options) => {
    const m = await t.addMember(role, options);
    return { user: m.user, id: m.membership.id, api: h.api.as(m.user, orgId) };
  };
  const pm = await person('project_manager');
  const emp1 = await person('employee', { label: 'Aya' });
  const emp2 = await person('employee', { label: 'Bassem' });
  const emp3 = await person('employee', { label: 'Carla' });
  const owner = h.api.as(t.owner.user, orgId);
  const sys: World['sys'] = (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } });
  const project: World['project'] = async (members, over = {}) => {
    const code = `W${String(++seq).padStart(3, '0')}`;
    const res = await owner.post<{ id: string; code: string }>('projects', {
      title: `Project ${code}`,
      code,
      ownerMembershipId: pm.id,
      startDate: '2026-12-14',
      targetDate: '2027-06-30',
      currency: 'EGP',
      budget: '1000.00',
      members: members.map((m) => ({ membershipId: m.id, role: 'contributor' })),
      ...over,
    });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };
  const task: World['task'] = async (projectId, over) => {
    const res = await pm.api.post<{ id: string; code: string }>(`projects/${projectId}/tasks`, {
      title: 'Task',
      ...over,
    });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };
  const schedule: World['schedule'] = async (over = {}) => {
    const res = await owner.post<{ id: string; version: number }>('capacity/schedules', {
      name: `Office ${++seq}`,
      timeZone: 'UTC',
      days: OFFICE,
      ...over,
    });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };
  const w: World = { t, orgId, owner, pm, emp1, emp2, emp3, sys, project, task, person, schedule };
  if (withDefault) await schedule({ name: 'Default office', isDefault: true });
  return w;
}

const workload = async (api: ActingClient, query = WEEK): Promise<WorkloadDto> => {
  const res = await api.get<WorkloadDto>(`capacity/workload?${query}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const row = (d: WorkloadDto, id: string) => {
  const m = d.members.find((x) => x.membershipId === id);
  expect(m, `member ${id} in the view`).toBeDefined();
  return m as WorkloadDto['members'][number];
};

describe('access and validation', () => {
  const paths: [string, string][] = [
    ['GET', 'capacity/workload'],
    ['GET', 'capacity/schedules'],
    ['POST', 'capacity/schedules'],
    ['PATCH', `capacity/schedules/${uuid0}`],
    ['DELETE', `capacity/schedules/${uuid0}`],
    ['GET', 'capacity/assignments'],
    ['POST', 'capacity/assignments'],
    ['DELETE', `capacity/assignments/${uuid0}`],
    ['GET', 'capacity/holidays'],
    ['POST', 'capacity/holidays'],
    ['DELETE', `capacity/holidays/${uuid0}`],
    ['GET', 'capacity/leave'],
    ['POST', 'capacity/leave'],
    ['POST', `capacity/leave/${uuid0}/cancel`],
    ['GET', 'capacity/allocations'],
    ['POST', 'capacity/allocations'],
    ['PATCH', `capacity/allocations/${uuid0}`],
    ['DELETE', `capacity/allocations/${uuid0}`],
  ];
  it.each(paths)('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api
        .anonymous(h.fx.orgA.id)
        .request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('writes need workload.manage at the right scope (403) and unknown ids are 404 / 400', async () => {
    const w = await world('Access');
    const s = await w.schedule({ name: 'Other' });
    expectForbidden(
      await w.emp1.api.post('capacity/schedules', { name: 'x', timeZone: 'UTC', days: [] }),
    );
    expectForbidden(
      await w.emp1.api.patch(`capacity/schedules/${s.id}`, { expectedVersion: 1, name: 'y' }),
    );
    expectForbidden(await w.emp1.api.delete(`capacity/schedules/${s.id}`));
    expectForbidden(await w.emp1.api.post('capacity/holidays', { date: '2027-01-06', name: 'H' }));
    expectForbidden(
      await w.emp1.api.post('capacity/assignments', {
        membershipId: w.emp1.id,
        scheduleId: s.id,
        effectiveFrom: '2027-01-01',
      }),
    );
    expectForbidden(
      await w.emp1.api.post('capacity/leave', {
        membershipId: w.emp1.id,
        startDate: '2027-01-05',
        endDate: '2027-01-05',
        kind: 'annual',
      }),
    );
    const p = await w.project([w.emp1]);
    expectForbidden(
      await w.emp1.api.post('capacity/allocations', {
        membershipId: w.emp1.id,
        projectId: p.id,
        startDate: '2027-01-04',
        endDate: '2027-01-10',
        unit: 'percent',
        amount: 50,
      }),
    );
    const o = w.owner;
    expect(
      (await o.patch(`capacity/schedules/${uuid0}`, { expectedVersion: 1, name: 'z' })).status,
    ).toBe(404);
    expect((await o.delete(`capacity/holidays/${uuid0}`)).status).toBe(404);
    expect((await o.delete(`capacity/assignments/${uuid0}`)).status).toBe(404);
    expect((await o.post(`capacity/leave/${uuid0}/cancel`, { expectedVersion: 1 })).status).toBe(
      404,
    );
    expect((await o.delete(`capacity/allocations/${uuid0}`)).status).toBe(404);
    expect((await o.patch('capacity/schedules/nope', { expectedVersion: 1 })).status).toBe(400);
    expect(
      (
        await o.post('capacity/assignments', {
          membershipId: uuid0,
          scheduleId: s.id,
          effectiveFrom: '2027-01-01',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await o.post('capacity/assignments', {
          membershipId: w.emp1.id,
          scheduleId: uuid0,
          effectiveFrom: '2027-01-01',
        })
      ).status,
    ).toBe(404);
    expect(
      (await o.post('capacity/holidays', { date: '2027-01-06', name: 'H', scheduleId: uuid0 }))
        .status,
    ).toBe(404);
  });

  it('bad bodies and queries are 422', async () => {
    const w = await world('Validation');
    const leave = { membershipId: w.emp1.id, kind: 'annual' };
    const alloc = { membershipId: w.emp1.id, projectId: uuid0, unit: 'percent' };
    const bad: [string, string, unknown][] = [
      ['POST', 'capacity/schedules', { name: '', timeZone: 'UTC', days: [] }],
      ['POST', 'capacity/schedules', { name: 'a', timeZone: 'Mars/Base', days: [] }],
      ['POST', 'capacity/schedules', { name: 'a', timeZone: 'EST', days: [] }],
      [
        'POST',
        'capacity/schedules',
        { name: 'a', timeZone: 'UTC', days: [{ weekday: 8, startMinute: 0, endMinute: 60 }] },
      ],
      [
        'POST',
        'capacity/schedules',
        { name: 'a', timeZone: 'UTC', days: [{ weekday: 1, startMinute: 600, endMinute: 540 }] },
      ],
      [
        'POST',
        'capacity/schedules',
        {
          name: 'a',
          timeZone: 'UTC',
          days: [{ weekday: 1, startMinute: 0, endMinute: 60, breakMinutes: 60 }],
        },
      ],
      ['POST', 'capacity/schedules', { name: 'a', timeZone: 'UTC', days: [OFFICE[0], OFFICE[0]] }],
      ['POST', 'capacity/schedules', { name: 'a', timeZone: 'UTC', days: [], extra: 1 }],
      ['POST', 'capacity/holidays', { date: '2027-02-30', name: 'H' }],
      ['POST', 'capacity/leave', { ...leave, startDate: '2027-01-06', endDate: '2027-01-05' }],
      [
        'POST',
        'capacity/leave',
        { ...leave, kind: 'holiday', startDate: '2027-01-05', endDate: '2027-01-05' },
      ],
      [
        'POST',
        'capacity/leave',
        { ...leave, minutesPerDay: 0, startDate: '2027-01-05', endDate: '2027-01-05' },
      ],
      [
        'POST',
        'capacity/allocations',
        { ...alloc, startDate: '2027-01-04', endDate: '2027-01-10', amount: 101 },
      ],
      [
        'POST',
        'capacity/allocations',
        { ...alloc, startDate: '2027-01-10', endDate: '2027-01-04', amount: 10 },
      ],
    ];
    for (const [method, path, body] of bad) {
      const res = await w.owner.request(method, path, { body });
      expect(res.status, `${path} ${JSON.stringify(body)} ${res.text}`).toBe(422);
    }
    for (const q of [
      'from=2027-01-10&to=2027-01-04',
      'from=2025-01-01&to=2027-01-04',
      'from=nope',
      'bogus=1',
      'membershipId=x',
    ]) {
      expect((await w.owner.get(`capacity/workload?${q}`)).status, q).toBe(422);
    }
    expect((await w.owner.get('capacity/holidays?from=2027-02-01&to=2027-01-01')).status).toBe(422);
  });
});

describe('schedules, holidays, leave, allocations', () => {
  it('schedule lifecycle: default switch, duplicate, stale, protected default, in use', async () => {
    const w = await world('Schedules');
    type Item = { id: string; name: string; isDefault: boolean; timeZone: string };
    const items = async (): Promise<Item[]> =>
      (await w.owner.get<{ items: Item[] }>('capacity/schedules')).body.items;
    expect((await items()).map((s) => [s.name, s.isDefault])).toEqual([['Default office', true]]);
    const cairo = await w.schedule({ name: 'Cairo', timeZone: 'africa/cairo' });
    expect((await items()).find((s) => s.id === cairo.id)?.timeZone).toBe('Africa/Cairo');
    expect(
      (await w.owner.post('capacity/schedules', { name: 'CAIRO', timeZone: 'UTC', days: [] }))
        .status,
    ).toBe(409);
    const sw = await w.owner.patch<{ isDefault: boolean; version: number }>(
      `capacity/schedules/${cairo.id}`,
      { expectedVersion: 1, isDefault: true },
    );
    expect(sw.status, sw.text).toBe(200);
    expect(sw.body).toMatchObject({ isDefault: true, version: 2 });
    expect((await items()).filter((s) => s.isDefault).map((s) => s.name)).toEqual(['Cairo']);
    const patch = (v: number, body: object) =>
      w.owner.patch(`capacity/schedules/${cairo.id}`, { expectedVersion: v, ...body });
    expect((await patch(1, { name: 'Old' })).status).toBe(409);
    expect((await patch(2, { isDefault: false })).status).toBe(409);
    expect((await w.owner.delete(`capacity/schedules/${cairo.id}`)).status).toBe(409);
    const s2 = await w.schedule({ name: 'Used' });
    const asg = { membershipId: w.emp1.id, scheduleId: s2.id, effectiveFrom: '2027-01-01' };
    const a = await w.owner.post<{ id: string }>('capacity/assignments', asg);
    expect(a.status, a.text).toBe(201);
    expect((await w.owner.post('capacity/assignments', asg)).status).toBe(409);
    expect((await w.owner.delete(`capacity/schedules/${s2.id}`)).status).toBe(409);
    expect((await w.owner.delete(`capacity/assignments/${a.body.id}`)).status).toBe(204);
    expect((await w.owner.delete(`capacity/schedules/${s2.id}`)).status).toBe(204);
    const ops = await withSystem(
      (tx) => tx.auditLog.findMany({ where: { operation: { startsWith: 'capacity.' } } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(ops.map((o) => o.operation)).toEqual(
      expect.arrayContaining([
        'capacity.schedule.create',
        'capacity.schedule.update',
        'capacity.schedule.delete',
        'capacity.assignment.create',
        'capacity.assignment.delete',
      ]),
    );
  });

  it('holidays: unique per day, schedule-specific ones apply to that schedule only', async () => {
    const w = await world('Holidays');
    const a = await w.owner.post<{ id: string }>('capacity/holidays', {
      date: '2027-01-06',
      name: 'Day',
    });
    expect(a.status, a.text).toBe(201);
    expect(
      (await w.owner.post('capacity/holidays', { date: '2027-01-06', name: 'Again' })).status,
    ).toBe(409);
    const s = await w.schedule({ name: 'Night owls' });
    const mine = { date: '2027-01-06', name: 'Mine', scheduleId: s.id };
    expect((await w.owner.post('capacity/holidays', mine)).status).toBe(201);
    expect((await w.owner.post('capacity/holidays', mine)).status).toBe(409);
    const list = await w.emp1.api.get<{ items: unknown[] }>(
      'capacity/holidays?from=2027-01-01&to=2027-01-31',
    );
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    expect((await w.owner.delete(`capacity/holidays/${a.body.id}`)).status).toBe(204);
    expect((await w.owner.delete(`capacity/schedules/${s.id}`)).status).toBe(204);
  });

  it('leave can be cancelled once (stale version 409) and cancelled leave gives the time back', async () => {
    const w = await world('Leave');
    const l = await w.owner.post<{ id: string }>('capacity/leave', {
      membershipId: w.emp1.id,
      startDate: '2027-01-05',
      endDate: '2027-01-06',
      kind: 'annual',
    });
    expect(l.status, l.text).toBe(201);
    expect(row(await workload(w.owner), w.emp1.id).totals).toMatchObject({
      leaveMinutes: 840,
      availableMinutes: 1260,
    });
    const own = await w.emp1.api.get<{ items: unknown[] }>(
      `capacity/leave?membershipId=${w.emp1.id}`,
    );
    expect(own.body.items).toHaveLength(1);
    expectForbidden(await w.emp1.api.get(`capacity/leave?membershipId=${w.emp2.id}`));
    const c = await w.owner.post<{ status: string }>(`capacity/leave/${l.body.id}/cancel`, {
      expectedVersion: 1,
    });
    expect(c.status, c.text).toBe(200);
    expect(c.body.status).toBe('cancelled');
    expect(
      (await w.owner.post(`capacity/leave/${l.body.id}/cancel`, { expectedVersion: 1 })).status,
    ).toBe(409);
    expect(row(await workload(w.owner), w.emp1.id).totals).toMatchObject({
      leaveMinutes: 0,
      availableMinutes: 2100,
    });
  });

  it('allocations: create, update, stale, delete; the project decides who may manage them', async () => {
    const w = await world('Alloc');
    const p = await w.project([w.emp1]);
    const body = {
      membershipId: w.emp1.id,
      projectId: p.id,
      startDate: '2027-01-04',
      endDate: '2027-01-10',
      unit: 'minutes_per_week',
      amount: 600,
    };
    const a = await w.pm.api.post<{ id: string }>('capacity/allocations', body);
    expect(a.status, a.text).toBe(201);
    const url = `capacity/allocations/${a.body.id}`;
    const up = await w.pm.api.patch<{ amount: number; version: number }>(url, {
      expectedVersion: 1,
      amount: 900,
    });
    expect(up.body).toMatchObject({ amount: 900, version: 2 });
    expect((await w.pm.api.patch(url, { expectedVersion: 1, amount: 100 })).status).toBe(409);
    expect((await w.pm.api.patch(url, { expectedVersion: 2, unit: 'percent' })).status).toBe(422);
    const list = await w.pm.api.get<{ items: { id: string }[] }>(
      `capacity/allocations?projectId=${p.id}`,
    );
    expect(list.body.items.map((i) => i.id)).toEqual([a.body.id]);
    expect((await w.pm.api.get(`capacity/allocations?projectId=${uuid0}`)).status).toBe(404);
    expect((await w.pm.api.delete(url)).status).toBe(204);
  });
});

describe('workload arithmetic over a seeded week', () => {
  let w: World;
  let p: { id: string };
  beforeAll(async () => {
    w = await world('Arithmetic');
    p = await w.project([w.emp1, w.emp2, w.emp3]);
    // Wednesday is an organization holiday; Saturday too (a holiday on a weekend removes nothing).
    const hol = (date: string, name: string) => w.owner.post('capacity/holidays', { date, name });
    expect((await hol('2027-01-06', 'Midweek')).status).toBe(201);
    expect((await hol('2027-01-09', 'Weekend')).status).toBe(201);
    // emp1: Thursday on leave.
    const leave = await w.owner.post('capacity/leave', {
      membershipId: w.emp1.id,
      startDate: '2027-01-07',
      endDate: '2027-01-07',
      kind: 'sick',
    });
    expect(leave.status).toBe(201);
    // A: 1050 minutes Mon-Fri for emp1 alone (210 a day). B: 100 minutes Tue-Thu shared by emp1 and emp2 (50 each).
    const one = [w.emp1.id];
    await w.task(p.id, {
      title: 'A',
      startDate: '2027-01-04',
      dueDate: '2027-01-08',
      estimateMinutes: 1050,
      assigneeMembershipIds: one,
    });
    await w.task(p.id, {
      title: 'B',
      startDate: '2027-01-05',
      dueDate: '2027-01-07',
      estimateMinutes: 100,
      assigneeMembershipIds: [w.emp1.id, w.emp2.id],
    });
    await w.task(p.id, {
      title: 'No estimate',
      startDate: '2027-01-04',
      dueDate: '2027-01-05',
      assigneeMembershipIds: one,
    });
    await w.task(p.id, { title: 'No dates', estimateMinutes: 60, assigneeMembershipIds: one });
    // Done and out of the window: ignored.
    const done = await w.task(p.id, {
      title: 'Done',
      startDate: '2027-01-04',
      dueDate: '2027-01-04',
      estimateMinutes: 999,
      assigneeMembershipIds: one,
    });
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE "tasks" SET "status" = 'completed'::task_status WHERE "id" = ${done.id}::uuid`,
    );
    await w.task(p.id, {
      title: 'Next month',
      startDate: '2027-02-01',
      dueDate: '2027-02-05',
      estimateMinutes: 500,
      assigneeMembershipIds: one,
    });
    // Actual time: 300 + 45 recorded in the week; a voided one and one outside the week do not count.
    const entry = (day: string, minutes: number, status: string) =>
      w.sys(
        (tx) =>
          tx.$executeRaw`INSERT INTO "time_entries" ("organization_id","membership_id","project_id","source","status","duration_minutes","work_date","time_zone","original_duration_minutes")
        VALUES (${w.orgId}::uuid, ${w.emp1.id}::uuid, ${p.id}::uuid, 'manual', ${status}, ${minutes}, ${day}::date, 'UTC', ${minutes})`,
      );
    await entry('2027-01-04', 300, 'recorded');
    await entry('2027-01-05', 45, 'recorded');
    await entry('2027-01-05', 100, 'voided');
    await entry('2027-01-11', 200, 'recorded');
  });

  it('emp1: available 1260, assigned 1100, utilization 87.30 %, with the parts shown separately', async () => {
    const d = await workload(w.owner);
    expect(d.period).toEqual({ from: '2027-01-04', to: '2027-01-10', timeZone: 'UTC' });
    const m = row(d, w.emp1.id);
    expect(m.weeks).toHaveLength(1);
    // scheduled 5 x 420 = 2100; holiday Wed 420; leave Thu 420; the Saturday holiday removes nothing.
    // assigned A 1050 + B 50. Wed gets 210 + 17 and Thu 210 + 16 of it: 453 minutes land on days without time.
    expect(m.totals).toMatchObject({
      scheduledMinutes: 2100,
      holidayMinutes: 420,
      leaveMinutes: 420,
      availableMinutes: 1260,
      assignedMinutes: 1100,
      unavailableEffortMinutes: 453,
      unestimatedTasks: 1,
      actualMinutes: 345,
      utilizationBp: 8730,
      state: 'within',
      unavailableReason: null,
      conflictWeeks: 0,
    });
    expect(m.unscheduled).toEqual({ tasks: 1, unestimatedTasks: 0, minutes: 60 });
    expect(m.weeks[0]?.holidays).toEqual([
      { day: '2027-01-06', name: 'Midweek' },
      { day: '2027-01-09', name: 'Weekend' },
    ]);
    expect(m.weeks[0]?.contributors.map((c) => c.minutes)).toEqual([1050, 50]);
  });

  it('emp2: a half of the shared task, 50 / 1680 = 2.98 %', async () => {
    const m = row(await workload(w.owner), w.emp2.id);
    expect(m.totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 50,
      unavailableEffortMinutes: 17,
      utilizationBp: 298,
      actualMinutes: 0,
    });
  });

  it('emp3: nothing assigned is 0 %, a full week of capacity', async () => {
    const m = row(await workload(w.owner), w.emp3.id);
    expect(m.totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 0,
      utilizationBp: 0,
      state: 'within',
    });
  });

  it('the grand total adds the members up', async () => {
    const d = await workload(w.owner);
    const sum = (k: 'availableMinutes' | 'assignedMinutes') =>
      d.members.reduce((s, m) => s + m.totals[k], 0);
    expect(d.totals.availableMinutes).toBe(sum('availableMinutes'));
    expect(d.totals.assignedMinutes).toBe(sum('assignedMinutes'));
    expect(d.totals.utilizationBp).not.toBeNull();
  });

  it('percent and weekly-hours allocations are shown per week and per project', async () => {
    const q = await w.project([w.emp3]);
    const base = { membershipId: w.emp3.id, startDate: '2027-01-04' };
    const pct = await w.pm.api.post('capacity/allocations', {
      ...base,
      projectId: q.id,
      endDate: '2027-01-10',
      unit: 'percent',
      amount: 50,
    });
    expect(pct.status, pct.text).toBe(201);
    const hrs = await w.pm.api.post('capacity/allocations', {
      ...base,
      projectId: p.id,
      endDate: '2027-01-06',
      unit: 'minutes_per_week',
      amount: 600,
    });
    expect(hrs.status, hrs.text).toBe(201);
    const m = row(await workload(w.owner), w.emp3.id);
    // 50 % of 1680 = 840; Mon-Wed is 3 of 5 working days of 600 = 360.
    expect(m.totals).toMatchObject({ allocatedMinutes: 1200, allocationBp: 7143 });
    expect(m.weeks[0]?.allocations.map((a) => a.minutes)).toEqual([840, 360]);
  });

  it('a week that is overbooked is a conflict explained by its tasks', async () => {
    const x = await w.person('employee', { label: 'Dina' });
    const q = await w.project([x]);
    const mine = [x.id];
    await w.task(q.id, {
      title: 'Big',
      startDate: '2027-01-08',
      dueDate: '2027-01-08',
      estimateMinutes: 2000,
      assigneeMembershipIds: mine,
    });
    await w.task(q.id, {
      title: 'Small',
      startDate: '2027-01-04',
      dueDate: '2027-01-04',
      estimateMinutes: 300,
      assigneeMembershipIds: mine,
    });
    const m = row(await workload(w.owner), x.id);
    // 2300 / 1680 = 136.90 %
    expect(m.totals).toMatchObject({
      availableMinutes: 1680,
      assignedMinutes: 2300,
      utilizationBp: 13690,
      state: 'over',
      conflictWeeks: 1,
    });
    expect(m.weeks[0]?.conflict).toBe(true);
    expect(m.weeks[0]?.contributors.map((c) => c.minutes)).toEqual([2000, 300]);
  });

  it('multi-week periods give one row per ISO week, clipped at the period', async () => {
    const d = await workload(w.owner, `membershipId=${w.emp1.id}&from=2027-01-06&to=2027-01-12`);
    const m = row(d, w.emp1.id);
    expect(m.weeks.map((x) => [x.from, x.to])).toEqual([
      ['2027-01-06', '2027-01-10'],
      ['2027-01-11', '2027-01-12'],
    ]);
    // Wed (holiday) and Thu (leave) have nothing, Fri 420; Mon + Tue 840.
    expect(m.weeks.map((x) => x.availableMinutes)).toEqual([420, 840]);
  });
});

describe('daylight saving and time zones', () => {
  it('a Saturday 22:00-06:00 shift is 7 hours in the week the clocks go forward (America/New_York)', async () => {
    const w = await world('Dst');
    const night = await w.schedule({
      name: 'Night',
      timeZone: 'America/New_York',
      days: [{ weekday: 6, startMinute: 1320, endMinute: 1800, breakMinutes: 0 }],
    });
    const asg = await w.owner.post('capacity/assignments', {
      membershipId: w.emp1.id,
      scheduleId: night.id,
      effectiveFrom: '2027-01-01',
    });
    expect(asg.status, asg.text).toBe(201);
    const at = async (range: string) =>
      row(await workload(w.owner, `membershipId=${w.emp1.id}&${range}`), w.emp1.id).totals
        .availableMinutes;
    // 2027: clocks go forward on Sunday March 14 and back on Sunday November 7.
    expect(await at('from=2027-03-08&to=2027-03-14')).toBe(420);
    expect(await at('from=2027-03-01&to=2027-03-07')).toBe(480);
    expect(await at('from=2027-11-01&to=2027-11-07')).toBe(540);
  });

  it('a dated assignment switches the schedule in the middle of a week', async () => {
    const w = await world('Switch');
    const half = await w.schedule({
      name: 'Short days',
      days: [1, 2, 3, 4, 5].map((weekday) => ({
        weekday,
        startMinute: 540,
        endMinute: 780,
        breakMinutes: 0,
      })),
    });
    const asg = await w.owner.post('capacity/assignments', {
      membershipId: w.emp1.id,
      scheduleId: half.id,
      effectiveFrom: '2027-01-06',
    });
    expect(asg.status, asg.text).toBe(201);
    const m = row(await workload(w.owner, `${WEEK}&membershipId=${w.emp1.id}`), w.emp1.id);
    // Mon + Tue 420 each, Wed-Fri 240 each.
    expect(m.totals.scheduledMinutes).toBe(840 + 720);
  });
});

describe('zero capacity is an explicit state', () => {
  it('no schedule at all: unavailable, no ratio, scheduled work is flagged', async () => {
    const w = await world('Zero', false);
    const p = await w.project([w.emp1]);
    await w.task(p.id, {
      title: 'Planned',
      startDate: '2027-01-05',
      dueDate: '2027-01-05',
      estimateMinutes: 300,
      assigneeMembershipIds: [w.emp1.id],
    });
    const d = await workload(w.owner);
    expect(row(d, w.emp1.id).totals).toMatchObject({
      availableMinutes: 0,
      assignedMinutes: 300,
      unavailableEffortMinutes: 300,
      utilizationBp: null,
      state: 'unavailable',
      unavailableReason: 'no_schedule',
      scheduledWorkOnUnavailable: true,
      conflictWeeks: 1,
    });
    expect(row(d, w.emp2.id).totals).toMatchObject({
      availableMinutes: 0,
      assignedMinutes: 0,
      utilizationBp: null,
      state: 'unavailable',
      scheduledWorkOnUnavailable: false,
    });
    expect(d.totals.utilizationBp).toBeNull();
  });

  it('a week fully on leave is unavailable because of leave', async () => {
    const w = await world('Away');
    const lv = await w.owner.post('capacity/leave', {
      membershipId: w.emp1.id,
      startDate: '2027-01-04',
      endDate: '2027-01-10',
      kind: 'annual',
    });
    expect(lv.status, lv.text).toBe(201);
    expect(row(await workload(w.owner), w.emp1.id).totals).toMatchObject({
      scheduledMinutes: 2100,
      availableMinutes: 0,
      utilizationBp: null,
      state: 'unavailable',
      unavailableReason: 'holiday_or_leave',
    });
  });
});

describe('who sees whom', () => {
  it('a member sees only themselves; another member is 403', async () => {
    const w = await world('Self');
    const d = await workload(w.emp1.api);
    expect(d.members.map((m) => m.membershipId)).toEqual([w.emp1.id]);
    expectForbidden(await w.emp1.api.get(`capacity/workload?${WEEK}&membershipId=${w.emp2.id}`));
    expectForbidden(await w.emp1.api.get(`capacity/workload?${WEEK}&projectId=${uuid0}`));
    const me = await workload(w.emp1.api, `${WEEK}&membershipId=${w.emp1.id}`);
    expect(me.members).toHaveLength(1);
  });

  it('a project-scoped manager sees the project people only, and other projects as hidden minutes', async () => {
    const w = await world('Scope');
    const mine = await w.project([w.emp1]);
    const other = await w.project([w.emp2, w.emp1]);
    const scoped = await w.person('project_manager', {
      scope: { type: 'project', id: mine.id },
    });
    const one = [w.emp1.id];
    const day = { startDate: '2027-01-04', dueDate: '2027-01-04' };
    await w.task(mine.id, {
      title: 'Visible',
      ...day,
      estimateMinutes: 100,
      assigneeMembershipIds: one,
    });
    await w.task(other.id, {
      title: 'Secret',
      ...day,
      estimateMinutes: 200,
      assigneeMembershipIds: one,
    });
    const d = await workload(scoped.api);
    const ids = d.members.map((m) => m.membershipId);
    expect(ids).toContain(w.emp1.id);
    expect(ids).not.toContain(w.emp2.id);
    const m = row(d, w.emp1.id);
    // The total still counts all the work (utilization must be true) but the hidden task is only minutes.
    expect(m.totals.assignedMinutes).toBe(300);
    expect(m.weeks[0]?.contributors).toEqual([
      expect.objectContaining({ minutes: 100, projectId: mine.id }),
      { taskId: null, projectId: null, minutes: 200 },
    ]);
    expect(JSON.stringify(d)).not.toContain('Secret');
    expect(Object.keys(d.projects)).toEqual([mine.id]);
    expectForbidden(await scoped.api.get(`capacity/workload?${WEEK}&membershipId=${w.emp2.id}`));
    expectForbidden(await scoped.api.get(`capacity/workload?${WEEK}&projectId=${other.id}`));
    const byProject = await workload(scoped.api, `${WEEK}&projectId=${mine.id}`);
    expect(byProject.members.map((x) => x.membershipId).sort()).toEqual(
      [w.emp1.id, w.pm.id].sort(),
    );
  });

  it('a department manager sees the people of the department', async () => {
    const w = await world('Dept');
    const d1 = (await h.factories.department(w.orgId, { name: 'D1' })).id;
    const inD1 = await w.person('employee', { departmentId: d1 });
    const dm = await w.person('department_manager', { scope: { type: 'department', id: d1 } });
    const d = await workload(dm.api);
    const ids = d.members.map((m) => m.membershipId);
    expect(ids).toContain(inD1.id);
    expect(ids).not.toContain(w.emp1.id);
    const byDept = await workload(w.owner, `${WEEK}&departmentId=${d1}`);
    expect(byDept.members.map((m) => m.membershipId)).toContain(inD1.id);
    expect(byDept.members.every((m) => m.departmentId === d1)).toBe(true);
  });
});

describe('tenant isolation', () => {
  let resources: MatrixResource[];
  const B = () => h.fx.orgB;
  beforeAll(async () => {
    const owner = h.api.as(B().users.owner, B().id);
    const s = await owner.post<{ id: string }>('capacity/schedules', {
      name: `B ${randomUUID()}`,
      timeZone: 'UTC',
      days: [],
    });
    expect(s.status, s.text).toBe(201);
    const member = B().memberships.employee.id;
    const hol = await owner.post<{ id: string }>('capacity/holidays', {
      date: '2027-05-05',
      name: 'B day',
    });
    const asg = await owner.post<{ id: string }>('capacity/assignments', {
      membershipId: member,
      scheduleId: s.body.id,
      effectiveFrom: '2027-01-01',
    });
    const lv = await owner.post<{ id: string }>('capacity/leave', {
      membershipId: member,
      startDate: '2027-05-05',
      endDate: '2027-05-05',
      kind: 'other',
    });
    resources = [
      {
        name: 'schedule patch',
        orgId: B().id,
        path: `capacity/schedules/${s.body.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
      {
        name: 'schedule delete',
        orgId: B().id,
        path: `capacity/schedules/${s.body.id}`,
        method: 'DELETE',
      },
      {
        name: 'holiday delete',
        orgId: B().id,
        path: `capacity/holidays/${hol.body.id}`,
        method: 'DELETE',
      },
      {
        name: 'assignment delete',
        orgId: B().id,
        path: `capacity/assignments/${asg.body.id}`,
        method: 'DELETE',
      },
      {
        name: 'leave cancel',
        orgId: B().id,
        path: `capacity/leave/${lv.body.id}/cancel`,
        method: 'POST',
        body: { expectedVersion: 1 },
      },
    ];
  });

  it('org A actors can neither see nor change org B rows', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: h.fx.orgA.id }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS hides org B rows from org A and the lists carry no foreign data', async () => {
    const seen = await withTenant(
      h.fx.orgA.id,
      h.fx.orgA.users.owner.id,
      async (tx) => ({
        schedules: await tx.workSchedule.count({ where: { organizationId: B().id } }),
        holidays: await tx.holiday.count({ where: { organizationId: B().id } }),
        leave: await tx.leaveEntry.count({ where: { organizationId: B().id } }),
        assignments: await tx.scheduleAssignment.count({ where: { organizationId: B().id } }),
        allocations: await tx.allocation.count({ where: { organizationId: B().id } }),
      }),
      { db: h.db },
    );
    expect(seen).toEqual({ schedules: 0, holidays: 0, leave: 0, assignments: 0, allocations: 0 });
    const a = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    const list = await a.get<{ items: { name: string }[] }>('capacity/schedules');
    expect(list.body.items.some((i) => i.name.startsWith('B '))).toBe(false);
  });
});

describe('leave requests through the approval engine', () => {
  interface LeaveItem {
    id: string;
    status: string;
    source: string;
    version: number;
    approvalRequestId: string | null;
    decidedAt: string | null;
  }
  const dates = { startDate: '2027-01-05', endDate: '2027-01-06', kind: 'annual' };

  // Every organization starts with an active `leave_request` template; this is how an org deliberately turns it off.
  async function deactivateTemplate(w: World): Promise<void> {
    const list = await w.owner.get<{ items: { id: string; resourceType: string }[] }>(
      'approvals/templates',
    );
    const found = list.body.items.find((i) => i.resourceType === 'leave_request');
    expect(found, 'default leave template').toBeDefined();
    const res = await w.owner.post(`approvals/templates/${found!.id}/archive`, {});
    expect(res.status, res.text).toBeLessThan(300);
  }
  // The engine notifies the submitter through the outbox (the worker materializes the in-app notice).
  async function decidedNotice(w: World, leaveId: string): Promise<string> {
    const events = await withSystem(
      (tx) => tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const mine = events.filter((e) => JSON.stringify(e.payload).includes(leaveId));
    expect(mine.length).toBeGreaterThan(0);
    const payload = JSON.stringify(mine.map((e) => e.payload));
    expect(payload).toContain(w.emp1.user.id);
    return payload;
  }
  const request = async (w: World, who: Person = w.emp1, extra: object = {}) => {
    const res = await who.api.post<LeaveItem>('capacity/leave/request', { ...dates, ...extra });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };
  const available = async (w: World): Promise<number> =>
    row(await workload(w.owner, `${WEEK}&membershipId=${w.emp1.id}`), w.emp1.id).totals
      .availableMinutes;
  const decide = (w: World, id: string, body: object) =>
    w.owner.post<LeaveItem>(`capacity/leave/${id}/decision`, body);

  it('works out of the box, and a deactivated template refuses the request with nothing stored', async () => {
    const w = await world('LeaveNoTemplate');
    const ok = await w.emp1.api.post('capacity/leave/request', dates);
    expect(ok.status, ok.text).toBe(201);
    await deactivateTemplate(w);
    const res = await w.emp1.api.post('capacity/leave/request', {
      ...dates,
      startDate: '2027-02-01',
      endDate: '2027-02-02',
    });
    expect(res.status).toBe(422);
    expect((res.body as { error: { code: string } }).error.code).toBe(
      'LEAVE_APPROVAL_NOT_CONFIGURED',
    );
    const list = await w.owner.get<{ items: unknown[] }>('capacity/leave');
    expect(list.body.items).toHaveLength(1);
  });

  // An organization that existed before the leave / content templates (any v0.1.0 or dev database): the state those
  // older migrations left behind is rebuilt as the table owner.
  const backfillSql = readFileSync(
    join(
      import.meta.dirname,
      '../../../../../packages/database/prisma/migrations/20261214000870_backfill_org_approval_templates/migration.sql',
    ),
    'utf8',
  );
  async function asMigrator<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: inject('infra').migratorUrl });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }
  const DEFAULT_KEYS = ['leave-request', 'content-default'];
  // Template versions are append-only (no DELETE policy), so the defaults are moved out of the way instead: renamed
  // and archived, which leaves the organization without an active leave template, as before the migrations.
  async function dropDefaultTemplates(orgId: string): Promise<void> {
    await asMigrator(async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      await c.query(
        `UPDATE approval_templates SET key = key || '-legacy-' || $3, archived_at = now()
          WHERE organization_id = $1 AND key = ANY($2)`,
        [orgId, DEFAULT_KEYS, String(++seq)],
      );
      await c.query('COMMIT');
    });
  }
  const templateKeys = (orgId: string): Promise<string[]> =>
    asMigrator(async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      const { rows } = await c.query<{ key: string }>(
        `SELECT key FROM approval_templates WHERE organization_id = $1 AND key = ANY($2) ORDER BY key`,
        [orgId, DEFAULT_KEYS],
      );
      await c.query('COMMIT');
      return rows.map((r) => r.key);
    });

  it('the backfill migration gives organizations created before it their default templates; leave then works', async () => {
    const before = await world('LeavePreMigration');
    const other = await world('LeavePreMigration2');
    await dropDefaultTemplates(before.orgId);
    await dropDefaultTemplates(other.orgId);
    expect(await templateKeys(before.orgId)).toEqual([]);
    // the old backfill, run as the migration role, sees no organization at all (FORCE RLS, no tenant context)
    const seen = await asMigrator(
      async (c) => (await c.query('SELECT id FROM organizations')).rowCount,
    );
    expect(seen).toBe(0);

    await asMigrator((c) => c.query(backfillSql)); // as plan_migrator, exactly like `prisma migrate deploy`
    expect(await templateKeys(before.orgId)).toEqual(['content-default', 'leave-request']);
    expect(await templateKeys(other.orgId)).toEqual(['content-default', 'leave-request']);
    // FORCE is back on: the owner sees no organization without a tenant context again
    const forced = await asMigrator(async (c) => {
      const { rows } = await c.query<{ f: boolean }>(
        `SELECT relforcerowsecurity AS f FROM pg_class WHERE oid = 'organizations'::regclass`,
      );
      return rows[0]?.f;
    });
    expect(forced).toBe(true);
    // idempotent: a second run changes nothing and does not fail
    await asMigrator((c) => c.query(backfillSql));
    expect(await templateKeys(before.orgId)).toEqual(['content-default', 'leave-request']);

    const leave = await request(before);
    expect(leave).toMatchObject({ status: 'pending', source: 'requested' });
    expect(leave.approvalRequestId).not.toBeNull();
  });

  it('without the backfill, submitting leave provisions the missing template on the spot', async () => {
    const w = await world('LeaveLazyTemplate');
    await dropDefaultTemplates(w.orgId);
    expect(await templateKeys(w.orgId)).toEqual([]);
    const leave = await request(w);
    expect(leave).toMatchObject({ status: 'pending', source: 'requested' });
    expect(leave.approvalRequestId).not.toBeNull();
    expect(await templateKeys(w.orgId)).toContain('leave-request');
    // the fallback is tenant-bound: it refuses any organization other than the one in the tenant context
    await expect(
      asMigrator(async (c) => {
        await c.query('BEGIN');
        try {
          await c.query(`SELECT set_config('app.org_id', $1, true)`, [w.orgId]);
          await c.query('SELECT plan_ensure_leave_template($1::uuid)', [randomUUID()]);
        } finally {
          await c.query('ROLLBACK');
        }
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('a request is pending and counts for nothing until approved; approval takes the time off and tells the member', async () => {
    const w = await world('LeaveApprove');
    const leave = await request(w);
    expect(leave).toMatchObject({ status: 'pending', source: 'requested' });
    expect(leave.approvalRequestId).not.toBeNull();
    expect(await available(w)).toBe(2100);
    // The member sees it, a colleague does not.
    const mine = await w.emp1.api.get<{ items: LeaveItem[] }>('capacity/leave?status=pending');
    expect(mine.body.items.map((i) => i.id)).toEqual([leave.id]);
    expectForbidden(await w.emp2.api.get(`capacity/leave?membershipId=${w.emp1.id}`));
    // The member cannot decide their own request.
    expectForbidden(
      await w.emp1.api.post(`capacity/leave/${leave.id}/decision`, { decision: 'approve' }),
    );
    const ok = await decide(w, leave.id, { decision: 'approve' });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', source: 'requested' });
    expect(ok.body.decidedAt).not.toBeNull();
    // Two whole days off: 2 x 420.
    expect(await available(w)).toBe(2100 - 840);
    expect(await decidedNotice(w, leave.id)).toContain('Your request was approved');
    const ops = await withSystem(
      (tx) =>
        tx.auditLog.findMany({
          where: { operation: { in: ['capacity.leave.request', 'capacity.leave.approved'] } },
        }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(ops.map((o) => o.operation).sort()).toEqual([
      'capacity.leave.approved',
      'capacity.leave.request',
    ]);
    // A decided request cannot be decided again.
    expect((await decide(w, leave.id, { decision: 'approve' })).status).toBe(409);
  });

  it('a rejection needs a reason, leaves availability untouched and tells the member', async () => {
    const w = await world('LeaveReject');
    const leave = await request(w);
    expect((await decide(w, leave.id, { decision: 'reject' })).status).toBe(422);
    const res = await decide(w, leave.id, { decision: 'reject', reason: 'Release week' });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'rejected' });
    expect(await available(w)).toBe(2100);
    expect(await decidedNotice(w, leave.id)).toContain('Your request was rejected');
  });

  it("the requester's manager, with approval.decide but no workload permission, can see and decide the request; a stranger cannot", async () => {
    const w = await world('LeaveManager');
    // Holds approval.decide (the engine demands it) but no workload permission at all.
    const boss = await w.person('marketing_manager', { label: 'Boss' });
    const stranger = await w.person('employee', { label: 'Stranger' });
    const worker = await w.person('employee', { label: 'Worker' });
    await w.sys((tx) =>
      tx.membership.update({
        where: { id: worker.id },
        data: { reportsToMembershipId: boss.id },
      }),
    );
    const leave = await request(w, worker);
    const seen = await boss.api.get<{ items: { id: string }[] }>('capacity/leave');
    expect(seen.body.items.map((i) => i.id)).toEqual([leave.id]);
    expect((await stranger.api.get<{ items: unknown[] }>('capacity/leave')).body.items).toEqual([]);
    expect(
      (await stranger.api.post(`capacity/leave/${leave.id}/decision`, { decision: 'approve' }))
        .status,
    ).toBe(403);
    const ok = await boss.api.post<LeaveItem>(`capacity/leave/${leave.id}/decision`, {
      decision: 'approve',
    });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved' });
  });

  it('a member withdraws a pending request, which then cannot be approved; approved leave is a manager matter', async () => {
    const w = await world('LeaveWithdraw');
    const leave = await request(w);
    expect(
      (await w.emp1.api.post(`capacity/leave/${leave.id}/cancel`, { expectedVersion: 99 })).status,
    ).toBe(409);
    const c = await w.emp1.api.post<LeaveItem>(`capacity/leave/${leave.id}/cancel`, {
      expectedVersion: leave.version,
    });
    expect(c.status, c.text).toBe(200);
    expect(c.body.status).toBe('cancelled');
    expect((await decide(w, leave.id, { decision: 'approve' })).status).toBe(409);
    expect(await available(w)).toBe(2100);
    // Approved leave: the member may not cancel it, a manager may.
    const second = await request(w);
    const done = await decide(w, second.id, { decision: 'approve' });
    expectForbidden(
      await w.emp1.api.post(`capacity/leave/${second.id}/cancel`, {
        expectedVersion: done.body.version,
      }),
    );
    const gone = await w.owner.post<LeaveItem>(`capacity/leave/${second.id}/cancel`, {
      expectedVersion: done.body.version,
    });
    expect(gone.status, gone.text).toBe(200);
    expect(await available(w)).toBe(2100);
  });

  it('approve and cancel racing leave exactly one winner and a consistent availability', async () => {
    const w = await world('LeaveRace');
    for (let i = 0; i < 5; i++) {
      const leave = await request(w);
      const [a, b] = await Promise.all([
        decide(w, leave.id, { decision: 'approve' }),
        w.emp1.api.post<LeaveItem>(`capacity/leave/${leave.id}/cancel`, {
          expectedVersion: leave.version,
        }),
      ]);
      expect(
        [a.status, b.status].filter((x) => x === 200),
        `${a.text} ${b.text}`,
      ).toHaveLength(1);
      // The loser is refused: 409 when the request was already closed, 403 when the leave was already approved.
      expect([409, 403]).toContain(a.status === 200 ? b.status : a.status);
      const list = await w.owner.get<{ items: LeaveItem[] }>(
        `capacity/leave?membershipId=${w.emp1.id}`,
      );
      const final = list.body.items.find((x) => x.id === leave.id) as LeaveItem;
      expect(final.status).toBe(a.status === 200 ? 'approved' : 'cancelled');
      const counted = final.status === 'approved';
      expect(await available(w)).toBe(counted ? 2100 - 840 : 2100);
      // Make the next round start clean.
      if (counted) {
        const out = await w.owner.post(`capacity/leave/${leave.id}/cancel`, {
          expectedVersion: final.version,
        });
        expect(out.status, out.text).toBe(200);
      }
    }
  });

  it('a manager can still record leave directly: approved at once, audited, no request', async () => {
    const w = await world('LeaveDirect');
    const res = await w.owner.post<LeaveItem>('capacity/leave', {
      membershipId: w.emp1.id,
      ...dates,
      kind: 'sick',
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({
      status: 'approved',
      source: 'recorded',
      approvalRequestId: null,
    });
    expect(await available(w)).toBe(2100 - 840);
    const ops = await withSystem(
      (tx) => tx.auditLog.findMany({ where: { operation: 'capacity.leave.create' } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(ops).toHaveLength(1);
  });

  it('a manager cannot record approved leave for themselves', async () => {
    const w = await world('LeaveSelf');
    const me = await w.owner.get<{ items: { id: string; email: string }[] }>('members?limit=100');
    const own = me.body.items.find((m) => m.email === w.t.owner.user.email)!.id;
    const res = await w.owner.post<{ error: { code: string } }>('capacity/leave', {
      membershipId: own,
      ...dates,
      kind: 'annual',
    });
    expect(res.status, res.text).toBe(403);
    expect(res.body.error.code).toBe('LEAVE_SELF_RECORD');
    const [rows, denied] = await w.sys(async (tx) => [
      await tx.leaveEntry.count({ where: { membershipId: own } }),
      await tx.auditLog.count({
        where: { operation: 'capacity.leave.create', outcome: 'denied' },
      }),
    ]);
    expect([rows, denied]).toEqual([0, 1]);
    // Asking for it still works, and waits for somebody else.
    const asked = await w.owner.post<LeaveItem>('capacity/leave/request', {
      ...dates,
      kind: 'annual',
    });
    expect(asked.status, asked.text).toBe(201);
    expect(asked.body.status).toBe('pending');
  });

  it('request validation and 4xx paths', async () => {
    const w = await world('LeaveBad');
    for (const body of [
      {},
      { ...dates, startDate: '2027-01-09' },
      { ...dates, kind: 'nap' },
      { ...dates, extra: 1 },
      { ...dates, minutesPerDay: 0 },
    ]) {
      expect(
        (await w.emp1.api.post('capacity/leave/request', body)).status,
        JSON.stringify(body),
      ).toBe(422);
    }
    expect((await decide(w, uuid0, { decision: 'approve' })).status).toBe(404);
    expect((await decide(w, uuid0, { decision: 'maybe' })).status).toBe(422);
    expectUnauthorized(
      await h.api.anonymous(w.orgId).request('POST', 'capacity/leave/request', { body: dates }),
    );
    expectUnauthorized(
      await h.api
        .anonymous(w.orgId)
        .request('POST', `capacity/leave/${uuid0}/decision`, { body: {} }),
    );
  });
});

describe('estimates of zero minutes', () => {
  it('a task estimated at 0 is estimated (no minutes), a task with no estimate is not', async () => {
    const w = await world('Zero estimate');
    const p = await w.project([w.emp1]);
    const mk = (title: string) =>
      w.task(p.id, {
        title,
        startDate: '2027-01-04',
        dueDate: '2027-01-05',
        assigneeMembershipIds: [w.emp1.id],
      });
    const none = await mk('No estimate');
    const zero = await mk('Zero estimate');
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE "tasks" SET "estimate_minutes" = 0 WHERE "id" = ${zero.id}::uuid`,
    );
    const m = row(await workload(w.owner), w.emp1.id);
    expect(m.totals).toMatchObject({ unestimatedTasks: 1, assignedMinutes: 0, utilizationBp: 0 });
    await w.sys(
      (tx) =>
        tx.$executeRaw`UPDATE "tasks" SET "estimate_minutes" = 0 WHERE "id" = ${none.id}::uuid`,
    );
    expect(row(await workload(w.owner), w.emp1.id).totals).toMatchObject({
      unestimatedTasks: 0,
      assignedMinutes: 0,
    });
  });
});
