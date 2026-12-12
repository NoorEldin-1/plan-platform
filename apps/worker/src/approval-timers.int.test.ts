import { randomUUID } from 'node:crypto';
import { createDb, withSystem, type PrismaClient, type Tx } from '@plan/database';
import {
  ApprovalEngine,
  type ExceptionOwnerSpec,
  type TemplateDefinition,
} from '@plan/workflow-engine';
import { createRequestRows, PrismaDirectory } from '@plan/workflow-engine/store';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { ApprovalTimerJob } from './jobs/approval-timers.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 2.9: the worker fires approval reminders and escalations, exactly once, with any number of workers,
// and with no more database privilege than that needs.

let h: Harness;
let secondWorkerDb: PrismaClient;
const HOUR = 3_600_000;

beforeAll(async () => {
  h = await createHarness(inject('infra'));
  secondWorkerDb = createDb({
    connectionString: h.infra.workerUrl,
    max: 4,
    applicationName: 'plan-worker-test-2',
  });
});
afterEach(async () => {
  await h.stopAll();
});
afterAll(async () => {
  await secondWorkerDb?.$disconnect();
  await h?.close();
});

interface World {
  orgId: string;
  submitter: string;
  a: string;
  b: string;
  boss: string;
  lead: string;
  departmentId: string;
}

async function world(): Promise<World> {
  const f = h.factories;
  const orgId = await h.newOrg();
  const member = async (
    label: string,
    over: { departmentId?: string; reportsTo?: string } = {},
  ) => {
    const user = await f.user({ displayName: label });
    return (
      await f.membership(orgId, user.id, {
        ...(over.departmentId ? { departmentId: over.departmentId } : {}),
        ...(over.reportsTo ? { reportsToMembershipId: over.reportsTo } : {}),
      })
    ).id;
  };
  const lead = await member('Lead');
  const department = await f.department(orgId, { managerMembershipId: lead });
  const boss = await member('Boss');
  await f.role(orgId, { key: 'escalators', name: 'escalators', permissions: ['approval.decide'] });
  await f.grantRole(orgId, boss, 'escalators', { type: 'organization' });
  const submitter = await member('Submitter', { departmentId: department.id, reportsTo: lead });
  return {
    orgId,
    submitter,
    a: await member('Approver A'),
    b: await member('Approver B'),
    boss,
    lead,
    departmentId: department.id,
  };
}

const sys = <T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });

/** A pending request whose step is already past its reminder (1h) and escalation (2h) times. */
async function pendingRequest(
  w: World,
  escalateTo: ExceptionOwnerSpec = { type: 'person', membershipId: w.boss },
  options: { reminderOnly?: boolean; approvers?: string[] } = {},
): Promise<string> {
  const definition: TemplateDefinition = {
    exceptionOwner: { type: 'person', membershipId: w.boss },
    separationOfDuties: true,
    steps: [
      {
        key: 'review',
        name: 'Review',
        approvers: (options.approvers ?? [w.a, w.b]).map((membershipId) => ({
          type: 'person' as const,
          membershipId,
        })),
        rule: { mode: 'all' },
        dueInHours: 3,
        escalation: options.reminderOnly
          ? { remindAfterHours: 1 }
          : { remindAfterHours: 1, escalateAfterHours: 2, escalateTo },
      },
    ],
  };
  return sys(w.orgId, async (tx) => {
    const template = await tx.approvalTemplate.create({
      data: {
        organizationId: w.orgId,
        key: `t-${randomUUID().slice(0, 8)}`,
        name: 'T',
        resourceType: 'doc',
      },
    });
    const version = await tx.approvalTemplateVersion.create({
      data: {
        organizationId: w.orgId,
        templateId: template.id,
        version: 1,
        definition: definition as never,
      },
    });
    const id = randomUUID();
    const resourceId = randomUUID();
    const engine = new ApprovalEngine(new PrismaDirectory(tx, w.orgId), () => new Date());
    const { state } = await engine.start({
      id,
      resourceType: 'doc',
      resourceRevision: 1,
      submitterId: w.submitter,
      data: {},
      definition,
    });
    await createRequestRows(
      tx,
      {
        organizationId: w.orgId,
        templateId: template.id,
        templateVersionId: version.id,
        templateVersion: 1,
        templateKey: template.key,
        resourceType: 'doc',
        resourceId,
        resourceRevision: 1,
        submitterMembershipId: w.submitter,
        supersedesRequestId: null,
        correlationId: null,
        data: {},
        definition,
      },
      state,
    );
    return id;
  });
}

