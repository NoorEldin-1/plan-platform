import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { withSystem, type Tx } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { getMetrics } from '@plan/observability';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import { AutomationRegistry } from './actions/registry.js';
import type { RunDto, StepDto, WorkflowDto } from './automation.service.js';
import { AutomationRunner } from './engine/runner.js';
import { ENGINE_LIMITS } from './engine/guards.js';

/** plan_automation_runs_total{status="succeeded"} as the process exposes it. */
async function succeededRuns(): Promise<number> {
  const metric = await getMetrics().automationRuns.get();
  return metric.values.find((v) => v.labels.status === 'succeeded')?.value ?? 0;
}

// Task 4.1: run execution against the real stack. Events recorded by business changes start runs in the same
// transaction; the runner executes them under the run identity, re-checked at every step. Covers version pinning,
// entitlement revoked mid-run, bounded retries + failed-run queue, audited replay (completed steps not redone), and
// loop prevention (A -> B -> A).

let h: OrgAccessHarness;
let runner: AutomationRunner;
let receiver: Server;
let receiverUrl: string;
const received: { path: string; body: string }[] = [];
/** Paths the test double answers with 503. */
const failing = new Set<string>();

beforeAll(async () => {
  // The outbound test double listens on loopback: allowed only by this development switch (refused in production).
  process.env.AUTOMATION_OUTBOUND_ALLOW_PRIVATE = '1';
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body });
      res.writeHead(failing.has(req.url ?? '') ? 503 : 204).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  h = await bootOrgAccess(inject('infra'));
  runner = h.app.get(AutomationRunner);
  const registry = h.app.get(AutomationRegistry);
  // A test-only action that revokes the run identity's grants (entitlement revoked between two steps).
  registry.register({
    key: 'test.revoke_identity',
    inputSchema: z.strictObject({}),
    requiredPermission: 'automation.manage',
    async execute({ actor }) {
      await withSystem(
        (tx) =>
          tx.membershipRoleGrant.updateMany({
            where: {
              organizationId: actor.organizationId,
              membershipId: actor.membershipId,
              revokedAt: null,
            },
            data: { revokedAt: new Date() },
          }),
        { db: h.systemDb, context: { orgId: actor.organizationId } },
      );
      return { revoked: true };
    },
  });
});
afterAll(async () => {
  delete process.env.AUTOMATION_OUTBOUND_ALLOW_PRIVATE;
  await h?.close();
  await new Promise<void>((r) => receiver.close(() => r()));
});

type Run = RunDto & { steps: StepDto[] };
let seq = 0;

interface World {
  t: TestOrg;
  orgId: string;
  owner: ActingClient;
  ownerMembershipId: string;
  projectId: string;
  sys<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

async function world(label: string): Promise<World> {
  const t = await h.freshOrg(label);
  const orgId = t.org.id;
  const owner = h.api.as(t.owner.user, orgId);
  const code = `E${String(++seq).padStart(3, '0')}`;
  const p = await owner.post<{ id: string }>('projects', {
    title: `Project ${code}`,
    code,
    ownerMembershipId: t.owner.membership.id,
    startDate: '2026-01-01',
    targetDate: '2027-12-31',
    currency: 'EGP',
    budget: '1000.00',
  });
  expect(p.status, p.text).toBe(201);
  return {
    t,
    orgId,
    owner,
    ownerMembershipId: t.owner.membership.id,
    projectId: p.body.id,
    sys: (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } }),
  };
}

/** Creates, publishes and enables a workflow as `api`. */
async function live(
  api: ActingClient,
  definition: unknown,
  name = `WF ${++seq}`,
): Promise<WorkflowDto> {
  const c = await api.post<WorkflowDto>('automation/workflows', { name, definition });
  expect(c.status, c.text).toBe(201);
  const p = await api.post<WorkflowDto>(`automation/workflows/${c.body.id}/publish`, {
    expectedVersion: 1,
  });
  expect(p.status, p.text).toBe(200);
  const e = await api.post<WorkflowDto>(`automation/workflows/${c.body.id}/enable`, {
    expectedVersion: p.body.version,
  });
  expect(e.status, e.text).toBe(200);
  return e.body;
}

const later = (ms = 1000) => new Date(Date.now() + ms);

async function runsOf(w: World, workflowId: string): Promise<Run[]> {
  const list = await w.owner.get<{ items: RunDto[] }>('automation/runs', {
    query: { workflowId, limit: 100 },
  });
  expect(list.status, list.text).toBe(200);
  return Promise.all(
    list.body.items.map(async (r) => (await w.owner.get<Run>(`automation/runs/${r.id}`)).body),
  );
}

