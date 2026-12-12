import 'reflect-metadata';
import { withSystem, withTenant, type Tx } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type ActingClient,
  type MatrixResource,
} from '@plan/testing';
import { findDependencyPath } from '@plan/validation';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../../testing/org-access-harness.js';

// Task 2.4: dependencies and the timeline against the real module stack and a real PostgreSQL (RLS and triggers
// enforced), including the concurrent cycle races.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
const err = (res: { body: unknown }): ErrBody['error'] => (res.body as ErrBody).error;
async function expectErr(
  res: { status: number; body: unknown; text: string },
  status: number,
  code: string,
): Promise<ErrBody['error']> {
  expect(res.status, res.text).toBe(status);
  expect(err(res).code, res.text).toBe(code);
  return err(res);
}

interface Task {
  id: string;
  code: string;
  version: number;
}
interface Project {
  id: string;
  code: string;
}
interface Violation {
  overlapDays: number;
  predecessorDueDate: string;
  successorStartDate: string;
}
interface Dep {
  id: string;
  projectId: string;
  predecessorId: string;
  successorId: string;
  type: string;
  violation: Violation | null;
}
interface TaskDeps {
  taskId: string;
  predecessors: { id: string; task: { id: string; code: string }; violation: Violation | null }[];
  successors: { id: string; task: { id: string; code: string }; violation: Violation | null }[];
  startsTooEarly: boolean;
  blocksViolatingTasks: boolean;
  readOnly: boolean;
  canManage: boolean;
}
interface Timeline {
  projectId: string;
  range: { start: string; end: string } | null;
  tasks: {
    id: string;
    code: string;
    startDate: string | null;
    dueDate: string | null;
    scheduled: boolean;
    scheduleViolation: boolean;
  }[];
  unscheduled: string[];
  milestones: { id: string; name: string; dueDate: string }[];
  dependencies: Dep[];
  violations: (Violation & { dependencyId: string; predecessorId: string; successorId: string })[];
  truncated: boolean;
  readOnly: boolean;
  canManage: boolean;
}