const job = (opts: { hours: number; db?: PrismaClient; batchSize?: number }) =>
  new ApprovalTimerJob({
    db: opts.db ?? h.workerDb,
    logger: silentLogger,
    options: { intervalMs: 50, batchSize: opts.batchSize ?? 500 },
    clock: () => new Date(Date.now() + opts.hours * HOUR),
  });

const events = (orgId: string, requestId: string) =>
  sys(orgId, (tx) =>
    tx.outboxEvent.findMany({ where: { resourceId: requestId }, orderBy: { createdAt: 'asc' } }),
  );
const stepOf = (orgId: string, requestId: string) =>
  sys(orgId, (tx) =>
    tx.approvalRequestStep.findFirstOrThrow({ where: { requestId }, include: { approvers: true } }),
  );
const ours = (r: { due: number }, n: number) => expect(r.due).toBeGreaterThanOrEqual(n);

describe('approval timers: reminder and escalation', () => {
  it('does nothing before a timer is due', async () => {
    const w = await world();
    const id = await pendingRequest(w);
    const r = await job({ hours: 0.5 }).tick();
    expect(r.failed).toBe(0);
    expect(await events(w.orgId, id)).toEqual([]);
    expect((await stepOf(w.orgId, id)).remindedAt).toBeNull();
  });

  it('sends the reminder once, then escalates once, adding the escalation approver', async () => {
    const w = await world();
    const id = await pendingRequest(w);

    const first = await job({ hours: 1.5 }).tick();
    expect(first.failed).toBe(0);
    ours(first, 1);
    let step = await stepOf(w.orgId, id);
    expect(step.remindedAt).not.toBeNull();
    expect(step.escalatedAt).toBeNull();
    expect((await events(w.orgId, id)).map((e) => e.eventType)).toEqual(['approval.reminder.due']);

    await job({ hours: 3 }).tick();
    step = await stepOf(w.orgId, id);
    expect(step.escalatedAt).not.toBeNull();
    expect(step.approvers.map((x) => [x.membershipId, x.source]).sort()).toEqual(
      [
        [w.a, 'resolved'],
        [w.b, 'resolved'],
        [w.boss, 'escalation'],
      ].sort(),
    );
    const trail = await events(w.orgId, id);
    expect(trail.map((e) => e.eventType)).toEqual(['approval.reminder.due', 'approval.escalated']);
    expect(trail[1]?.payload).toMatchObject({
      requestId: id,
      escalatedToMembershipIds: [w.boss],
      unresolved: false,
    });
    const keys = trail.map((e) => (e.payload as { eventKey: string }).eventKey);
    expect(new Set(keys).size).toBe(2);

    // nothing is left: a third scan is a no-op for this request
    await job({ hours: 10 }).tick();
    expect(await events(w.orgId, id)).toHaveLength(2);
    const request = await sys(w.orgId, (tx) =>
      tx.approvalRequest.findUniqueOrThrow({ where: { id } }),
    );
    expect(request.status).toBe('pending'); // escalation never decides anything
    expect(request.version).toBe(3);
    const audit = await sys(w.orgId, (tx) => tx.auditLog.findMany({ where: { resourceId: id } }));
    expect(audit.filter((a) => a.operation === 'approval.timers.fire')).toHaveLength(2);
    expect(audit.every((a) => a.actorUserId === null)).toBe(true);
  });

  it('resolves an escalation target given as a role, using only its narrow read grants', async () => {
    const w = await world();
    const id = await pendingRequest(w, { type: 'role', roleKey: 'escalators' });
    const r = await job({ hours: 3 }).tick();
    expect(r.failed).toBe(0);
    const step = await stepOf(w.orgId, id);
    expect(
      step.approvers.filter((x) => x.source === 'escalation').map((x) => x.membershipId),
    ).toEqual([w.boss]);
  });

  it('a reminder-only step is reminded once and never escalated', async () => {
    const w = await world();
    const id = await pendingRequest(w, undefined, { reminderOnly: true });
    await job({ hours: 5 }).tick();
    await job({ hours: 6 }).tick();
    expect((await events(w.orgId, id)).map((e) => e.eventType)).toEqual(['approval.reminder.due']);
  });

  it('skips requests that are no longer pending or whose step is not active', async () => {
    const w = await world();
    const closed = await pendingRequest(w);
    await sys(w.orgId, (tx) =>
      tx.approvalRequest.update({
        where: { id: closed },
        data: { status: 'cancelled', closedAt: new Date(), currentStepIndex: null },
      }),
    );
    const waiting = await pendingRequest(w);
    await sys(w.orgId, (tx) =>
      tx.approvalRequestStep.updateMany({
        where: { requestId: waiting },
        data: { status: 'waiting' },
      }),
    );
    await job({ hours: 5 }).tick();
    expect(await events(w.orgId, closed)).toEqual([]);
    expect(await events(w.orgId, waiting)).toEqual([]);
  });

  it('handles several tenants in one scan, each under its own tenant context', async () => {
    const w1 = await world();
    const w2 = await world();
    const a = await pendingRequest(w1);
    const b = await pendingRequest(w2);
    const r = await job({ hours: 3 }).tick();
    expect(r.failed).toBe(0);
    expect((await events(w1.orgId, a)).length).toBe(2);
    expect((await events(w2.orgId, b)).length).toBe(2);
    // the escalation approver of one tenant is never a member of the other
    expect((await stepOf(w1.orgId, a)).approvers.map((x) => x.membershipId)).not.toContain(w2.boss);
  });
});

