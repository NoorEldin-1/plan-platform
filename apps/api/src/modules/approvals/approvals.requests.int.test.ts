import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { Actor } from '../organizations/actor.js';
import {
  auditOf,
  buildWorld,
  def,
  expectHttp,
  FakeResource,
  makeTemplate,
  newResourceId,
  outboxOf,
  person,
  role,
  stepOf,
  sys,
  type World,
} from './approvals.test-support.js';

// Error paths and cross-cutting guarantees of the request lifecycle: atomicity of decision + resource
// transition + outbox, hooks, templates resolution, visibility, cancellation, inbox, delegation and
// escalation rules.

let h: OrgAccessHarness;
let w: World;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  w = await buildWorld(h);
});
afterAll(async () => {
  await h?.close();
});

type Who = { actor(): Promise<Actor> };
const decide = async (
  who: Who,
  id: string,
  body: Partial<Parameters<World['approvals']['decide']>[2]> = {},
) =>
  w.approvals.decide(await who.actor(), id, { decision: 'approve', resourceRevision: 1, ...body });

async function submit(
  tpl: { id: string; resourceType: string },
  over: { resourceId?: string; revision?: number; data?: Record<string, unknown>; by?: Who } = {},
) {
  return w.approvals.submit(await (over.by ?? w.requester).actor(), {
    templateId: tpl.id,
    resourceType: tpl.resourceType,
    resourceId: over.resourceId ?? newResourceId(),
    resourceRevision: over.revision ?? 1,
    data: over.data ?? {},
  });
}

const simple = () => makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]));

describe('atomicity: decision + resource transition + outbox in one transaction', () => {
  it('a failing hook rolls back the decision, the state change, the outbox and the audit row', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-atomic'));
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-atomic',
    });
    const req = await submit(tpl);
    const before = (await outboxOf(h, w.orgId, req.id)).length;
    const auditsBefore = (await auditOf(h, w.orgId, req.id)).length;

    res.failOutcome = new Error('resource module exploded');
    await expect(decide(w.manager, req.id)).rejects.toThrow('resource module exploded');

    const after = await w.approvals.get(await w.requester.actor(), req.id);
    expect(after.status).toBe('pending');
    expect(after.decisions).toEqual([]);
    expect(after.version).toBe(1);
    expect(await outboxOf(h, w.orgId, req.id)).toHaveLength(before);
    expect(await auditOf(h, w.orgId, req.id)).toHaveLength(auditsBefore);

    // once the module recovers, the same decision goes through
    res.failOutcome = undefined;
    expect((await decide(w.manager, req.id)).status).toBe('approved');
  });

  it('the hook writes in the SAME transaction: its write is rolled back with the decision', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-same-tx'));
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-same-tx',
    });
    const req = await submit(tpl);
    let marker = 0;
    res.writeInHook = async (tx, outcome) => {
      marker += 1;
      await tx.auditLog.create({
        data: {
          organizationId: w.orgId,
          operation: `hook.${outcome}`,
          resourceType: 'doc',
          resourceId: req.id,
          summary: {},
          outcome: 'success',
        },
      });
    };
    res.failOutcome = new Error('late failure');
    await expect(decide(w.manager, req.id)).rejects.toThrow('late failure');
    expect(marker).toBe(1);
    const hookRows = (await auditOf(h, w.orgId, req.id)).filter((a) =>
      a.operation.startsWith('hook.'),
    );
    expect(hookRows).toEqual([]);

    res.failOutcome = undefined;
    await decide(w.manager, req.id);
    const committed = (await auditOf(h, w.orgId, req.id)).filter(
      (a) => a.operation === 'hook.approved',
    );
    expect(committed).toHaveLength(1);
  });

  it('writes the full outbox trail with idempotency keys and request versions', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.manager.id)]), stepOf('b', [person(w.ceo.id)])]),
    );
    const req = await submit(tpl);
    await decide(w.manager, req.id);
    await decide(w.ceo, req.id);
    const events = await outboxOf(h, w.orgId, req.id);
    expect(events.map((e) => e.eventType)).toEqual([
      'approval.request.submitted',
      'approval.step.activated',
      'approval.decision.recorded',
      'approval.step.completed',
      'approval.step.activated',
      'approval.decision.recorded',
      'approval.step.completed',
      'approval.request.closed',
    ]);
    const keys = events.map((e) => (e.payload as { eventKey: string }).eventKey);
    expect(new Set(keys).size).toBe(keys.length);
    const closed = events.at(-1)!;
    expect(closed.payload).toMatchObject({
      status: 'approved',
      requestId: req.id,
      resourceRevision: 1,
      templateKey: tpl.key,
    });
    expect(closed.revision).toBe(3);
    expect(closed.organizationId).toBe(w.orgId);
  });

  it('an auto-approved request (all steps skipped) still runs the hook and emits the closing event', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-auto'));
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('big', [person(w.manager.id)], {
          condition: { field: 'amount', op: 'gt', value: 100 },
        }),
      ]),
      { resourceType: 'doc-auto' },
    );
    const req = await submit(tpl, { data: { amount: 5 } });
    expect(req.status).toBe('approved');
    expect(res.outcomes).toEqual([
      expect.objectContaining({ requestId: req.id, outcome: 'approved', actorMembershipId: null }),
    ]);
    expect((await outboxOf(h, w.orgId, req.id)).map((e) => e.eventType)).toContain(
      'approval.request.closed',
    );
  });
});

