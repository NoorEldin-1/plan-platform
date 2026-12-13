import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { silentLogger } from '../logger.js';
import { createHarness, type Harness } from '../testing/harness.js';
import '../testing/provided.js';
import { createWorkerFeatureFlags } from '../feature-flags.js';
import { AutomationTimersJob } from './timers.js';

// Task 4.1: timed automation triggers. The worker records exactly one run per due instant, under each tenant's own
// context, and advances the schedule; it never sees or writes another organization's workflows.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const definition = (trigger: Record<string, unknown>) => ({
  trigger,
  conditions: [],
  actions: [
    {
      key: 'notification.send',
      input: { recipientMembershipIds: ['00000000-0000-4000-8000-000000000000'], title: 'Hi' },
    },
  ],
});

async function workflow(
  orgId: string,
  trigger: Record<string, unknown>,
  nextFireAt: Date,
  over: { enabled?: boolean } = {},
): Promise<string> {
  const user = await h.factories.user({});
  const m = await h.factories.membership(orgId, user.id);
  return withSystem(
    async (tx) => {
      const w = await tx.workflow.create({
        data: { organizationId: orgId, name: 'Timer', createdByMembershipId: m.id, definition: {} },
      });
      const v = await tx.workflowVersion.create({
        data: {
          organizationId: orgId,
          workflowId: w.id,
          version: 1,
          definition: definition(trigger) as never,
          publishedByMembershipId: m.id,
        },
      });
      await tx.workflow.update({
        where: { id: w.id },
        data: {
          latestVersion: 1,
          currentVersionId: v.id,
          runAsMembershipId: m.id,
          triggerType: trigger.type as string,
          nextFireAt,
          enabled: over.enabled ?? true,
        },
      });
      return w.id;
    },
    { db: h.systemDb, context: { orgId } },
  );
}

const runsOf = (orgId: string, workflowId: string) =>
  withSystem(
    (tx) =>
      tx.workflowRun.findMany({
        where: { organizationId: orgId, workflowId },
        orderBy: { createdAt: 'asc' },
      }),
    { db: h.systemDb, context: { orgId } },
  );
const workflowRow = (orgId: string, id: string) =>
  withSystem((tx) => tx.workflow.findUniqueOrThrow({ where: { id } }), {
    db: h.systemDb,
    context: { orgId },
  });

const job = (now: Date, db = h.workerDb) =>
  new AutomationTimersJob({
    db,
    flags: createWorkerFeatureFlags(db),
    logger: silentLogger,
    options: { intervalMs: 1000, batchSize: 500 },
    clock: () => now,
  });