let seq = 0;
const code = (): string =>
  `D${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);
const uuid0 = '00000000-0000-4000-8000-000000000000';
const A = (): string => h.fx.orgA.id;
const fa = () => h.fx.orgA;
const as = (role: string, org = h.fx.orgA): ActingClient =>
  h.api.as(org.users[role as keyof typeof org.users], org.id);
const owner = (): ActingClient => as('owner');
const pm = (): ActingClient => as('project_manager');

async function mkProject(org = h.fx.orgA): Promise<Project> {
  const res = await h.api.as(org.users.owner, org.id).post<Project>('projects', {
    title: 'Timeline project',
    code: code(),
    ownerMembershipId: org.memberships.project_manager.id,
    startDate: '2026-12-01',
    targetDate: '2027-06-30',
    members: [
      { membershipId: org.memberships.employee.id, role: 'contributor' },
      { membershipId: org.memberships.team_lead.id, role: 'reviewer' },
    ],
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function mkTask(
  projectId: string,
  over: Record<string, unknown> = {},
  api: ActingClient = pm(),
): Promise<Task> {
  const res = await api.post<Task>(`projects/${projectId}/tasks`, { title: 'Task', ...over });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
/** `pred` blocks `succ`. */
const link = (succ: Task | string, pred: Task | string, api: ActingClient = pm()) =>
  api.post<Dep>(`tasks/${typeof succ === 'string' ? succ : succ.id}/dependencies`, {
    predecessorId: typeof pred === 'string' ? pred : pred.id,
  });
async function mustLink(succ: Task, pred: Task): Promise<Dep> {
  const res = await link(succ, pred);
  expect(res.status, res.text).toBe(201);
  return res.body;
}
/** A project with `n` unscheduled tasks. */
async function mkTasks(n: number): Promise<{ p: Project; t: Task[] }> {
  const p = await mkProject();
  const t: Task[] = [];
  for (let i = 0; i < n; i++) t.push(await mkTask(p.id, { title: `T${i}` }));
  return { p, t };
}
const rawSystem = <T>(fn: (tx: Tx) => Promise<T>, orgId = A()) =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });
const edges = (projectId: string, orgId = A()) =>
  rawSystem(
    (tx) => tx.taskDependency.findMany({ where: { organizationId: orgId, projectId } }),
    orgId,
  );
const audit = (operation: string) =>
  rawSystem((tx) => tx.auditLog.findMany({ where: { operation } }));
async function expectAcyclic(projectId: string): Promise<void> {
  const all = await edges(projectId);
  for (const e of all) {
    expect(
      findDependencyPath(all, e.successorId, e.predecessorId),
      `edge ${e.predecessorId} -> ${e.successorId} sits on a cycle`,
    ).toBeNull();
  }
}

describe('401 / 400 / 404 / validation', () => {
  const routes: [string, string][] = [
    ['GET', `tasks/${uuid0}/dependencies`],
    ['POST', `tasks/${uuid0}/dependencies`],
    ['DELETE', `tasks/${uuid0}/dependencies/${uuid0}`],
    ['GET', `projects/${uuid0}/timeline`],
  ];
  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(A())
      .request(method, path, { body: method === 'POST' ? {} : undefined });
    await expectUnauthorized(res);
  });

  it('malformed ids are 400 INVALID_ID', async () => {
    const o = owner();
    await expectErr(await o.get('tasks/nope/dependencies'), 400, 'INVALID_ID');
    await expectErr(
      await o.post('tasks/nope/dependencies', { predecessorId: uuid0 }),
      400,
      'INVALID_ID',
    );
    await expectErr(await o.delete(`tasks/${uuid0}/dependencies/nope`), 400, 'INVALID_ID');
    await expectErr(await o.delete(`tasks/nope/dependencies/${uuid0}`), 400, 'INVALID_ID');
    await expectErr(await o.get('projects/nope/timeline'), 400, 'INVALID_ID');
  });

  it('unknown ids are 404', async () => {
    const o = owner();
    await expectErr(await o.get(`tasks/${uuid0}/dependencies`), 404, 'NOT_FOUND');
    await expectErr(
      await o.post(`tasks/${uuid0}/dependencies`, { predecessorId: uuid0 }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await o.delete(`tasks/${uuid0}/dependencies/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`projects/${uuid0}/timeline`), 404, 'NOT_FOUND');
    const { t } = await mkTasks(1);
    await expectErr(await o.delete(`tasks/${t[0]!.id}/dependencies/${uuid0}`), 404, 'NOT_FOUND');
  });

  it('a malformed body is 422 VALIDATION_FAILED', async () => {
    const { t } = await mkTasks(1);
    for (const body of [
      {},
      { predecessorId: 'nope' },
      { predecessorId: uuid0, type: 'start_to_start' },
      { predecessorId: uuid0, lag: 2 },
    ]) {
      await expectErr(
        await pm().post(`tasks/${t[0]!.id}/dependencies`, body),
        422,
        'VALIDATION_FAILED',
      );
    }
  });
});

