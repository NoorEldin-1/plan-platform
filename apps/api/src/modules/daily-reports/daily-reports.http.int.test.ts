import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  expectForbidden,
  expectUnauthorized,
  type ActingClient,
  type UserHandle,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { MyDailyReportDto, TeamReportsDto } from './daily-reports.schemas.js';

// Daily reports against the real module stack and PostgreSQL: RLS, grants, scope-aware manager reads.

let h: OrgAccessHarness;
let orgId: string;
let dept: string;
let owner: ActingClient;
let alice: ActingClient; // employee in the department
let aliceMembership: string;
let bob: ActingClient; // employee outside the department, member of the project
let carl: ActingClient; // employee nobody manages
let deptManager: ActingClient; // department_manager of `dept`
let projectManager: ActingClient; // project_manager of `projectId`
let strangerManager: ActingClient; // department_manager of another department
let exec: ActingClient; // executive: no daily_report permissions at all
let other: ActingClient;
let otherOrgId: string;
let otherEmployee: ActingClient;
let projectId: string;
let aliceUser: UserHandle;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('DailyReports');
  orgId = t.org.id;
  dept = (await h.factories.department(orgId, { name: 'Delivery' })).id;
  const dept2 = (await h.factories.department(orgId, { name: 'Elsewhere' })).id;
  owner = h.api.as(t.owner.user, orgId);
  const a = await t.addMember('employee', { departmentId: dept, label: 'Alice' });
  alice = h.api.as(a.user, orgId);
  aliceUser = a.user;
  aliceMembership = a.membership.id;
  const b = await t.addMember('employee', { label: 'Bob' });
  bob = h.api.as(b.user, orgId);
  carl = h.api.as((await t.addMember('employee', { label: 'Carl' })).user, orgId);
  deptManager = h.api.as(
    (await t.addMember('department_manager', { scope: { type: 'department', id: dept } })).user,
    orgId,
  );
  strangerManager = h.api.as(
    (await t.addMember('department_manager', { scope: { type: 'department', id: dept2 } })).user,
    orgId,
  );
  exec = h.api.as((await t.addMember('executive')).user, orgId);

  const pm = await t.addMember('project_manager');
  const res = await owner.post<{ id: string }>('projects', {
    title: 'Reported',
    code: `DR${Math.floor(Math.random() * 9000) + 1000}`,
    ownerMembershipId: pm.membership.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility: 'members',
    members: [{ membershipId: b.membership.id, role: 'contributor' }],
  });
  expect(res.status, res.text).toBe(201);
  projectId = res.body.id;
  const scoped = await t.addMember('project_manager', {
    scope: { type: 'project', id: projectId },
  });
  projectManager = h.api.as(scoped.user, orgId);

  const o2 = await h.freshOrg('DailyReportsOther');
  otherOrgId = o2.org.id;
  other = h.api.as(o2.owner.user, otherOrgId);
  otherEmployee = h.api.as((await o2.addMember('employee')).user, otherOrgId);
});
afterAll(async () => {
  await h?.close();
});

const today = async (c: ActingClient): Promise<string> =>
  (await c.get<MyDailyReportDto>('daily-reports/mine')).body.today;

