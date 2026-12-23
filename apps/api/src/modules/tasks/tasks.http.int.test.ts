import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';

// Task 2.2: the tasks API against the real module stack and a real PostgreSQL (RLS and triggers enforced).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    correlationId: string;
  };
}
const err = (res: { body: unknown }): ErrBody['error'] => (res.body as ErrBody).error;

interface Person {
  membershipId: string;
  userId: string;
  displayName: string;
}
interface Task {
  id: string;
  projectId: string;
  code: string;
  number: number;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  parentId: string | null;
  departmentId: string | null;
  phaseId: string | null;
  assignees: Person[];
  reviewer: Person | null;
  approver: Person | null;
  startDate: string | null;
  dueDate: string | null;
  overdue: boolean;
  estimateMinutes: number | null;
  acceptanceCriteria: { id: string; text: string; done: boolean }[];
  tags: string[];
  customFields: Record<string, string | number | boolean>;
  subtasks: { total: number; completed: number };
  checklist: { total: number; done: number };
  version: number;
  readOnly: boolean;
  capabilities: { update: boolean; assign: boolean; delete: boolean };
  project: { id: string; code: string };
  parent: { id: string; code: string } | null;
  checklistItems: { id: string; text: string; done: boolean; position: number }[];
  subtaskList: { id: string; code: string }[];
  customFieldDefinitions: { key: string }[];
  updatedBy: Person | null;
}
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
interface Project {
  id: string;
  code: string;
  phases: { id: string }[];
  progress: { completed: number; eligible: number; ratio: number | null };
}

let seq = 0;
const code = (): string =>
  `T${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);
const uuid0 = '00000000-0000-4000-8000-000000000000';

const A = (): string => h.fx.orgA.id;
const fa = () => h.fx.orgA;
const as = (role: keyof TestOrg['roles'] | string, org = h.fx.orgA): ActingClient =>
  h.api.as(org.users[role as keyof typeof org.users], org.id);
const owner = (): ActingClient => as('owner');
const pm = (): ActingClient => as('project_manager');

async function expectErr(
  res: { status: number; body: unknown; text: string },
  status: number,
  errorCode: string,
): Promise<ErrBody['error']> {
  expect(res.status, res.text).toBe(status);
  expect(err(res).code, res.text).toBe(errorCode);
  return err(res);
}

/** A project owned by the project manager with the employee (contributor) and team lead (reviewer) as members. */
async function mkProject(
  over: Record<string, unknown> = {},
  org = h.fx.orgA,
  members = true,
): Promise<Project> {
  const api = h.api.as(org.users.owner, org.id);
  const res = await api.post<Project>('projects', {
    title: 'Website redesign',
    code: code(),
    ownerMembershipId: org.memberships.project_manager.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    phases: [{ name: 'Design' }, { name: 'Build' }],
    ...(members
      ? {
          members: [
            { membershipId: org.memberships.employee.id, role: 'contributor' },
            { membershipId: org.memberships.team_lead.id, role: 'reviewer' },
          ],
        }
      : {}),
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function mkTask(
  projectId: string,
  over: Record<string, unknown> = {},
  api: ActingClient = pm(),
): Promise<Task> {
  const res = await api.post<Task>(`projects/${projectId}/tasks`, { title: 'Write copy', ...over });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const audit = (orgId: string, operation: string) =>
  withSystem(
    (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
    { db: h.systemDb, context: { orgId } },
  );
const outbox = (orgId: string, eventType: string) =>
  withSystem((tx) => tx.outboxEvent.findMany({ where: { eventType } }), {
    db: h.systemDb,
    context: { orgId },
  });

describe('401 / 400', () => {
  const routes: [string, string][] = [
    ['GET', `projects/${uuid0}/tasks`],
    ['POST', `projects/${uuid0}/tasks`],
    ['GET', `tasks/${uuid0}`],
    ['PATCH', `tasks/${uuid0}`],
    ['DELETE', `tasks/${uuid0}?expectedVersion=1`],
    ['GET', `tasks/${uuid0}/checklist`],
    ['POST', `tasks/${uuid0}/checklist`],
    ['PATCH', `tasks/${uuid0}/checklist/${uuid0}`],
    ['DELETE', `tasks/${uuid0}/checklist/${uuid0}`],
    ['GET', `projects/${uuid0}/custom-fields`],
    ['POST', `projects/${uuid0}/custom-fields`],
    ['PATCH', `projects/${uuid0}/custom-fields/${uuid0}`],
  ];
  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(A())
      .request(method, path, { body: method === 'GET' || method === 'DELETE' ? undefined : {} });
    await expectUnauthorized(res);
  });

  it('malformed ids are 400 INVALID_ID', async () => {
    const o = owner();
    for (const [method, path, body] of [
      ['GET', 'projects/nope/tasks', undefined],
      ['POST', 'projects/nope/tasks', { title: 'x' }],
      ['GET', 'tasks/nope', undefined],
      ['PATCH', 'tasks/nope', { expectedVersion: 1, title: 'x' }],
      ['DELETE', 'tasks/nope?expectedVersion=1', undefined],
      ['POST', 'tasks/nope/checklist', { text: 'x' }],
      ['PATCH', `tasks/${uuid0}/checklist/nope`, { done: true }],
      ['PATCH', `projects/${uuid0}/custom-fields/nope`, { label: 'x' }],
    ] as const) {
      await expectErr(
        await o.request(method, path, body === undefined ? {} : { body }),
        400,
        'INVALID_ID',
      );
    }
    await expectErr(
      await o.get(`projects/${uuid0}/tasks`, { query: { cursor: 'garbage' } }),
      400,
      'INVALID_ID',
    );
  });

  it('unknown ids are 404 and a suspended member is refused', async () => {
    await expectErr(await owner().get(`tasks/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await owner().get(`projects/${uuid0}/tasks`), 404, 'NOT_FOUND');
    const t = await h.freshOrg();
    const s = await t.addMember('owner', { status: 'suspended' });
    await expectForbidden(await h.api.as(s.user, t.org.id).get(`tasks/${uuid0}`));
  });
});