describe('automation timers', () => {
  it('an organization with automation switched off records no timer runs; other organizations fire', async () => {
    const off = await h.newOrg();
    const on = await h.newOrg();
    await withSystem(
      (tx) =>
        tx.tenantFeatureFlag.create({
          data: { organizationId: off, key: 'automation', enabled: false },
        }),
      { db: h.systemDb, context: { orgId: off } },
    );
    const due = new Date('2030-03-01T10:00:00.000Z');
    const offId = await workflow(off, { type: 'schedule', cron: '0 * * * *' }, due);
    const onId = await workflow(on, { type: 'schedule', cron: '0 * * * *' }, due);
    await job(new Date('2030-03-01T10:00:30.000Z')).tick();
    expect(await runsOf(off, offId)).toHaveLength(0);
    // the schedule still advances: the missed slot is not fired when the feature comes back
    expect((await workflowRow(off, offId)).nextFireAt?.toISOString()).toBe(
      '2030-03-01T11:00:00.000Z',
    );
    expect(await runsOf(on, onId)).toHaveLength(1);
  });

  it('records one run per due instant, advances a cron schedule, and is idempotent across schedulers', async () => {
    const orgId = await h.newOrg();
    const due = new Date('2030-01-14T10:00:00.000Z');
    const id = await workflow(orgId, { type: 'schedule', cron: '0 * * * *' }, due);
    const now = new Date('2030-01-14T10:00:30.000Z');
    const [a, b] = await Promise.all([job(now).tick(), job(now).tick()]);
    expect(a.failed + b.failed).toBe(0);
    const runs = await runsOf(orgId, id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'queued',
      triggerType: 'schedule',
      triggerKey: 'timer:2030-01-14T10:00:00.000Z',
      depth: 0,
    });
    expect((await workflowRow(orgId, id)).nextFireAt?.toISOString()).toBe(
      '2030-01-14T11:00:00.000Z',
    );
    // Not due again until the next instant.
    await job(new Date('2030-01-14T10:59:00.000Z')).tick();
    expect(await runsOf(orgId, id)).toHaveLength(1);
  });

  it('missed instants collapse into one run; a one-shot time fires once and is cleared', async () => {
    const orgId = await h.newOrg();
    const cron = await workflow(
      orgId,
      { type: 'schedule', cron: '*/5 * * * *' },
      new Date('2030-01-14T08:00:00Z'),
    );
    const once = await workflow(
      orgId,
      { type: 'at', at: '2030-01-14T08:30:00Z' },
      new Date('2030-01-14T08:30:00Z'),
    );
    const disabled = await workflow(
      orgId,
      { type: 'schedule', cron: '*/5 * * * *' },
      new Date('2030-01-14T08:00:00Z'),
      { enabled: false },
    );
    const now = new Date('2030-01-14T09:02:00Z');
    await job(now).tick();
    await job(now).tick();
    expect(await runsOf(orgId, cron)).toHaveLength(1);
    expect((await workflowRow(orgId, cron)).nextFireAt?.toISOString()).toBe(
      '2030-01-14T09:05:00.000Z',
    );
    const shot = await runsOf(orgId, once);
    expect(shot).toHaveLength(1);
    expect(shot[0]!.triggerType).toBe('at');
    expect((await workflowRow(orgId, once)).nextFireAt).toBeNull();
    expect(await runsOf(orgId, disabled)).toHaveLength(0);
  });

  it('cross-tenant: each run lands in its own organization and the worker cannot read workflows without a context', async () => {
    const orgA = await h.newOrg();
    const orgB = await h.newOrg();
    const at = new Date('2030-01-14T07:00:00Z');
    const a = await workflow(orgA, { type: 'schedule', cron: '0 * * * *' }, at);
    const b = await workflow(orgB, { type: 'schedule', cron: '0 * * * *' }, at);
    await job(new Date('2030-01-14T07:00:10Z')).tick();
    const ra = await runsOf(orgA, a);
    const rb = await runsOf(orgB, b);
    expect(ra.map((r) => r.organizationId)).toEqual([orgA]);
    expect(rb.map((r) => r.organizationId)).toEqual([orgB]);
    // No tenant context: RLS hides every workflow and run from the worker role.
    const seen = await h.workerDb.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*) AS n FROM workflow_runs`;
    expect(Number(seen[0]!.n)).toBe(0);
    // Inside org A's context, org B's run does not exist.
    const fromA = await h.workerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${orgA}, true)`;
      return tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM workflow_runs WHERE workflow_id = ${b}::uuid`;
    });
    expect(fromA).toEqual([]);
  });

  it('the worker role may record timer runs but not execute, edit or replay them', async () => {
    const orgId = await h.newOrg();
    const id = await workflow(
      orgId,
      { type: 'schedule', cron: '0 * * * *' },
      new Date('2030-01-14T06:00:00Z'),
    );
    await job(new Date('2030-01-14T06:00:01Z')).tick();
    const [run] = await runsOf(orgId, id);
    const attempt = h.workerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      await tx.$executeRaw`UPDATE workflow_runs SET status = 'succeeded' WHERE id = ${run!.id}::uuid`;
    });
    await expect(attempt).rejects.toThrow(/permission denied/);
    const enable = h.workerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      await tx.$executeRaw`UPDATE workflows SET enabled = false WHERE id = ${id}::uuid`;
    });
    await expect(enable).rejects.toThrow(/permission denied/);
  });
});