describe('GET/PUT /daily-reports/mine', () => {
  it('401 without a token, 403 without daily_report.submit', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('daily-reports/mine'));
    await expectForbidden(await exec.get('daily-reports/mine'));
    await expectForbidden(
      await exec.put('daily-reports/mine', { accomplished: 'x', submit: true }),
    );
  });

  it('422 for unknown fields, a missing submit flag, an empty submission and a closed day', async () => {
    const day = await today(alice);
    expect(
      (await alice.put('daily-reports/mine', { accomplished: 'x', submit: true, memberId: 'x' }))
        .status,
    ).toBe(422);
    expect((await alice.put('daily-reports/mine', { accomplished: 'x' })).status).toBe(422);
    const empty = await alice.put('daily-reports/mine', { accomplished: '  ', submit: true });
    expect(empty.status, empty.text).toBe(422);
    const old = await alice.put('daily-reports/mine', {
      date: '2020-01-01',
      accomplished: 'x',
      submit: true,
    });
    expect(old.status, old.text).toBe(422);
    const future = await alice.put('daily-reports/mine', {
      date: '2999-01-01',
      accomplished: 'x',
      submit: true,
    });
    expect(future.status, future.text).toBe(422);
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('saves a draft, submits it, corrects it, and never goes back to a draft', async () => {
    const empty = await carl.get<MyDailyReportDto>('daily-reports/mine');
    expect(empty.status, empty.text).toBe(200);
    expect(empty.body.report).toBeNull();
    expect(empty.body.editable).toBe(true);

    const draft = await carl.put<MyDailyReportDto>('daily-reports/mine', {
      accomplished: 'Wrote the first half',
      planNext: 'Finish it',
      minutesLogged: 240,
      submit: false,
    });
    expect(draft.status, draft.text).toBe(200);
    expect(draft.body.report).toMatchObject({ status: 'draft', submittedAt: null, version: 1 });

    const sent = await carl.put<MyDailyReportDto>('daily-reports/mine', {
      accomplished: 'Wrote it all',
      hasBlocker: true,
      submit: true,
      expectedVersion: draft.body.report!.version,
    });
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.report).toMatchObject({
      status: 'submitted',
      accomplished: 'Wrote it all',
      hasBlocker: true,
    });
    expect(sent.body.report?.submittedAt).toBeTruthy();

    const stale = await carl.put('daily-reports/mine', {
      accomplished: 'Late edit',
      submit: true,
      expectedVersion: 1,
    });
    expect(stale.status, stale.text).toBe(409);

    const corrected = await carl.put<MyDailyReportDto>('daily-reports/mine', {
      accomplished: 'Wrote it all and reviewed it',
      submit: true,
      expectedVersion: sent.body.report!.version,
    });
    expect(corrected.status, corrected.text).toBe(200);
    expect(corrected.body.report?.submittedAt).toBe(sent.body.report?.submittedAt);

    const back = await carl.put('daily-reports/mine', { accomplished: 'x', submit: false });
    expect(back.status, back.text).toBe(409);
    const reread = await carl.get<MyDailyReportDto>('daily-reports/mine');
    expect(reread.body.recent[0]?.status).toBe('submitted');
  });

  it('writes the caller report only: there is no way to name another person', async () => {
    const res = await alice.put<MyDailyReportDto>('daily-reports/mine', {
      accomplished: 'Alice did this',
      submit: true,
    });
    expect(res.status, res.text).toBe(200);
    const row = await withTenant(
      orgId,
      aliceUser.id,
      (tx) => tx.dailyReport.findMany({ where: { organizationId: orgId } }),
      { db: h.db },
    );
    expect(row.filter((r) => r.membershipId === aliceMembership)).toHaveLength(1);
  });
});

