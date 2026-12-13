/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutomationRunner } from '../../apps/api/src/modules/automation/index.js';
import { signPayload } from '../../apps/api/src/modules/automation/hmac.js';
import { auditRows, bodyOf, bootWorld, expectOk, type World } from './support/harness.js';
import { createProject, dispatchOutbox, seeded, uniq, v1, type Person } from './support/work.js';

/**
 * Scenario "Automation and AI" (automation half):
 *   "event replay and loop prevention", with the spec's example workflow: when an eligible task is submitted for
 *   review, create its approval request (deduplicated by the approval engine), notify the reviewer.
 * Every test title carries the criterion it proves (AU-n). Everything goes through HTTP; runs are executed by the
 * real runner (the same one the API process polls with).
 */
let w: World;
let t: TwoOrgsFixture;
let runner: AutomationRunner;
beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
  runner = w.api.app.get(AutomationRunner);
});
afterAll(async () => {
  if (w) await dispatchOutbox(w, [t.orgA.id, t.orgB.id]);
  await w?.close();
});

const later = (ms = 1000) => new Date(Date.now() + ms);
const owner = (): Person => seeded(w, t.orgA, 'owner');

async function live(api: Person['client'], definition: unknown, name = uniq('WF')): Promise<any> {
  const c = expectOk(await api.post(v1('automation/workflows'), { name, definition }), 201);
  const p = expectOk(
    await api.post(v1(`automation/workflows/${c.id}/publish`), { expectedVersion: 1 }),
  );
  return expectOk(
    await api.post(v1(`automation/workflows/${c.id}/enable`), { expectedVersion: p.version }),
  );
}

async function runsOf(api: Person['client'], workflowId: string): Promise<any[]> {
  const list = expectOk(
    await api.get(v1('automation/runs'), { query: { workflowId, limit: 100 } }),
  );
  return Promise.all(
    list.items.map(async (r: any) => expectOk(await api.get(v1(`automation/runs/${r.id}`)))),
  );
}

async function template(api: Person['client'], key: string, ownerId: string, approverId: string) {
  expectOk(
    await api.post(v1('approvals/templates'), {
      key,
      name: 'Task review',
      resourceType: 'task_review',
      definition: {
        exceptionOwner: { type: 'person', membershipId: ownerId },
        steps: [
          {
            key: 'review',
            name: 'Review',
            approvers: [{ type: 'person', membershipId: approverId }],
          },
        ],
      },
    }),
    201,
  );
}

async function submittedTask(
  api: Person['client'],
  orgId: string,
  uploaderMembershipId: string,
  projectId: string,
): Promise<{ id: string }> {
  const task = expectOk(
    await api.post(v1(`projects/${projectId}/tasks`), { title: uniq('Deliverable') }),
    201,
  );
  const started = expectOk(
    await api.post(v1(`tasks/${task.id}/transitions`), {
      to: 'in_progress',
      expectedVersion: task.version,
    }),
  );
  // a clean deliverable, the way the scan worker leaves an uploaded file
  const file = await w.inOrg(orgId, (tx) =>
    tx.storedFile.create({
      data: {
        organizationId: orgId,
        uploadedByMembershipId: uploaderMembershipId,
        resourceType: 'task',
        resourceId: task.id,
        fileName: 'deliverable.png',
        declaredMime: 'image/png',
        detectedMime: 'image/png',
        sizeBytes: 2048n,
        sha256: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        storageKey: `acc/${randomUUID()}`,
        status: 'clean',
        expiresAt: new Date(Date.now() + 3_600_000),
        completedAt: new Date(),
        scannedAt: new Date(),
      },
    }),
  );
  expectOk(
    await api.post(v1(`tasks/${task.id}/submit`), {
      expectedVersion: started.task.version,
      fileIds: [file.id],
    }),
  );
  return task;
}