describe('adding and listing links', () => {
  it('stores a link, records audit and lists it from both ends', async () => {
    const { p, t } = await mkTasks(2);
    const [a, b] = t as [Task, Task];
    const dep = await mustLink(b, a);
    expect(dep).toMatchObject({
      projectId: p.id,
      predecessorId: a.id,
      successorId: b.id,
      type: 'finish_to_start',
      violation: null,
    });
    const rows = (await audit('task.dependency.add')).filter((r) => r.resourceId === b.id);
    expect(rows).toHaveLength(1);

    const forB = (await pm().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body;
    expect(forB.predecessors.map((x) => x.task.code)).toEqual([a.code]);
    expect(forB.successors).toEqual([]);
    expect(forB.canManage).toBe(true);
    expect(forB.readOnly).toBe(false);
    const forA = (await pm().get<TaskDeps>(`tasks/${a.id}/dependencies`)).body;
    expect(forA.successors.map((x) => x.task.code)).toEqual([b.code]);
    expect(forA.predecessors).toEqual([]);
  });

  it('flags a schedule violation when the successor starts before the predecessor is due', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { startDate: '2026-12-14', dueDate: '2026-12-20' });
    const b = await mkTask(p.id, { startDate: '2026-12-18', dueDate: '2026-12-30' });
    const dep = await mustLink(b, a);
    expect(dep.violation).toEqual({
      overlapDays: 2,
      predecessorDueDate: '2026-12-20',
      successorStartDate: '2026-12-18',
    });
    const forB = (await pm().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body;
    expect(forB.startsTooEarly).toBe(true);
    expect(forB.blocksViolatingTasks).toBe(false);
    expect(forB.predecessors[0]?.violation?.overlapDays).toBe(2);
    const forA = (await pm().get<TaskDeps>(`tasks/${a.id}/dependencies`)).body;
    expect(forA.startsTooEarly).toBe(false);
    expect(forA.blocksViolatingTasks).toBe(true);
  });

  it('starting on the due day is fine, and the flag follows the dates when they change', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { startDate: '2026-12-14', dueDate: '2026-12-20' });
    const b = await mkTask(p.id, { startDate: '2026-12-20', dueDate: '2026-12-30' });
    expect((await mustLink(b, a)).violation).toBeNull();
    const moved = await pm().patch(`tasks/${b.id}`, {
      expectedVersion: 1,
      startDate: '2026-12-19',
    });
    expect(moved.status, moved.text).toBe(200);
    expect((await pm().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body.startsTooEarly).toBe(true);
    const fixed = await pm().patch(`tasks/${b.id}`, {
      expectedVersion: 2,
      startDate: '2026-12-21',
    });
    expect(fixed.status, fixed.text).toBe(200);
    expect((await pm().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body.startsTooEarly).toBe(
      false,
    );
  });

  it('a missing date is never a violation', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { startDate: '2026-12-14' });
    const b = await mkTask(p.id, { dueDate: '2026-12-10' });
    expect((await mustLink(b, a)).violation).toBeNull();
    expect((await pm().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body.startsTooEarly).toBe(
      false,
    );
  });

  it('a diamond is not a cycle', async () => {
    const { t } = await mkTasks(4);
    const [a, b, c, d] = t as [Task, Task, Task, Task];
    await mustLink(b, a);
    await mustLink(c, a);
    await mustLink(d, b);
    await mustLink(d, c);
    expect((await pm().get<TaskDeps>(`tasks/${d.id}/dependencies`)).body.predecessors).toHaveLength(
      2,
    );
  });
});

