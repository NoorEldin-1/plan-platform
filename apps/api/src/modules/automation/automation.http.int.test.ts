import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import { getMetrics } from '@plan/observability';
import { AutomationExecutor } from './engine/executor.js';
import { ENGINE_LIMITS } from './engine/guards.js';
import { signPayload } from './hmac.js';
import type { WorkflowDto } from './automation.service.js';

// Task 4.1: the automation API against the real module stack and PostgreSQL (RLS, grants): every endpoint, its
// 4xx paths, cross-tenant isolation, the feature flag, hooks / destinations and the incoming-webhook endpoint.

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
const code = (res: { body: unknown }): string => (res.body as ErrBody).error.code;
async function intakeCapped(): Promise<number> {
  const metric = await getMetrics().automationRuns.get();
  return metric.values.find((v) => v.labels.status === 'intake_capped')?.value ?? 0;
}
const uuid0 = '00000000-0000-4000-8000-000000000000';

interface World {
  t: TestOrg;
  orgId: string;
  owner: ActingClient;
  ownerMembershipId: string;
  employee: ActingClient;
  /** automation.read only */
  reader: ActingClient;
  /** automation.manage without integration.manage / automation.replay */
  builder: ActingClient;
}

let seq = 0;
async function world(label: string): Promise<World> {
  const t = await h.freshOrg(label);
  const orgId = t.org.id;
  await h.factories.role(orgId, { key: `auto_reader_${++seq}`, permissions: ['automation.read'] });
  await h.factories.role(orgId, {
    key: `auto_builder_${seq}`,
    permissions: ['automation.manage', 'automation.read'],
  });
  const reader = await t.addMember(`auto_reader_${seq}`);
  const builder = await t.addMember(`auto_builder_${seq}`);
  const employee = await t.addMember('employee');
  return {
    t,
    orgId,
    owner: h.api.as(t.owner.user, orgId),
    ownerMembershipId: t.owner.membership.id,
    employee: h.api.as(employee.user, orgId),
    reader: h.api.as(reader.user, orgId),
    builder: h.api.as(builder.user, orgId),
  };
}

const reminder = (membershipId: string) => ({
  trigger: { type: 'event', event: 'task.created' },
  conditions: [],
  actions: [
    {
      key: 'notification.send',
      input: {
        recipientMembershipIds: [membershipId],
        title: 'Task {{trigger.payload.code}} created',
      },
    },
  ],
});