describe('Automation and AI: workflow automation', () => {
  it('AU-1 example workflow: a submitted task gets ONE approval request (engine dedup) and the reviewer is notified', async () => {
    const o = owner();
    const reviewer = seeded(w, t.orgA, 'team_lead');
    const project = await createProject(o.client, o.membershipId, [reviewer.membershipId]);
    const key = `task-review-${randomUUID().slice(0, 8)}`;
    await template(o.client, key, o.membershipId, reviewer.membershipId);
    const request = {
      key: 'approval.request',
      input: {
        templateKey: key,
        resourceType: 'task_review',
        resourceId: '{{trigger.resourceId}}',
        resourceRevision: '{{trigger.payload.revision}}',
      },
    };
    const trigger = { type: 'event', event: 'task.status_changed' };
    const eligible = [{ path: 'payload.to', op: 'eq', value: 'submitted' }];
    const main = await live(o.client, {
      trigger,
      conditions: eligible,
      actions: [
        request,
        {
          key: 'notification.send',
          input: {
            recipientMembershipIds: [reviewer.membershipId],
            title: 'Please review {{trigger.payload.code}}',
          },
        },
      ],
    });
    // A second automation reacting to the same event would open the same request: the engine's key prevents it.
    const second = await live(o.client, { trigger, conditions: eligible, actions: [request] });

    const task = await submittedTask(o.client, t.orgA.id, o.membershipId, project.id);
    await runner.drain(later());

    const [m] = await runsOf(o.client, main.id);
    const [s] = await runsOf(o.client, second.id);
    expect(m.status).toBe('succeeded');
    expect(s.status).toBe('succeeded');
    const outputs = [m.steps[0].output, s.steps[0].output];
    expect(outputs.map((x: any) => x.created).sort()).toEqual([false, true]);
    expect(new Set(outputs.map((x: any) => x.requestId)).size).toBe(1);
    const requests = await w.inOrg(t.orgA.id, (tx) =>
      tx.approvalRequest.findMany({ where: { resourceType: 'task_review', resourceId: task.id } }),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ status: 'pending', submitterMembershipId: o.membershipId });
    // the reviewer's notification was raised by the run (its correlation id) for the reviewer only
    // (the approval engine's own approver notification may share the correlation id: not counted here)
    const raised = await w.inOrg(t.orgA.id, (tx) =>
      tx.outboxEvent.findMany({
        where: { eventType: 'notification.requested', correlationId: m.correlationId },
      }),
    );
    const notes = raised.filter((e) => JSON.stringify(e.payload).includes('Please review'));
    expect(notes).toHaveLength(1);
    expect((notes[0]!.payload as any).recipients.map((r: any) => r.userId)).toEqual([
      reviewer.user.id,
    ]);
    // a task that was only started (not submitted) is not eligible
    const idle = expectOk(
      await o.client.post(v1(`projects/${project.id}/tasks`), { title: uniq('Idle') }),
      201,
    );
    expectOk(
      await o.client.post(v1(`tasks/${idle.id}/transitions`), {
        to: 'in_progress',
        expectedVersion: idle.version,
      }),
    );
    await runner.drain(later());
    const skipped = (await runsOf(o.client, main.id)).filter(
      (r) => r.trigger.resourceId === idle.id,
    );
    expect(skipped.map((r) => r.status)).toEqual(['skipped']);
  });

  it('AU-2 event replay: a failed run is replayed only through the audited action; completed steps are not redone', async () => {
    const o = owner();
    const project = await createProject(o.client, o.membershipId, []);
    const key = `late-template-${randomUUID().slice(0, 8)}`;
    const wf = await live(o.client, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.projectId', op: 'eq', value: project.id }],
      actions: [
        {
          key: 'notification.send',
          input: { recipientMembershipIds: [o.membershipId], title: 'New task' },
        },
        // the template does not exist yet: the step is refused
        {
          key: 'approval.request',
          input: {
            templateKey: key,
            resourceType: 'task_review',
            resourceId: '{{trigger.resourceId}}',
            resourceRevision: 1,
          },
        },
      ],
    });
    expectOk(
      await o.client.post(v1(`projects/${project.id}/tasks`), { title: uniq('Replay me') }),
      201,
    );
    await runner.drain(later());
    const [failed] = await runsOf(o.client, wf.id);
    expect(failed.status).toBe('failed');
    expect(failed.steps.map((s: any) => [s.stepIndex, s.status])).toEqual([
      [0, 'succeeded'],
      [1, 'denied'],
    ]);
    expect(failed.error.code).toBeTruthy();
    expect(JSON.stringify(failed)).not.toMatch(/prisma|stack|SELECT /i);
    const queue = expectOk(await o.client.get(v1('automation/runs/failed')));
    expect(queue.items.map((r: any) => r.id)).toContain(failed.id);

    // members without automation.replay cannot replay
    const lead = seeded(w, t.orgA, 'team_lead');
    expect((await lead.client.post(v1(`automation/runs/${failed.id}/replay`))).status).toBe(403);

    // fix the configuration, then replay
    await template(
      o.client,
      key,
      o.membershipId,
      seeded(w, t.orgA, 'project_manager').membershipId,
    );
    const replay = expectOk(await o.client.post(v1(`automation/runs/${failed.id}/replay`)), 201);
    expect(replay).toMatchObject({
      replayOfRunId: failed.id,
      definitionVersion: 1,
      status: 'queued',
    });
    await runner.drain(later());
    const done = expectOk(await o.client.get(v1(`automation/runs/${replay.id}`)));
    expect(done.status).toBe('succeeded');
    expect(done.steps.map((s: any) => [s.stepIndex, s.status])).toEqual([
      [0, 'skipped'],
      [1, 'succeeded'],
    ]);
    // the run's own "New task" notification went out once across both runs (the replayed approval request
    // raises its own approver notification under the replay's correlation id: that one is not counted)
    const raised = await w.inOrg(t.orgA.id, (tx) =>
      tx.outboxEvent.findMany({
        where: {
          eventType: 'notification.requested',
          correlationId: { in: [failed.correlationId, done.correlationId] },
        },
      }),
    );
    const newTask = raised.filter((e) => JSON.stringify(e.payload).includes('New task'));
    expect(newTask.map((e) => e.correlationId)).toEqual([failed.correlationId]);
    const audit = await auditRows(w, t.orgA.id, { operation: 'automation.run.replay' } as any);
    expect(audit.some((a: any) => a.resourceId === failed.id)).toBe(true);
  });

  it('AU-3 loop prevention: A -> B -> A is blocked and recorded; the chain never executes twice', async () => {
    const o = owner();
    const project = await createProject(o.client, o.membershipId, []);
    const a = await live(o.client, {
      trigger: { type: 'event', event: 'task.created' },
      conditions: [{ path: 'payload.projectId', op: 'eq', value: project.id }],
      actions: [
        { key: 'task.transition', input: { taskId: '{{trigger.resourceId}}', to: 'todo' } },
      ],
    });
    const b = await live(o.client, {
      trigger: { type: 'event', event: 'task.status_changed' },
      conditions: [
        { path: 'payload.projectId', op: 'eq', value: project.id },
        { path: 'payload.to', op: 'eq', value: 'todo' },
      ],
      actions: [{ key: 'task.create', input: { projectId: project.id, title: 'Spawned by B' } }],
    });
    expectOk(await o.client.post(v1(`projects/${project.id}/tasks`), { title: uniq('Seed') }), 201);
    await runner.drain(later());
    const runsA = await runsOf(o.client, a.id);
    const runsB = await runsOf(o.client, b.id);
    expect(runsA.map((r) => [r.depth, r.status]).sort()).toEqual([
      [0, 'succeeded'],
      [2, 'blocked'],
    ]);
    expect(runsB.map((r) => [r.depth, r.status])).toEqual([[1, 'succeeded']]);
    const blocked = runsA.find((r) => r.status === 'blocked');
    expect(blocked.error.code).toBe('LOOP_DETECTED');
    expect(blocked.originRunId).toBe(runsA.find((r) => r.depth === 0).id);
    const spawned = await w.inOrg(t.orgA.id, (tx) =>
      tx.task.count({ where: { projectId: project.id, title: 'Spawned by B' } }),
    );
    expect(spawned).toBe(1);
  });

  it('AU-4 a webhook delivered twice is accepted once and starts one run; payloads are untrusted', async () => {
    const o = owner();
    const hook = expectOk(await o.client.post(v1('automation/hooks'), { name: uniq('Hook') }), 201);
    const wf = await live(o.client, {
      trigger: { type: 'webhook', hookId: hook.hook.id },
      actions: [
        {
          key: 'notification.send',
          input: {
            recipientMembershipIds: ['{{trigger.payload.who}}'],
            title: 'Webhook {{trigger.payload.subject}}',
          },
        },
      ],
    });
    const body = JSON.stringify({ who: 'not-a-uuid', subject: '<script>' });
    const send = () => {
      const ts = Math.floor(Date.now() / 1000);
      return w.http.anonymous(null).post(`/api/v1/webhooks/automation/${hook.hook.id}`, body, {
        headers: {
          'content-type': 'application/json',
          'x-plan-timestamp': String(ts),
          'x-plan-signature': signPayload(hook.secret, ts, 'delivery-1', body),
          'x-plan-delivery': 'delivery-1',
        },
      });
    };
    expect(bodyOf(await send())).toMatchObject({ status: 'accepted', runs: 1 });
    expect(bodyOf(await send())).toMatchObject({ status: 'duplicate', runs: 0 });
    await runner.drain(later());
    const runs = await runsOf(o.client, wf.id);
    expect(runs).toHaveLength(1);
    // the hostile payload cannot pass the action's own input schema: refused, never executed
    expect(runs[0]).toMatchObject({ status: 'failed', error: { code: 'ACTION_INPUT_INVALID' } });
    // and another organization never sees any of it
    const b = seeded(w, t.orgB, 'owner');
    expect((await b.client.get(v1(`automation/runs/${runs[0].id}`))).status).toBe(404);
    expect((await b.client.get(v1(`automation/workflows/${wf.id}`))).status).toBe(404);
  });
});