describe('rejected links', () => {
  it('a self-link is 422 TASK_DEPENDENCY_SELF', async () => {
    const { p, t } = await mkTasks(1);
    const e = await expectErr(await link(t[0]!, t[0]!), 422, 'TASK_DEPENDENCY_SELF');
    expect(e.details).toMatchObject({ field: 'predecessorId' });
    expect(await edges(p.id)).toEqual([]);
  });

  it('a duplicate is 409 TASK_DEPENDENCY_EXISTS', async () => {
    const { t } = await mkTasks(2);
    await mustLink(t[1]!, t[0]!);
    await expectErr(await link(t[1]!, t[0]!), 409, 'TASK_DEPENDENCY_EXISTS');
  });

  it('a reverse link and a longer cycle are 422 TASK_DEPENDENCY_CYCLE with the closing path', async () => {
    const { p, t } = await mkTasks(4);
    const [a, b, c, d] = t as [Task, Task, Task, Task];
    await mustLink(b, a);
    const rev = await expectErr(await link(a, b), 422, 'TASK_DEPENDENCY_CYCLE');
    expect(rev.details?.path).toEqual([
      { id: b.id, code: b.code },
      { id: a.id, code: a.code },
      { id: b.id, code: b.code },
    ]);
    await mustLink(c, b);
    await mustLink(d, c);
    const long = await expectErr(await link(a, d), 422, 'TASK_DEPENDENCY_CYCLE');
    expect((long.details?.path as { code: string }[]).map((x) => x.code)).toEqual([
      d.code,
      a.code,
      b.code,
      c.code,
      d.code,
    ]);
    expect(await edges(p.id)).toHaveLength(3);
    await expectAcyclic(p.id);
  });

  it('a predecessor of another project (same organization) is 422 REFERENCE_INVALID', async () => {
    const p1 = await mkProject();
    const p2 = await mkProject();
    const a = await mkTask(p1.id);
    const b = await mkTask(p2.id);
    const e = await expectErr(await link(a, b), 422, 'REFERENCE_INVALID');
    expect(e.details).toMatchObject({ field: 'predecessorId' });
  });

  it('a predecessor of another organization is 422 REFERENCE_INVALID, a foreign successor is 404', async () => {
    const mine = await mkTasks(1);
    const bp = await mkProject(h.fx.orgB);
    const bTask = await mkTask(bp.id, {}, as('project_manager', h.fx.orgB));
    await expectErr(await link(mine.t[0]!, bTask, owner()), 422, 'REFERENCE_INVALID');
    await expectErr(await link(bTask, mine.t[0]!, owner()), 404, 'NOT_FOUND');
    // "does not exist" and "belongs to someone else" answer identically: no existence oracle
    const ghost = await link(mine.t[0]!, uuid0, owner());
    const foreign = await link(mine.t[0]!, bTask, owner());
    const { correlationId: _g, ...ghostBody } = err(ghost) as ErrBody['error'] & {
      correlationId?: string;
    };
    const { correlationId: _f, ...foreignBody } = err(foreign) as ErrBody['error'] & {
      correlationId?: string;
    };
    expect(ghostBody).toEqual(foreignBody);
    expect(await edges(mine.p.id)).toEqual([]);
  });

  it('a deleted task cannot be linked, and its dormant links stop constraining the graph', async () => {
    const { p, t } = await mkTasks(3);
    const [a, b, c] = t as [Task, Task, Task];
    await mustLink(b, a);
    await mustLink(c, b);
    const del = await owner().delete(`tasks/${b.id}`, { query: { expectedVersion: b.version } });
    expect(del.status, del.text).toBe(204);
    await expectErr(await link(c, b), 422, 'REFERENCE_INVALID');
    await expectErr(await link(b, a), 404, 'NOT_FOUND');
    // a -> b -> c is dormant, so c -> a is not a cycle among live tasks
    expect((await link(a, c)).status).toBe(201);
    const tl = (await pm().get<Timeline>(`projects/${p.id}/timeline`)).body;
    expect(tl.dependencies.map((d) => [d.predecessorId, d.successorId])).toEqual([[c.id, a.id]]);
  });

  it('removing a link makes the opposite link possible', async () => {
    const { t } = await mkTasks(2);
    const [a, b] = t as [Task, Task];
    const dep = await mustLink(b, a);
    await expectErr(await link(a, b), 422, 'TASK_DEPENDENCY_CYCLE');
    const del = await pm().delete(`tasks/${b.id}/dependencies/${dep.id}`);
    expect(del.status, del.text).toBe(204);
    expect((await link(a, b)).status).toBe(201);
    expect((await audit('task.dependency.remove')).some((r) => r.resourceId === b.id)).toBe(true);
  });
});

describe('removing links', () => {
  it('204, then 404; the link must belong to the successor named in the path', async () => {
    const { p, t } = await mkTasks(3);
    const [a, b, c] = t as [Task, Task, Task];
    const dep = await mustLink(b, a);
    await expectErr(await pm().delete(`tasks/${a.id}/dependencies/${dep.id}`), 404, 'NOT_FOUND');
    await expectErr(await pm().delete(`tasks/${c.id}/dependencies/${dep.id}`), 404, 'NOT_FOUND');
    expect((await pm().delete(`tasks/${b.id}/dependencies/${dep.id}`)).status).toBe(204);
    await expectErr(await pm().delete(`tasks/${b.id}/dependencies/${dep.id}`), 404, 'NOT_FOUND');
    expect(await edges(p.id)).toEqual([]);
  });
});

describe('authorization', () => {
  it('writing needs task.assign; reading needs task.read', async () => {
    const { p, t } = await mkTasks(2);
    const [a, b] = t as [Task, Task];
    const dep = await mustLink(b, a);
    for (const role of ['employee', 'client']) {
      await expectForbidden(await link(b, a, as(role)));
      await expectForbidden(await as(role).delete(`tasks/${b.id}/dependencies/${dep.id}`));
    }
    expect((await as('employee').get<TaskDeps>(`tasks/${b.id}/dependencies`)).body.canManage).toBe(
      false,
    );
    expect((await as('employee').get<Timeline>(`projects/${p.id}/timeline`)).body.canManage).toBe(
      false,
    );
    expect((await as('team_lead').get<Timeline>(`projects/${p.id}/timeline`)).body.canManage).toBe(
      true,
    );
    await expectForbidden(await as('client').get(`tasks/${b.id}/dependencies`));
    await expectForbidden(await as('client').get(`projects/${p.id}/timeline`));
    const fresh = await h.freshOrg();
    const s = await fresh.addMember('owner', { status: 'suspended' });
    await expectForbidden(await h.api.as(s.user, fresh.org.id).get(`tasks/${uuid0}/dependencies`));
    expect(await edges(p.id)).toHaveLength(1);
  });
});

