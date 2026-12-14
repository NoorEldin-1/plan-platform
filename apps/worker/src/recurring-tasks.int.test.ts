import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { silentLogger } from './logger.js';
import { RecurringTasksJob } from './recurring-tasks/index.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';
import { inTenant } from './tenant.js';

// Recurring tasks: the worker materialises one task per occurrence of a recurring template, under each tenant's own
// context, exactly once however often or concurrently it runs, and never reaches another organization's templates.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

let seq = 0;
interface Fixture {
  orgId: string;
  membershipId: string;
  assigneeId: string;
  projectId: string;
  projectCode: string;
}

/** An organization with an active project (the runner owns it, a second member is on it) and nothing else. */
async function fixture(): Promise<Fixture> {
  const orgId = await h.newOrg();
  const runner = await h.factories.user({});
  const assignee = await h.factories.user({});
  const m = await h.factories.membership(orgId, runner.id);
  const a = await h.factories.membership(orgId, assignee.id);
  const projectCode = `R${String(++seq).padStart(3, '0')}`;
  const projectId = await withSystem(
    async (tx) => {
      const p = await tx.project.create({
        data: {
          organizationId: orgId,
          code: projectCode,
          title: 'Recurring',
          ownerMembershipId: m.id,
          startDate: new Date('2030-01-01'),
          targetDate: new Date('2031-01-01'),
          status: 'active',
        },
      });
      await tx.projectMember.createMany({
        data: [
          { organizationId: orgId, projectId: p.id, membershipId: m.id, role: 'manager' },
          { organizationId: orgId, projectId: p.id, membershipId: a.id, role: 'contributor' },
        ],
      });
      return p.id;
    },
    { db: h.systemDb, context: { orgId } },
  );
  return { orgId, membershipId: m.id, assigneeId: a.id, projectId, projectCode };
}

const RULE = { frequency: 'daily', interval: 1, time: '09:00', startsOn: '2030-01-01' };

async function template(
  f: Fixture,
  over: { name?: string; next?: Date; blueprint?: Record<string, unknown>; by?: string } = {},
): Promise<string> {
  const row = await withSystem(
    (tx) =>
      tx.taskTemplate.create({
        data: {
          organizationId: f.orgId,
          projectId: f.projectId,
          name: over.name ?? `T${++seq}`,
          blueprint: (over.blueprint ?? {
            title: 'Daily stand-up notes',
            priority: 'high',
            status: 'todo',
            estimateMinutes: 30,
            tags: ['routine'],
            checklist: ['Collect updates', 'Post summary'],
            acceptanceCriteria: ['Posted before noon'],
            assigneeMembershipIds: [f.assigneeId],
            dueOffsetDays: 2,
          }) as never,
          recurrenceRule: RULE,
          recurrenceTimeZone: 'UTC',
          recurrenceEnabled: true,
          nextOccurrenceAt: over.next ?? new Date('2030-03-01T09:00:00.000Z'),
          recurrenceByMembershipId: over.by ?? f.membershipId,
          createdByMembershipId: f.membershipId,
        },
      }),
    { db: h.systemDb, context: { orgId: f.orgId } },
  );
  return row.id;
}

const tasksOf = (f: Fixture) =>
  withSystem(
    (tx) =>
      tx.task.findMany({
        where: { organizationId: f.orgId, projectId: f.projectId },
        orderBy: { number: 'asc' },
        include: { assignees: true, checklistItems: { orderBy: { position: 'asc' } } },
      }),
    { db: h.systemDb, context: { orgId: f.orgId } },
  );
const occurrencesOf = (f: Fixture, templateId: string) =>
  withSystem(
    (tx) =>
      tx.taskTemplateOccurrence.findMany({
        where: { organizationId: f.orgId, templateId },
        orderBy: { occurrenceKey: 'asc' },
      }),
    { db: h.systemDb, context: { orgId: f.orgId } },
  );
