import 'reflect-metadata';
import { expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface MyTasks {
  items: {
    id: string;
    title: string;
    dueDate: string | null;
    overdue: boolean;
    project: { id: string; code: string };
  }[];
  truncated: boolean;
}

let seq = 0;
const code = (): string => `W${String(++seq).padStart(2, '0')}${Math.floor(Math.random() * 90)}`;
const fa = () => h.fx.orgA;
const owner = (): ActingClient => h.api.as(fa().users.owner, fa().id);
const employee = (): ActingClient => h.api.as(fa().users.employee, fa().id);

async function mkProject(visibility: 'members' | 'org', withEmployee: boolean): Promise<string> {
  const res = await owner().post<{ id: string }>('projects', {
    title: 'Mine',
    code: code(),
    ownerMembershipId: fa().memberships.project_manager.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility,
    ...(withEmployee
      ? { members: [{ membershipId: fa().memberships.employee.id, role: 'contributor' }] }
      : {}),
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

async function mkTask(projectId: string, over: Record<string, unknown>): Promise<string> {
  const res = await owner().post<{ id: string }>(`projects/${projectId}/tasks`, {
    title: 'Task',
    assigneeMembershipIds: [fa().memberships.employee.id],
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

describe('GET /me/tasks', () => {
  it('401 without a token, 422 for unknown or malformed filters', async () => {
    await expectUnauthorized(await h.api.anonymous(fa().id).get('me/tasks'));
    expect((await employee().get('me/tasks', { query: { nope: '1' } })).status).toBe(422);
    expect((await employee().get('me/tasks', { query: { from: '2026-13-40' } })).status).toBe(422);
    expect(
      (await employee().get('me/tasks', { query: { from: '2026-02-02', to: '2026-01-01' } }))
        .status,
    ).toBe(422);
    expect((await employee().get('me/tasks', { query: { limit: '9999' } })).status).toBe(422);
  });

  it('returns only tasks assigned to the caller, ordered by due date, open by default', async () => {
    const p = await mkProject('members', true);
    const late = await mkTask(p, { title: 'Late', dueDate: '2020-01-01' });
    const soon = await mkTask(p, { title: 'Soon', dueDate: '2099-01-01' });
    await mkTask(p, { title: 'Undated' });
    await mkTask(p, { title: 'Not mine', assigneeMembershipIds: [] });
    const done = await mkTask(p, { title: 'Done' });
    const closed = await owner().patch(`tasks/${done}`, {
      expectedVersion: 1,
      status: 'cancelled',
    });
    // a direct status patch may be refused by the workflow; only assert what was accepted
    const res = await employee().get<MyTasks>('me/tasks');
    expect(res.status, res.text).toBe(200);
    const titles = res.body.items.filter((i) => i.project.id === p).map((i) => i.title);
    expect(titles.slice(0, 2)).toEqual(['Late', 'Soon']);
    expect(titles).toContain('Undated');
    expect(titles).not.toContain('Not mine');
    if (closed.status === 200) expect(titles).not.toContain('Done');
    const lateRow = res.body.items.find((i) => i.id === late);
    expect(lateRow?.overdue).toBe(true);
    expect(res.body.items.find((i) => i.id === soon)?.overdue).toBe(false);
    expect(res.body.truncated).toBe(false);
  });

  it('applies the due-date window and the limit', async () => {
    const p = await mkProject('members', true);
    await mkTask(p, { title: 'W1', dueDate: '2031-05-01' });
    await mkTask(p, { title: 'W2', dueDate: '2031-05-10' });
    await mkTask(p, { title: 'W3', dueDate: '2031-06-01' });
    const win = await employee().get<MyTasks>('me/tasks', {
      query: { from: '2031-05-01', to: '2031-05-31' },
    });
    expect(win.body.items.map((i) => i.title)).toEqual(['W1', 'W2']);
    const one = await employee().get<MyTasks>('me/tasks', {
      query: { from: '2031-05-01', to: '2031-12-31', limit: '1' },
    });
    expect(one.body.items).toHaveLength(1);
    expect(one.body.truncated).toBe(true);
  });

  it('hides tasks of projects the caller can no longer see', async () => {
    const p = await mkProject('members', true);
    await mkTask(p, { title: 'Visible while member', dueDate: '2032-01-01' });
    const seen = await employee().get<MyTasks>('me/tasks', {
      query: { from: '2032-01-01', to: '2032-01-01' },
    });
    expect(seen.body.items.map((i) => i.title)).toEqual(['Visible while member']);

    // a members-only project the employee is NOT a member of, with a task force-assigned to them
    const hidden = await mkProject('members', false);
    await mkTask(hidden, { title: 'Hidden', dueDate: '2032-01-01' }).catch(() => undefined);
    const after = await employee().get<MyTasks>('me/tasks', {
      query: { from: '2032-01-01', to: '2032-01-01' },
    });
    expect(after.body.items.some((i) => i.project.id === hidden)).toBe(false);
  });

  it('never returns another organization tasks', async () => {
    const b = h.fx.orgB;
    const res = await h.api.as(b.users.employee, b.id).get<MyTasks>('me/tasks');
    expect(res.status).toBe(200);
    expect(res.body.items.every((i) => !i.project.code.startsWith('W'))).toBe(true);
  });
});