describe('archived projects are read-only', () => {
  it('refuses link writes with 409 PROJECT_ARCHIVED, keeps reads, and the database refuses a sneaky write', async () => {
    const { p, t } = await mkTasks(3);
    const [a, b, c] = t as [Task, Task, Task];
    const dep = await mustLink(b, a);
    expect((await owner().post(`projects/${p.id}/transitions`, { to: 'archived' })).status).toBe(
      200,
    );
    await expectErr(await link(c, a), 409, 'PROJECT_ARCHIVED');
    await expectErr(
      await pm().delete(`tasks/${b.id}/dependencies/${dep.id}`),
      409,
      'PROJECT_ARCHIVED',
    );
    const read = (await owner().get<TaskDeps>(`tasks/${b.id}/dependencies`)).body;
    expect(read.readOnly).toBe(true);
    expect(read.predecessors).toHaveLength(1);
    const tl = (await owner().get<Timeline>(`projects/${p.id}/timeline`)).body;
    expect(tl.readOnly).toBe(true);
    expect(tl.dependencies).toHaveLength(1);
    await expect(
      rawSystem((tx) =>
        tx.taskDependency.create({
          data: {
            organizationId: A(),
            projectId: p.id,
            predecessorId: a.id,
            successorId: c.id,
            createdByMembershipId: fa().memberships.owner.id,
          },
        }),
      ),
    ).rejects.toThrow(/archived and read-only/);
    await expect(
      rawSystem((tx) => tx.taskDependency.deleteMany({ where: { id: dep.id } })),
    ).rejects.toThrow(/archived and read-only/);
    expect((await owner().post(`projects/${p.id}/transitions`, { to: 'active' })).status).toBe(200);
    expect((await link(c, a)).status).toBe(201);
  });
});

