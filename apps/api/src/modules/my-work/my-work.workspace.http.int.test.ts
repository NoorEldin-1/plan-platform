import 'reflect-metadata';
import { expectForbidden, expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { MyDocumentsPage, MyGoalsPage, MyProjectsPage } from './my-work.schemas.js';

// "My projects / goals / documents" against the real module stack and PostgreSQL (RLS, grants, visibility rules).

let h: OrgAccessHarness;
let orgId: string;
let owner: ActingClient;
let manager: ActingClient;
let member: ActingClient;
let outsider: ActingClient;
let publisher: ActingClient;
let exec: ActingClient;
let execMembershipId: string;
let memberMembershipId: string;
let managerMembershipId: string;
let other: ActingClient;

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
let seq = 0;
const code = (): string =>
  `MW${String(++seq).padStart(2, '0')}${Math.floor(Math.random() * 90) + 10}`;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('MyWorkspace');
  orgId = t.org.id;
  owner = h.api.as(t.owner.user, orgId);
  const pm = await t.addMember('project_manager');
  manager = h.api.as(pm.user, orgId);
  managerMembershipId = pm.membership.id;
  const em = await t.addMember('employee');
  member = h.api.as(em.user, orgId);
  memberMembershipId = em.membership.id;
  outsider = h.api.as((await t.addMember('employee')).user, orgId);
  publisher = h.api.as((await t.addMember('publisher')).user, orgId);
  const ex = await t.addMember('executive');
  exec = h.api.as(ex.user, orgId);
  execMembershipId = ex.membership.id;
  const o2 = await h.freshOrg('MyWorkspaceOther');
  other = h.api.as(o2.owner.user, o2.org.id);
});
afterAll(async () => {
  await h?.close();
});

async function mkProject(over: Record<string, unknown>): Promise<string> {
  const res = await owner.post<{ id: string }>('projects', {
    title: 'Mine',
    code: code(),
    ownerMembershipId: managerMembershipId,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility: 'members',
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

describe('GET /me/projects', () => {
  it('401 without a token, 422 for unknown filters', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('me/projects'));
    expect((await member.get('me/projects', { query: { nope: '1' } })).status).toBe(422);
    expect((await member.get('me/projects', { query: { limit: '999' } })).status).toBe(422);
  });

  it('lists projects the caller owns or is a member of, and counts their open tasks', async () => {
    const mine = await mkProject({
      members: [{ membershipId: memberMembershipId, role: 'contributor' }],
    });
    const hidden = await mkProject({});
    const task = await owner.post(`projects/${mine}/tasks`, {
      title: 'Mine task',
      assigneeMembershipIds: [memberMembershipId],
    });
    expect(task.status, task.text).toBe(201);

    const res = await member.get<MyProjectsPage>('me/projects');
    expect(res.status, res.text).toBe(200);
    const row = res.body.items.find((p) => p.id === mine);
    expect(row).toMatchObject({ relation: 'member', memberRole: 'contributor', myOpenTasks: 1 });
    expect(res.body.items.some((p) => p.id === hidden)).toBe(false);

    const asOwner = await manager.get<MyProjectsPage>('me/projects');
    expect(asOwner.body.items.find((p) => p.id === hidden)?.relation).toBe('owner');
    expect(asOwner.body.items.find((p) => p.id === mine)?.relation).toBe('owner');

    const none = await outsider.get<MyProjectsPage>('me/projects');
    expect(none.body.items.some((p) => p.id === mine || p.id === hidden)).toBe(false);
  });

  it('never shows another organization projects', async () => {
    const mine = await mkProject({});
    const res = await other.get<MyProjectsPage>('me/projects');
    expect(res.status).toBe(200);
    expect(res.body.items.some((p) => p.id === mine)).toBe(false);
  });
});

describe('GET /me/goals', () => {
  it('401 without a token, 403 without goal.read, 422 for unknown filters', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('me/goals'));
    await expectForbidden(await publisher.get('me/goals'));
    expect((await owner.get('me/goals', { query: { nope: '1' } })).status).toBe(422);
  });

  it('lists objectives the caller owns, or whose key result they own', async () => {
    const own = await owner.post<{ id: string }>('goals/objectives', {
      title: 'Owned by the owner',
      periodStart: '2027-01-01',
      periodEnd: '2027-03-31',
    });
    expect(own.status, own.text).toBe(201);
    const shared = await owner.post<{ id: string }>('goals/objectives', {
      title: 'Shared with the executive',
      periodStart: '2027-01-01',
      periodEnd: '2027-03-31',
    });
    expect(shared.status, shared.text).toBe(201);
    const kr = await owner.post(`goals/objectives/${shared.body.id}/key-results`, {
      title: 'Leads',
      targetValue: 100,
      ownerMembershipId: execMembershipId,
    });
    expect(kr.status, kr.text).toBe(201);

    const mine = await owner.get<MyGoalsPage>('me/goals');
    expect(mine.status, mine.text).toBe(200);
    expect(mine.body.items.find((g) => g.id === own.body.id)?.relation).toBe('owner');

    const theirs = await exec.get<MyGoalsPage>('me/goals');
    expect(theirs.status, theirs.text).toBe(200);
    expect(theirs.body.items.find((g) => g.id === shared.body.id)?.relation).toBe(
      'key_result_owner',
    );
    expect(theirs.body.items.some((g) => g.id === own.body.id)).toBe(false);
  });

  it('never shows another organization goals', async () => {
    const res = await other.get<MyGoalsPage>('me/goals');
    expect(res.status).toBe(200);
    expect(res.body.items.every((g) => g.title !== 'Owned by the owner')).toBe(true);
  });
});

describe('GET /me/documents', () => {
  it('401 without a token, 403 without knowledge.read, 422 for unknown filters', async () => {
    await expectUnauthorized(await h.api.anonymous(orgId).get('me/documents'));
    await expectForbidden(await publisher.get('me/documents'));
    expect((await owner.get('me/documents', { query: { status: 'nope' } })).status).toBe(422);
  });

  it('lists documents the caller wrote and hides those of other authors', async () => {
    const doc = await owner.post<{ id: string }>('knowledge/documents', {
      title: 'My own notes',
      kind: 'document',
      body: rich('hello'),
    });
    expect(doc.status, doc.text).toBe(201);
    const mine = await owner.get<MyDocumentsPage>('me/documents');
    expect(mine.status, mine.text).toBe(200);
    expect(mine.body.items.find((d) => d.id === doc.body.id)?.relation).toBe('author');

    const theirs = await exec.get<MyDocumentsPage>('me/documents');
    expect(theirs.status, theirs.text).toBe(200);
    expect(theirs.body.items.some((d) => d.id === doc.body.id)).toBe(false);
  });

  it('never shows another organization documents', async () => {
    const res = await other.get<MyDocumentsPage>('me/documents');
    expect(res.status).toBe(200);
    expect(res.body.items.every((d) => d.title !== 'My own notes')).toBe(true);
  });
});