describe('resource hooks at submission', () => {
  it('a missing resource is 404, a wrong revision is 409, a veto stops the submission', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-submit'));
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-submit',
    });

    res.exists = false;
    await expectHttp(submit(tpl), 404, 'RESOURCE_NOT_FOUND');
    res.exists = true;
    res.revision = 5;
    await expectHttp(submit(tpl, { revision: 4 }), 409, 'STALE_REVISION');
    res.vetoSubmit = new HttpException({ code: 'TASK_NOT_IN_REVIEW', message: 'no' }, 409);
    await expectHttp(submit(tpl, { revision: 5 }), 409, 'TASK_NOT_IN_REVIEW');
    res.vetoSubmit = undefined;
    const ok = await submit(tpl, { revision: 5 });
    expect(ok.status).toBe('pending');
    expect(
      await sys(h, w.orgId, (tx) =>
        tx.approvalRequest.count({ where: { resourceType: 'doc-submit' } }),
      ),
    ).toBe(1);
  });

  it('request data comes from the resource when it provides it: a submitter cannot dodge a threshold', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-forged'));
    res.data = { amount: '50000' };
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('m', [person(w.manager.id)]),
        stepOf('exec', [person(w.ceo.id)], {
          condition: { field: 'amount', op: 'gt', value: 10000 },
        }),
      ]),
      { resourceType: 'doc-forged' },
    );
    const req = await submit(tpl, { data: { amount: '1' } });
    expect(req.data).toMatchObject({ amount: '50000' });
    const next = await decide(w.manager, req.id);
    expect(next.currentStep?.key).toBe('exec');
  });

  it('submitInTx joins the caller transaction: a later failure removes the request', async () => {
    const tpl = await simple();
    const actor = await w.requester.actor();
    const resourceId = newResourceId();
    const { withTenant } = await import('@plan/database');
    await expect(
      withTenant(
        w.orgId,
        actor.userId,
        async (tx) => {
          await w.approvals.submitInTx(tx, actor, {
            templateId: tpl.id,
            resourceType: tpl.resourceType,
            resourceId,
            resourceRevision: 1,
          });
          throw new Error('caller failed afterwards');
        },
        { db: h.db },
      ),
    ).rejects.toThrow('caller failed afterwards');
    expect(await sys(h, w.orgId, (tx) => tx.approvalRequest.count({ where: { resourceId } }))).toBe(
      0,
    );
    expect(
      await sys(h, w.orgId, (tx) =>
        tx.outboxEvent.count({ where: { payload: { path: ['resourceId'], equals: resourceId } } }),
      ),
    ).toBe(0);
  });
});