async function draft(
  w: World,
  definition: unknown = reminder(w.ownerMembershipId),
): Promise<WorkflowDto> {
  const res = await w.owner.post<WorkflowDto>('automation/workflows', {
    name: `WF ${++seq}`,
    definition,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('workflow drafts, validation, publishing and enabling', () => {
  let w: World;
  beforeAll(async () => {
    w = await world('Auto API');
  });

  it('creates, lists, reads, edits a draft; publishing freezes an immutable version', async () => {
    const wf = await draft(w, {});
    expect(wf).toMatchObject({
      enabled: false,
      latestVersion: 0,
      currentVersionId: null,
      version: 1,
    });

    const list = await w.reader.get<{ items: WorkflowDto[] }>('automation/workflows');
    expect(list.status).toBe(200);
    expect(list.body.items.map((x) => x.id)).toContain(wf.id);

    const invalid = await w.owner.post<{ valid: boolean; issues: { path: string }[] }>(
      `automation/workflows/${wf.id}/validate`,
    );
    expect(invalid.status).toBe(200);
    expect(invalid.body.valid).toBe(false);
    expect(
      code(await w.owner.post(`automation/workflows/${wf.id}/publish`, { expectedVersion: 1 })),
    ).toBe('AUTOMATION_INVALID_DEFINITION');

    const edited = await w.owner.patch<WorkflowDto>(`automation/workflows/${wf.id}`, {
      expectedVersion: 1,
      definition: reminder(w.ownerMembershipId),
    });
    expect(edited.status, edited.text).toBe(200);
    expect(
      (await w.owner.post<{ valid: boolean }>(`automation/workflows/${wf.id}/validate`)).body.valid,
    ).toBe(true);
    // stale version
    const stale = await w.owner.patch(`automation/workflows/${wf.id}`, {
      expectedVersion: 1,
      name: 'x',
    });
    expect(stale.status).toBe(409);
    expect(code(stale)).toBe('STALE_VERSION');

    const pub = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/publish`, {
      expectedVersion: edited.body.version,
    });
    expect(pub.status, pub.text).toBe(200);
    expect(pub.body).toMatchObject({
      latestVersion: 1,
      triggerType: 'event',
      runAsMembershipId: w.ownerMembershipId,
    });

    // editing the draft afterwards does not change the published version
    const again = await w.owner.patch<WorkflowDto>(`automation/workflows/${wf.id}`, {
      expectedVersion: pub.body.version,
      definition: {
        ...reminder(w.ownerMembershipId),
        conditions: [{ path: 'payload.code', op: 'exists' }],
      },
    });
    expect(again.status).toBe(200);
    const detail = await w.reader.get<{
      versions: { version: number; definition: { conditions: unknown[] } }[];
    }>(`automation/workflows/${wf.id}`);
    expect(detail.body.versions).toHaveLength(1);
    expect(detail.body.versions[0]!.definition.conditions).toEqual([]);

    // versions are immutable at the database level for the API role
    const tamper = await h.db
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.org_id', ${w.orgId}, true)`;
        await tx.$executeRaw`UPDATE workflow_versions SET definition = '{}' WHERE workflow_id = ${wf.id}::uuid`;
      })
      .then(
        () => 'updated',
        (e: Error) => e.message,
      );
    expect(tamper).toMatch(/permission denied/);

    const on = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/enable`, {
      expectedVersion: again.body.version,
    });
    expect(on.status, on.text).toBe(200);
    expect(on.body.enabled).toBe(true);
    const off = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/disable`, {
      expectedVersion: on.body.version,
    });
    expect(off.body.enabled).toBe(false);

    const del = await w.owner.delete(`automation/workflows/${wf.id}`, {
      body: { expectedVersion: off.body.version },
    });
    expect(del.status, del.text).toBe(204);
    expect(
      code(
        await w.owner.patch(`automation/workflows/${wf.id}`, {
          expectedVersion: off.body.version + 1,
          name: 'x',
        }),
      ),
    ).toBe('AUTOMATION_ARCHIVED');
    const audit = await withSystem(
      (tx) =>
        tx.auditLog.findMany({
          where: { organizationId: w.orgId, resourceId: wf.id },
          select: { operation: true },
        }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(audit.map((a) => a.operation)).toEqual(
      expect.arrayContaining([
        'automation.workflow.create',
        'automation.workflow.update',
        'automation.workflow.publish',
        'automation.workflow.enable',
        'automation.workflow.disable',
        'automation.workflow.archive',
      ]),
    );
  });

  it('refuses unsupported actions, bad references and invalid action inputs on publish (422 with paths)', async () => {
    const wf = await draft(w, {
      trigger: { type: 'event', event: 'task.created' },
      actions: [
        { key: 'shell.exec', input: {} },
        { key: 'task.create', input: { projectId: '{{secrets.db}}', title: 'x' } },
        { key: 'notification.send', input: { recipientMembershipIds: [], title: '' } },
      ],
    });
    const res = await w.owner.post(`automation/workflows/${wf.id}/publish`, { expectedVersion: 1 });
    expect(res.status).toBe(422);
    const issues = (res.body as ErrBody).error.details!.issues as { path: string }[];
    expect(issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['actions.0.key', 'actions.1.input']),
    );
    expect(issues.some((i) => i.path.startsWith('actions.2.input'))).toBe(true);
  });

  it('enabling an unpublished workflow is a conflict', async () => {
    const wf = await draft(w);
    const res = await w.owner.post(`automation/workflows/${wf.id}/enable`, { expectedVersion: 1 });
    expect(res.status).toBe(409);
    expect(code(res)).toBe('AUTOMATION_NOT_PUBLISHED');
  });

  it('4xx: malformed ids and bodies, unknown ids, missing permissions, no authentication', async () => {
    expect((await w.owner.get('automation/workflows/nope')).status).toBe(400);
    expect((await w.owner.get(`automation/workflows/${uuid0}`)).status).toBe(404);
    expect((await w.owner.get(`automation/runs/${uuid0}`)).status).toBe(404);
    expect((await w.owner.post(`automation/runs/${uuid0}/replay`)).status).toBe(404);
    expect((await w.owner.post(`automation/hooks/${uuid0}/rotate`)).status).toBe(404);
    expect((await w.owner.post(`automation/destinations/${uuid0}/disable`)).status).toBe(404);
    for (const body of [{}, { name: '' }, { name: 'x', extra: 1 }, { name: 'x'.repeat(121) }])
      expect((await w.owner.post('automation/workflows', body)).status).toBe(422);
    const wf = await draft(w);
    expect(
      (await w.owner.patch(`automation/workflows/${wf.id}`, { expectedVersion: 1 })).status,
    ).toBe(422);
    expect((await w.owner.post(`automation/workflows/${wf.id}/publish`, {})).status).toBe(422);
    expect((await w.owner.get('automation/runs', { query: { status: 'nope' } })).status).toBe(422);
    expect((await w.owner.get('automation/runs', { query: { cursor: '!!' } })).status).toBe(400);

    // permissions: an employee has none of automation.*; a reader cannot write; a builder cannot replay or
    // approve destinations
    expect((await w.employee.get('automation/workflows')).status).toBe(403);
    expect((await w.employee.post('automation/workflows', { name: 'x' })).status).toBe(403);
    expect((await w.reader.post('automation/workflows', { name: 'x' })).status).toBe(403);
    expect(
      (await w.reader.post(`automation/workflows/${wf.id}/publish`, { expectedVersion: 1 })).status,
    ).toBe(403);
    expect((await w.reader.post('automation/hooks', { name: 'x' })).status).toBe(403);
    expect((await w.builder.post(`automation/runs/${uuid0}/replay`)).status).toBe(403);
    expect(
      (
        await w.builder.post('automation/destinations', {
          name: 'x',
          url: 'https://hooks.example.com',
        })
      ).status,
    ).toBe(403);
    expect((await h.api.anonymous(w.orgId).get('automation/workflows')).status).toBe(401);
  });

  it('lists the action registry with the permission each action needs', async () => {
    const res = await w.reader.get<{
      items: { key: string; requiredPermission: string; inputSchema: Record<string, unknown> }[];
    }>('automation/actions');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.key)).toEqual([
      'approval.request',
      'http.request',
      'notification.send',
      'report.export',
      'task.create',
      'task.transition',
    ]);
    // Each action carries its input as JSON Schema: the builder UI (task 4.2) generates its forms from it.
    const create = res.body.items.find((i) => i.key === 'task.create')!;
    expect(create.inputSchema).toMatchObject({
      type: 'object',
      required: expect.arrayContaining(['projectId', 'title']),
      properties: expect.objectContaining({
        title: expect.objectContaining({ type: 'string' }),
        priority: expect.objectContaining({ enum: expect.any(Array) }),
      }),
    });
  });
});