describe('POST /projects/:id/tasks', () => {
  it('creates a task with a project-unique code, defaults, audit and outbox', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    expect(t).toMatchObject({
      code: `${p.code}-1`,
      number: 1,
      status: 'backlog',
      priority: 'normal',
      version: 1,
      parentId: null,
      readOnly: false,
      assignees: [],
      tags: [],
      customFields: {},
      acceptanceCriteria: [],
      subtasks: { total: 0, completed: 0 },
      checklist: { total: 0, done: 0 },
    });
    expect(t.project.code).toBe(p.code);
    expect(t.capabilities).toEqual({ update: true, assign: true, delete: true }); // pm() owns the project
    expect((await mkTask(p.id)).code).toBe(`${p.code}-2`);
    const rows = (await audit(A(), 'task.create')).filter((a) => a.resourceId === t.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('success');
    expect((await outbox(A(), 'task.created')).some((e) => e.resourceId === t.id)).toBe(true);
  });

  it('stores every field: dates, estimate, criteria, tags, checklist, people, phase, department', async () => {
    const p = await mkProject();
    const f = fa();
    const dept = f.department.id;
    const t = await mkTask(p.id, {
      title: 'Full',
      description: 'Body',
      status: 'todo',
      priority: 'urgent',
      departmentId: dept,
      phaseId: p.phases[0]!.id,
      assigneeMembershipIds: [f.memberships.employee.id],
      reviewerMembershipId: f.memberships.team_lead.id,
      approverMembershipId: f.memberships.project_manager.id,
      startDate: '2026-12-15',
      dueDate: '2026-12-20',
      estimateMinutes: 90,
      acceptanceCriteria: [{ text: 'Looks good' }, { text: 'Passes QA', done: true }],
      tags: ['Web', 'web', 'Copy'],
      checklist: ['Draft', 'Review'],
    });
    expect(t).toMatchObject({
      title: 'Full',
      description: 'Body',
      status: 'todo',
      priority: 'urgent',
      departmentId: dept,
      phaseId: p.phases[0]!.id,
      startDate: '2026-12-15',
      dueDate: '2026-12-20',
      estimateMinutes: 90,
      tags: ['Web', 'Copy'],
      checklist: { total: 2, done: 0 },
    });
    expect(t.assignees.map((a) => a.membershipId)).toEqual([f.memberships.employee.id]);
    expect(t.reviewer?.membershipId).toBe(f.memberships.team_lead.id);
    expect(t.approver?.membershipId).toBe(f.memberships.project_manager.id);
    expect(t.acceptanceCriteria.map((c) => [c.text, c.done])).toEqual([
      ['Looks good', false],
      ['Passes QA', true],
    ]);
    expect(t.acceptanceCriteria.every((c) => /^[0-9a-f-]{36}$/.test(c.id))).toBe(true);
    expect(t.checklistItems.map((c) => c.text)).toEqual(['Draft', 'Review']);
  });

  it('notifies new assignees (not the actor) through the outbox', async () => {
    const p = await mkProject();
    const f = fa();
    const t = await mkTask(p.id, {
      assigneeMembershipIds: [f.memberships.employee.id, f.memberships.project_manager.id],
    });
    const events = (await outbox(A(), 'notification.requested')).filter(
      (e) => e.resourceId === t.id,
    );
    expect(events).toHaveLength(1);
    const payload = events[0]!.payload as {
      eventType: string;
      link: string;
      recipients: { userId: string }[];
    };
    expect(payload.eventType).toBe('task.assigned');
    expect(payload.link).toBe(`/tasks/${t.id}`);
    expect(payload.recipients.map((r) => r.userId)).toEqual([f.users.employee.id]);
    // self-assignment raises nothing
    const own = await mkTask(p.id, { assigneeMembershipIds: [f.memberships.project_manager.id] });
    expect((await outbox(A(), 'notification.requested')).some((e) => e.resourceId === own.id)).toBe(
      false,
    );
  });

  it('refuses invalid bodies with 422 and field errors', async () => {
    const p = await mkProject();
    const bad: Record<string, unknown>[] = [
      { title: '   ' },
      { title: 'x'.repeat(301) },
      { title: 'x', status: 'completed' },
      { title: 'x', status: 'in_progress' },
      { title: 'x', priority: 'critical' },
      { title: 'x', startDate: '2026-12-20', dueDate: '2026-12-19' },
      { title: 'x', unknown: 1 },
      { title: 'x', estimateMinutes: -1 },
      { title: 'x', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
    ];
    for (const b of bad) {
      const res = await pm().post(`projects/${p.id}/tasks`, b);
      await expectErr(res, 422, 'VALIDATION_FAILED');
    }
  });

  it('refuses people who are not active project members and foreign references (422)', async () => {
    const p = await mkProject();
    const f = fa();
    // marketing manager is an org member but not in the project
    const outsider = await pm().post(`projects/${p.id}/tasks`, {
      title: 'x',
      assigneeMembershipIds: [f.memberships.marketing_manager.id],
    });
    expect((await expectErr(outsider, 422, 'REFERENCE_INVALID')).details?.field).toBe(
      'assigneeMembershipIds',
    );
    const foreign = await pm().post(`projects/${p.id}/tasks`, {
      title: 'x',
      reviewerMembershipId: h.fx.orgB.memberships.owner.id,
    });
    expect((await expectErr(foreign, 422, 'REFERENCE_INVALID')).details?.field).toBe(
      'reviewerMembershipId',
    );
    const dept = await pm().post(`projects/${p.id}/tasks`, {
      title: 'x',
      departmentId: h.fx.orgB.department.id,
    });
    expect((await expectErr(dept, 422, 'REFERENCE_INVALID')).details?.field).toBe('departmentId');
    const other = await mkProject();
    const phase = await pm().post(`projects/${p.id}/tasks`, {
      title: 'x',
      phaseId: other.phases[0]!.id,
    });
    expect((await expectErr(phase, 422, 'REFERENCE_INVALID')).details?.field).toBe('phaseId');
    const parent = await mkTask(other.id);
    const par = await pm().post(`projects/${p.id}/tasks`, { title: 'x', parentId: parent.id });
    expect((await expectErr(par, 422, 'REFERENCE_INVALID')).details?.field).toBe('parentId');
    const orgBTask = await (async () => {
      const bp = await mkProject({}, h.fx.orgB, false);
      return mkTask(bp.id, {}, h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id));
    })();
    const cross = await pm().post(`projects/${p.id}/tasks`, { title: 'x', parentId: orgBTask.id });
    await expectErr(cross, 422, 'REFERENCE_INVALID');
  });

  it('authorization: needs task.create, and task.assign to set people; project visibility applies', async () => {
    const p = await mkProject();
    const f = fa();
    // employee: member of the project but holds no task.create (guard: 403)
    await expectForbidden(await as('employee').post(`projects/${p.id}/tasks`, { title: 'x' }));
    // team lead: task.create yes
    expect(
      (await as('team_lead').post(`projects/${p.id}/tasks`, { title: 'by lead' })).status,
    ).toBe(201);
    // a team lead (org-level grant, task.create) who is not a member of a members-only project cannot see it: 404
    const hidden = await mkProject({}, fa(), false);
    await expectNotFound(await as('team_lead').post(`projects/${hidden.id}/tasks`, { title: 'x' }));
    // a marketing manager on the team creates and may assign (task.assign)
    const open = await mkProject({
      members: [
        { membershipId: f.memberships.employee.id, role: 'contributor' },
        { membershipId: f.memberships.marketing_manager.id, role: 'contributor' },
      ],
    });
    const res = await as('marketing_manager').post(`projects/${open.id}/tasks`, {
      title: 'x',
      assigneeMembershipIds: [f.memberships.employee.id],
    });
    expect(res.status, res.text).toBe(201);
    // client is not staff
    await expectForbidden(await as('client').post(`projects/${p.id}/tasks`, { title: 'x' }));
  });

  it('numbers concurrent creations without gaps or duplicates', async () => {
    const p = await mkProject();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        pm().post<Task>(`projects/${p.id}/tasks`, { title: `Parallel ${i}` }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => r.body.number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(new Set(results.map((r) => r.body.code)).size).toBe(12);
  });

  it('keeps numbering per project and never reuses a deleted task code', async () => {
    const p1 = await mkProject();
    const p2 = await mkProject();
    const a = await mkTask(p1.id);
    await mkTask(p2.id);
    expect((await mkTask(p2.id)).number).toBe(2);
    expect((await owner().delete(`tasks/${a.id}`, { query: { expectedVersion: 1 } })).status).toBe(
      204,
    );
    expect((await mkTask(p1.id)).number).toBe(2);
  });

  it('the database refuses a duplicate task code in a project', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await expect(
      withSystem(
        (tx) =>
          tx.task.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              number: 99,
              code: t.code,
              title: 'dup',
              createdByMembershipId: fa().memberships.owner.id,
            },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      ),
    ).rejects.toThrow(/Unique constraint|unique/i);
  });
});