describe('template resolution', () => {
  it('by resourceType (single template), ambiguity, unknown, archived and type mismatch', async () => {
    const single = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-resolve',
    });
    const requester = await w.requester.actor();
    const byType = await w.approvals.submit(requester, {
      resourceType: 'doc-resolve',
      resourceId: newResourceId(),
      resourceRevision: 1,
    });
    expect(byType.templateKey).toBe(single.key);

    const second = await makeTemplate(w, def(w, [stepOf('b', [person(w.manager.id)])]), {
      resourceType: 'doc-resolve',
    });
    const ambiguous = await expectHttp(
      w.approvals.submit(requester, {
        resourceType: 'doc-resolve',
        resourceId: newResourceId(),
        resourceRevision: 1,
      }),
      422,
      'TEMPLATE_AMBIGUOUS',
    );
    expect(
      (
        ambiguous.getResponse() as { details: { templateKeys: string[] } }
      ).details.templateKeys.sort(),
    ).toEqual([single.key, second.key].sort());
    const named = await w.approvals.submit(requester, {
      resourceType: 'doc-resolve',
      templateKey: second.key,
      resourceId: newResourceId(),
      resourceRevision: 1,
    });
    expect(named.templateKey).toBe(second.key);

    await expectHttp(
      w.approvals.submit(requester, {
        resourceType: 'doc-none',
        resourceId: newResourceId(),
        resourceRevision: 1,
      }),
      404,
      'TEMPLATE_NOT_FOUND',
    );
    await expectHttp(
      w.approvals.submit(requester, {
        templateId: newResourceId(),
        resourceType: 'doc-resolve',
        resourceId: newResourceId(),
        resourceRevision: 1,
      }),
      404,
      'TEMPLATE_NOT_FOUND',
    );
    await expectHttp(
      w.approvals.submit(requester, {
        templateId: single.id,
        resourceType: 'other-type',
        resourceId: newResourceId(),
        resourceRevision: 1,
      }),
      422,
      'TEMPLATE_TYPE_MISMATCH',
    );

    const owner = await w.owner.actor();
    await w.templates.archive(owner, single.id);
    await expectHttp(
      w.approvals.submit(requester, {
        templateId: single.id,
        resourceType: 'doc-resolve',
        resourceId: newResourceId(),
        resourceRevision: 1,
      }),
      422,
      'TEMPLATE_ARCHIVED',
    );
    // archived templates are no candidates any more, so the remaining one is unambiguous
    const left = await w.approvals.submit(requester, {
      resourceType: 'doc-resolve',
      resourceId: newResourceId(),
      resourceRevision: 1,
    });
    expect(left.templateKey).toBe(second.key);
  });

  it('refuses a submitter without approval.request', async () => {
    const tpl = await simple();
    for (const who of [w.reader, w.nobody]) {
      await expectHttp(
        w.approvals.submit(await who.actor(), {
          templateId: tpl.id,
          resourceType: tpl.resourceType,
          resourceId: newResourceId(),
          resourceRevision: 1,
        }),
        403,
        'FORBIDDEN',
      );
    }
  });
});

describe('exception owner and unroutable steps', () => {
  it('routes a suspended approver to the exception owner and keeps the request pending', async () => {
    const gone = await w.person(['approver'], { label: 'Gone', status: 'suspended' });
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(gone.id)])]));
    const req = await submit(tpl);
    expect(req.status).toBe('pending');
    expect(req.steps[0]).toMatchObject({ exceptionRouted: true, unroutable: false });
    expect(req.steps[0]?.approvers.map((a) => [a.membershipId, a.source])).toEqual([
      [w.boss.id, 'exception_owner'],
    ]);
    expect((await decide(w.boss, req.id)).status).toBe('approved');
  });

  it('with no usable exception owner the step is unroutable: it stays pending and an event says so', async () => {
    const gone = await w.person(['approver'], { label: 'Gone 2', status: 'suspended' });
    const goneOwner = await w.person(['approver'], { label: 'Gone owner', status: 'suspended' });
    const tpl = await makeTemplate(w, {
      exceptionOwner: person(goneOwner.id),
      steps: [stepOf('a', [person(gone.id)])],
    });
    const req = await submit(tpl);
    expect(req.steps[0]).toMatchObject({ unroutable: true, status: 'active' });
    expect(req.steps[0]?.approvers).toEqual([]);
    const activated = (await outboxOf(h, w.orgId, req.id)).find(
      (e) => e.eventType === 'approval.step.activated',
    );
    expect(activated?.payload).toMatchObject({ unroutable: true, approverMembershipIds: [] });
    // the submitter can withdraw it
    expect((await w.approvals.cancel(await w.requester.actor(), req.id, {})).status).toBe(
      'cancelled',
    );
  });

  it('resolves reporting lines and the department manager for the submitter', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('line1', [{ type: 'reporting_line', level: 1 }]),
        stepOf('line2', [{ type: 'reporting_line', level: 2 }]),
        stepOf('dm', [{ type: 'department_manager' }]),
      ]),
    );
    const req = await submit(tpl);
    expect(req.steps[0]?.approvers.map((a) => a.membershipId)).toEqual([w.manager.id]);
    let cur = await decide(w.manager, req.id);
    expect(cur.steps[1]?.approvers.map((a) => a.membershipId)).toEqual([w.director.id]);
    cur = await decide(w.director, req.id);
    expect(cur.steps[2]?.approvers.map((a) => a.membershipId)).toEqual([w.manager.id]);
  });
});