const templateRow = (f: Fixture, id: string) =>
  withSystem((tx) => tx.taskTemplate.findUniqueOrThrow({ where: { id } }), {
    db: h.systemDb,
    context: { orgId: f.orgId },
  });

const job = (
  now: Date,
  over: { maxPerTemplate?: number; catchUpMs?: number } = {},
  db = h.workerDb,
) =>
  new RecurringTasksJob({
    db,
    logger: silentLogger,
    options: {
      intervalMs: 1000,
      batchSize: 500,
      maxPerTemplate: over.maxPerTemplate ?? 10,
      catchUpMs: over.catchUpMs ?? 7 * 86_400_000,
    },
    clock: () => now,
  });

describe('recurring tasks', () => {
  it('creates the task of a due occurrence from the blueprint and advances the schedule', async () => {
    const f = await fixture();
    const id = await template(f);
    const result = await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    expect(result).toMatchObject({ created: 1, failed: 0 });

    const [task, ...rest] = await tasksOf(f);
    expect(rest).toHaveLength(0);
    expect(task).toMatchObject({
      code: `${f.projectCode}-1`,
      number: 1,
      title: 'Daily stand-up notes',
      status: 'todo',
      priority: 'high',
      estimateMinutes: 30,
      tags: ['routine'],
      createdByMembershipId: f.membershipId,
    });
    expect(task?.dueDate?.toISOString().slice(0, 10)).toBe('2030-03-03');
    expect(task?.checklistItems.map((c) => c.text)).toEqual(['Collect updates', 'Post summary']);
    expect(task?.assignees.map((a) => a.membershipId)).toEqual([f.assigneeId]);
    expect(task?.acceptanceCriteria).toEqual([
      expect.objectContaining({ text: 'Posted before noon', done: false }),
    ]);

    const occ = await occurrencesOf(f, id);
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({
      occurrenceKey: '2030-03-01',
      outcome: 'created',
      taskId: task?.id,
    });
    const row = await templateRow(f, id);
    expect(row.nextOccurrenceAt?.toISOString()).toBe('2030-03-02T09:00:00.000Z');
    expect(row.lastGeneratedAt).not.toBeNull();
    expect(row.recurrenceEnabled).toBe(true);
  });

  it('writes the audit row, the task.created event and an assignment notification', async () => {
    const f = await fixture();
    await template(f);
    await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    const [task] = await tasksOf(f);
    const { audits, events } = await withSystem(
      async (tx) => ({
        audits: await tx.auditLog.findMany({
          where: { organizationId: f.orgId, operation: 'task.recurring_create' },
        }),
        events: await tx.outboxEvent.findMany({
          where: { organizationId: f.orgId, resourceId: task?.id },
        }),
      }),
      { db: h.systemDb, context: { orgId: f.orgId } },
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actorUserId).toBeNull();
    expect(events.map((e) => e.eventType).sort()).toEqual([
      'notification.requested',
      'task.created',
    ]);
    const note = events.find((e) => e.eventType === 'notification.requested');
    expect(note?.payload).toMatchObject({
      version: 1,
      eventType: 'task.assigned',
      category: 'task',
      link: `/tasks/${task?.id}`,
    });
  });

  it('is idempotent: another scan, or two scanners at once, create nothing more for the same occurrence', async () => {
    const f = await fixture();
    const id = await template(f);
    const now = new Date('2030-03-01T09:00:30.000Z');
    const results = await Promise.all([job(now).tick(), job(now).tick(), job(now).tick()]);
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(1);
    await job(now).tick();
    expect(await tasksOf(f)).toHaveLength(1);
    expect(await occurrencesOf(f, id)).toHaveLength(1);
  });

  it('the unique (template, occurrence) key stops a second task even if the schedule was rewound', async () => {
    const f = await fixture();
    const id = await template(f);
    const now = new Date('2030-03-01T09:00:30.000Z');
    await job(now).tick();
    // simulate a crash after the task was written but before the schedule moved
    await withSystem(
      (tx) =>
        tx.taskTemplate.update({
          where: { id },
          data: { nextOccurrenceAt: new Date('2030-03-01T09:00:00.000Z') },
        }),
      { db: h.systemDb, context: { orgId: f.orgId } },
    );
    const r = await job(now, { maxPerTemplate: 1 }).tick();
    expect(r).toMatchObject({ created: 0, duplicates: 1 });
    expect(await tasksOf(f)).toHaveLength(1);
    expect((await templateRow(f, id)).nextOccurrenceAt?.toISOString()).toBe(
      '2030-03-02T09:00:00.000Z',
    );
  });

  it('catches up missed occurrences one task each, within the per-scan cap', async () => {
    const f = await fixture();
    const id = await template(f);
    await job(new Date('2030-03-03T10:00:00.000Z'), { maxPerTemplate: 2 }).tick();
    expect((await occurrencesOf(f, id)).map((o) => o.occurrenceKey)).toEqual([
      '2030-03-01',
      '2030-03-02',
    ]);
    expect(await tasksOf(f)).toHaveLength(2);
    await job(new Date('2030-03-03T10:00:00.000Z'), { maxPerTemplate: 5 }).tick();
    expect(await tasksOf(f)).toHaveLength(3);
  });

  it('records occurrences missed for longer than the catch-up window as skipped, without a task', async () => {
    const f = await fixture();
    const id = await template(f, { next: new Date('2030-03-01T09:00:00.000Z') });
    await job(new Date('2030-03-10T12:00:00.000Z'), {
      catchUpMs: 86_400_000,
      maxPerTemplate: 100,
    }).tick();
    const occ = await occurrencesOf(f, id);
    expect(occ.filter((o) => o.outcome === 'skipped').map((o) => o.occurrenceKey)).toContain(
      '2030-03-01',
    );
    expect(occ.find((o) => o.occurrenceKey === '2030-03-01')).toMatchObject({
      reason: 'missed',
      taskId: null,
    });
    // the recent ones were created
    expect(occ.some((o) => o.outcome === 'created' && o.occurrenceKey === '2030-03-10')).toBe(true);
    expect((await tasksOf(f)).length).toBe(occ.filter((o) => o.outcome === 'created').length);
  });

  it('ends the series after the last occurrence', async () => {
    const f = await fixture();
    const id = await withSystem(
      (tx) =>
        tx.taskTemplate.create({
          data: {
            organizationId: f.orgId,
            projectId: f.projectId,
            name: 'Ends',
            blueprint: { title: 'Once' },
            recurrenceRule: { ...RULE, endsOn: '2030-03-01' },
            recurrenceTimeZone: 'UTC',
            recurrenceEnabled: true,
            nextOccurrenceAt: new Date('2030-03-01T09:00:00.000Z'),
            recurrenceByMembershipId: f.membershipId,
            createdByMembershipId: f.membershipId,
          },
        }),
      { db: h.systemDb, context: { orgId: f.orgId } },
    ).then((r) => r.id);
    await job(new Date('2030-03-05T09:00:00.000Z')).tick();
    const row = await templateRow(f, id);
    expect(row.recurrenceEnabled).toBe(false);
    expect(row.nextOccurrenceAt).toBeNull();
    expect(await tasksOf(f)).toHaveLength(1);
  });

  it('leaves archived projects alone and pauses the series when its owner left the project', async () => {
    const archived = await fixture();
    const aid = await template(archived);
    await withSystem(
      (tx) =>
        tx.project.update({
          where: { id: archived.projectId },
          data: { status: 'archived', archivedAt: new Date() },
        }),
      { db: h.systemDb, context: { orgId: archived.orgId } },
    );
    const gone = await fixture();
    const gid = await template(gone);
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${gone.membershipId}::uuid`,
      { db: h.systemDb, context: { orgId: gone.orgId } },
    );
    const r = await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    expect(r.failed).toBe(0);
    expect(await tasksOf(archived)).toHaveLength(0);
    expect((await templateRow(archived, aid)).nextOccurrenceAt?.toISOString()).toBe(
      '2030-03-01T09:00:00.000Z',
    );
    expect(await tasksOf(gone)).toHaveLength(0);
    const paused = await templateRow(gone, gid);
    expect(paused.recurrenceEnabled).toBe(false);
    const audit = await withSystem(
      (tx) =>
        tx.auditLog.findMany({
          where: { organizationId: gone.orgId, operation: 'task_template.recurrence_pause' },
        }),
      { db: h.systemDb, context: { orgId: gone.orgId } },
    );
    expect(audit).toHaveLength(1);
  });

  it('drops assignees who are no longer active members of the project', async () => {
    const f = await fixture();
    await template(f);
    await withSystem(
      (tx) =>
        tx.projectMember.deleteMany({
          where: { organizationId: f.orgId, membershipId: f.assigneeId },
        }),
      { db: h.systemDb, context: { orgId: f.orgId } },
    );
    await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    const [task] = await tasksOf(f);
    expect(task?.assignees).toEqual([]);
  });

  it('numbers generated tasks after the project’s existing ones', async () => {
    const f = await fixture();
    await template(f);
    await withSystem(
      (tx) =>
        tx.$executeRaw`INSERT INTO project_task_counters (organization_id, project_id, last_number) VALUES (${f.orgId}::uuid, ${f.projectId}::uuid, 41)`,
      { db: h.systemDb, context: { orgId: f.orgId } },
    );
    await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    expect((await tasksOf(f))[0]?.code).toBe(`${f.projectCode}-42`);
  });
});

describe('tenant isolation', () => {
  it('each template is handled in its own tenant; both organizations get their task', async () => {
    const a = await fixture();
    const b = await fixture();
    await template(a);
    await template(b);
    const r = await job(new Date('2030-03-01T09:00:30.000Z')).tick();
    expect(r.created).toBeGreaterThanOrEqual(2);
    expect(await tasksOf(a)).toHaveLength(1);
    expect(await tasksOf(b)).toHaveLength(1);
  });

  it('the generation function refuses another tenant: a foreign template is stale, a foreign org id is rejected', async () => {
    const a = await fixture();
    const b = await fixture();
    const bTemplate = await template(b);
    const next = new Date('2030-03-01T09:00:00.000Z');
    const out = await inTenant(
      h.workerDb,
      a.orgId,
      (tx) =>
        tx.$queryRaw<{ outcome: string }[]>`
          SELECT plan_generate_recurring_task(${a.orgId}::uuid, ${bTemplate}::uuid, ${next}::timestamptz,
                 '2030-03-01', NULL::timestamptz, false) AS outcome`,
    );
    expect(out[0]?.outcome).toBe('stale');
    await expect(
      inTenant(
        h.workerDb,
        a.orgId,
        (tx) =>
          tx.$queryRaw`SELECT plan_generate_recurring_task(${b.orgId}::uuid, ${bTemplate}::uuid, ${next}::timestamptz,
                 '2030-03-01', NULL::timestamptz, false)`,
      ),
    ).rejects.toThrow(/tenant context/);
    expect(await tasksOf(b)).toHaveLength(0);
  });

  it('the worker role has no direct access to the template tables', async () => {
    await expect(h.workerDb.$queryRaw`SELECT 1 FROM task_templates LIMIT 1`).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      h.workerDb.$queryRaw`SELECT 1 FROM task_template_occurrences LIMIT 1`,
    ).rejects.toThrow(/permission denied/);
  });

  it('the application role cannot call the worker functions', async () => {
    await expect(
      h.appDb.$queryRaw`SELECT * FROM plan_task_recurrence_due(now(), 10)`,
    ).rejects.toThrow(/permission denied/);
  });
});
