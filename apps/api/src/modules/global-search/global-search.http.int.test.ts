import 'reflect-metadata';
import { expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { GlobalSearchDto } from './global-search.schemas.js';

// Global search against the real module stack and PostgreSQL: every group applies the read rule of the module that
// owns it, a project the caller cannot open hides its tasks too, and nothing crosses organizations.

let h: OrgAccessHarness;
let orgId: string;
let owner: ActingClient;
let member: ActingClient; // employee on the open project only
let outsider: ActingClient; // employee on no project
let otherOwner: ActingClient;
const tag = `Zq${Math.floor(Math.random() * 90000) + 10000}`;

const mkProject = async (
  c: ActingClient,
  ownerMembershipId: string,
  title: string,
  members: string[],
) => {
  const res = await c.post<{ id: string; code: string }>('projects', {
    title,
    code: `GS${Math.floor(Math.random() * 9000) + 1000}`,
    ownerMembershipId,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility: 'members',
    members: members.map((membershipId) => ({ membershipId, role: 'contributor' })),
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const mkTask = async (c: ActingClient, projectId: string, title: string) => {
  const res = await c.post<{ id: string }>(`projects/${projectId}/tasks`, {
    title,
    status: 'todo',
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const search = (c: ActingClient, q: string, type?: string) =>
  c.get<GlobalSearchDto>(`search?${new URLSearchParams(type ? { q, type } : { q }).toString()}`);

let openProject: { id: string; code: string };
let secretProject: { id: string; code: string };

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('GlobalSearch');
  orgId = t.org.id;
  owner = h.api.as(t.owner.user, orgId);
  const m = await t.addMember('employee', { label: `${tag} Member` });
  member = h.api.as(m.user, orgId);
  outsider = h.api.as((await t.addMember('employee', { label: 'Outsider' })).user, orgId);
  openProject = await mkProject(owner, t.owner.membership.id, `${tag} open`, [m.membership.id]);
  secretProject = await mkProject(owner, t.owner.membership.id, `${tag} secret`, []);
  await mkTask(owner, openProject.id, `${tag} visible task`);
  await mkTask(owner, secretProject.id, `${tag} hidden task`);

  const o2 = await h.freshOrg('GlobalSearchOther');
  otherOwner = h.api.as(o2.owner.user, o2.org.id);
  await o2.addMember('employee', { label: `${tag} Foreigner` });
  await mkProject(otherOwner, o2.owner.membership.id, `${tag} foreign`, []);
});
afterAll(async () => {
  await h?.close();
});

describe('GET /search', () => {
  it.each(['projects', 'tasks', 'people', 'articles'])(
    'each group answers on its own for the owner (%s)',
    async (type) => {
      const res = await search(owner, tag, type);
      expect(res.status, `${type}: ${res.text}`).toBe(200);
    },
  );

  it('the owner finds every project and task of the organization, and its people', async () => {
    const res = await search(owner, tag);
    expect(res.status, res.text).toBe(200);
    const g = res.body.groups;
    expect(g.projects.map((p) => p.id).sort()).toEqual([openProject.id, secretProject.id].sort());
    expect(g.tasks.map((x) => x.title).sort()).toEqual([
      `${tag} hidden task`,
      `${tag} visible task`,
    ]);
    expect(g.people.map((p) => p.displayName)).toEqual([`${tag} Member`]);
  });

  it('a member sees only the project they belong to, and only its tasks', async () => {
    const res = await search(member, tag);
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.projects.map((p) => p.id)).toEqual([openProject.id]);
    expect(res.body.groups.tasks.map((x) => x.title)).toEqual([`${tag} visible task`]);
    expect(res.body.groups.tasks[0]!.project.id).toBe(openProject.id);
  });

  it('someone on no project finds no project and no task, even by exact code', async () => {
    const res = await search(outsider, secretProject.code);
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.projects).toEqual([]);
    expect(res.body.groups.tasks).toEqual([]);
  });

  it('never returns anything from another organization', async () => {
    const res = await search(owner, tag);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('foreign');
    expect(text).not.toContain('Foreigner');
    const theirs = await search(otherOwner, tag);
    expect(theirs.body.groups.projects.map((p) => p.title)).toEqual([`${tag} foreign`]);
    expect(theirs.body.groups.tasks).toEqual([]);
  });

  it('`type` narrows the answer to one group', async () => {
    const res = await search(owner, tag, 'tasks');
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.tasks.length).toBe(2);
    expect(res.body.groups.projects).toEqual([]);
    expect(res.body.groups.people).toEqual([]);
  });

  it('validates the query (422) and needs a session (401)', async () => {
    expect((await owner.get('search')).status).toBe(422);
    expect((await owner.get('search?q=%20')).status).toBe(422);
    expect((await owner.get(`search?q=${'x'.repeat(101)}`)).status).toBe(422);
    expect((await owner.get('search?q=a&type=files')).status).toBe(422);
    expect((await owner.get('search?q=a&extra=1')).status).toBe(422);
    await expectUnauthorized(await h.api.anonymous().get('search?q=a'));
  });
});