describe('GET tasks', () => {
  it('returns the detail with checklist, subtasks and active custom field definitions', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id, { checklist: ['One'] });
    const kid = await mkTask(p.id, { parentId: t.id, title: 'Kid' });
    const got = await owner().get<Task>(`tasks/${t.id}`);
    expect(got.status).toBe(200);
    expect(got.body.checklistItems).toHaveLength(1);
    expect(got.body.subtaskList.map((s) => s.id)).toEqual([kid.id]);
    expect(got.body.subtasks).toEqual({ total: 1, completed: 0 });
    expect((await owner().get<Task>(`tasks/${kid.id}`)).body.parent).toMatchObject({
      id: t.id,
      code: t.code,
    });
  });

  it('lists with filters, search, cursor pagination and per-project scope', async () => {
    const p = await mkProject();
    const f = fa();
    const a = await mkTask(p.id, {
      title: 'Alpha landing',
      priority: 'high',
      tags: ['web'],
      assigneeMembershipIds: [f.memberships.employee.id],
    });
    const b = await mkTask(p.id, { title: 'Beta', status: 'todo', parentId: a.id });
    await mkTask(p.id, { title: 'Gamma' });
    const other = await mkProject();
    await mkTask(other.id, { title: 'Alpha elsewhere' });

    const all = await owner().get<Page<Task>>(`projects/${p.id}/tasks`);
    expect(all.body.items.map((x) => x.title)).toEqual(['Alpha landing', 'Beta', 'Gamma']);
    const q = (query: Record<string, string | number>) =>
      owner().get<Page<Task>>(`projects/${p.id}/tasks`, { query });
    expect((await q({ q: 'alpha' })).body.items.map((x) => x.id)).toEqual([a.id]);
    expect((await q({ q: a.code })).body.items.map((x) => x.id)).toEqual([a.id]);
    expect((await q({ status: 'todo' })).body.items.map((x) => x.id)).toEqual([b.id]);
    expect((await q({ priority: 'high' })).body.items.map((x) => x.id)).toEqual([a.id]);
    expect((await q({ tag: 'web' })).body.items.map((x) => x.id)).toEqual([a.id]);
    expect((await q({ parentId: a.id })).body.items.map((x) => x.id)).toEqual([b.id]);
    expect((await q({ parentId: 'none' })).body.items).toHaveLength(2);
    expect(
      (await q({ assigneeMembershipId: f.memberships.employee.id })).body.items.map((x) => x.id),
    ).toEqual([a.id]);
    await expectErr(await q({ status: 'weird' }), 422, 'VALIDATION_FAILED');
    const p1 = await q({ limit: 2 });
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).not.toBeNull();
    const p2 = await q({ limit: 2, cursor: p1.body.nextCursor! });
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(all.body.items[0]!.subtasks).toEqual({ total: 1, completed: 0 });
  });

  it('visibility: members of the project only', async () => {
    const p = await mkProject({}, fa(), false);
    const t = await mkTask(p.id);
    await expectNotFound(await as('employee').get(`tasks/${t.id}`));
    await expectNotFound(await as('employee').get(`projects/${p.id}/tasks`));
    const added = await owner().post(`projects/${p.id}/members`, {
      membershipId: fa().memberships.employee.id,
      role: 'contributor',
    });
    expect(added.status).toBe(201);
    expect((await as('employee').get(`tasks/${t.id}`)).status).toBe(200);
    await expectForbidden(await as('client').get(`tasks/${t.id}`));
  });
});