describe('feature flag', () => {
  it('automation switched off for org A (tenant settings): its routes are 404 FEATURE_DISABLED, its webhook is a plain unknown-hook 404; org B is unaffected', async () => {
    const a = await world('Flag A');
    const b = await world('Flag B');
    const wf = await draft(a);
    const hookA = await a.owner.post<{ hook: { id: string }; secret: string }>('automation/hooks', {
      name: 'A hook',
    });
    const hookB = await b.owner.post<{ hook: { id: string }; secret: string }>('automation/hooks', {
      name: 'B hook',
    });
    const off = await a.owner.patch('settings/feature-flags', { flags: { automation: false } });
    expect(off.status, off.text).toBe(200);
    try {
      for (const res of [
        await a.owner.get('automation/workflows'),
        await a.owner.get(`automation/workflows/${wf.id}`),
        await a.owner.post('automation/workflows', { name: 'x' }),
        await a.owner.get('automation/runs'),
        await a.owner.post('automation/hooks', { name: 'x' }),
      ]) {
        expect(res.status).toBe(404);
        expect(code(res)).toBe('FEATURE_DISABLED');
      }
      const sendTo = (hookId: string, secret: string) => {
        const ts = Math.floor(Date.now() / 1000);
        const deliveryId = randomUUID();
        return h.api.anonymous(null).post(`webhooks/automation/${hookId}`, '{"a":1}', {
          headers: {
            'content-type': 'application/json',
            'x-plan-timestamp': String(ts),
            'x-plan-delivery': deliveryId,
            'x-plan-signature': signPayload(secret, ts, deliveryId, '{"a":1}'),
          },
        });
      };
      // the public webhook answers exactly like an unknown hook id (no feature oracle)
      const hookOff = await sendTo(hookA.body.hook.id, hookA.body.secret);
      const unknownHook = await sendTo(randomUUID(), hookA.body.secret);
      expect(hookOff.status).toBe(404);
      expect(hookOff.status).toBe(unknownHook.status);
      const sansCorrelation = (b: unknown) => {
        const { correlationId: _c, ...rest } = (
          b as ErrBody & { error: { correlationId?: string } }
        ).error;
        return rest;
      };
      expect(sansCorrelation(hookOff.body)).toEqual(sansCorrelation(unknownHook.body));
      expect(code(hookOff)).toBe('NOT_FOUND');
      // org B keeps its routes and its webhook
      expect((await b.owner.get('automation/workflows')).status).toBe(200);
      expect((await sendTo(hookB.body.hook.id, hookB.body.secret)).status).toBe(202);
    } finally {
      await a.owner.patch('settings/feature-flags', { flags: { automation: true } });
    }
    expect((await a.owner.get('automation/workflows')).status).toBe(200);
  });
});