describe('decision error paths', () => {
  it('404 for an unknown request, malformed step ids and steps of other requests', async () => {
    const tpl = await simple();
    const req = await submit(tpl);
    const other = await submit(tpl);
    await expectHttp(decide(w.manager, newResourceId()), 404, 'NOT_FOUND');
    await expectHttp(decide(w.manager, req.id, { stepId: newResourceId() }), 404, 'STEP_NOT_FOUND');
    await expectHttp(
      decide(w.manager, req.id, { stepId: other.steps[0]!.id }),
      404,
      'STEP_NOT_FOUND',
    );
  });

  it('a step id from before the request moved on is refused (409)', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.manager.id)]), stepOf('b', [person(w.ceo.id)])]),
    );
    const req = await submit(tpl);
    const firstStep = req.steps[0]!.id;
    await decide(w.manager, req.id, { stepId: firstStep });
    await expectHttp(decide(w.ceo, req.id, { stepId: firstStep }), 409, 'STEP_NOT_ACTIVE');
    expect((await decide(w.ceo, req.id, { stepId: req.steps[1]!.id })).status).toBe('approved');
  });

  it('a suspended approver (or delegate) cannot decide', async () => {
    const approver = await w.person(['approver'], { label: 'Soon suspended' });
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(approver.id)])]));
    const req = await submit(tpl);
    await sys(h, w.orgId, (tx) =>
      tx.membership.update({ where: { id: approver.id }, data: { status: 'suspended' } }),
    );
    // a suspended member is refused by the membership guard before the engine is reached when going through HTTP;
    // at service level the engine itself refuses
    await expectHttp(decide(approver, req.id), 403);
    expect((await w.approvals.get(await w.requester.actor(), req.id)).status).toBe('pending');
  });

  it('records denied attempts (not assigned) in the audit log', async () => {
    const tpl = await simple();
    const req = await submit(tpl);
    await expectHttp(decide(w.delegate, req.id), 403, 'NOT_ASSIGNED');
    const denied = (await auditOf(h, w.orgId, req.id)).filter((a) => a.outcome === 'denied');
    expect(denied).toHaveLength(1);
    expect(denied[0]?.summary).toMatchObject({ code: 'NOT_ASSIGNED' });
  });

  it('every decision is audited with the actor and operation', async () => {
    const tpl = await simple();
    const req = await submit(tpl);
    await decide(w.manager, req.id);
    const rows = await auditOf(h, w.orgId, req.id);
    expect(rows.map((r) => r.operation)).toEqual([
      'approval.request.submit',
      'approval.decision.approve',
    ]);
    expect(rows[1]?.actorUserId).toBe(w.manager.userId);
  });
});