async function createTask(
  w: World,
  title: string,
  api = w.owner,
): Promise<{ id: string; version: number }> {
  const res = await api.post<{ id: string; version: number }>(`projects/${w.projectId}/tasks`, {
    title,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const reminderTo = (membershipId: string, title = 'Created {{trigger.payload.code}}') => ({
  key: 'notification.send',
  input: { recipientMembershipIds: [membershipId], title },
});

describe('event triggers and execution', () => {
  it('a domain event starts a run in the same transaction; the run executes as its recorded identity', async () => {
    const w = await world('Exec');
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [reminderTo(w.ownerMembershipId)],
    });
    const task = await createTask(w, 'Hello');
    const [queued] = await runsOf(w, wf.id);
    expect(queued).toMatchObject({
      status: 'queued',
      runAsMembershipId: w.ownerMembershipId,
      definitionVersion: 1,
      depth: 0,
      trigger: { type: 'event', eventType: 'task.created', resourceId: task.id },
    });
    const succeededBefore = await succeededRuns();
    await runner.drain(later());
    const [done] = await runsOf(w, wf.id);
    expect(done).toMatchObject({ status: 'succeeded', attempts: 1, retryCount: 0, error: null });
    expect(await succeededRuns()).toBeGreaterThanOrEqual(succeededBefore + 1);
    expect(done!.steps).toEqual([
      expect.objectContaining({
        stepIndex: 0,
        actionKey: 'notification.send',
        status: 'succeeded',
        output: { recipients: 1 },
      }),
    ]);
    // the reminder was raised with the run's correlation id (traceable to the run)
    const ev = await w.sys((tx) =>
      tx.outboxEvent.findMany({
        where: {
          organizationId: w.orgId,
          eventType: 'notification.requested',
          correlationId: done!.correlationId,
        },
      }),
    );
    expect(ev).toHaveLength(1);
    // a disabled workflow starts nothing
    await w.owner.post(`automation/workflows/${wf.id}/disable`, { expectedVersion: wf.version });
    await createTask(w, 'Quiet');
    expect(await runsOf(w, wf.id)).toHaveLength(1);
  });

  it('conditions that do not hold skip the run without executing anything', async () => {
    const w = await world('Skip');
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'eq', value: 'NEVER' }],
      actions: [reminderTo(w.ownerMembershipId)],
    });
    await createTask(w, 'x');
    await runner.drain(later());
    const [run] = await runsOf(w, wf.id);
    expect(run).toMatchObject({ status: 'skipped', error: { code: 'CONDITIONS_NOT_MET' } });
    expect(run!.steps).toEqual([]);
  });

  it('a run keeps the version it started with while a new version is published', async () => {
    const w = await world('Pinning');
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      actions: [reminderTo(w.ownerMembershipId, 'v1')],
    });
    await createTask(w, 'Before');
    // publish v2 (two steps) while the first run is still queued
    const edit = await w.owner.patch<WorkflowDto>(`automation/workflows/${wf.id}`, {
      expectedVersion: wf.version,
      definition: {
        trigger: { type: 'event', event: 'task.created' },
        actions: [
          reminderTo(w.ownerMembershipId, 'v2'),
          reminderTo(w.ownerMembershipId, 'v2 again'),
        ],
      },
    });
    const v2 = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/publish`, {
      expectedVersion: edit.body.version,
    });
    expect(v2.body.latestVersion).toBe(2);
    await createTask(w, 'After');
    await runner.drain(later());
    const runs = await runsOf(w, wf.id);
    const byVersion = Object.fromEntries(runs.map((r) => [r.definitionVersion, r]));
    expect(byVersion[1]).toMatchObject({ status: 'succeeded' });
    expect(byVersion[1]!.steps).toHaveLength(1);
    expect(byVersion[2]).toMatchObject({ status: 'succeeded' });
    expect(byVersion[2]!.steps).toHaveLength(2);
  });

  it('entitlements are re-checked at every step: revoked mid-run, the next step is denied', async () => {
    const w = await world('Revoke');
    await h.factories.role(w.orgId, {
      key: `automator_${++seq}`,
      permissions: [
        'automation.manage',
        'automation.read',
        'project.read',
        'task.read',
        'task.create',
      ],
    });
    const m = await w.t.addMember(`automator_${seq}`);
    const automator = h.api.as(m.user, w.orgId);
    const wf = await live(automator, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [
        { key: 'test.revoke_identity', input: {} },
        {
          key: 'task.create',
          input: { projectId: '{{trigger.payload.projectId}}', title: 'Should not exist' },
        },
      ],
    });
    expect(wf.runAsMembershipId).toBe(m.membership.id);
    await createTask(w, 'Trigger');
    await runner.drain(later());
    const [run] = await runsOf(w, wf.id);
    expect(run).toMatchObject({
      status: 'failed',
      runAsMembershipId: m.membership.id,
      error: { code: 'IDENTITY_REVOKED' },
    });
    expect(run!.steps.map((s) => [s.stepIndex, s.status])).toEqual([
      [0, 'succeeded'],
      [1, 'denied'],
    ]);
    const tasks = await w.sys((tx) =>
      tx.task.findMany({ where: { organizationId: w.orgId, title: 'Should not exist' } }),
    );
    expect(tasks).toEqual([]);
  });

  it('an action outside the identity scope fails with a sanitized error, never with internals', async () => {
    const w = await world('Scope');
    const other = await world('Scope other');
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      // another organization's project: invisible to the run identity
      actions: [
        { key: 'task.create', input: { projectId: other.projectId, title: 'Cross-tenant' } },
      ],
    });
    await createTask(w, 'Go');
    await runner.drain(later());
    const [run] = await runsOf(w, wf.id);
    expect(run).toMatchObject({ status: 'failed', attempts: 1 });
    expect(run!.steps[0]).toMatchObject({ status: 'denied', error: { code: 'NOT_FOUND' } });
    expect(JSON.stringify(run)).not.toMatch(/prisma|SELECT|stack|at \w+ \(/i);
    expect(await other.sys((tx) => tx.task.findMany({ where: { title: 'Cross-tenant' } }))).toEqual(
      [],
    );
  });
});

describe('retries, the failed-run queue and audited replay', () => {
  it('retries are bounded with backoff; the run lands in the failed queue; replay is audited and skips completed steps', async () => {
    const w = await world('Retry');
    const path = `/flaky/${w.orgId}`;
    failing.add(path);
    const dest = await w.owner.post<{ destination: { id: string } }>('automation/destinations', {
      name: 'Flaky',
      url: `${receiverUrl}${path}`,
    });
    expect(dest.status, dest.text).toBe(201);
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [
        reminderTo(w.ownerMembershipId),
        {
          key: 'http.request',
          input: {
            destinationId: dest.body.destination.id,
            payload: { task: '{{trigger.resourceId}}' },
          },
        },
      ],
    });
    await createTask(w, 'Flaky');
    let now = later();
    await runner.drain(now);
    let [run] = await runsOf(w, wf.id);
    expect(run).toMatchObject({
      status: 'queued',
      attempts: 1,
      error: { code: 'DESTINATION_UNAVAILABLE' },
    });
    for (let i = 2; i <= ENGINE_LIMITS.maxAttempts; i++) {
      now = new Date(new Date(run!.nextAttemptAt!).getTime() + 1000);
      await runner.drain(now);
      [run] = await runsOf(w, wf.id);
    }
    expect(run).toMatchObject({
      status: 'failed',
      attempts: ENGINE_LIMITS.maxAttempts,
      retryCount: ENGINE_LIMITS.maxAttempts - 1,
    });
    expect(received.filter((r) => r.path === path)).toHaveLength(ENGINE_LIMITS.maxAttempts);
    // the reminder step succeeded once and was not repeated by the retries
    expect(
      run!.steps.filter((s) => s.actionKey === 'notification.send' && s.status === 'succeeded'),
    ).toHaveLength(1);
    // nothing more happens, however late
    await runner.drain(new Date(Date.now() + 24 * 3_600_000));
    expect((await runsOf(w, wf.id))[0]).toMatchObject({
      status: 'failed',
      attempts: ENGINE_LIMITS.maxAttempts,
    });

    const failed = await w.owner.get<{ items: RunDto[] }>('automation/runs/failed');
    expect(failed.body.items.map((r) => r.id)).toContain(run!.id);

    // replay: only through the audited action, only for failed / blocked / cancelled runs. The destination
    // recovered in the meantime.
    failing.delete(path);
    const replay = await w.owner.post<RunDto>(`automation/runs/${run!.id}/replay`);
    expect(replay.status, replay.text).toBe(201);
    expect(replay.body).toMatchObject({
      status: 'queued',
      replayOfRunId: run!.id,
      definitionVersion: 1,
    });
    await runner.drain(later(2000));
    const replayed = (await w.owner.get<Run>(`automation/runs/${replay.body.id}`)).body;
    expect(replayed.status).toBe('succeeded');
    // the reminder that already succeeded is not sent again; only the failed step is redone
    expect(replayed.steps.map((s) => [s.stepIndex, s.status])).toEqual([
      [0, 'skipped'],
      [1, 'succeeded'],
    ]);
    expect(replayed.steps[0]!.output).toEqual({ alreadyDone: true });
    expect(received.filter((r) => r.path === path)).toHaveLength(ENGINE_LIMITS.maxAttempts + 1);
    const again = await w.owner.post(`automation/runs/${replay.body.id}/replay`);
    expect(again.status).toBe(409);
    expect((again.body as { error: { code: string } }).error.code).toBe(
      'AUTOMATION_RUN_NOT_REPLAYABLE',
    );
    const audit = await w.sys((tx) =>
      tx.auditLog.findMany({
        where: { organizationId: w.orgId, operation: 'automation.run.replay', resourceId: run!.id },
      }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toMatchObject({
      replayRunId: replay.body.id,
      previousStatus: 'failed',
    });
  });

  it('replay needs automation.replay and is refused for runs that did not fail', async () => {
    const w = await world('Replay perms');
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [reminderTo(w.ownerMembershipId)],
    });
    await createTask(w, 'ok');
    await runner.drain(later());
    const [run] = await runsOf(w, wf.id);
    expect(run!.status).toBe('succeeded');
    expect((await w.owner.post(`automation/runs/${run!.id}/replay`)).status).toBe(409);
    await h.factories.role(w.orgId, {
      key: `mgr_${++seq}`,
      permissions: ['automation.manage', 'automation.read'],
    });
    const m = await w.t.addMember(`mgr_${seq}`);
    expect((await h.api.as(m.user, w.orgId).post(`automation/runs/${run!.id}/replay`)).status).toBe(
      403,
    );
  });

  it('a signed outbound request reaches an approved destination', async () => {
    const w = await world('Outbound');
    const dest = await w.owner.post<{ destination: { id: string } }>('automation/destinations', {
      name: 'Receiver',
      url: `${receiverUrl}/ok/${w.orgId}`,
    });
    const wf = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [
        {
          key: 'http.request',
          input: {
            destinationId: dest.body.destination.id,
            payload: { code: '{{trigger.payload.code}}' },
          },
        },
      ],
    });
    await createTask(w, 'Ping');
    await runner.drain(later());
    const [run] = await runsOf(w, wf.id);
    expect(run).toMatchObject({ status: 'succeeded' });
    const got = received.filter((r) => r.path === `/ok/${w.orgId}`);
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0]!.body)).toMatchObject({
      workflowId: wf.id,
      runId: run!.id,
      data: { code: expect.any(String) },
    });
  });
});

describe('loop prevention', () => {
  it('A -> B -> A is blocked: the chain is recorded and the repeated workflow never executes', async () => {
    const w = await world('Loop');
    const a = await live(
      w.owner,
      {
        trigger: { type: 'event', event: 'task.created' },
        conditions: [{ path: 'payload.code', op: 'exists' }],
        actions: [
          { key: 'task.transition', input: { taskId: '{{trigger.resourceId}}', to: 'todo' } },
        ],
      },
      'A',
    );
    const b = await live(
      w.owner,
      {
        trigger: { type: 'event', event: 'task.status_changed' },
        conditions: [{ path: 'payload.to', op: 'eq', value: 'todo' }],
        actions: [
          {
            key: 'task.create',
            input: { projectId: '{{trigger.payload.projectId}}', title: 'Made by B' },
          },
        ],
      },
      'B',
    );
    await createTask(w, 'Seed');
    await runner.drain(later());
    const runsA = await runsOf(w, a.id);
    const runsB = await runsOf(w, b.id);
    const first = runsA.find((r) => r.depth === 0)!;
    const viaB = runsB.find((r) => r.depth === 1)!;
    const loop = runsA.find((r) => r.depth === 2)!;
    expect(first).toMatchObject({ status: 'succeeded', parentRunId: null });
    expect(viaB).toMatchObject({
      status: 'succeeded',
      parentRunId: first.id,
      originRunId: first.id,
    });
    expect(loop).toMatchObject({
      status: 'blocked',
      parentRunId: viaB.id,
      originRunId: first.id,
      error: { code: 'LOOP_DETECTED' },
    });
    expect(loop.steps).toEqual([]);
    const made = await w.sys((tx) =>
      tx.task.findMany({ where: { organizationId: w.orgId, title: 'Made by B' } }),
    );
    expect(made).toHaveLength(1);
    // a blocked run is in the failed-run queue and can be inspected
    const failed = await w.owner.get<{ items: RunDto[] }>('automation/runs/failed');
    expect(failed.body.items.map((r) => r.id)).toContain(loop.id);
  });

  it('A -> A (a workflow re-triggered by its own action) is blocked at the first repetition', async () => {
    const w = await world('Self loop');
    const a = await live(w.owner, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.code', op: 'exists' }],
      actions: [
        {
          key: 'task.create',
          input: { projectId: '{{trigger.payload.projectId}}', title: 'Echo' },
        },
      ],
    });
    await createTask(w, 'Start');
    await runner.drain(later());
    const runs = await runsOf(w, a.id);
    expect(runs.map((r) => [r.depth, r.status]).sort()).toEqual([
      [0, 'succeeded'],
      [1, 'blocked'],
    ]);
    expect(
      await w.sys((tx) => tx.task.count({ where: { organizationId: w.orgId, title: 'Echo' } })),
    ).toBe(1);
  });
});
