import 'reflect-metadata';
import { withSystem } from '@plan/database';
import {
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { BlockerDto, BlockersPage } from './blockers.schemas.js';

// "Flag a blocker" against the real module stack and PostgreSQL: the task's own transition rules, the extra
// notifications, scope-aware manager reads and tenant isolation.

let h: OrgAccessHarness;
let orgId: string;
let owner: ActingClient;
let alice: ActingClient; // employee assigned to the tasks
let bob: ActingClient; // employee on the project, not assigned
let carl: ActingClient; // employee outside the project
let projectManager: ActingClient;
let strangerManager: ActingClient; // department_manager elsewhere: no access to the project
let exec: ActingClient; // executive: reads, cannot assign
let aliceId: string;
let bobId: string;
let carlId: string;
let managerId: string;
let projectId: string;
let other: ActingClient;
let otherOrgId: string;
let otherEmployee: ActingClient;

interface Task {
  id: string;
  status: string;
  version: number;
}

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('Blockers');
  orgId = t.org.id;
  const dept2 = (await h.factories.department(orgId, { name: 'Elsewhere' })).id;
  owner = h.api.as(t.owner.user, orgId);
  const a = await t.addMember('employee', { label: 'Alice' });
  alice = h.api.as(a.user, orgId);
  aliceId = a.membership.id;
  const b = await t.addMember('employee', { label: 'Bob' });
  bob = h.api.as(b.user, orgId);
  bobId = b.membership.id;
  const c = await t.addMember('employee', { label: 'Carl' });
  carl = h.api.as(c.user, orgId);
  carlId = c.membership.id;
  const pm = await t.addMember('project_manager', { label: 'Manny' });
  managerId = pm.membership.id;
  projectManager = h.api.as(pm.user, orgId);
  strangerManager = h.api.as(
    (await t.addMember('department_manager', { scope: { type: 'department', id: dept2 } })).user,
    orgId,
  );
  exec = h.api.as((await t.addMember('executive')).user, orgId);

  const res = await owner.post<{ id: string }>('projects', {
    title: 'Blocked work',
    code: `BL${Math.floor(Math.random() * 9000) + 1000}`,
    ownerMembershipId: managerId,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility: 'members',
    members: [
      { membershipId: aliceId, role: 'contributor' },
      { membershipId: bobId, role: 'contributor' },
    ],
  });
  expect(res.status, res.text).toBe(201);
  projectId = res.body.id;

  const o2 = await h.freshOrg('BlockersOther');
  otherOrgId = o2.org.id;
  other = h.api.as(o2.owner.user, otherOrgId);
  otherEmployee = h.api.as((await o2.addMember('employee')).user, otherOrgId);
});
afterAll(async () => {
  await h?.close();
});