describe('cancel', () => {
  it('the submitter or a template manager can cancel; others cannot; closed requests cannot', async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-cancel'));
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-cancel',
    });
    const requester = await w.requester.actor();

    const r1 = await submit(tpl);
    await expectHttp(w.approvals.cancel(await w.stranger.actor(), r1.id, {}), 403, 'FORBIDDEN');
    await expectHttp(w.approvals.cancel(requester, newResourceId(), {}), 404);
    const cancelled = await w.approvals.cancel(requester, r1.id, { reason: 'duplicate request' });
    expect(cancelled).toMatchObject({ status: 'cancelled', finalReason: 'duplicate request' });
    expect(cancelled.steps[0]?.status).toBe('closed');
    expect(res.outcomes.at(-1)).toMatchObject({
      requestId: r1.id,
      outcome: 'cancelled',
      reason: 'duplicate request',
    });
    await expectHttp(w.approvals.cancel(requester, r1.id, {}), 409, 'REQUEST_NOT_PENDING');
    await expectHttp(decide(w.manager, r1.id), 409, 'REQUEST_NOT_PENDING');

    const r2 = await submit(tpl);
    const byManager = await w.approvals.cancel(await w.owner.actor(), r2.id, {});
    expect(byManager.status).toBe('cancelled');
    expect(byManager.closedBy?.membershipId).toBe(w.owner.id);

    // a cancelled revision can be submitted again
    const again = await submit(tpl, { resourceId: r1.resourceId });
    expect(again.status).toBe('pending');
  });
});

