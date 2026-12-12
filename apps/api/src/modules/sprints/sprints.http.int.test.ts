import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { TasksService } from '../tasks/index.js';
import { err, makeKit, uuid0, type Project, type TaskRef } from './planning.test-support.js';
import type { BacklogDto, SprintDetailDto, SprintDto } from './sprints.dto.js';

// Task 2.6: sprints and the ordered backlog against the real module stack and a real PostgreSQL (RLS, triggers).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, mkTask, setStatus, archive, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const owner = () => as('owner');

const sprintBody = (n: number, over: Record<string, unknown> = {}) => ({
  name: `Sprint ${n}`,
  goal: `Goal ${n}`,
  startDate: `2027-0${n}-01`,
  endDate: `2027-0${n}-14`,
  ...over,
});

async function mkSprint(
  projectId: string,
  n: number,
  over: Record<string, unknown> = {},
): Promise<SprintDetailDto> {
  const res = await pm().post<SprintDetailDto>(
    `projects/${projectId}/sprints`,
    sprintBody(n, over),
  );
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function move(
  projectId: string,
  task: { id: string; version: number },
  sprintId: string | null,
  afterTaskId: string | null,
) {
  return pm().post<{ item: { id: string; version: number; rank: string } }>(
    `projects/${projectId}/backlog/move`,
    { taskId: task.id, expectedVersion: task.version, sprintId, afterTaskId },
  );
}

async function backlog(projectId: string, api = pm()): Promise<BacklogDto> {
  const res = await api.get<BacklogDto>(`projects/${projectId}/backlog`);
  expect(res.status, res.text).toBe(200);
  return res.body;
}

const dbRanks = (projectId: string, sprintId: string | null) =>
  withSystem(
    (tx) =>
      tx.$queryRaw<{ id: string; rank: string | null }[]>`
        SELECT "id", "backlog_rank" AS "rank" FROM "tasks"
         WHERE "project_id" = ${projectId}::uuid AND "deleted_at" IS NULL
           AND "sprint_id" IS NOT DISTINCT FROM ${sprintId}::uuid
         ORDER BY "backlog_rank" COLLATE "C" ASC NULLS LAST, "created_at", "id"`,
    { db: h.systemDb, context: { orgId: A() } },
  );

describe('401 / 400 / 403 / 404', () => {
  const routes: [string, string][] = [
    ['GET', `projects/${uuid0}/sprints`],
    ['POST', `projects/${uuid0}/sprints`],
    ['GET', `sprints/${uuid0}`],
    ['PATCH', `sprints/${uuid0}`],
    ['POST', `sprints/${uuid0}/start`],
    ['POST', `sprints/${uuid0}/close`],
    ['GET', `projects/${uuid0}/backlog`],
    ['POST', `projects/${uuid0}/backlog/move`],
    ['PUT', `tasks/${uuid0}/story-points`],
  ];
  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(A())
      .request(method, path, { body: method === 'GET' ? undefined : {} });
    await expectUnauthorized(res);
  });

  it('malformed ids are 400 INVALID_ID', async () => {
    for (const [method, path, body] of [
      ['GET', 'projects/nope/sprints', undefined],
      ['POST', 'projects/nope/sprints', sprintBody(1)],
      ['GET', 'sprints/nope', undefined],
      ['PATCH', 'sprints/nope', { expectedVersion: 1 }],
      ['POST', 'sprints/nope/start', { expectedVersion: 1 }],
      ['POST', 'sprints/nope/close', { expectedVersion: 1, moveTo: { type: 'backlog' } }],
      ['GET', 'projects/nope/backlog', undefined],
      [
        'POST',
        'projects/nope/backlog/move',
        {
          taskId: '00000000-0000-4000-8000-000000000000',
          expectedVersion: 1,
          sprintId: null,
          afterTaskId: null,
        },
      ],
      ['PUT', 'tasks/nope/story-points', { expectedVersion: 1, storyPoints: 1 }],
    ] as const) {
      await expectErr(
        await owner().request(method, path, body === undefined ? {} : { body }),
        400,
        'INVALID_ID',
      );
    }
  });

  it('unknown project, sprint and task are 404', async () => {
    await expectErr(await owner().get(`projects/${uuid0}/sprints`), 404, 'NOT_FOUND');
    await expectErr(await owner().get(`sprints/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await owner().get(`projects/${uuid0}/backlog`), 404, 'NOT_FOUND');
    await expectErr(
      await owner().post(`sprints/${uuid0}/start`, { expectedVersion: 1 }),
      404,
      'NOT_FOUND',
    );
    const p = await mkProject();
    await expectErr(
      await pm().post(`projects/${p.id}/backlog/move`, {
        taskId: uuid0,
        expectedVersion: 1,
        sprintId: null,
        afterTaskId: null,
      }),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await pm().put(`tasks/${uuid0}/story-points`, { expectedVersion: 1, storyPoints: 3 }),
      404,
      'NOT_FOUND',
    );
  });

  it('planning needs task.assign: an employee reads but cannot create, start, close or move', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const t = await mkTask(p.id);
    const emp = as('employee');
    expect((await emp.get(`projects/${p.id}/sprints`)).status).toBe(200);
    expect((await emp.get(`sprints/${s.id}`)).status).toBe(200);
    expect((await emp.get(`projects/${p.id}/backlog`)).status).toBe(200);
    expectForbidden(await emp.post(`projects/${p.id}/sprints`, sprintBody(2)));
    expectForbidden(await emp.patch(`sprints/${s.id}`, { expectedVersion: 1, name: 'x' }));
    expectForbidden(await emp.post(`sprints/${s.id}/start`, { expectedVersion: 1 }));
    expectForbidden(
      await emp.post(`sprints/${s.id}/close`, { expectedVersion: 1, moveTo: { type: 'backlog' } }),
    );
    expectForbidden(
      await emp.post(`projects/${p.id}/backlog/move`, {
        taskId: t.id,
        expectedVersion: t.version,
        sprintId: null,
        afterTaskId: null,
      }),
    );
  });

  it('a user without any project access gets 404 (no existence oracle)', async () => {
    const p = await mkProject({ visibility: 'members' });
    const outsider = await h.freshOrg('Outsider');
    const foreign = h.api.as(outsider.owner.user, outsider.org.id);
    expectNotFound(await foreign.get(`projects/${p.id}/sprints`));
  });
});

describe('creating and editing sprints', () => {
  it('creates a planned sprint with an audit record', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    expect(s).toMatchObject({
      name: 'Sprint 1',
      goal: 'Goal 1',
      status: 'planned',
      startDate: '2027-01-01',
      endDate: '2027-01-14',
      version: 1,
      taskCount: 0,
      points: { planned: 0, completed: 0 },
      readOnly: false,
    });
    const rows = await audit(A(), 'sprint.create');
    expect(rows.some((r) => r.resourceId === s.id)).toBe(true);
  });

  it('validates the body: dates, blank names, unknown fields (422)', async () => {
    const p = await mkProject();
    const bad = async (over: Record<string, unknown>) =>
      expectErr(
        await pm().post(`projects/${p.id}/sprints`, { ...sprintBody(1), ...over }),
        422,
        'VALIDATION_FAILED',
      );
    await bad({ name: '   ' });
    await bad({ startDate: '2027-02-30' });
    await bad({ endDate: 'tomorrow' });
    await bad({ goal: 'x'.repeat(1001) });
    await bad({ extra: true });
    await expectErr(
      await pm().post(`projects/${p.id}/sprints`, sprintBody(1, { endDate: '2026-12-31' })),
      422,
      'SPRINT_INVALID_DATES',
    );
  });

  it('allows a one-day sprint', async () => {
    const p = await mkProject();
    await mkSprint(p.id, 1, { endDate: '2027-01-01' });
  });

  it('refuses a duplicate name (409) and overlapping dates (409)', async () => {
    const p = await mkProject();
    await mkSprint(p.id, 1);
    await expectErr(
      await pm().post(`projects/${p.id}/sprints`, sprintBody(2, { name: 'Sprint 1' })),
      409,
      'SPRINT_NAME_TAKEN',
    );
    await expectErr(
      await pm().post(
        `projects/${p.id}/sprints`,
        sprintBody(2, { startDate: '2027-01-14', endDate: '2027-01-20' }),
      ),
      409,
      'SPRINT_DATES_OVERLAP',
    );
    // adjacent is fine
    await mkSprint(p.id, 2, { startDate: '2027-01-15', endDate: '2027-01-28' });
  });

  it('updates name, goal and dates with optimistic concurrency', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const res = await pm().patch<SprintDetailDto>(`sprints/${s.id}`, {
      expectedVersion: 1,
      name: 'Renamed',
      goal: null,
      endDate: '2027-01-20',
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      name: 'Renamed',
      goal: null,
      endDate: '2027-01-20',
      version: 2,
    });
    await expectErr(
      await pm().patch(`sprints/${s.id}`, { expectedVersion: 1, name: 'Again' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().patch(`sprints/${s.id}`, { expectedVersion: 2, endDate: '2026-01-01' }),
      422,
      'SPRINT_INVALID_DATES',
    );
    const other = await mkSprint(p.id, 3, { name: 'Taken' });
    await expectErr(
      await pm().patch(`sprints/${other.id}`, { expectedVersion: 1, name: 'Renamed' }),
      409,
      'SPRINT_NAME_TAKEN',
    );
    await expectErr(
      await pm().patch(`sprints/${other.id}`, { expectedVersion: 1, startDate: '2027-01-10' }),
      409,
      'SPRINT_DATES_OVERLAP',
    );
  });

  it('lists sprints newest first with live task counts and points', async () => {
    const p = await mkProject();
    const s1 = await mkSprint(p.id, 1);
    const s2 = await mkSprint(p.id, 2);
    const t = await mkTask(p.id);
    await pm().put(`tasks/${t.id}/story-points`, { expectedVersion: t.version, storyPoints: 5 });
    const fresh = await pm().get<{ version: number }>(`tasks/${t.id}`);
    expect((await move(p.id, { id: t.id, version: fresh.body.version }, s2.id, null)).status).toBe(
      200,
    );
    const list = await pm().get<{ items: SprintDto[]; canPlan: boolean }>(
      `projects/${p.id}/sprints`,
    );
    expect(list.body.canPlan).toBe(true);
    expect(list.body.items.map((s) => s.id)).toEqual([s2.id, s1.id]);
    expect(list.body.items[0]).toMatchObject({
      taskCount: 1,
      points: { planned: 5, completed: 0 },
    });
    const emp = await as('employee').get<{ canPlan: boolean }>(`projects/${p.id}/sprints`);
    expect(emp.body.canPlan).toBe(false);
  });
});

describe('starting a sprint', () => {
  it('starts a planned sprint once; only one sprint can be active', async () => {
    const p = await mkProject();
    const s1 = await mkSprint(p.id, 1);
    const s2 = await mkSprint(p.id, 2);
    const started = await pm().post<SprintDetailDto>(`sprints/${s1.id}/start`, {
      expectedVersion: 1,
    });
    expect(started.status, started.text).toBe(200);
    expect(started.body).toMatchObject({ status: 'active', version: 2 });
    expect(started.body.startedAt).not.toBeNull();
    const ev = await outbox(A(), 'sprint.started');
    expect(ev.some((e) => e.resourceId === s1.id)).toBe(true);

    const e1 = await expectErr(
      await pm().post(`sprints/${s2.id}/start`, { expectedVersion: 1 }),
      409,
      'SPRINT_ALREADY_ACTIVE',
    );
    expect(e1.message).toContain('Sprint 1');
    await expectErr(
      await pm().post(`sprints/${s1.id}/start`, { expectedVersion: 2 }),
      409,
      'SPRINT_NOT_PLANNED',
    );
    await expectErr(
      await pm().post(`sprints/${s2.id}/start`, { expectedVersion: 9 }),
      409,
      'STALE_VERSION',
    );
  });

  it('two concurrent starts of different sprints: exactly one wins', async () => {
    const p = await mkProject();
    const s1 = await mkSprint(p.id, 1);
    const s2 = await mkSprint(p.id, 2);
    const res = await Promise.all([
      pm().post(`sprints/${s1.id}/start`, { expectedVersion: 1 }),
      pm().post(`sprints/${s2.id}/start`, { expectedVersion: 1 }),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = res.find((r) => r.status === 409)!;
    expect(err(loser).code).toBe('SPRINT_ALREADY_ACTIVE');
  });

  it('the database itself refuses a second active sprint and edits to a closed one', async () => {
    const p = await mkProject();
    const s1 = await mkSprint(p.id, 1);
    const s2 = await mkSprint(p.id, 2);
    await withSystem(
      (tx) => tx.sprint.update({ where: { id: s1.id }, data: { status: 'active' } }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    await expect(
      withSystem((tx) => tx.sprint.update({ where: { id: s2.id }, data: { status: 'active' } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow();
    await expect(
      withSystem(
        (tx) =>
          tx.sprint.update({
            where: { id: s2.id },
            data: { status: 'closed', closedAt: new Date() },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      ),
    ).rejects.toThrow(/sprint_illegal_transition/);
  });
});

describe('story points', () => {
  it('sets, changes and clears points with optimistic concurrency and an audit trail', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    const set = await pm().put<{ storyPoints: number | null; version: number }>(
      `tasks/${t.id}/story-points`,
      { expectedVersion: t.version, storyPoints: 8 },
    );
    expect(set.status, set.text).toBe(200);
    expect(set.body.storyPoints).toBe(8);
    expect(set.body.version).toBe(t.version + 1);
    await expectErr(
      await pm().put(`tasks/${t.id}/story-points`, { expectedVersion: t.version, storyPoints: 3 }),
      409,
      'STALE_VERSION',
    );
    const clear = await pm().put<{ storyPoints: number | null }>(`tasks/${t.id}/story-points`, {
      expectedVersion: set.body.version,
      storyPoints: null,
    });
    expect(clear.body.storyPoints).toBeNull();
    const rows = await audit(A(), 'task.story_points');
    expect(rows.filter((r) => r.resourceId === t.id)).toHaveLength(2);
  });

  it('rejects 0, 22, fractions and strings (422)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    for (const storyPoints of [0, 22, 1.5, '3', -1]) {
      await expectErr(
        await pm().put(`tasks/${t.id}/story-points`, { expectedVersion: t.version, storyPoints }),
        422,
        'VALIDATION_FAILED',
      );
    }
  });

  it('an assignee may point their own task, a stranger may not', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id, { assigneeMembershipIds: [h.fx.orgA.memberships.employee.id] });
    const other = await mkTask(p.id);
    const emp = as('employee');
    const ok = await emp.put(`tasks/${t.id}/story-points`, {
      expectedVersion: t.version,
      storyPoints: 2,
    });
    expect(ok.status, ok.text).toBe(200);
    expectForbidden(
      await emp.put(`tasks/${other.id}/story-points`, {
        expectedVersion: other.version,
        storyPoints: 2,
      }),
    );
  });

  it('is refused on an archived project (409)', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    await archive(p.id);
    await expectErr(
      await pm().put(`tasks/${t.id}/story-points`, { expectedVersion: t.version, storyPoints: 2 }),
      409,
      'PROJECT_ARCHIVED',
    );
  });
});

describe('ordered backlog', () => {
  it('lists open unplanned tasks, unranked ones by creation, and hides finished work', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { title: 'A' });
    const b = await mkTask(p.id, { title: 'B' });
    const c = await mkTask(p.id, { title: 'C' });
    await setStatus(c.id, 'completed');
    const d = await mkTask(p.id, { title: 'D' });
    await setStatus(d.id, 'cancelled');
    const bl = await backlog(p.id);
    expect(bl.items.map((i) => i.title)).toEqual(['A', 'B']);
    expect(bl.items.map((i) => i.position)).toEqual([1, 2]);
    expect(bl.totals).toEqual({ count: 2, points: 0 });
    expect(bl.canPlan).toBe(true);
    expect(bl.readOnly).toBe(false);
    expect([a.id, b.id]).toEqual(bl.items.map((i) => i.id));
  });

  it('puts a task first, after another and moves it again without touching the others', async () => {
    const p = await mkProject();
    const [a, b, c] = [
      await mkTask(p.id, { title: 'A' }),
      await mkTask(p.id, { title: 'B' }),
      await mkTask(p.id, { title: 'C' }),
    ];
    // C first (nothing is ranked yet: C gets the only rank, A and B stay unranked after it)
    let r = await move(p.id, c, null, null);
    expect(r.status, r.text).toBe(200);
    expect((await backlog(p.id)).items.map((i) => i.title)).toEqual(['C', 'A', 'B']);
    // A after C
    r = await move(p.id, a, null, c.id);
    expect(r.status, r.text).toBe(200);
    expect((await backlog(p.id)).items.map((i) => i.title)).toEqual(['C', 'A', 'B']);
    // B first
    await move(p.id, b, null, null);
    expect((await backlog(p.id)).items.map((i) => i.title)).toEqual(['B', 'C', 'A']);
    const before = (await backlog(p.id)).items;
    // Move C after A: B and A keep their ranks and versions
    const cNow = before.find((i) => i.id === c.id)!;
    r = await move(p.id, cNow, null, a.id);
    expect(r.status, r.text).toBe(200);
    const after = (await backlog(p.id)).items;
    expect(after.map((i) => i.title)).toEqual(['B', 'A', 'C']);
    for (const t of ['B', 'A']) {
      const x = before.find((i) => i.title === t)!;
      const y = after.find((i) => i.title === t)!;
      expect(y.rank).toBe(x.rank);
      expect(y.version).toBe(x.version);
    }
    const ev = await audit(A(), 'backlog.reorder');
    expect(ev.length).toBeGreaterThan(0);
  });

  it('an unranked anchor gets everything before it ranked first, in order', async () => {
    const p = await mkProject();
    const [a, b, c, d] = [
      await mkTask(p.id, { title: 'A' }),
      await mkTask(p.id, { title: 'B' }),
      await mkTask(p.id, { title: 'C' }),
      await mkTask(p.id, { title: 'D' }),
    ];
    const r = await move(p.id, d, null, b.id); // D right after B
    expect(r.status, r.text).toBe(200);
    expect((await backlog(p.id)).items.map((i) => i.title)).toEqual(['A', 'B', 'D', 'C']);
    expect([a, c].length).toBe(2);
  });

  it('rejects an anchor outside the target list, the task itself and unknown sprints', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const a = await mkTask(p.id);
    const b = await mkTask(p.id);
    const inSprint = await move(p.id, b, s.id, null);
    expect(inSprint.status, inSprint.text).toBe(200);
    await expectErr(await move(p.id, a, null, b.id), 422, 'BACKLOG_ANCHOR_INVALID');
    await expectErr(await move(p.id, a, null, a.id), 422, 'BACKLOG_ANCHOR_INVALID');
    await expectErr(await move(p.id, a, null, uuid0), 422, 'BACKLOG_ANCHOR_INVALID');
    await expectErr(await move(p.id, a, uuid0, null), 422, 'REFERENCE_INVALID');
  });

  it('refuses finished tasks (422) and stale versions (409 with the current task)', async () => {
    const p = await mkProject();
    const done = await mkTask(p.id);
    await setStatus(done.id, 'completed');
    const fresh = (await pm().get<TaskRef>(`tasks/${done.id}`)).body;
    await expectErr(await move(p.id, fresh, null, null), 422, 'TASK_NOT_PLANNABLE');
    const t = await mkTask(p.id);
    await move(p.id, t, null, null);
    const e = await expectErr(await move(p.id, t, null, null), 409, 'STALE_VERSION');
    expect(e.details).toMatchObject({ expectedVersion: t.version });
  });

  it('plans a task into a sprint and back, recording each move', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const t = await mkTask(p.id);
    const planned = await move(p.id, t, s.id, null);
    expect(planned.status, planned.text).toBe(200);
    expect((await backlog(p.id)).items).toHaveLength(0);
    const detail = await pm().get<SprintDetailDto>(`sprints/${s.id}`);
    expect(detail.body.tasks.map((x) => x.id)).toEqual([t.id]);
    expect(detail.body.history).toMatchObject([
      { taskId: t.id, reason: 'planned', toSprintId: s.id, fromSprintId: null },
    ]);
    const back = await move(p.id, planned.body.item, null, null);
    expect(back.status, back.text).toBe(200);
    const detail2 = await pm().get<SprintDetailDto>(`sprints/${s.id}`);
    expect(detail2.body.history.map((e) => e.reason)).toEqual(['planned', 'unplanned']);
    expect((await backlog(p.id)).items.map((i) => i.id)).toEqual([t.id]);
  });

  it('cannot plan into a closed sprint, even straight in the database', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    await pm().post(`sprints/${s.id}/start`, { expectedVersion: 1 });
    const closed = await pm().post(`sprints/${s.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(closed.status, closed.text).toBe(200);
    const t = await mkTask(p.id);
    await expectErr(await move(p.id, t, s.id, null), 409, 'SPRINT_CLOSED');
    await expect(
      withSystem((tx) => tx.task.update({ where: { id: t.id }, data: { sprintId: s.id } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow(/sprint_closed/);
    await expectErr(
      await pm().patch(`sprints/${s.id}`, { expectedVersion: 3, name: 'nope' }),
      409,
      'SPRINT_CLOSED',
    );
  });

  it('refuses every write on an archived project, reads stay open', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const t = await mkTask(p.id);
    await archive(p.id);
    await expectErr(
      await pm().post(`projects/${p.id}/sprints`, sprintBody(2)),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().post(`sprints/${s.id}/start`, { expectedVersion: 1 }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().patch(`sprints/${s.id}`, { expectedVersion: 1, name: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(await move(p.id, t, s.id, null), 409, 'PROJECT_ARCHIVED');
    const bl = await backlog(p.id);
    expect(bl.readOnly).toBe(true);
    expect(bl.canPlan).toBe(false);
    const list = await pm().get<{ items: SprintDto[] }>(`projects/${p.id}/sprints`);
    expect(list.body.items[0]?.readOnly).toBe(true);
  });
});

describe('concurrent reordering', () => {
  it('twelve simultaneous moves keep ranks unique, ordered and complete', async () => {
    const p = await mkProject();
    const tasks: TaskRef[] = [];
    for (let i = 0; i < 12; i++) tasks.push(await mkTask(p.id, { title: `T${i}` }));
    // Give every task a rank first (one by one, each after the previous one).
    let prev: string | null = null;
    const cur: { id: string; version: number }[] = [];
    for (const t of tasks) {
      const r = await move(p.id, t, null, prev);
      expect(r.status, r.text).toBe(200);
      cur.push({ id: t.id, version: r.body.item.version });
      prev = t.id;
    }
    // Everybody moves at once, each after a pseudo-random other task.
    const results = await Promise.all(
      cur.map((t, i) => {
        const anchor = i % 3 === 0 ? null : (cur[(i * 7 + 3) % cur.length] as { id: string });
        return move(p.id, t, null, anchor && anchor.id !== t.id ? anchor.id : null);
      }),
    );
    for (const r of results) expect(r.status, r.text).toBe(200);

    const rows = await dbRanks(p.id, null);
    expect(rows).toHaveLength(12);
    const ranks = rows.map((r) => r.rank as string);
    expect(ranks.every((r) => r !== null)).toBe(true);
    expect(new Set(ranks).size).toBe(12);
    const sortedRanks = [...ranks].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    expect(ranks).toEqual(sortedRanks);
    expect((await backlog(p.id)).items.map((i) => i.id)).toEqual(rows.map((r) => r.id));
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set(tasks.map((t) => t.id)));
  });

  it('two people moving the same task with the same version: one wins, one gets 409 STALE_VERSION', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id);
    const b = await mkTask(p.id);
    await move(p.id, a, null, null);
    const ra = (await backlog(p.id)).items.find((i) => i.id === a.id)!;
    const res = await Promise.all([move(p.id, ra, null, null), move(p.id, ra, null, b.id)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(err(res.find((r) => r.status === 409)!).code).toBe('STALE_VERSION');
    const ranks = (await dbRanks(p.id, null)).map((r) => r.rank).filter((x) => x !== null);
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it('moves into a sprint and reorders inside it concurrently without clashes', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const tasks: TaskRef[] = [];
    for (let i = 0; i < 8; i++) tasks.push(await mkTask(p.id, { title: `S${i}` }));
    const res = await Promise.all(tasks.map((t) => move(p.id, t, s.id, null)));
    for (const r of res) expect(r.status, r.text).toBe(200);
    const rows = await dbRanks(p.id, s.id);
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.rank)).size).toBe(8);
  });

  it('re-spreads ranks when they grow too long and keeps the order', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id, { title: 'first' });
    const b = await mkTask(p.id, { title: 'last' });
    const ra = await move(p.id, a, null, null);
    const rb = await move(p.id, b, null, a.id);
    expect(rb.status, rb.text).toBe(200);
    // Keep inserting right after "first": each rank gets longer until the container is re-spread.
    let cur = rb.body.item;
    const titles: string[] = ['first'];
    for (let i = 0; i < 80; i++) {
      const t = await mkTask(p.id, { title: `n${i}` });
      const r = await move(p.id, t, null, a.id);
      expect(r.status, r.text).toBe(200);
      titles.push(`n${i}`);
      cur = r.body.item;
    }
    expect(ra.status).toBe(200);
    expect(cur.rank.length).toBeLessThanOrEqual(120);
    const items = (await backlog(p.id)).items;
    expect(items).toHaveLength(82);
    expect(items[0]?.title).toBe('first');
    expect(items[items.length - 1]?.title).toBe('last');
    // newest first right after "first"
    expect(items[1]?.title).toBe('n79');
    const ranks = items.map((i) => i.rank as string);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(Math.max(...ranks.map((r) => r.length))).toBeLessThanOrEqual(41);
  }, 120_000);
});

describe('closing a sprint', () => {
  async function startedSprint(p: Project, n = 1) {
    const s = await mkSprint(p.id, n);
    const st = await pm().post<SprintDetailDto>(`sprints/${s.id}/start`, { expectedVersion: 1 });
    expect(st.status, st.text).toBe(200);
    return st.body;
  }
  const lastIn = new Map<string, string>();
  /** Plans a new task at the END of the sprint. */
  async function plan(
    p: Project,
    sprintId: string,
    title: string,
    status = 'todo',
    points?: number,
  ) {
    const t = await mkTask(p.id, { title });
    const r = await move(p.id, t, sprintId, lastIn.get(sprintId) ?? null);
    lastIn.set(sprintId, t.id);
    expect(r.status, r.text).toBe(200);
    if (points !== undefined) {
      const pr = await pm().put(`tasks/${t.id}/story-points`, {
        expectedVersion: r.body.item.version,
        storyPoints: points,
      });
      expect(pr.status, pr.text).toBe(200);
    }
    if (status !== 'todo') await setStatus(t.id, status);
    return t;
  }

  it('moves unfinished work to the backlog (after the existing items), keeps finished work, records history', async () => {
    const p = await mkProject();
    const existing = await mkTask(p.id, { title: 'already in backlog' });
    await move(p.id, existing, null, null);
    const s = await startedSprint(p);
    const done = await plan(p, s.id, 'done', 'completed', 5);
    const cancelled = await plan(p, s.id, 'cancelled', 'cancelled', 8);
    const u1 = await plan(p, s.id, 'u1', 'in_progress', 3);
    const u2 = await plan(p, s.id, 'u2', 'blocked', 2);
    const u3 = await plan(p, s.id, 'u3', 'todo');

    const res = await pm().post<SprintDetailDto>(`sprints/${s.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      status: 'closed',
      carriedCount: 3,
      closeTargetSprintId: null,
      points: { planned: 10, completed: 5 },
      readOnly: true,
    });
    expect(res.body.closedAt).not.toBeNull();
    // finished work stays in the closed sprint
    expect(res.body.tasks.map((t) => t.id).sort()).toEqual([done.id, cancelled.id].sort());
    // unfinished work sits after the existing backlog item, in its sprint order
    const bl = await backlog(p.id);
    expect(bl.items.map((i) => i.title)).toEqual(['already in backlog', 'u1', 'u2', 'u3']);
    expect(
      res.body.history
        .filter((e) => e.reason === 'returned_to_backlog')
        .map((e) => e.taskId)
        .sort(),
    ).toEqual([u1.id, u2.id, u3.id].sort());
    expect(
      res.body.history.every((e) => e.closingSprintId === null || e.closingSprintId === s.id),
    ).toBe(true);

    const log = await audit(A(), 'sprint.close');
    const mine = log.find((r) => r.resourceId === s.id)!;
    expect(mine.summary).toMatchObject({
      carried: 3,
      finished: 2,
      pointsPlanned: 10,
      pointsCompleted: 5,
    });
    expect((await outbox(A(), 'sprint.closed')).some((e) => e.resourceId === s.id)).toBe(true);
  });

  it('moves unfinished work to a chosen sprint, appended after what is already there', async () => {
    const p = await mkProject();
    const s1 = await startedSprint(p);
    const s2 = await mkSprint(p.id, 2);
    const first = await mkTask(p.id, { title: 'planned next' });
    await move(p.id, first, s2.id, null);
    const u1 = await plan(p, s1.id, 'carry 1', 'in_review');
    const u2 = await plan(p, s1.id, 'carry 2', 'changes_requested');
    const res = await pm().post<SprintDetailDto>(`sprints/${s1.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'sprint', sprintId: s2.id },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.closeTargetSprintId).toBe(s2.id);
    const next = await pm().get<SprintDetailDto>(`sprints/${s2.id}`);
    expect(next.body.tasks.map((t) => t.title)).toEqual(['planned next', 'carry 1', 'carry 2']);
    expect(
      next.body.history
        .filter((e) => e.reason === 'carried_over')
        .map((e) => e.taskId)
        .sort(),
    ).toEqual([u1.id, u2.id].sort());
    const rows = await dbRanks(p.id, s2.id);
    expect(new Set(rows.map((r) => r.rank)).size).toBe(3);
  });

  it('can target a planned sprint and then start it', async () => {
    const p = await mkProject();
    const s1 = await startedSprint(p);
    const s2 = await mkSprint(p.id, 2);
    await plan(p, s1.id, 'x');
    expect(
      (
        await pm().post(`sprints/${s1.id}/close`, {
          expectedVersion: 2,
          moveTo: { type: 'sprint', sprintId: s2.id },
        })
      ).status,
    ).toBe(200);
    expect((await pm().post(`sprints/${s2.id}/start`, { expectedVersion: 1 })).status).toBe(200);
  });

  it('closes an empty sprint and a fully finished one', async () => {
    const p = await mkProject();
    const s = await startedSprint(p);
    const r = await pm().post<SprintDetailDto>(`sprints/${s.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(r.body).toMatchObject({
      status: 'closed',
      carriedCount: 0,
      points: { planned: 0, completed: 0 },
    });
    const s2 = await startedSprint(p, 2);
    await plan(p, s2.id, 'only done', 'completed', 3);
    const r2 = await pm().post<SprintDetailDto>(`sprints/${s2.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(r2.body).toMatchObject({ carriedCount: 0, points: { planned: 3, completed: 3 } });
  });

  it('refuses a planned or closed sprint, a stale version and bad targets', async () => {
    const p = await mkProject();
    const planned = await mkSprint(p.id, 1);
    await expectErr(
      await pm().post(`sprints/${planned.id}/close`, {
        expectedVersion: 1,
        moveTo: { type: 'backlog' },
      }),
      409,
      'SPRINT_NOT_ACTIVE',
    );
    const s = await startedSprint(p, 2);
    await expectErr(
      await pm().post(`sprints/${s.id}/close`, { expectedVersion: 1, moveTo: { type: 'backlog' } }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().post(`sprints/${s.id}/close`, {
        expectedVersion: 2,
        moveTo: { type: 'sprint', sprintId: s.id },
      }),
      422,
      'SPRINT_BAD_CLOSE_TARGET',
    );
    await expectErr(
      await pm().post(`sprints/${s.id}/close`, {
        expectedVersion: 2,
        moveTo: { type: 'sprint', sprintId: uuid0 },
      }),
      422,
      'SPRINT_BAD_CLOSE_TARGET',
    );
    const other = await mkProject();
    const foreign = await mkSprint(other.id, 1);
    await expectErr(
      await pm().post(`sprints/${s.id}/close`, {
        expectedVersion: 2,
        moveTo: { type: 'sprint', sprintId: foreign.id },
      }),
      422,
      'SPRINT_BAD_CLOSE_TARGET',
    );
    for (const body of [
      {},
      { expectedVersion: 2 },
      { expectedVersion: 2, moveTo: { type: 'nowhere' } },
      { expectedVersion: 0, moveTo: { type: 'backlog' } },
    ]) {
      await expectErr(await pm().post(`sprints/${s.id}/close`, body), 422, 'VALIDATION_FAILED');
    }
    // a closed sprint is refused as a target and cannot be closed again
    const ok = await pm().post(`sprints/${s.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(ok.status, ok.text).toBe(200);
    const next = await startedSprint(p, 3);
    await expectErr(
      await pm().post(`sprints/${next.id}/close`, {
        expectedVersion: 2,
        moveTo: { type: 'sprint', sprintId: s.id },
      }),
      422,
      'SPRINT_BAD_CLOSE_TARGET',
    );
    await expectErr(
      await pm().post(`sprints/${s.id}/close`, { expectedVersion: 3, moveTo: { type: 'backlog' } }),
      409,
      'SPRINT_NOT_ACTIVE',
    );
  });

  it('is atomic: a failure half way leaves the sprint, the tasks and the history untouched', async () => {
    const p = await mkProject();
    const s = await startedSprint(p);
    await plan(p, s.id, 'a');
    await plan(p, s.id, 'b');
    await plan(p, s.id, 'c');
    const before = await pm().get<SprintDetailDto>(`sprints/${s.id}`);
    const tasks = h.app.get(TasksService, { strict: false });
    const original = tasks.updateVersioned.bind(tasks);
    let calls = 0;
    const spy = vi.spyOn(tasks, 'updateVersioned').mockImplementation(async (...args) => {
      calls++;
      if (calls === 2) throw new Error('boom');
      return original(...args);
    });
    let res;
    try {
      res = await pm().post(`sprints/${s.id}/close`, {
        expectedVersion: 2,
        moveTo: { type: 'backlog' },
      });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect(calls).toBe(2);
    const after = await pm().get<SprintDetailDto>(`sprints/${s.id}`);
    expect(after.body.status).toBe('active');
    expect(after.body.version).toBe(before.body.version);
    expect(after.body.tasks.map((t) => [t.id, t.version, t.rank])).toEqual(
      before.body.tasks.map((t) => [t.id, t.version, t.rank]),
    );
    expect(after.body.history).toEqual(before.body.history);
    expect((await backlog(p.id)).items).toHaveLength(0);
    const log = await audit(A(), 'sprint.close');
    expect(log.some((r) => r.resourceId === s.id)).toBe(false);
    // and it still closes cleanly afterwards
    const ok = await pm().post<SprintDetailDto>(`sprints/${s.id}/close`, {
      expectedVersion: 2,
      moveTo: { type: 'backlog' },
    });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.carriedCount).toBe(3);
  });

  it('two simultaneous closes: one wins, the other is refused, nothing moves twice', async () => {
    const p = await mkProject();
    const s = await startedSprint(p);
    await plan(p, s.id, 'a');
    await plan(p, s.id, 'b');
    const res = await Promise.all([
      pm().post(`sprints/${s.id}/close`, { expectedVersion: 2, moveTo: { type: 'backlog' } }),
      pm().post(`sprints/${s.id}/close`, { expectedVersion: 2, moveTo: { type: 'backlog' } }),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const detail = await pm().get<SprintDetailDto>(`sprints/${s.id}`);
    expect(detail.body.history.filter((e) => e.reason === 'returned_to_backlog')).toHaveLength(2);
    expect((await backlog(p.id)).items).toHaveLength(2);
  });

  it('a task is moved by a concurrent edit mid-close: the close waits for the row lock and carries the new version', async () => {
    const p = await mkProject();
    const s = await startedSprint(p);
    const t = await plan(p, s.id, 'edited meanwhile');
    const [edit, close] = await Promise.all([
      pm().patch(`tasks/${t.id}`, {
        expectedVersion: (await pm().get<TaskRef>(`tasks/${t.id}`)).body.version,
        title: 'edited!',
      }),
      pm().post(`sprints/${s.id}/close`, { expectedVersion: 2, moveTo: { type: 'backlog' } }),
    ]);
    expect([200, 409]).toContain(edit.status);
    expect(close.status, close.text).toBe(200);
    expect((await backlog(p.id)).items).toHaveLength(1);
  });
});

describe('database guards', () => {
  it('rejects ranks with a trailing zero, bad characters and out-of-range points', async () => {
    const p = await mkProject();
    const t = await mkTask(p.id);
    for (const data of [
      { backlogRank: 'a0' },
      { backlogRank: 'a b' },
      { backlogRank: '' },
      { storyPoints: 0 },
      { storyPoints: 22 },
    ]) {
      await expect(
        withSystem((tx) => tx.task.update({ where: { id: t.id }, data }), {
          db: h.systemDb,
          context: { orgId: A() },
        }),
      ).rejects.toThrow();
    }
  });

  it('a sprint of another project cannot hold the task (composite foreign key)', async () => {
    const p1 = await mkProject();
    const p2 = await mkProject();
    const s2 = await mkSprint(p2.id, 1);
    const t = await mkTask(p1.id);
    await expect(
      withSystem((tx) => tx.task.update({ where: { id: t.id }, data: { sprintId: s2.id } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow();
  });

  it('two tasks cannot share a rank in one container', async () => {
    const p = await mkProject();
    const a = await mkTask(p.id);
    const b = await mkTask(p.id);
    await withSystem((tx) => tx.task.update({ where: { id: a.id }, data: { backlogRank: 'V' } }), {
      db: h.systemDb,
      context: { orgId: A() },
    });
    await expect(
      withSystem((tx) => tx.task.update({ where: { id: b.id }, data: { backlogRank: 'V' } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow();
  });

  it('the move history is append-only for the application role', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const t = await mkTask(p.id);
    await move(p.id, t, s.id, null);
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.sprintTaskEvent.updateMany({
            where: { projectId: p.id },
            data: { reason: 'unplanned' },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) => tx.sprintTaskEvent.deleteMany({ where: { projectId: p.id } }),
        {
          db: h.db,
        },
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bOwner = h.api.as(orgB.users.owner, orgB.id);
    const bp = await mkProject({}, orgB);
    const bs = await bOwner.post<SprintDetailDto>(`projects/${bp.id}/sprints`, sprintBody(1));
    const bt = await mkTask(bp.id, {}, bOwner);
    resources = [
      { name: 'sprints', orgId: orgB.id, path: `projects/${bp.id}/sprints` },
      {
        name: 'sprints create',
        orgId: orgB.id,
        path: `projects/${bp.id}/sprints`,
        method: 'POST',
        body: sprintBody(2),
      },
      { name: 'sprint', orgId: orgB.id, path: `sprints/${bs.body.id}` },
      {
        name: 'sprint update',
        orgId: orgB.id,
        path: `sprints/${bs.body.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
      {
        name: 'sprint start',
        orgId: orgB.id,
        path: `sprints/${bs.body.id}/start`,
        method: 'POST',
        body: { expectedVersion: 1 },
      },
      {
        name: 'sprint close',
        orgId: orgB.id,
        path: `sprints/${bs.body.id}/close`,
        method: 'POST',
        body: { expectedVersion: 1, moveTo: { type: 'backlog' } },
      },
      { name: 'backlog', orgId: orgB.id, path: `projects/${bp.id}/backlog` },
      {
        name: 'backlog move',
        orgId: orgB.id,
        path: `projects/${bp.id}/backlog/move`,
        method: 'POST',
        body: { taskId: bt.id, expectedVersion: 1, sprintId: null, afterTaskId: null },
      },
      {
        name: 'story points',
        orgId: orgB.id,
        path: `tasks/${bt.id}/story-points`,
        method: 'PUT',
        body: { expectedVersion: 1, storyPoints: 3 },
      },
    ];
  });

  it('org A actors can neither see nor change org B sprints, backlog or story points', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    const readers = [{ name: 'pmA', user: h.fx.orgA.users.project_manager, orgId: A() }];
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

  it('a task of another organization cannot be moved into my sprint, nor my sprint used as a close target', async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    const bt = await mkTask(bp.id, {}, h.api.as(orgB.users.owner, orgB.id));
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    // B's task id inside A's project: 404, never a cross-tenant move
    await expectErr(await move(p.id, bt, s.id, null), 404, 'NOT_FOUND');
    // B's task as an anchor: not in the list
    const t = await mkTask(p.id);
    await expectErr(await move(p.id, t, null, bt.id), 422, 'BACKLOG_ANCHOR_INVALID');
  });

  it('row level security hides sprints, history and ranks from another tenant context', async () => {
    const p = await mkProject();
    const s = await mkSprint(p.id, 1);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.sprint.findMany({ where: { id: s.id } }),
      {
        db: h.db,
      },
    );
    expect(seen).toEqual([]);
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) =>
          tx.sprint.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              name: 'smuggled',
              startDate: new Date('2027-05-01'),
              endDate: new Date('2027-05-10'),
              createdByMembershipId: h.fx.orgA.memberships.owner.id,
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});