describe('PATCH /tasks/:id', () => {
  it('updates fields, bumps the version and audits', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const res = await pm().patch<Task>(`tasks/${t.id}`, {
      expectedVersion: 1,
      title: 'Renamed',
      description: 'Now with text',
      priority: 'high',
      startDate: '2026-12-15',
      dueDate: '2026-12-18',
      estimateMinutes: 30,
      tags: ['x', 'X', 'y'],
      acceptanceCriteria: [{ text: 'A' }],
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      title: 'Renamed',
      description: 'Now with text',
      priority: 'high',
      dueDate: '2026-12-18',
      estimateMinutes: 30,
      tags: ['x', 'y'],
      version: 2,
    });
    expect(res.body.updatedBy?.membershipId).toBe(fa().memberships.project_manager.id);
    expect((await audit(A(), 'task.update')).some((a) => a.resourceId === t.id)).toBe(true);
    // clearing
    const cleared = await pm().patch<Task>(`tasks/${t.id}`, {
      expectedVersion: 2,
      description: null,
      dueDate: null,
      startDate: null,
      estimateMinutes: null,
    });
    expect(cleared.body).toMatchObject({
      description: null,
      dueDate: null,
      estimateMinutes: null,
      version: 3,
    });
  });

  it('a stale expectedVersion is 409 with the context to refresh; nothing is written', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await pm().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'First writer' });
    const res = await owner().patch<Task>(`tasks/${t.id}`, {
      expectedVersion: 1,
      title: 'Second writer',
    });
    const e = await expectErr(res, 409, 'STALE_VERSION');
    expect(e.details).toMatchObject({ expectedVersion: 1, currentVersion: 2 });
    expect(e.details?.current).toMatchObject({ id: t.id, title: 'First writer', version: 2 });
    expect((e.details?.updatedBy as { membershipId: string }).membershipId).toBe(
      fa().memberships.project_manager.id,
    );
    expect(typeof e.details?.updatedAt).toBe('string');
    expect((await owner().get<Task>(`tasks/${t.id}`)).body.title).toBe('First writer');
  });

  it('two concurrent writers with the same version: exactly one wins', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const [a, b] = await Promise.all([
      pm().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'A' }),
      owner().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'B' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await owner().get<Task>(`tasks/${t.id}`)).body.version).toBe(2);
  });

  it('the database moves the version on every UPDATE, whoever makes it', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await withSystem(
      (tx) => tx.$executeRaw`UPDATE "tasks" SET "title" = 'raw' WHERE "id" = ${t.id}::uuid`,
      { db: h.systemDb, context: { orgId: A() } },
    );
    expect((await owner().get<Task>(`tasks/${t.id}`)).body).toMatchObject({
      title: 'raw',
      version: 2,
    });
    await expect(
      withSystem(
        (tx) => tx.$executeRaw`UPDATE "tasks" SET "code" = 'ZZ-1' WHERE "id" = ${t.id}::uuid`,
        {
          db: h.systemDb,
          context: { orgId: A() },
        },
      ),
    ).rejects.toThrow(/task_identity_immutable/);
  });

  it('refuses bad bodies: no expectedVersion, empty change, status, bad date order (422)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id, { startDate: '2026-12-15', dueDate: '2026-12-20' });
    for (const b of [
      { title: 'x' },
      { expectedVersion: 1 },
      { expectedVersion: 1, status: 'completed' },
      { expectedVersion: 1, version: 5, title: 'x' },
      { expectedVersion: 1, dueDate: '2026-12-10' },
    ]) {
      await expectErr(await pm().patch(`tasks/${t.id}`, b), 422, 'VALIDATION_FAILED');
    }
    // the dates check also covers a one-sided change against the stored date
    expect(
      err(await pm().patch(`tasks/${t.id}`, { expectedVersion: 1, startDate: '2026-12-25' })).code,
    ).toBe('VALIDATION_FAILED');
  });

  it('participants: an assignee edits their task but cannot reassign; others are refused', async () => {
    const p = await mkProject();
    const f = fa();
    const t = await mkTask(p.id, { assigneeMembershipIds: [f.memberships.employee.id] });
    const emp = as('employee');
    expect(t.capabilities.update).toBe(true);
    const mine = await emp.get<Task>(`tasks/${t.id}`);
    expect(mine.body.capabilities).toEqual({ update: true, assign: false, delete: false });
    expect(
      (await emp.patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'Employee edit' })).status,
    ).toBe(200);
    await expectForbidden(
      await emp.patch(`tasks/${t.id}`, { expectedVersion: 2, assigneeMembershipIds: [] }),
    );
    const notMine = await mkTask(p.id);
    expect((await emp.get<Task>(`tasks/${notMine.id}`)).body.capabilities.update).toBe(false);
    await expectForbidden(
      await emp.patch(`tasks/${notMine.id}`, { expectedVersion: 1, title: 'nope' }),
    );
    await expectForbidden(await emp.post(`tasks/${notMine.id}/checklist`, { text: 'nope' }));
    // the creator is a participant too
    const lead = as('team_lead');
    const leadTask = await mkTask(p.id, {}, lead);
    expect(
      (await lead.patch(`tasks/${leadTask.id}`, { expectedVersion: 1, title: 'mine' })).status,
    ).toBe(200);
  });

  it('changes assignees (diff), notifies only the new ones and bumps the version', async () => {
    const p = await mkProject();
    const f = fa();
    const t = await mkTask(p.id, { assigneeMembershipIds: [f.memberships.employee.id] });
    const res = await pm().patch<Task>(`tasks/${t.id}`, {
      expectedVersion: 1,
      assigneeMembershipIds: [f.memberships.team_lead.id],
      reviewerMembershipId: f.memberships.team_lead.id,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.assignees.map((a) => a.membershipId)).toEqual([f.memberships.team_lead.id]);
    expect(res.body.version).toBe(2);
    const notes = (await outbox(A(), 'notification.requested')).filter(
      (e) => e.resourceId === t.id,
    );
    expect(notes).toHaveLength(2);
    expect(
      (notes[1]!.payload as { recipients: { userId: string }[] }).recipients.map((r) => r.userId),
    ).toEqual([f.users.team_lead.id]);
    // same set again changes nothing about assignees and sends nothing new
    await pm().patch(`tasks/${t.id}`, {
      expectedVersion: 2,
      assigneeMembershipIds: [f.memberships.team_lead.id],
    });
    expect(
      (await outbox(A(), 'notification.requested')).filter((e) => e.resourceId === t.id),
    ).toHaveLength(2);
    await expectErr(
      await pm().patch(`tasks/${t.id}`, {
        expectedVersion: 3,
        assigneeMembershipIds: [f.memberships.marketing_manager.id],
      }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('unknown and deleted tasks are 404', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await expectNotFound(await pm().patch(`tasks/${uuid0}`, { expectedVersion: 1, title: 'x' }));
    await owner().delete(`tasks/${t.id}`, { query: { expectedVersion: 1 } });
    await expectNotFound(await pm().patch(`tasks/${t.id}`, { expectedVersion: 2, title: 'x' }));
    await expectNotFound(await pm().get(`tasks/${t.id}`));
  });
});

describe('subtasks and the parent link', () => {
  it('links a subtask, counts it on the parent and lets the parent move to none', async () => {
    const p = await mkProject();
    const parent = await mkTask(p.id, { title: 'Parent' });
    const kid = await mkTask(p.id, { title: 'Kid', parentId: parent.id });
    expect(kid.parentId).toBe(parent.id);
    expect((await owner().get<Task>(`tasks/${parent.id}`)).body.subtasks).toEqual({
      total: 1,
      completed: 0,
    });
    const detached = await pm().patch<Task>(`tasks/${kid.id}`, {
      expectedVersion: 1,
      parentId: null,
    });
    expect(detached.body.parentId).toBeNull();
    expect((await owner().get<Task>(`tasks/${parent.id}`)).body.subtasks.total).toBe(0);
  });

  it('rejects a task as its own parent and any cycle (API, 422 TASK_PARENT_CYCLE)', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id);
    const b = await mkTask(p.id, { parentId: a.id });
    const c = await mkTask(p.id, { parentId: b.id });
    await expectErr(
      await pm().patch(`tasks/${a.id}`, { expectedVersion: 1, parentId: a.id }),
      422,
      'TASK_PARENT_CYCLE',
    );
    await expectErr(
      await pm().patch(`tasks/${a.id}`, { expectedVersion: 1, parentId: b.id }),
      422,
      'TASK_PARENT_CYCLE',
    );
    await expectErr(
      await pm().patch(`tasks/${a.id}`, { expectedVersion: 1, parentId: c.id }),
      422,
      'TASK_PARENT_CYCLE',
    );
    expect((await owner().get<Task>(`tasks/${a.id}`)).body.parentId).toBeNull();
    // moving a branch somewhere legal still works
    const d = await mkTask(p.id);
    expect((await pm().patch(`tasks/${c.id}`, { expectedVersion: 1, parentId: d.id })).status).toBe(
      200,
    );
  });

  it('the database itself rejects self-parents, cycles, foreign-project and deleted parents', async () => {
    const p = await mkProject();
    const other = await mkProject();
    const a = await mkTask(p.id);
    const b = await mkTask(p.id, { parentId: a.id });
    const foreign = await mkTask(other.id);
    const raw = (sql: string, ...v: string[]) =>
      withSystem((tx) => tx.$executeRawUnsafe(sql, ...v), {
        db: h.systemDb,
        context: { orgId: A() },
      });
    await expect(raw(`UPDATE tasks SET parent_id = id WHERE id = $1::uuid`, a.id)).rejects.toThrow(
      /tasks_not_own_parent|task_parent_cycle/,
    );
    await expect(
      raw(`UPDATE tasks SET parent_id = $2::uuid WHERE id = $1::uuid`, a.id, b.id),
    ).rejects.toThrow(/task_parent_cycle/);
    await expect(
      raw(`UPDATE tasks SET parent_id = $2::uuid WHERE id = $1::uuid`, a.id, foreign.id),
    ).rejects.toThrow(/foreign key|violates/i);
    await raw(`UPDATE tasks SET deleted_at = now() WHERE id = $1::uuid`, foreign.id);
    const c = await mkTask(other.id);
    await expect(
      raw(`UPDATE tasks SET parent_id = $2::uuid WHERE id = $1::uuid`, c.id, foreign.id),
    ).rejects.toThrow(/task_parent_missing/);
  });

  it('concurrent opposite moves cannot both succeed (no cycle ever commits)', async () => {
    const p = await mkProject();
    for (let round = 0; round < 3; round++) {
      const x = await mkTask(p.id);
      const y = await mkTask(p.id);
      const [r1, r2] = await Promise.all([
        pm().patch(`tasks/${x.id}`, { expectedVersion: 1, parentId: y.id }),
        owner().patch(`tasks/${y.id}`, { expectedVersion: 1, parentId: x.id }),
      ]);
      expect([r1.status, r2.status].sort(), `${r1.text} ${r2.text}`).toEqual([200, 422]);
      const failed = r1.status === 422 ? r1 : r2;
      expect(err(failed).code).toBe('TASK_PARENT_CYCLE');
      const rows = await withSystem(
        (tx) =>
          tx.task.findMany({
            where: { id: { in: [x.id, y.id] } },
            select: { id: true, parentId: true },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      );
      expect(rows.filter((r) => r.parentId !== null)).toHaveLength(1);
    }
  });

  it('deleting a task deletes its subtasks; the codes stay reserved', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id);
    const b = await mkTask(p.id, { parentId: a.id });
    const c = await mkTask(p.id, { parentId: b.id });
    expect((await owner().delete(`tasks/${a.id}`, { query: { expectedVersion: 1 } })).status).toBe(
      204,
    );
    await expectNotFound(await owner().get(`tasks/${b.id}`));
    await expectNotFound(await owner().get(`tasks/${c.id}`));
    expect((await owner().get<Page<Task>>(`projects/${p.id}/tasks`)).body.items).toHaveLength(0);
    expect(
      (await audit(A(), 'task.delete')).find((r) => r.resourceId === a.id)?.summary,
    ).toMatchObject({ subtasksDeleted: 2 });
  });
});