describe('visibility, listing and the inbox', () => {
  it('a request is visible to its submitter, its approvers and readers; everyone else gets 404', async () => {
    const tpl = await simple();
    const req = await submit(tpl);
    for (const who of [w.requester, w.manager, w.reader, w.owner]) {
      expect((await w.approvals.get(await who.actor(), req.id)).id).toBe(req.id);
    }
    await expectHttp(w.approvals.get(await w.stranger.actor(), req.id), 404, 'NOT_FOUND');
    const blind = await w.person(['decider'], { label: 'Decider without read' });
    await expectHttp(w.approvals.get(await blind.actor(), req.id), 404, 'NOT_FOUND');
    await expectHttp(w.approvals.get(await w.requester.actor(), newResourceId()), 404, 'NOT_FOUND');
  });

  it('a delegate sees the request they can act on, and loses sight of it when the delegation ends', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.fin1.id)])]), {
      resourceType: 'doc-vis',
    });
    const req = await submit(tpl);
    const delegate = await w.person(['decider'], { label: 'Visibility delegate' });
    await expectHttp(w.approvals.get(await delegate.actor(), req.id), 404);
    const created = await w.delegations.create(await w.fin1.actor(), {
      delegateMembershipId: delegate.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      resourceTypes: [],
    });
    const seen = await w.approvals.get(await delegate.actor(), req.id);
    expect(seen.my).toMatchObject({ canDecide: true, viaDelegationId: created.id });
    await w.delegations.revoke(await w.fin1.actor(), created.id);
    await expectHttp(w.approvals.get(await delegate.actor(), req.id), 404);
  });

  it('lists by scope and enforces scope=all', async () => {
    const tpl = await simple();
    const mine = await submit(tpl);
    const requester = await w.requester.actor();
    const page = await w.approvals.list(requester, {
      scope: 'mine',
      limit: 100,
      resourceId: mine.resourceId,
    });
    expect(page.items.map((i) => i.id)).toEqual([mine.id]);
    expect(page.items[0]).toMatchObject({
      status: 'pending',
      currentStep: { key: 'a' },
      submitter: { membershipId: w.requester.id },
    });

    const assigned = await w.approvals.list(await w.manager.actor(), {
      scope: 'assigned',
      limit: 100,
      resourceId: mine.resourceId,
    });
    expect(assigned.items.map((i) => i.id)).toEqual([mine.id]);
    const none = await w.approvals.list(await w.fin1.actor(), {
      scope: 'assigned',
      limit: 100,
      resourceId: mine.resourceId,
    });
    expect(none.items).toEqual([]);

    await expectHttp(
      w.approvals.list(await w.stranger.actor(), { scope: 'all', limit: 10 }),
      403,
      'FORBIDDEN',
    );
    const all = await w.approvals.list(await w.reader.actor(), {
      scope: 'all',
      limit: 100,
      resourceId: mine.resourceId,
    });
    expect(all.items.map((i) => i.id)).toEqual([mine.id]);

    const filtered = await w.approvals.list(requester, {
      scope: 'mine',
      limit: 100,
      status: 'approved',
      resourceId: mine.resourceId,
    });
    expect(filtered.items).toEqual([]);
  });

  it('paginates with a stable cursor', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-page',
    });
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await submit(tpl)).id);
    const requester = await w.requester.actor();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = await w.approvals.list(requester, {
        scope: 'mine',
        limit: 2,
        resourceType: 'doc-page',
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((i) => i.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen.sort()).toEqual([...ids].sort());
    await expectHttp(
      w.approvals.list(requester, { scope: 'mine', limit: 2, cursor: 'garbage' }),
      400,
      'INVALID_ID',
    );
  });

  it('the inbox shows only open work for the caller, with due dates and delegations', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.fin1.id)], { dueInHours: 24 })]),
      { resourceType: 'doc-inbox' },
    );
    const open = await submit(tpl);
    const decided = await submit(tpl);
    await decide(w.fin1, decided.id);

    const inbox = await w.approvals.inbox(await w.fin1.actor(), {
      limit: 50,
      includeDelegated: true,
      resourceType: 'doc-inbox',
    });
    expect(inbox.items.map((i) => i.request.id)).toEqual([open.id]);
    expect(inbox.items[0]).toMatchObject({
      approverMembershipId: w.fin1.id,
      viaDelegationId: null,
      step: { key: 'a', overdue: false },
      request: { resourceType: 'doc-inbox', submitter: { membershipId: w.requester.id } },
    });
    expect(inbox.items[0]?.step.dueAt).not.toBeNull();

    // someone else's inbox is empty, and a delegation brings the work over (until it is revoked)
    const del = await w.approvals.inbox(await w.delegate.actor(), {
      limit: 50,
      includeDelegated: true,
      resourceType: 'doc-inbox',
    });
    expect(del.items).toEqual([]);
    const created = await w.delegations.create(await w.fin1.actor(), {
      delegateMembershipId: w.delegate.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      resourceTypes: ['doc-inbox'],
    });
    const viaDelegation = await w.approvals.inbox(await w.delegate.actor(), {
      limit: 50,
      includeDelegated: true,
      resourceType: 'doc-inbox',
    });
    expect(viaDelegation.items.map((i) => [i.request.id, i.viaDelegationId])).toEqual([
      [open.id, created.id],
    ]);
    const without = await w.approvals.inbox(await w.delegate.actor(), {
      limit: 50,
      includeDelegated: false,
      resourceType: 'doc-inbox',
    });
    expect(without.items).toEqual([]);
    await w.delegations.revoke(await w.fin1.actor(), created.id);
    expect(
      (
        await w.approvals.inbox(await w.delegate.actor(), {
          limit: 50,
          includeDelegated: true,
          resourceType: 'doc-inbox',
        })
      ).items,
    ).toEqual([]);

    // overdue filter follows the clock
    w.clock.advanceHours(30);
    const overdue = await w.approvals.inbox(await w.fin1.actor(), {
      limit: 50,
      includeDelegated: true,
      overdue: true,
      resourceType: 'doc-inbox',
    });
    expect(overdue.items.map((i) => [i.request.id, i.step.overdue])).toEqual([[open.id, true]]);
    const notOverdue = await w.approvals.inbox(await w.fin1.actor(), {
      limit: 50,
      includeDelegated: true,
      overdue: false,
      resourceType: 'doc-inbox',
    });
    expect(notOverdue.items).toEqual([]);
    w.clock.advanceHours(-30);
  });

  it('a delegation restricted to other resource types does not put work in the inbox', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.fin2.id)])]), {
      resourceType: 'doc-inbox2',
    });
    await submit(tpl);
    const delegate = await w.person(['approver'], { label: 'Typed delegate' });
    await w.delegations.create(await w.fin2.actor(), {
      delegateMembershipId: delegate.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      resourceTypes: ['timesheet'],
    });
    const inbox = await w.approvals.inbox(await delegate.actor(), {
      limit: 50,
      includeDelegated: true,
      resourceType: 'doc-inbox2',
    });
    expect(inbox.items).toEqual([]);
  });
});