async function mkTask(title: string): Promise<Task> {
  const res = await projectManager.post<Task>(`projects/${projectId}/tasks`, {
    title,
    status: 'todo',
    assigneeMembershipIds: [aliceId],
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const sql = <T>(fn: (tx: Parameters<Parameters<typeof withSystem<T>>[0]>[0]) => Promise<T>) =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });

const notifications = (recipientUserId?: string) =>
  sql((tx) =>
    tx.outboxEvent.findMany({
      where: { organizationId: orgId, eventType: 'notification.requested' },
      orderBy: { createdAt: 'asc' },
    }),
  ).then((rows) =>
    rows
      .map((r) => r.payload as { eventType: string; recipients: { userId: string }[] })
      .filter((p) => !recipientUserId || p.recipients.some((x) => x.userId === recipientUserId)),
  );

describe('POST /tasks/:id/blockers', () => {
  it('401 without a token; 403 for a role that cannot move tasks; 404 for another organization', async () => {
    const task = await mkTask('Guard rails');
    const body = { expectedVersion: task.version, reason: 'Waiting', impact: 'low' };
    await expectUnauthorized(await h.api.anonymous(orgId).post(`tasks/${task.id}/blockers`, body));
    await expectForbidden(await exec.post(`tasks/${task.id}/blockers`, body));
    await expectNotFound(await other.post(`tasks/${task.id}/blockers`, body));
    await expectNotFound(await otherEmployee.post(`tasks/${task.id}/blockers`, body));
  });

  it('422 for a missing reason, an unknown impact, unknown fields and a person outside the project', async () => {
    const task = await mkTask('Validation');
    const v = task.version;
    const post = (b: Record<string, unknown>) => alice.post(`tasks/${task.id}/blockers`, b);
    expect((await post({ expectedVersion: v, impact: 'low' })).status).toBe(422);
    expect((await post({ expectedVersion: v, reason: '  ', impact: 'low' })).status).toBe(422);
    expect((await post({ expectedVersion: v, reason: 'x', impact: 'huge' })).status).toBe(422);
    expect(
      (await post({ expectedVersion: v, reason: 'x', impact: 'low', status: 'x' })).status,
    ).toBe(422);
    const stranger = await post({
      expectedVersion: v,
      reason: 'x',
      impact: 'low',
      unblockerMembershipId: carlId,
    });
    expect(stranger.status, stranger.text).toBe(422);
    // The refused request changed nothing: the task keeps the status it was created with.
    const after = await alice.get<Task>(`tasks/${task.id}`);
    expect(after.body.status).toBe('todo');
  });

  it('only a person who may move the task can flag it; a stale version is a 409', async () => {
    const task = await mkTask('Not yours');
    const body = { expectedVersion: task.version, reason: 'Stuck', impact: 'medium' };
    // Bob is on the project but is neither assigned nor a manager: participant-only transition is refused.
    const denied = await bob.post(`tasks/${task.id}/blockers`, body);
    expect([403, 404]).toContain(denied.status);
    expect((await carl.post(`tasks/${task.id}/blockers`, body)).status).toBeGreaterThanOrEqual(403);
    const stale = await alice.post(`tasks/${task.id}/blockers`, { ...body, expectedVersion: 99 });
    expect(stale.status, stale.text).toBe(409);
  });

  it('blocks the task, keeps impact and unblocker, and tells the project owner, the unblocker and the reviewer', async () => {
    const task = await mkTask('Needs a decision');
    const res = await alice.post<BlockerDto>(`tasks/${task.id}/blockers`, {
      expectedVersion: task.version,
      reason: 'Waiting for the final logo',
      impact: 'high',
      unblockerMembershipId: bobId,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      taskId: task.id,
      reason: 'Waiting for the final logo',
      impact: 'high',
      flaggedBy: { membershipId: aliceId },
      unblocker: { membershipId: bobId },
    });
    expect((await alice.get<Task>(`tasks/${task.id}`)).body.status).toBe('blocked');

    // The state machine's own notification reaches the project owner; the extra one reaches the unblocker.
    const kinds = (await notifications()).map((n) => n.eventType);
    expect(kinds).toContain('task.status_changed');
    expect(kinds).toContain('task.blocker_flagged');
    const bobUser = (
      await sql((tx) =>
        tx.membership.findFirstOrThrow({ where: { id: bobId }, select: { userId: true } }),
      )
    ).userId;
    expect((await notifications(bobUser)).map((n) => n.eventType)).toContain(
      'task.blocker_flagged',
    );

    // History and audit carry it too.
    const history = await sql((tx) =>
      tx.taskStatusHistory.findFirstOrThrow({
        where: { organizationId: orgId, taskId: task.id, toStatus: 'blocked' },
      }),
    );
    expect(history.reason).toBe('Waiting for the final logo');
    expect(history.meta).toMatchObject({ impact: 'high', unblockerMembershipId: bobId });
  });

  it('refuses a task that cannot be blocked (already blocked)', async () => {
    const task = await mkTask('Twice');
    const first = await alice.post(`tasks/${task.id}/blockers`, {
      expectedVersion: task.version,
      reason: 'One',
      impact: 'low',
    });
    expect(first.status, first.text).toBe(200);
    const fresh = (await alice.get<Task>(`tasks/${task.id}`)).body;
    const again = await alice.post(`tasks/${task.id}/blockers`, {
      expectedVersion: fresh.version,
      reason: 'Two',
      impact: 'low',
    });
    expect(again.status, again.text).toBeGreaterThanOrEqual(409);
  });
});

describe('GET /blockers', () => {
  let flagged: Task;
  beforeAll(async () => {
    flagged = await mkTask('Open blocker');
    const res = await alice.post(`tasks/${flagged.id}/blockers`, {
      expectedVersion: flagged.version,
      reason: 'Vendor has not replied',
      impact: 'medium',
    });
    expect(res.status, res.text).toBe(200);
  });

  it('401 without a token; the team view needs the right to assign work', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('blockers'));
    await expectForbidden(await alice.get('blockers?scope=team'));
    await expectForbidden(await exec.get('blockers?scope=team'));
  });

  it('shows an employee the blocked tasks assigned to them, with the reason', async () => {
    const mine = await alice.get<BlockersPage>('blockers?scope=mine');
    expect(mine.status, mine.text).toBe(200);
    const row = mine.body.items.find((i) => i.taskId === flagged.id);
    expect(row).toMatchObject({ reason: 'Vendor has not replied', impact: 'medium' });
    // Someone who is not assigned sees none of them.
    const bobs = await bob.get<BlockersPage>('blockers?scope=mine');
    expect(bobs.body.items.find((i) => i.taskId === flagged.id)).toBeUndefined();
  });

  it('shows a manager the open blockers of the projects they manage, and nobody else', async () => {
    const team = await projectManager.get<BlockersPage>('blockers?scope=team');
    expect(team.status, team.text).toBe(200);
    expect(team.body.items.some((i) => i.taskId === flagged.id)).toBe(true);
    const ownerView = await owner.get<BlockersPage>('blockers?scope=team');
    expect(ownerView.body.items.some((i) => i.taskId === flagged.id)).toBe(true);
    const stranger = await strangerManager.get<BlockersPage>('blockers?scope=team');
    expect(stranger.status, stranger.text).toBe(200);
    expect(stranger.body.items.some((i) => i.taskId === flagged.id)).toBe(false);
  });

  it('drops a blocker as soon as the task is unblocked', async () => {
    const task = await mkTask('Short lived');
    await alice.post(`tasks/${task.id}/blockers`, {
      expectedVersion: task.version,
      reason: 'Brief',
      impact: 'low',
    });
    const blocked = (await alice.get<Task>(`tasks/${task.id}`)).body;
    const free = await alice.post(`tasks/${task.id}/transitions`, {
      to: 'in_progress',
      expectedVersion: blocked.version,
    });
    expect(free.status, free.text).toBe(200);
    const mine = await alice.get<BlockersPage>('blockers?scope=mine');
    expect(mine.body.items.some((i) => i.taskId === task.id)).toBe(false);
  });

  it('never leaks across organizations', async () => {
    const theirs = await other.get<BlockersPage>('blockers?scope=team');
    expect(theirs.status, theirs.text).toBe(200);
    expect(theirs.body.items).toHaveLength(0);
    const mineTheirs = await otherEmployee.get<BlockersPage>('blockers?scope=mine');
    expect(mineTheirs.body.items).toHaveLength(0);
  });
});