describe('cross-tenant isolation', () => {
  it("another organization's workflows, runs, hooks and destinations are 404 and never listed", async () => {
    const a = await world('Tenant A');
    const b = await world('Tenant B');
    const wfB = await draft(b);
    const hookB = await b.owner.post<{ hook: { id: string } }>('automation/hooks', {
      name: 'B hook',
    });
    const destB = await b.owner.post<{ destination: { id: string } }>('automation/destinations', {
      name: 'B dest',
      url: 'https://hooks.example.com/b',
    });
    expect(destB.status, destB.text).toBe(201);
    const runB = await withSystem(
      async (tx) => {
        const v = await tx.workflowVersion.create({
          data: {
            organizationId: b.orgId,
            workflowId: wfB.id,
            version: 1,
            definition: reminder(b.ownerMembershipId),
            publishedByMembershipId: b.ownerMembershipId,
          },
        });
        return tx.workflowRun.create({
          data: {
            organizationId: b.orgId,
            workflowId: wfB.id,
            workflowVersionId: v.id,
            runAsMembershipId: b.ownerMembershipId,
            triggerType: 'event',
            triggerKey: `event:${randomUUID()}`,
            status: 'failed',
          },
        });
      },
      { db: h.systemDb, context: { orgId: b.orgId } },
    );

    expect((await a.owner.get(`automation/workflows/${wfB.id}`)).status).toBe(404);
    expect(
      (await a.owner.patch(`automation/workflows/${wfB.id}`, { expectedVersion: 1, name: 'x' }))
        .status,
    ).toBe(404);
    expect(
      (await a.owner.post(`automation/workflows/${wfB.id}/publish`, { expectedVersion: 1 })).status,
    ).toBe(404);
    expect(
      (await a.owner.post(`automation/workflows/${wfB.id}/enable`, { expectedVersion: 1 })).status,
    ).toBe(404);
    expect((await a.owner.get(`automation/runs/${runB.id}`)).status).toBe(404);
    expect((await a.owner.post(`automation/runs/${runB.id}/replay`)).status).toBe(404);
    expect((await a.owner.post(`automation/hooks/${hookB.body.hook.id}/rotate`)).status).toBe(404);
    expect(
      (await a.owner.post(`automation/destinations/${destB.body.destination.id}/disable`)).status,
    ).toBe(404);
    const lists = await Promise.all([
      a.owner.get<{ items: { id: string }[] }>('automation/workflows'),
      a.owner.get<{ items: { id: string }[] }>('automation/runs'),
      a.owner.get<{ items: { id: string }[] }>('automation/runs/failed'),
      a.owner.get<{ items: { id: string }[] }>('automation/hooks'),
      a.owner.get<{ items: { id: string }[] }>('automation/destinations'),
    ]);
    const ids = lists.flatMap((l) => l.body.items.map((i) => i.id));
    for (const foreign of [wfB.id, runB.id, hookB.body.hook.id, destB.body.destination.id])
      expect(ids).not.toContain(foreign);
    // the actor's own org header cannot be swapped for B's: not a member there
    expect((await h.api.as(a.t.owner.user, b.orgId).get('automation/workflows')).status).toBe(403);

    // A workflow of A cannot bind to B's hook
    const wfA = await draft(a, {
      trigger: { type: 'webhook', hookId: hookB.body.hook.id },
      actions: reminder(a.ownerMembershipId).actions,
    });
    const pub = await a.owner.post(`automation/workflows/${wfA.id}/publish`, {
      expectedVersion: 1,
    });
    expect(pub.status).toBe(422);
    expect((pub.body as ErrBody).error.details!.issues).toEqual([
      { path: 'trigger.hookId', message: 'unknown or disabled hook' },
    ]);
  });
});