describe('DELETE /tasks/:id', () => {
  it('is for the people who run the project: its managers and organization owners, not the assignee', async () => {
    const p = await mkProject();
    const f = fa();
    const query = { expectedVersion: 1 };
    const t = await mkTask(p.id, { assigneeMembershipIds: [f.memberships.employee.id] });
    await expectForbidden(await as('employee').delete(`tasks/${t.id}`, { query }));
    expect((await as('employee').get<Task>(`tasks/${t.id}`)).body.capabilities.delete).toBe(false);
    expect((await pm().delete(`tasks/${t.id}`, { query })).status).toBe(204);
    await expectNotFound(await owner().get(`tasks/${t.id}`));

    // Whoever becomes a manager of the project may too, whatever their role in the organization is.
    const other = await mkTask(p.id);
    await owner().post(`projects/${p.id}/members`, {
      membershipId: f.memberships.executive.id,
      role: 'manager',
    });
    expect((await as('executive').get<Task>(`tasks/${other.id}`)).body.capabilities).toEqual({
      update: true,
      assign: true,
      delete: true,
    });
    expect((await as('executive').delete(`tasks/${other.id}`, { query })).status).toBe(204);
  });

  it('refuses a member who does not run the project (403), needs the current version (409) and an expectedVersion (422)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await expectForbidden(
      await as('team_lead').delete(`tasks/${t.id}`, { query: { expectedVersion: 1 } }),
    );
    await expectErr(await owner().delete(`tasks/${t.id}`), 422, 'VALIDATION_FAILED');
    await pm().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'bump' });
    const stale = await owner().delete(`tasks/${t.id}`, { query: { expectedVersion: 1 } });
    await expectErr(stale, 409, 'STALE_VERSION');
    expect((await owner().get<Task>(`tasks/${t.id}`)).status).toBe(200);
    expect((await owner().delete(`tasks/${t.id}`, { query: { expectedVersion: 2 } })).status).toBe(
      204,
    );
    await expectNotFound(await owner().delete(`tasks/${t.id}`, { query: { expectedVersion: 3 } }));
  });
});