describe('GET /daily-reports/team', () => {
  it('401 without a token and 403 for people without daily_report.read', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('daily-reports/team'));
    await expectForbidden(await alice.get('daily-reports/team'));
    await expectForbidden(await exec.get('daily-reports/team'));
  });

  it('a department manager sees the submitted report of their department, and nobody else', async () => {
    await alice.put('daily-reports/mine', { accomplished: 'Alice did this', submit: true });
    const res = await deptManager.get<TeamReportsDto>('daily-reports/team');
    expect(res.status, res.text).toBe(200);
    const row = res.body.items.find((i) => i.membershipId === aliceMembership);
    expect(row).toMatchObject({ status: 'submitted' });
    expect(row?.report?.accomplished).toBe('Alice did this');
    // Bob has no department and Carl neither: outside this manager's scope.
    expect(res.body.items.map((i) => i.displayName)).not.toContain('Bob');
    expect(res.body.items.map((i) => i.displayName)).not.toContain('Carl');
    expect(res.body.total).toBe(res.body.items.length);
    expect(res.body.submitted).toBe(res.body.items.filter((i) => i.status === 'submitted').length);
  });

  it('a project manager sees the people of their project', async () => {
    await bob.put('daily-reports/mine', { accomplished: 'Bob did this', submit: true });
    const res = await projectManager.get<TeamReportsDto>('daily-reports/team');
    expect(res.status, res.text).toBe(200);
    const names = res.body.items.map((i) => i.displayName);
    expect(names).toContain('Bob');
    expect(names).not.toContain('Alice');
    expect(names).not.toContain('Carl');
    expect(res.body.items.find((i) => i.displayName === 'Bob')?.report?.accomplished).toBe(
      'Bob did this',
    );
  });

  it('a manager of another department sees nobody of this one', async () => {
    const res = await strangerManager.get<TeamReportsDto>('daily-reports/team');
    expect(res.status, res.text).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it('the owner sees everyone who writes reports, and a draft stays private', async () => {
    const day = await today(owner);
    await alice.put('daily-reports/mine', { accomplished: 'Alice did this', submit: true });
    // Bob only has a draft for a day nobody else has reported for
    const draftDay = (await bob.get<MyDailyReportDto>('daily-reports/mine')).body.recent[1]!.date;
    await bob.put('daily-reports/mine', {
      date: draftDay,
      accomplished: 'SECRET DRAFT',
      submit: false,
    });
    const res = await owner.get<TeamReportsDto>('daily-reports/team', {
      query: { date: draftDay },
    });
    expect(res.status, res.text).toBe(200);
    const bobRow = res.body.items.find((i) => i.displayName === 'Bob');
    expect(bobRow).toMatchObject({ status: 'draft', report: null });
    expect(JSON.stringify(res.body)).not.toContain('SECRET DRAFT');
    const now = await owner.get<TeamReportsDto>('daily-reports/team', { query: { date: day } });
    expect(now.body.items.find((i) => i.displayName === 'Alice')?.status).toBe('submitted');
    expect(now.body.items.map((i) => i.displayName)).toEqual(
      expect.arrayContaining(['Alice', 'Bob', 'Carl']),
    );
    // the executive holds no daily_report.submit, so is never listed as someone who should report
    expect(now.body.items.some((i) => i.displayName.includes('executive'))).toBe(false);
  });

  it('lists people of a system role whose stored permission rows predate daily_report.submit', async () => {
    // Organizations created before the key existed: the engine reads system roles from the catalog in code.
    await withSystem(
      (tx) =>
        tx.rolePermission.deleteMany({
          where: {
            organizationId: otherOrgId,
            role: { isSystem: true },
            permission: { key: 'daily_report.submit' },
          },
        }),
      { db: h.systemDb, context: { orgId: otherOrgId } },
    );
    const res = await other.get<TeamReportsDto>('daily-reports/team');
    expect(res.status, res.text).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(1);
  });

  it('422 for a day that has not happened yet', async () => {
    const res = await owner.get('daily-reports/team', { query: { date: '2999-01-01' } });
    expect(res.status, res.text).toBe(422);
  });
});

describe('tenant isolation', () => {
  it('another organization sees nothing, over the API and under RLS', async () => {
    await alice.put('daily-reports/mine', { accomplished: 'Alice did this', submit: true });
    const team = await other.get<TeamReportsDto>('daily-reports/team');
    expect(team.status, team.text).toBe(200);
    // The other organization lists only its own people, none of them reported, and nothing of ours leaks in.
    expect(team.body.items.every((i) => i.status === 'missing' && i.report === null)).toBe(true);
    expect(team.body.submitted).toBe(0);
    expect(JSON.stringify(team.body)).not.toContain('Alice');
    const mine = await otherEmployee.get<MyDailyReportDto>('daily-reports/mine');
    expect(mine.body.report).toBeNull();

    const seen = await withTenant(otherOrgId, aliceUser.id, (tx) => tx.dailyReport.findMany({}), {
      db: h.db,
    });
    expect(seen).toEqual([]);
  });

  it('the database refuses a report written into another tenant', async () => {
    await expect(
      withTenant(
        otherOrgId,
        aliceUser.id,
        (tx) =>
          tx.dailyReport.create({
            data: {
              organizationId: orgId,
              membershipId: aliceMembership,
              reportDate: new Date('2026-12-14T00:00:00Z'),
              accomplished: 'smuggled',
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});