describe('the database guards links on its own', () => {
  const insert = (
    tx: Tx,
    projectId: string,
    predecessorId: string,
    successorId: string,
    organizationId = A(),
  ) =>
    tx.taskDependency.create({
      data: {
        organizationId,
        projectId,
        predecessorId,
        successorId,
        createdByMembershipId: fa().memberships.owner.id,
      },
    });

  it('rejects a self-link, a cycle, a duplicate, cross-project and cross-tenant links and any update', async () => {
    const { p, t } = await mkTasks(3);
    const [a, b, c] = t as [Task, Task, Task];
    await expect(rawSystem((tx) => insert(tx, p.id, a.id, a.id))).rejects.toThrow(
      /task_dependency_self|task_dependencies_no_self_link/,
    );
    await rawSystem((tx) => insert(tx, p.id, a.id, b.id));
    await rawSystem((tx) => insert(tx, p.id, b.id, c.id));
    await expect(rawSystem((tx) => insert(tx, p.id, c.id, a.id))).rejects.toThrow(
      /task_dependency_cycle/,
    );
    await expect(rawSystem((tx) => insert(tx, p.id, b.id, a.id))).rejects.toThrow(
      /task_dependency_cycle/,
    );
    await expect(rawSystem((tx) => insert(tx, p.id, a.id, b.id))).rejects.toThrow(/Unique|unique/);

    const other = await mkProject();
    const o1 = await mkTask(other.id);
    await expect(rawSystem((tx) => insert(tx, p.id, a.id, o1.id))).rejects.toThrow(/foreign key/i);
    await expect(rawSystem((tx) => insert(tx, other.id, a.id, o1.id))).rejects.toThrow(
      /foreign key/i,
    );

    const bp = await mkProject(h.fx.orgB);
    const bt = await mkTask(bp.id, {}, as('project_manager', h.fx.orgB));
    await expect(rawSystem((tx) => insert(tx, p.id, a.id, bt.id))).rejects.toThrow(/foreign key/i);
    await expect(rawSystem((tx) => insert(tx, bp.id, bt.id, a.id))).rejects.toThrow(/foreign key/i);
    await expect(
      rawSystem((tx) =>
        tx.$executeRawUnsafe(`UPDATE task_dependencies SET successor_id = '${c.id}'`),
      ),
    ).rejects.toThrow(/task_dependency_immutable/);
    expect(await edges(p.id)).toHaveLength(2);
  });

  it('plan_app cannot update; other tenants see and write nothing', async () => {
    const { p, t } = await mkTasks(2);
    const dep = await mustLink(t[1]!, t[0]!);
    await expect(
      withTenant(
        A(),
        fa().users.owner.id,
        (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE task_dependencies SET type = 'finish_to_start' WHERE id = '${dep.id}'`,
          ),
        { db: h.db },
      ),
    ).rejects.toThrow(/permission denied/);
    const seenByB = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.taskDependency.findMany({ where: { id: dep.id } }),
      { db: h.db },
    );
    expect(seenByB).toEqual([]);
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) =>
          tx.taskDependency.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              predecessorId: t[1]!.id,
              successorId: t[0]!.id,
              createdByMembershipId: fa().memberships.owner.id,
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});

describe('concurrent inserts can never form a cycle', () => {
  it('two opposite links racing: exactly one wins (25 rounds)', async () => {
    for (let round = 0; round < 25; round++) {
      const { p, t } = await mkTasks(2);
      const [a, b] = t as [Task, Task];
      const [r1, r2] = await Promise.all([link(b, a), link(a, b)]);
      expect([r1.status, r2.status].sort(), `${r1.text} | ${r2.text}`).toEqual([201, 422]);
      const loser = r1.status === 422 ? r1 : r2;
      expect(err(loser).code).toBe('TASK_DEPENDENCY_CYCLE');
      expect(await edges(p.id)).toHaveLength(1);
    }
  });

  it('a triangle built by three concurrent links: two are accepted, the closing one is refused', async () => {
    // Fixtures for every round are built concurrently up front (setup was the cost: ~4 sequential requests per
    // round, which scales with machine load); the racing links of each round stay the part under test.
    const rounds = await Promise.all(Array.from({ length: 10 }, () => mkTasks(3)));
    for (const { p, t } of rounds) {
      const [a, b, c] = t as [Task, Task, Task];
      const res = await Promise.all([link(b, a), link(c, b), link(a, c)]);
      expect(res.filter((r) => r.status === 201)).toHaveLength(2);
      const bad = res.filter((r) => r.status !== 201);
      expect(bad).toHaveLength(1);
      await expectErr(bad[0]!, 422, 'TASK_DEPENDENCY_CYCLE');
      await expectAcyclic(p.id);
    }
  });

  it('a burst of links among 7 tasks always leaves an acyclic graph', async () => {
    for (let round = 0; round < 4; round++) {
      const { p, t } = await mkTasks(7);
      const pairs: [Task, Task][] = [];
      for (const x of t) for (const y of t) if (x !== y) pairs.push([x, y]);
      const chosen = pairs.filter((_, i) => i % 2 === round % 2).slice(0, 24);
      const res = await Promise.all(chosen.map(([x, y]) => link(y, x)));
      for (const r of res) {
        expect([201, 409, 422], r.text).toContain(r.status);
        if (r.status !== 201) {
          expect(['TASK_DEPENDENCY_CYCLE', 'TASK_DEPENDENCY_EXISTS']).toContain(err(r).code);
        }
      }
      await expectAcyclic(p.id);
      expect(await edges(p.id)).toHaveLength(res.filter((r) => r.status === 201).length);
    }
  });

  it('identical concurrent requests: one 201, the rest 409', async () => {
    const { t } = await mkTasks(2);
    const res = await Promise.all([1, 2, 3, 4].map(() => link(t[1]!, t[0]!)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of res.filter((x) => x.status !== 201)) {
      await expectErr(r, 409, 'TASK_DEPENDENCY_EXISTS');
    }
  });

  it('the database alone holds the line: two raw transactions inserting opposite links cannot both commit', async () => {
    for (let round = 0; round < 10; round++) {
      const { p, t } = await mkTasks(2);
      const [a, b] = t as [Task, Task];
      const ins = (pred: string, succ: string) =>
        rawSystem(async (tx) => {
          const row = await tx.taskDependency.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              predecessorId: pred,
              successorId: succ,
              createdByMembershipId: fa().memberships.owner.id,
            },
          });
          // hold the transaction open so the other one is certain to overlap with it
          await new Promise((r) => setTimeout(r, 150));
          return row;
        });
      const res = await Promise.allSettled([ins(a.id, b.id), ins(b.id, a.id)]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(rejected.reason)).toMatch(/task_dependency_cycle/);
      expect(await edges(p.id)).toHaveLength(1);
    }
  });
});

describe('GET /projects/:id/timeline', () => {
  it('returns tasks, milestones, links, violations and unscheduled work', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { title: 'A', startDate: '2026-12-14', dueDate: '2026-12-20' });
    const b = await mkTask(p.id, { title: 'B', startDate: '2026-12-18', dueDate: '2026-12-30' });
    const c = await mkTask(p.id, { title: 'C', startDate: '2026-12-21', dueDate: '2026-12-22' });
    const u = await mkTask(p.id, { title: 'U' });
    const dAB = await mustLink(b, a);
    const dAC = await mustLink(c, a);
    await mustLink(u, a);
    const ms = await owner().post<{ id: string }>(`projects/${p.id}/milestones`, {
      name: 'Beta',
      dueDate: '2027-01-15',
    });
    expect(ms.status, ms.text).toBe(201);

    const res = await pm().get<Timeline>(`projects/${p.id}/timeline`);
    expect(res.status, res.text).toBe(200);
    const tl = res.body;
    expect(tl.projectId).toBe(p.id);
    expect(tl.range).toEqual({ start: '2026-12-14', end: '2027-01-15' });
    expect(tl.truncated).toBe(false);
    expect(tl.canManage).toBe(true);
    expect(tl.readOnly).toBe(false);
    // scheduled tasks first, by start date; unscheduled last
    expect(tl.tasks.map((x) => x.code)).toEqual([a.code, b.code, c.code, u.code]);
    expect(tl.tasks.map((x) => x.scheduled)).toEqual([true, true, true, false]);
    expect(tl.unscheduled).toEqual([u.id]);
    expect(tl.tasks.map((x) => x.scheduleViolation)).toEqual([false, true, false, false]);
    expect(tl.dependencies).toHaveLength(3);
    expect(tl.violations).toEqual([
      {
        dependencyId: dAB.id,
        predecessorId: a.id,
        successorId: b.id,
        overlapDays: 2,
        predecessorDueDate: '2026-12-20',
        successorStartDate: '2026-12-18',
      },
    ]);
    expect(tl.dependencies.find((d) => d.id === dAC.id)?.violation).toBeNull();
    expect(tl.milestones).toMatchObject([{ id: ms.body.id, name: 'Beta', dueDate: '2027-01-15' }]);
  });

  it('an empty project has no range and no rows', async () => {
    const p = await mkProject();
    const tl = (await pm().get<Timeline>(`projects/${p.id}/timeline`)).body;
    expect(tl).toMatchObject({
      range: null,
      tasks: [],
      unscheduled: [],
      dependencies: [],
      violations: [],
    });
  });

  it('never mixes in other projects or deleted tasks', async () => {
    const p1 = await mkProject();
    const p2 = await mkProject();
    const x = await mkTask(p1.id);
    const y = await mkTask(p1.id);
    await mkTask(p2.id);
    await mustLink(y, x);
    await owner().delete(`tasks/${y.id}`, { query: { expectedVersion: 1 } });
    const tl = (await pm().get<Timeline>(`projects/${p1.id}/timeline`)).body;
    expect(tl.tasks.map((t) => t.id)).toEqual([x.id]);
    expect(tl.dependencies).toEqual([]);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const bp = await mkProject(h.fx.orgB);
    const bpm = as('project_manager', h.fx.orgB);
    const t1 = await mkTask(bp.id, {}, bpm);
    const t2 = await mkTask(bp.id, {}, bpm);
    const dep = (await link(t2, t1, bpm)).body;
    const orgB = h.fx.orgB.id;
    resources = [
      { name: 'task dependencies', orgId: orgB, path: `tasks/${t2.id}/dependencies` },
      { name: 'timeline', orgId: orgB, path: `projects/${bp.id}/timeline` },
      {
        name: 'add dependency',
        orgId: orgB,
        path: `tasks/${t2.id}/dependencies`,
        method: 'POST',
        body: { predecessorId: t1.id },
      },
      {
        name: 'remove dependency',
        orgId: orgB,
        path: `tasks/${t2.id}/dependencies/${dep.id}`,
        method: 'DELETE',
      },
    ];
  });

  it('org A actors can neither see nor change org B links', async () => {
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
});