describe('checklist', () => {
  it('adds, checks, edits, reorders and removes items without moving the task version', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const api = pm();
    const add = async (text: string) =>
      (
        await api.post<{ id: string; position: number; done: boolean }>(`tasks/${t.id}/checklist`, {
          text,
        })
      ).body;
    const one = await add('One');
    const two = await add('Two');
    const three = await add('Three');
    expect([one.position, two.position, three.position]).toEqual([0, 1, 2]);
    const done = await api.patch<{ done: boolean; doneAt: string }>(
      `tasks/${t.id}/checklist/${one.id}`,
      { done: true },
    );
    expect(done.body.done).toBe(true);
    expect(done.body.doneAt).not.toBeNull();
    expect((await api.patch(`tasks/${t.id}/checklist/${one.id}`, { done: false })).status).toBe(
      200,
    );
    await api.patch(`tasks/${t.id}/checklist/${three.id}`, { position: 0, text: 'Three!' });
    const list = await api.get<{ items: { text: string; position: number }[] }>(
      `tasks/${t.id}/checklist`,
    );
    expect(list.body.items.map((i) => [i.text, i.position])).toEqual([
      ['Three!', 0],
      ['One', 1],
      ['Two', 2],
    ]);
    expect((await api.delete(`tasks/${t.id}/checklist/${one.id}`)).status).toBe(204);
    expect(
      (await api.get<{ items: { position: number }[] }>(`tasks/${t.id}/checklist`)).body.items.map(
        (i) => i.position,
      ),
    ).toEqual([0, 1]);
    const detail = (await api.get<Task>(`tasks/${t.id}`)).body;
    expect(detail.version).toBe(1);
    expect(detail.checklist).toEqual({ total: 2, done: 0 });
    expect((await audit(A(), 'task.checklist.add')).length).toBeGreaterThanOrEqual(3);
  });

  it('refuses blank text, unknown items, items of another task, and more than 100 items', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const u = await mkTask(p.id);
    const item = (await pm().post<{ id: string }>(`tasks/${u.id}/checklist`, { text: 'x' })).body;
    await expectErr(
      await pm().post(`tasks/${t.id}/checklist`, { text: '  ' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().patch(`tasks/${t.id}/checklist/${item.id}`, { done: true }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await pm().delete(`tasks/${t.id}/checklist/${item.id}`), 404, 'NOT_FOUND');
    await expectErr(
      await pm().patch(`tasks/${t.id}/checklist/${uuid0}`, {}),
      422,
      'VALIDATION_FAILED',
    );
    const full = await mkTask(p.id, { checklist: Array.from({ length: 100 }, (_, i) => `i${i}`) });
    await expectErr(
      await pm().post(`tasks/${full.id}/checklist`, { text: 'one more' }),
      422,
      'CHECKLIST_FULL',
    );
  });
});

describe('custom fields', () => {
  it('defines typed fields (project.update), lists them and validates task values', async () => {
    const p = await mkProject();
    await expectForbidden(
      await as('team_lead').post(`projects/${p.id}/custom-fields`, {
        key: 'k',
        label: 'K',
        type: 'text',
      }),
    );
    const def = (body: Record<string, unknown>) =>
      pm().post<{ id: string; key: string }>(`projects/${p.id}/custom-fields`, body);
    const budget = await def({
      key: 'estimate_usd',
      label: 'Estimate',
      labelAr: 'تقدير',
      type: 'number',
      required: true,
    });
    expect(budget.status, budget.text).toBe(201);
    await def({
      key: 'tier',
      label: 'Tier',
      type: 'select',
      options: [
        { value: 'gold', label: 'Gold' },
        { value: 'silver', label: 'Silver' },
      ],
    });
    await def({ key: 'go_live', label: 'Go live', type: 'date' });
    await def({ key: 'billable', label: 'Billable', type: 'boolean' });
    await def({ key: 'note', label: 'Note', type: 'text' });
    const list = await owner().get<{ items: { key: string; type: string }[] }>(
      `projects/${p.id}/custom-fields`,
    );
    expect(list.body.items.map((i) => i.key)).toEqual([
      'estimate_usd',
      'tier',
      'go_live',
      'billable',
      'note',
    ]);

    // required field missing on create
    const missing = await pm().post(`projects/${p.id}/tasks`, { title: 'x' });
    const e = await expectErr(missing, 422, 'VALIDATION_FAILED');
    expect((e.details?.fields as Record<string, string[]>)['customFields.estimate_usd']).toEqual([
      'required',
    ]);

    const good = await pm().post<Task>(`projects/${p.id}/tasks`, {
      title: 'typed',
      customFields: {
        estimate_usd: 1500.5,
        tier: 'gold',
        go_live: '2027-01-15',
        billable: true,
        note: '  hi ',
      },
    });
    expect(good.status, good.text).toBe(201);
    expect(good.body.customFields).toEqual({
      estimate_usd: 1500.5,
      tier: 'gold',
      go_live: '2027-01-15',
      billable: true,
      note: 'hi',
    });
    expect(good.body.customFieldDefinitions.map((d) => d.key)).toHaveLength(5);

    // every wrong type or value is a per-field 422
    for (const [key, value] of [
      ['estimate_usd', '12'],
      ['estimate_usd', null],
      ['tier', 'bronze'],
      ['go_live', '15/01/2027'],
      ['billable', 'yes'],
      ['note', 5],
      ['unknown_field', 1],
    ] as const) {
      const res = await pm().patch(`tasks/${good.body.id}`, {
        expectedVersion: good.body.version,
        customFields: { [key]: value },
      });
      const err2 = await expectErr(res, 422, 'VALIDATION_FAILED');
      expect(Object.keys((err2.details?.fields ?? {}) as object)).toEqual([`customFields.${key}`]);
    }
    // merge patch: null removes, others stay
    const patched = await pm().patch<Task>(`tasks/${good.body.id}`, {
      expectedVersion: 1,
      customFields: { tier: null, note: 'new' },
    });
    expect(patched.body.customFields).toEqual({
      estimate_usd: 1500.5,
      go_live: '2027-01-15',
      billable: true,
      note: 'new',
    });
  });

  it('enforces key shape, unique keys (409), immutable key/type, option rules and archiving', async () => {
    const p = await mkProject();
    const mk = (b: Record<string, unknown>) =>
      pm().post<{ id: string }>(`projects/${p.id}/custom-fields`, b);
    await expectErr(
      await mk({ key: 'Bad-Key', label: 'x', type: 'text' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await mk({ key: 'sel', label: 'x', type: 'select' }), 422, 'VALIDATION_FAILED');
    await expectErr(
      await mk({ key: 'txt', label: 'x', type: 'text', options: [{ value: 'a', label: 'A' }] }),
      422,
      'VALIDATION_FAILED',
    );
    const f = await mk({ key: 'dup', label: 'Dup', type: 'text' });
    expect(f.status).toBe(201);
    await expectErr(
      await mk({ key: 'dup', label: 'Again', type: 'number' }),
      409,
      'CUSTOM_FIELD_KEY_TAKEN',
    );
    const patch = (b: Record<string, unknown>) =>
      pm().patch<{ archived: boolean; label: string }>(
        `projects/${p.id}/custom-fields/${f.body.id}`,
        b,
      );
    await expectErr(await patch({ key: 'other' }), 422, 'VALIDATION_FAILED');
    await expectErr(await patch({ type: 'number' }), 422, 'VALIDATION_FAILED');
    await expectErr(
      await patch({ options: [{ value: 'a', label: 'A' }] }),
      422,
      'VALIDATION_FAILED',
    );
    expect((await patch({ label: 'Renamed' })).body.label).toBe('Renamed');
    await expectNotFound(
      await pm().patch(`projects/${p.id}/custom-fields/${uuid0}`, { label: 'x' }),
    );

    // archived definitions leave the form and are not validated, stored values stay
    const task = await mkTask(p.id, { customFields: { dup: 'kept' } });
    expect((await patch({ archived: true })).body.archived).toBe(true);
    const after = await pm().patch<Task>(`tasks/${task.id}`, {
      expectedVersion: 1,
      title: 'still fine',
    });
    expect(after.body.customFields).toEqual({ dup: 'kept' });
    expect(after.body.customFieldDefinitions).toEqual([]);
    await expectErr(
      await pm().patch(`tasks/${task.id}`, { expectedVersion: 2, customFields: { dup: 'x' } }),
      422,
      'VALIDATION_FAILED',
    );
    expect(
      (
        await owner().get<{ items: unknown[] }>(`projects/${p.id}/custom-fields`, {
          query: { includeArchived: 'true' },
        })
      ).body.items,
    ).toHaveLength(1);
  });

  it('limits a project to 50 fields', async () => {
    const p = await mkProject();
    const rows = Array.from({ length: 50 }, (_, i) => ({ k: `f${i}` }));
    for (const r of rows) {
      await withSystem(
        (tx) =>
          tx.customFieldDefinition.create({
            data: { organizationId: A(), projectId: p.id, key: r.k, label: r.k, type: 'text' },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      );
    }
    await expectErr(
      await pm().post(`projects/${p.id}/custom-fields`, { key: 'f50', label: 'x', type: 'text' }),
      422,
      'CUSTOM_FIELD_LIMIT',
    );
  });
});

describe('archived projects are read-only', () => {
  it('refuses every task write (409 PROJECT_ARCHIVED) while reads keep working; restore reopens', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id, { checklist: ['a'] });
    const item = (await owner().get<Task>(`tasks/${t.id}`)).body.checklistItems[0]!;
    expect((await owner().post(`projects/${p.id}/transitions`, { to: 'archived' })).status).toBe(
      200,
    );
    const archived = 'PROJECT_ARCHIVED';
    await expectErr(await pm().post(`projects/${p.id}/tasks`, { title: 'late' }), 409, archived);
    await expectErr(
      await pm().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'late' }),
      409,
      archived,
    );
    await expectErr(
      await owner().delete(`tasks/${t.id}`, { query: { expectedVersion: 1 } }),
      409,
      archived,
    );
    await expectErr(await pm().post(`tasks/${t.id}/checklist`, { text: 'late' }), 409, archived);
    await expectErr(
      await pm().patch(`tasks/${t.id}/checklist/${item.id}`, { done: true }),
      409,
      archived,
    );
    await expectErr(await pm().delete(`tasks/${t.id}/checklist/${item.id}`), 409, archived);
    await expectErr(
      await pm().post(`projects/${p.id}/custom-fields`, { key: 'k', label: 'k', type: 'text' }),
      409,
      archived,
    );
    const read = await owner().get<Task>(`tasks/${t.id}`);
    expect(read.body.readOnly).toBe(true);
    expect((await owner().get<Page<Task>>(`projects/${p.id}/tasks`)).body.items[0]?.readOnly).toBe(
      true,
    );

    // the database enforces it too, even for a writer that skips the API
    const raw = (sql: string) =>
      withSystem((tx) => tx.$executeRawUnsafe(sql), { db: h.systemDb, context: { orgId: A() } });
    await expect(raw(`UPDATE tasks SET title = 'sneaky' WHERE id = '${t.id}'`)).rejects.toThrow(
      /archived and read-only/,
    );
    await expect(
      raw(`UPDATE task_checklist_items SET done = true WHERE id = '${item.id}'`),
    ).rejects.toThrow(/archived and read-only/);
    await expect(
      withSystem(
        (tx) =>
          tx.task.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              number: 77,
              code: `${p.code}-77`,
              title: 's',
              createdByMembershipId: fa().memberships.owner.id,
            },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      ),
    ).rejects.toThrow(/archived and read-only/);

    expect((await owner().post(`projects/${p.id}/transitions`, { to: 'active' })).status).toBe(200);
    expect(
      (await pm().patch(`tasks/${t.id}`, { expectedVersion: 1, title: 'restored' })).status,
    ).toBe(200);
  });
});