describe('approval timers: concurrency', () => {
  it('two workers scanning at the same time fire every timer exactly once', async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 8; i += 1) ids.push(await pendingRequest(w));

    for (let round = 0; round < 2; round += 1) {
      const hours = round === 0 ? 1.5 : 3; // reminders first, then (reminders already done) escalations
      const [x, y] = await Promise.all([
        job({ hours, db: h.workerDb }).tick(),
        job({ hours, db: secondWorkerDb }).tick(),
      ]);
      expect(x.failed + y.failed).toBe(0);
      const mine = ids.length;
      expect(x.fired + y.fired).toBeGreaterThanOrEqual(mine); // other tenants' leftovers may add to it
      expect(x.reminders + y.reminders + x.escalations + y.escalations).toBeGreaterThanOrEqual(
        mine,
      );
    }
    for (const id of ids) {
      const trail = await events(w.orgId, id);
      expect(
        trail.map((e) => e.eventType),
        id,
      ).toEqual(['approval.reminder.due', 'approval.escalated']);
      const step = await stepOf(w.orgId, id);
      expect(step.approvers.filter((x) => x.source === 'escalation')).toHaveLength(1);
      const request = await sys(w.orgId, (tx) =>
        tx.approvalRequest.findUniqueOrThrow({ where: { id } }),
      );
      expect(request.version).toBe(3); // one bump per fired timer run, never two for the same timer
    }
  });

  it('two workers racing on the SAME request in one run: one fires, the other finds nothing left', async () => {
    const w = await world();
    const id = await pendingRequest(w);
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        job({ hours: 3, db: i % 2 ? secondWorkerDb : h.workerDb }).tick(),
      ),
    );
    expect(results.reduce((n, r) => n + r.failed, 0)).toBe(0);
    const trail = await events(w.orgId, id);
    expect(trail.map((e) => e.eventType).sort()).toEqual([
      'approval.escalated',
      'approval.reminder.due',
    ]);
    const audit = await sys(w.orgId, (tx) =>
      tx.auditLog.findMany({ where: { resourceId: id, operation: 'approval.timers.fire' } }),
    );
    expect(audit).toHaveLength(1);
  });

  it('the scan loop runs on its own and stops cleanly', async () => {
    const w = await world();
    const id = await pendingRequest(w);
    const runner = job({ hours: 3 });
    runner.start();
    const deadline = Date.now() + 20_000;
    while ((await events(w.orgId, id)).length < 2 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    await runner.stop();
    expect((await events(w.orgId, id)).map((e) => e.eventType).sort()).toEqual([
      'approval.escalated',
      'approval.reminder.due',
    ]);
  });
});