describe('delegation rules', () => {
  const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

  it('validates who may delegate to whom and for how long', async () => {
    const fin1 = await w.fin1.actor();
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: w.fin1.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      422,
      'DELEGATE_INELIGIBLE',
    );
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: newResourceId(),
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      422,
      'DELEGATE_INELIGIBLE',
    );
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: w.stranger.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      422,
      'DELEGATE_INELIGIBLE',
    );
    const suspended = await w.person(['approver'], {
      label: 'Suspended delegate',
      status: 'suspended',
    });
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: suspended.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      422,
      'DELEGATE_INELIGIBLE',
    );

    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: w.delegate.id,
        startsAt: inAnHour(),
        endsAt: new Date(Date.now() + 1000).toISOString(),
        resourceTypes: [],
      }),
      422,
      'DELEGATION_WINDOW',
    );
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: w.delegate.id,
        endsAt: new Date(Date.now() - 1000).toISOString(),
        resourceTypes: [],
      }),
      422,
      'DELEGATION_WINDOW',
    );
    await expectHttp(
      w.delegations.create(fin1, {
        delegateMembershipId: w.delegate.id,
        endsAt: new Date(Date.now() + 400 * 86_400_000).toISOString(),
        resourceTypes: [],
      }),
      422,
      'DELEGATION_WINDOW',
    );
  });

  it('needs approval.delegate; delegating for someone else needs template management', async () => {
    // approver role has no approval.delegate
    await expectHttp(
      w.delegations.create(await w.manager.actor(), {
        delegateMembershipId: w.delegate.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      403,
      'FORBIDDEN',
    );
    await expectHttp(
      w.delegations.create(await w.fin1.actor(), {
        delegatorMembershipId: w.fin2.id,
        delegateMembershipId: w.delegate.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      403,
      'FORBIDDEN',
    );
    const byAdmin = await w.delegations.create(await w.owner.actor(), {
      delegatorMembershipId: w.fin2.id,
      delegateMembershipId: w.delegate.id,
      endsAt: inAnHour(),
      resourceTypes: ['a', 'a', 'b'],
    });
    expect(byAdmin).toMatchObject({
      delegatorMembershipId: w.fin2.id,
      createdByMembershipId: w.owner.id,
      resourceTypes: ['a', 'b'],
      active: true,
    });
    await expectHttp(
      w.delegations.create(await w.owner.actor(), {
        delegatorMembershipId: newResourceId(),
        delegateMembershipId: w.delegate.id,
        endsAt: inAnHour(),
        resourceTypes: [],
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('an expired, revoked or not-yet-started delegation cannot be used; revoking is audited and final', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.fin1.id)])]), {
      resourceType: 'doc-deleg',
    });
    const fin1 = await w.fin1.actor();
    const later = await w.delegations.create(fin1, {
      delegateMembershipId: w.delegate.id,
      startsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      resourceTypes: [],
    });
    expect(later.active).toBe(false);
    const r1 = await submit(tpl);
    await expectHttp(
      decide(w.delegate, r1.id, { onBehalfOf: w.fin1.id }),
      403,
      'DELEGATION_INVALID',
    );

    w.clock.advanceHours(3); // inside the window
    expect((await decide(w.delegate, r1.id, { onBehalfOf: w.fin1.id })).status).toBe('approved');

    const r2 = await submit(tpl);
    w.clock.advanceHours(2); // past its end
    await expectHttp(
      decide(w.delegate, r2.id, { onBehalfOf: w.fin1.id }),
      403,
      'DELEGATION_INVALID',
    );
    w.clock.advanceHours(-5);

    const live = await w.delegations.create(fin1, {
      delegateMembershipId: w.delegate.id,
      endsAt: inAnHour(),
      resourceTypes: [],
    });
    const r3 = await submit(tpl);
    const revoked = await w.delegations.revoke(fin1, live.id);
    expect(revoked).toMatchObject({ active: false, revokedByMembershipId: w.fin1.id });
    await expectHttp(w.delegations.revoke(fin1, live.id), 409, 'DELEGATION_REVOKED');
    await expectHttp(
      decide(w.delegate, r3.id, { onBehalfOf: w.fin1.id }),
      403,
      'DELEGATION_INVALID',
    );
    expect((await auditOf(h, w.orgId, live.id)).map((a) => a.operation)).toEqual([
      'approval.delegation.create',
      'approval.delegation.revoke',
    ]);
    const denied = (await auditOf(h, w.orgId, r3.id)).filter((a) => a.outcome === 'denied');
    expect(denied).toHaveLength(1);
  });

  it("a delegation never creates authority beyond the approver's own assignment; strangers cannot revoke", async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.fin2.id)])]), {
      resourceType: 'doc-deleg2',
    });
    const req = await submit(tpl);
    const created = await w.delegations.create(await w.fin1.actor(), {
      delegateMembershipId: w.delegate.id,
      endsAt: inAnHour(),
      resourceTypes: [],
    });
    // fin1 delegated to `delegate`, but fin1 is not an approver of this request
    await expectHttp(decide(w.delegate, req.id, { onBehalfOf: w.fin1.id }), 403, 'NOT_ASSIGNED');
    await expectHttp(w.delegations.revoke(await w.stranger.actor(), created.id), 404, 'NOT_FOUND');
    expect((await w.delegations.revoke(await w.delegate.actor(), created.id)).active).toBe(false); // the delegate may give it up
  });

  it('lists my delegations, all of them for managers, and only the active ones on request', async () => {
    const p = await w.person(['finance'], { label: 'Lister' });
    const a = await w.delegations.create(await p.actor(), {
      delegateMembershipId: w.delegate.id,
      endsAt: inAnHour(),
      resourceTypes: [],
    });
    const b = await w.delegations.create(await p.actor(), {
      delegateMembershipId: w.boss.id,
      endsAt: inAnHour(),
      resourceTypes: [],
    });
    await w.delegations.revoke(await p.actor(), b.id);
    const mine = await w.delegations.list(await p.actor(), { scope: 'mine', limit: 50 });
    expect(mine.items.map((d) => d.id).sort()).toEqual([a.id, b.id].sort());
    const active = await w.delegations.list(await p.actor(), {
      scope: 'mine',
      limit: 50,
      activeOnly: true,
    });
    expect(active.items.map((d) => d.id)).toEqual([a.id]);
    await expectHttp(
      w.delegations.list(await p.actor(), { scope: 'all', limit: 5 }),
      403,
      'FORBIDDEN',
    );
    const all = await w.delegations.list(await w.owner.actor(), { scope: 'all', limit: 100 });
    expect(all.items.map((d) => d.id)).toContain(a.id);
  });
});