describe('hooks, destinations and the incoming-webhook endpoint', () => {
  let w: World;
  beforeAll(async () => {
    w = await world('Hooks');
  });

  const deliver = (
    hookId: string,
    secret: string,
    body: string,
    over: { ts?: number; deliveryId?: string; signature?: string; contentType?: string } = {},
  ) => {
    const ts = over.ts ?? Math.floor(Date.now() / 1000);
    const deliveryId = over.deliveryId ?? randomUUID();
    return h.api
      .anonymous(null)
      .post<{ status: string; runs: number }>(`webhooks/automation/${hookId}`, body, {
        headers: {
          'content-type': over.contentType ?? 'application/json',
          'x-plan-timestamp': String(ts),
          'x-plan-signature': over.signature ?? signPayload(secret, ts, deliveryId, body),
          ...(deliveryId !== '' ? { 'x-plan-delivery': deliveryId } : {}),
        },
      });
  };

  it('shows a hook secret once, rotates it, verifies the raw-body HMAC and timestamp, dedups receipts', async () => {
    const created = await w.owner.post<{ hook: { id: string; path: string }; secret: string }>(
      'automation/hooks',
      {
        name: 'CRM',
      },
    );
    expect(created.status, created.text).toBe(201);
    const { hook, secret } = created.body;
    expect(secret).toMatch(/^whsec_/);
    expect(hook.path).toBe(`/api/v1/webhooks/automation/${hook.id}`);
    const listed = await w.owner.get('automation/hooks');
    expect(listed.text).not.toContain(secret);
    const stored = await withSystem(
      (tx) => tx.webhookHook.findUniqueOrThrow({ where: { id: hook.id } }),
      {
        db: h.systemDb,
        context: { orgId: w.orgId },
      },
    );
    expect(stored.secretCiphertext).not.toContain(secret);

    // a workflow bound to the hook
    const wf = await draft(w, {
      trigger: { type: 'webhook', hookId: hook.id },
      conditions: [{ path: 'payload.kind', op: 'eq', value: 'lead' }],
      actions: reminder(w.ownerMembershipId).actions,
    });
    const pub = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/publish`, {
      expectedVersion: 1,
    });
    expect(pub.status, pub.text).toBe(200);
    expect(
      (
        await w.owner.post(`automation/workflows/${wf.id}/enable`, {
          expectedVersion: pub.body.version,
        })
      ).status,
    ).toBe(200);

    const body = JSON.stringify({ kind: 'lead', name: 'Ada' });
    const deliveryId = randomUUID();
    const ok = await deliver(hook.id, secret, body, { deliveryId });
    expect(ok.status, ok.text).toBe(202);
    expect(ok.body).toMatchObject({ status: 'accepted', runs: 1 });
    const dup = await deliver(hook.id, secret, body, { deliveryId });
    expect(dup.status).toBe(202);
    expect(dup.body).toMatchObject({ status: 'duplicate', runs: 0 });
    const runs = await w.owner.get<{ items: { trigger: { type: string } }[] }>('automation/runs', {
      query: { workflowId: wf.id },
    });
    expect(runs.body.items).toHaveLength(1);
    expect(runs.body.items[0]!.trigger.type).toBe('webhook');

    // replay of a captured delivery: same bytes, same timestamp, same signature. Under the same delivery id it is a
    // duplicate (never processed twice); under a NEW delivery id the signature no longer matches (the delivery id
    // is signed), so it is refused like an unknown hook.
    const capturedTs = Math.floor(Date.now() / 1000);
    const capturedId = randomUUID();
    const capturedSig = signPayload(secret, capturedTs, capturedId, body);
    const first = await deliver(hook.id, secret, body, {
      ts: capturedTs,
      deliveryId: capturedId,
      signature: capturedSig,
    });
    expect(first.body).toMatchObject({ status: 'accepted', runs: 1 });
    const replayedSame = await deliver(hook.id, secret, body, {
      ts: capturedTs,
      deliveryId: capturedId,
      signature: capturedSig,
    });
    expect(replayedSame.status).toBe(202);
    expect(replayedSame.body).toMatchObject({ status: 'duplicate', runs: 0 });
    const replayedNewId = await deliver(hook.id, secret, body, {
      ts: capturedTs,
      deliveryId: randomUUID(),
      signature: capturedSig,
    });
    expect(replayedNewId.status).toBe(404);
    expect(code(replayedNewId)).toBe('NOT_FOUND');
    expect(
      (
        await w.owner.get<{ items: unknown[] }>('automation/runs', {
          query: { workflowId: wf.id },
        })
      ).body.items,
    ).toHaveLength(2);

    // tampered body or wrong secret: the same 404 as an unknown hook (nothing reveals that the hook exists);
    // stale timestamp under a valid signature, missing delivery id, not JSON
    const tampered = await deliver(hook.id, secret, body, {
      signature: signPayload(secret, Math.floor(Date.now() / 1000), 'other-delivery', '{}'),
    });
    expect(tampered.status).toBe(404);
    expect(code(tampered)).toBe('NOT_FOUND');
    expect((await deliver(hook.id, 'whsec_wrong', body)).status).toBe(404);
    const old = Math.floor(Date.now() / 1000) - 3600;
    const stale = await deliver(hook.id, secret, body, { ts: old });
    expect(stale.status).toBe(401);
    expect(code(stale)).toBe('WEBHOOK_TIMESTAMP_STALE');
    expect(code(await deliver(hook.id, secret, body, { deliveryId: '' }))).toBe(
      'WEBHOOK_DELIVERY_ID_REQUIRED',
    );
    expect((await deliver(hook.id, secret, 'not json')).status).toBe(400);
    expect((await deliver(hook.id, secret, '[1,2]')).status).toBe(400);
    expect((await deliver(hook.id, secret, body, { contentType: 'text/plain' })).status).toBe(415);

    // rotation: the old secret stops working at once
    const rotated = await w.owner.post<{ secret: string }>(`automation/hooks/${hook.id}/rotate`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret).not.toBe(secret);
    expect((await deliver(hook.id, secret, body)).status).toBe(404);
    expect((await deliver(hook.id, rotated.body.secret, body)).status).toBe(202);

    // disabled / unknown / malformed hook ids are all the same 404
    expect((await w.owner.post(`automation/hooks/${hook.id}/disable`)).status).toBe(200);
    expect((await deliver(hook.id, rotated.body.secret, body)).status).toBe(404);
    expect((await deliver(uuid0, rotated.body.secret, body)).status).toBe(404);
    expect((await deliver('nope', rotated.body.secret, body)).status).toBe(404);
    // no provider is registered under any other name yet
    const unknown = await h.api.anonymous(null).post('webhooks/github', '{}', {
      headers: { 'content-type': 'application/json' },
    });
    expect(unknown.status).toBe(404);
    expect(code(unknown)).toBe('WEBHOOK_PROVIDER_UNKNOWN');
  });

  it("a delivery to another organization's hook id is a 404 unless signed with that hook's own secret", async () => {
    const other = await world('Hooks other');
    const mine = await w.owner.post<{ hook: { id: string }; secret: string }>('automation/hooks', {
      name: 'Mine',
    });
    const theirs = await other.owner.post<{ hook: { id: string }; secret: string }>(
      'automation/hooks',
      {
        name: 'Theirs',
      },
    );
    const body = '{"a":1}';
    // signed with my secret, sent to their hook id: indistinguishable from an unknown hook
    const cross = await deliver(theirs.body.hook.id, mine.body.secret, body);
    expect(cross.status).toBe(404);
    expect(code(cross)).toBe('NOT_FOUND');
    expect(
      await withSystem(
        (tx) => tx.webhookReceipt.count({ where: { hookId: theirs.body.hook.id } }),
        { db: h.systemDb, context: { orgId: other.orgId } },
      ),
    ).toBe(0);
    const ok = await deliver(theirs.body.hook.id, theirs.body.secret, body);
    expect(ok.status).toBe(202);
    const receipts = await withSystem(
      (tx) => tx.webhookReceipt.findMany({ where: { hookId: theirs.body.hook.id } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(receipts).toEqual([]); // invisible from my organization's context
  });

  it('a hook whose workflows are all over the intake cap answers 429 without a receipt; the same delivery succeeds later', async () => {
    const created = await w.owner.post<{ hook: { id: string }; secret: string }>(
      'automation/hooks',
      {
        name: 'Busy',
      },
    );
    const { hook, secret } = created.body;
    const wf = await draft(w, {
      trigger: { type: 'webhook', hookId: hook.id },
      conditions: [],
      actions: reminder(w.ownerMembershipId).actions,
    });
    const pub = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/publish`, {
      expectedVersion: 1,
    });
    await w.owner.post(`automation/workflows/${wf.id}/enable`, {
      expectedVersion: pub.body.version,
    });
    const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
      withSystem(fn, { db: h.systemDb, context: { orgId: w.orgId } });
    const row = await sys((tx) =>
      tx.workflow.findUniqueOrThrow({
        where: { id: wf.id },
        select: { currentVersionId: true, runAsMembershipId: true },
      }),
    );
    // the workflow already recorded its intake cap this minute
    await sys((tx) =>
      tx.workflowRun.createMany({
        data: Array.from({ length: ENGINE_LIMITS.maxIntakePerMinute }, (_, i) => ({
          organizationId: w.orgId,
          workflowId: wf.id,
          workflowVersionId: row.currentVersionId!,
          runAsMembershipId: row.runAsMembershipId!,
          triggerType: 'webhook',
          triggerKey: `webhook:seed-${i}`,
          status: 'succeeded',
        })),
      }),
    );
    const body = '{"kind":"busy"}';
    const deliveryId = randomUUID();
    const capped = await deliver(hook.id, secret, body, { deliveryId });
    expect(capped.status).toBe(429);
    expect(code(capped)).toBe('WEBHOOK_INTAKE_CAPPED');
    expect(Number(capped.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await sys((tx) => tx.webhookReceipt.count({ where: { hookId: hook.id } }))).toBe(0);

    // a minute later the sender retries the SAME delivery: it is accepted and runs
    await sys((tx) =>
      tx.workflowRun.updateMany({
        where: { workflowId: wf.id },
        data: { createdAt: new Date(Date.now() - 120_000) },
      }),
    );
    const retried = await deliver(hook.id, secret, body, { deliveryId });
    expect(retried.status, retried.text).toBe(202);
    expect(retried.body).toMatchObject({ status: 'accepted', runs: 1 });
  });

  it('when only some workflows of a hook are capped, the others run and the capped trigger is counted on a marker', async () => {
    const created = await w.owner.post<{ hook: { id: string }; secret: string }>(
      'automation/hooks',
      {
        name: 'Split',
      },
    );
    const { hook, secret } = created.body;
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const wf = await draft(w, {
        trigger: { type: 'webhook', hookId: hook.id },
        conditions: [],
        actions: reminder(w.ownerMembershipId).actions,
      });
      const pub = await w.owner.post<WorkflowDto>(`automation/workflows/${wf.id}/publish`, {
        expectedVersion: 1,
      });
      await w.owner.post(`automation/workflows/${wf.id}/enable`, {
        expectedVersion: pub.body.version,
      });
      ids.push(wf.id);
    }
    const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
      withSystem(fn, { db: h.systemDb, context: { orgId: w.orgId } });
    const row = await sys((tx) =>
      tx.workflow.findUniqueOrThrow({
        where: { id: ids[0]! },
        select: { currentVersionId: true, runAsMembershipId: true },
      }),
    );
    await sys((tx) =>
      tx.workflowRun.createMany({
        data: Array.from({ length: ENGINE_LIMITS.maxIntakePerMinute }, (_, i) => ({
          organizationId: w.orgId,
          workflowId: ids[0]!,
          workflowVersionId: row.currentVersionId!,
          runAsMembershipId: row.runAsMembershipId!,
          triggerType: 'webhook',
          triggerKey: `webhook:split-${i}`,
          status: 'succeeded',
        })),
      }),
    );
    const cappedBefore = await intakeCapped();
    const res = await deliver(hook.id, secret, '{"a":1}');
    expect(res.status, res.text).toBe(202);
    expect(res.body).toMatchObject({ status: 'accepted', runs: 1 });
    const marker = await sys((tx) =>
      tx.workflowRun.findMany({ where: { workflowId: ids[0]!, triggerType: 'intake_capped' } }),
    );
    expect(marker).toHaveLength(1);
    expect(marker[0]!.triggerSnapshot).toMatchObject({ dropped: 1, unreported: 1 });
    // counted once: not at intake, only when the executor settles the marker
    expect((await intakeCapped()) - cappedBefore).toBe(0);
    await h.app
      .get(AutomationExecutor)
      .execute(w.orgId, marker[0]!.id, new Date(Date.now() + 1000));
    expect((await intakeCapped()) - cappedBefore).toBe(1);
    // settling it again reports nothing new
    await sys((tx) =>
      tx.workflowRun.update({ where: { id: marker[0]!.id }, data: { status: 'queued' } }),
    );
    await h.app
      .get(AutomationExecutor)
      .execute(w.orgId, marker[0]!.id, new Date(Date.now() + 2000));
    expect((await intakeCapped()) - cappedBefore).toBe(1);
    expect(
      await sys((tx) =>
        tx.workflowRun.count({ where: { workflowId: ids[1]!, triggerType: 'webhook' } }),
      ),
    ).toBe(1);
  });

  it('destinations: approved by an administrator, secret shown once, validated URL', async () => {
    const res = await w.owner.post<{ destination: { id: string; url: string }; secret: string }>(
      'automation/destinations',
      { name: 'Ops', url: 'https://hooks.example.com/ops' },
    );
    expect(res.status, res.text).toBe(201);
    expect(res.body.secret).toMatch(/^whsec_/);
    expect((await w.owner.get('automation/destinations')).text).not.toContain(res.body.secret);
    for (const url of ['ftp://x.example', 'https://u:p@x.example', 'not a url'])
      expect((await w.owner.post('automation/destinations', { name: 'x', url })).status).toBe(422);
    const off = await w.owner.post<{ enabled: boolean }>(
      `automation/destinations/${res.body.destination.id}/disable`,
    );
    expect(off.body.enabled).toBe(false);
  });
});