describe('approval timers: what the worker role can and cannot do', () => {
  const tenant = async <T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const { inTenant } = await import('./tenant.js');
    return inTenant(h.workerDb, orgId, fn);
  };

  it('cannot approve, reject or otherwise change a request, a step or an approver', async () => {
    const w = await world();
    const id = await pendingRequest(w);
    const attempts: [string, (tx: Tx) => Promise<unknown>][] = [
      [
        'change the status',
        (tx) =>
          tx.approvalRequest.updateMany({
            where: { id },
            data: { status: 'approved', closedAt: new Date() },
          }),
      ],
      [
        'change the final reason',
        (tx) => tx.approvalRequest.updateMany({ where: { id }, data: { finalReason: 'x' } }),
      ],
      [
        'complete a step',
        (tx) =>
          tx.approvalRequestStep.updateMany({
            where: { requestId: id },
            data: { status: 'approved' },
          }),
      ],
      [
        'change an approver',
        (tx) =>
          tx.approvalStepApprover.updateMany({
            where: { requestId: id },
            data: { status: 'decided' },
          }),
      ],
      ['delete a request', (tx) => tx.approvalRequest.deleteMany({ where: { id } })],
    ];
    for (const [name, run] of attempts) {
      await expect(tenant(w.orgId, run), name).rejects.toThrow(/permission denied|denied/i);
    }
  });

  it('cannot record a decision, create a request or edit a template', async () => {
    const w = await world();
    const id = await pendingRequest(w);
    const step = await stepOf(w.orgId, id);
    await expect(
      tenant(w.orgId, (tx) =>
        tx.approvalDecision.create({
          data: {
            organizationId: w.orgId,
            requestId: id,
            stepId: step.id,
            approverMembershipId: w.a,
            actorMembershipId: w.a,
            decision: 'approve',
            resourceRevision: 1,
            requestVersion: 1,
            ruleResult: {},
          },
        }),
      ),
    ).rejects.toThrow(/denied/i);
    await expect(
      tenant(w.orgId, (tx) => tx.approvalTemplate.updateMany({ data: { name: 'x' } })),
    ).rejects.toThrow(/denied/i);
  });

  it('cannot write outbox events or audit rows directly, nor read memberships beyond the directory columns', async () => {
    const w = await world();
    await expect(
      tenant(w.orgId, (tx) =>
        tx.outboxEvent.createMany({
          data: [{ organizationId: w.orgId, eventType: 'approval.escalated', payload: {} }],
        }),
      ),
    ).rejects.toThrow(/denied/i);
    await expect(
      tenant(w.orgId, (tx) =>
        tx.auditLog.createMany({
          data: [{ organizationId: w.orgId, operation: 'x', resourceType: 'y' }],
        }),
      ),
    ).rejects.toThrow(/denied/i);
    await expect(tenant(w.orgId, (tx) => tx.membership.findMany())).rejects.toThrow(/denied/i);
    await expect(tenant(w.orgId, (tx) => tx.user.findMany())).rejects.toThrow(/denied/i);
  });

  it('the emit function refuses a foreign tenant, other event types and an unknown request', async () => {
    const w = await world();
    const other = await world();
    const id = await pendingRequest(w);
    const call = (orgId: string, ctxOrg: string, request: string, events: unknown) =>
      tenant(
        ctxOrg,
        (tx) =>
          tx.$queryRaw`SELECT plan_approval_timer_emit(${orgId}::uuid, ${request}::uuid, 2, ${JSON.stringify(events)}::jsonb, NULL)::int`,
      );
    const ok = [{ eventType: 'approval.escalated', payload: {} }];
    await expect(call(other.orgId, w.orgId, id, ok)).rejects.toThrow(/tenant context/);
    await expect(
      call(w.orgId, w.orgId, id, [{ eventType: 'approval.request.closed', payload: {} }]),
    ).rejects.toThrow(/only approval reminder/);
    await expect(
      call(w.orgId, w.orgId, id, [{ eventType: 'invitation.created', payload: {} }]),
    ).rejects.toThrow(/only approval reminder/);
    await expect(call(w.orgId, w.orgId, id, [])).rejects.toThrow(/1 to 20/);
    await expect(call(w.orgId, w.orgId, randomUUID(), ok)).rejects.toThrow(/not found/);
    expect(await events(w.orgId, id)).toEqual([]);
  });

  it('the discovery and emit functions belong to the worker alone', async () => {
    await expect(
      h.appDb.$queryRaw`SELECT * FROM plan_approval_timers_due(now(), 10)`,
    ).rejects.toThrow(/permission denied/i);
    await expect(
      h.appDb
        .$queryRaw`SELECT plan_approval_timer_emit(${randomUUID()}::uuid, ${randomUUID()}::uuid, 1, '[]'::jsonb, NULL)`,
    ).rejects.toThrow(/permission denied/i);
  });

  it('discovery returns identifiers only and only requests that are actually due', async () => {
    const w = await world();
    const due = await pendingRequest(w);
    const rows = await h.workerDb.$queryRaw<{ organization_id: string; request_id: string }[]>`
      SELECT * FROM plan_approval_timers_due(${new Date(Date.now() + 3 * HOUR)}::timestamptz, 500)`;
    expect(rows.map((r) => r.request_id)).toContain(due);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['organization_id', 'request_id']);
    const none = await h.workerDb.$queryRaw<{ request_id: string }[]>`
      SELECT * FROM plan_approval_timers_due(${new Date(Date.now() - HOUR)}::timestamptz, 500)`;
    expect(none.map((r) => r.request_id)).not.toContain(due);
    // and without the function the worker still sees nothing across tenants
    const bare = await h.workerDb.$queryRaw<unknown[]>`SELECT 1 FROM approval_requests`;
    expect(bare).toHaveLength(0);
  });
});