describe('escalation rules', () => {
  it('only template managers can run the timers; nothing fires early; a closed request never fires', async () => {
    await expectHttp(w.approvals.processTimers(await w.manager.actor()), 403, 'FORBIDDEN');
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('a', [person(w.manager.id)], {
          escalation: { remindAfterHours: 2, escalateAfterHours: 4, escalateTo: role('finance') },
        }),
      ]),
    );
    const req = await submit(tpl);
    const owner = await w.owner.actor();
    const quiet = await w.approvals.processTimers(owner);
    expect(quiet.processed).toBe(0);
    await w.approvals.cancel(await w.requester.actor(), req.id, {});
    w.clock.advanceHours(10);
    const after = await w.approvals.processTimers(owner);
    expect(after.processed).toBe(0);
    w.clock.advanceHours(-10);
  });

  it('escalating to a role adds every member of it, none twice', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('a', [person(w.manager.id)], {
          escalation: { escalateAfterHours: 1, escalateTo: role('finance') },
        }),
      ]),
    );
    const req = await submit(tpl);
    w.clock.advanceHours(2);
    const owner = await w.owner.actor();
    const result = await w.approvals.processTimers(owner);
    expect(result.escalations).toBeGreaterThanOrEqual(1);
    const detail = await w.approvals.get(owner, req.id);
    const escalated =
      detail.steps[0]?.approvers
        .filter((a) => a.source === 'escalation')
        .map((a) => a.membershipId) ?? [];
    expect(escalated).toEqual(expect.arrayContaining([w.fin1.id, w.fin2.id]));
    expect(new Set(escalated).size).toBe(escalated.length);
    expect(detail.status).toBe('pending');
    w.clock.advanceHours(-2);
  });
});