describe('project progress follows the tasks', () => {
  it('counts completed leaf tasks over eligible leaf tasks (cancelled and parents excluded)', async () => {
    const p = await mkProject();
    const get = async () => (await owner().get<Project>(`projects/${p.id}`)).body.progress;
    expect(await get()).toEqual({ completed: 0, eligible: 0, ratio: null });
    const parent = await mkTask(p.id);
    const k1 = await mkTask(p.id, { parentId: parent.id });
    const k2 = await mkTask(p.id, { parentId: parent.id });
    const solo = await mkTask(p.id);
    const cancelled = await mkTask(p.id);
    expect(await get()).toEqual({ completed: 0, eligible: 4, ratio: 0 });
    const setStatus = (id: string, status: string) =>
      withSystem(
        (tx) => tx.$executeRawUnsafe(`UPDATE tasks SET status = '${status}' WHERE id = '${id}'`),
        {
          db: h.systemDb,
          context: { orgId: A() },
        },
      );
    await setStatus(k1.id, 'completed');
    await setStatus(cancelled.id, 'cancelled');
    expect(await get()).toEqual({ completed: 1, eligible: 3, ratio: 1 / 3 });
    await setStatus(k2.id, 'completed');
    await setStatus(solo.id, 'completed');
    expect(await get()).toEqual({ completed: 3, eligible: 3, ratio: 1 });
    await owner().delete(`tasks/${solo.id}`, { query: { expectedVersion: 2 } });
    expect(await get()).toEqual({ completed: 2, eligible: 2, ratio: 1 });
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const bOwner = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    const bp = await mkProject({}, h.fx.orgB, false);
    const t = await mkTask(bp.id, { checklist: ['x'] }, bOwner);
    const item = t.checklistItems[0]!;
    const field = await bOwner.post<{ id: string }>(`projects/${bp.id}/custom-fields`, {
      key: 'k',
      label: 'K',
      type: 'text',
    });
    const orgB = h.fx.orgB.id;
    resources = [
      { name: 'task', orgId: orgB, path: `tasks/${t.id}` },
      {
        name: 'task update',
        orgId: orgB,
        path: `tasks/${t.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, title: 'x' },
      },
      {
        name: 'task delete',
        orgId: orgB,
        path: `tasks/${t.id}?expectedVersion=1`,
        method: 'DELETE',
      },
      { name: 'project tasks', orgId: orgB, path: `projects/${bp.id}/tasks` },
      {
        name: 'task create',
        orgId: orgB,
        path: `projects/${bp.id}/tasks`,
        method: 'POST',
        body: { title: 'x' },
      },
      { name: 'checklist', orgId: orgB, path: `tasks/${t.id}/checklist` },
      {
        name: 'checklist add',
        orgId: orgB,
        path: `tasks/${t.id}/checklist`,
        method: 'POST',
        body: { text: 'x' },
      },
      {
        name: 'checklist item',
        orgId: orgB,
        path: `tasks/${t.id}/checklist/${item.id}`,
        method: 'PATCH',
        body: { done: true },
      },
      { name: 'custom fields', orgId: orgB, path: `projects/${bp.id}/custom-fields` },
      {
        name: 'custom field update',
        orgId: orgB,
        path: `projects/${bp.id}/custom-fields/${field.body.id}`,
        method: 'PATCH',
        body: { label: 'x' },
      },
    ];
  });

  it('org A actors can neither see nor change org B tasks, checklists or fields', async () => {
    // The owner holds every permission, so each request reaches the lookup; a role without the permission is
    // refused earlier (403), which is covered by the authorization tests. Readers are checked on the GET routes.
    const owners = [{ name: 'ownerA', user: fa().users.owner, orgId: A() }];
    const readers = [{ name: 'pmA', user: fa().users.project_manager, orgId: A() }];
    const reads = resources.filter((r) => (r.method ?? 'GET') === 'GET');
    let n = 0;
    for (const c of [
      ...crossTenantMatrix(resources, owners),
      ...crossTenantMatrix(reads, readers),
    ]) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe((resources.length + reads.length) * 2);
  });

  it('row level security hides tasks from another tenant context, even to a raw query', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.task.findMany({ where: { id: t.id } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const seenAll = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.task.count(),
      { db: h.db },
    );
    const mine = await withTenant(A(), fa().users.owner.id, (tx) => tx.task.count(), { db: h.db });
    expect(mine).toBeGreaterThan(seenAll);
    // a write for another organization is refused by the policy
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) =>
          tx.task.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              number: 5000,
              code: `${p.code}-5000`,
              title: 'x',
              createdByMembershipId: fa().memberships.owner.id,
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});
