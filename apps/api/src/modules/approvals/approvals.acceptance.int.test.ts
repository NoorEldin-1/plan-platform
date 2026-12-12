import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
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

// Spec p.17 "Approval engine": exercise sequential, parallel, conditional and delegated paths. Test
// escalation, rejection reasons, stale revisions, policy changes, duplicate submissions and
// concurrent decisions. Every scenario runs against the real service stack and a real PostgreSQL.

let h: OrgAccessHarness;
let w: World;
const resource = new FakeResource();

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  w = await buildWorld(h);
});
afterAll(async () => {
  await h?.close();
});

const decide = async (
  who: { actor(): Promise<import('../organizations/actor.js').Actor> },
  requestId: string,
  body: Partial<Parameters<World['approvals']['decide']>[2]> & { resourceRevision: number },
) => w.approvals.decide(await who.actor(), requestId, { decision: 'approve', ...body });

async function submit(
  tpl: { id: string; resourceType: string },
  over: { resourceId?: string; revision?: number; data?: Record<string, unknown> } = {},
) {
  const requester = await w.requester.actor();
  return w.approvals.submit(requester, {
    templateId: tpl.id,
    resourceType: tpl.resourceType,
    resourceId: over.resourceId ?? newResourceId(),
    resourceRevision: over.revision ?? 1,
    data: over.data ?? {},
  });
}

describe('p.17 sequential path: department manager -> finance -> CEO', () => {
  it('routes in order, records eligible approvers at activation and every decision', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('manager', [{ type: 'department_manager' }]),
        stepOf('finance', [role('finance')], { rule: { mode: 'any' } }),
        stepOf('ceo', [person(w.ceo.id)]),
      ]),
    );
    const created = await submit(tpl);
    expect(created.status).toBe('pending');
    expect(created.currentStep?.key).toBe('manager');
    expect(created.steps[0]?.approvers.map((a) => a.membershipId)).toEqual([w.manager.id]);
    expect(created.steps[1]?.status).toBe('waiting');
    expect(created.my).toMatchObject({ canDecide: false, canCancel: true });

    // out of order: the CEO is not assigned yet
    await expectHttp(decide(w.ceo, created.id, { resourceRevision: 1 }), 403, 'NOT_ASSIGNED');

    let cur = await decide(w.manager, created.id, { resourceRevision: 1 });
    expect(cur.currentStep?.key).toBe('finance');
    expect(cur.steps[1]?.approvers.map((a) => a.membershipId).sort()).toEqual(
      [w.fin1.id, w.fin2.id].sort(),
    );
    cur = await decide(w.fin2, created.id, { resourceRevision: 1 });
    expect(cur.currentStep?.key).toBe('ceo');
    cur = await decide(w.ceo, created.id, { resourceRevision: 1, reason: 'go ahead' });
    expect(cur.status).toBe('approved');
    expect(cur.closedBy?.membershipId).toBe(w.ceo.id);
    expect(cur.decisions.map((d) => [d.stepIndex, d.decision, d.actor.membershipId])).toEqual([
      [0, 'approve', w.manager.id],
      [1, 'approve', w.fin2.id],
      [2, 'approve', w.ceo.id],
    ]);
    expect(cur.progress).toEqual({ completed: 3, total: 3 });
    expect(cur.templateVersion).toBe(1);
  });
});

describe('p.17 parallel paths', () => {
  it('all: every approver is needed; any: first wins; quorum: N of M', async () => {
    const people = [w.fin1, w.fin2, w.manager, w.delegate];
    const all = await makeTemplate(
      w,
      def(w, [
        stepOf(
          'p',
          people.slice(0, 3).map((p) => person(p.id)),
          { rule: { mode: 'all' } },
        ),
      ]),
    );
    const r1 = await submit(all);
    for (const p of [w.fin1, w.fin2]) await decide(p, r1.id, { resourceRevision: 1 });
    expect((await w.approvals.get(await w.requester.actor(), r1.id)).status).toBe('pending');
    const done = await decide(w.manager, r1.id, { resourceRevision: 1 });
    expect(done.status).toBe('approved');
    expect(done.steps[0]?.ruleResult).toMatchObject({
      rule: 'all',
      approvals: 3,
      required: 3,
      outcome: 'approved',
    });

    const any = await makeTemplate(
      w,
      def(w, [
        stepOf(
          'p',
          people.map((p) => person(p.id)),
          { rule: { mode: 'any' } },
        ),
      ]),
    );
    const r2 = await submit(any);
    const won = await decide(w.delegate, r2.id, { resourceRevision: 1 });
    expect(won.status).toBe('approved');
    expect(won.steps[0]?.approvers.map((a) => a.status).sort()).toEqual([
      'closed',
      'closed',
      'closed',
      'decided',
    ]);

    const quorum = await makeTemplate(
      w,
      def(w, [
        stepOf(
          'p',
          people.map((p) => person(p.id)),
          { rule: { mode: 'quorum', required: 2 } },
        ),
      ]),
    );
    const r3 = await submit(quorum);
    await decide(w.fin1, r3.id, {
      resourceRevision: 1,
      decision: 'reject',
      reason: 'not convinced',
    });
    expect((await w.approvals.get(await w.requester.actor(), r3.id)).status).toBe('pending');
    await decide(w.fin2, r3.id, { resourceRevision: 1 });
    const q = await decide(w.manager, r3.id, { resourceRevision: 1 });
    expect(q.status).toBe('approved');
    expect(q.steps[0]?.ruleResult).toMatchObject({
      rule: 'quorum',
      required: 2,
      approvals: 2,
      rejections: 1,
    });
  });
});

describe('p.17 conditional path: finance/executive only above the limit', () => {
  it('activates or skips on exact decimal thresholds and records the decision', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('manager', [person(w.manager.id)]),
        stepOf('finance', [role('finance')], {
          rule: { mode: 'any' },
          condition: { field: 'budget', op: 'gt', value: '10000.00' },
        }),
      ]),
    );
    const small = await submit(tpl, { data: { budget: '10000.00' } });
    const afterManager = await decide(w.manager, small.id, { resourceRevision: 1 });
    expect(afterManager.status).toBe('approved');
    expect(afterManager.steps[1]).toMatchObject({
      status: 'skipped',
      activationResult: { activated: false, reason: 'condition_false' },
    });

    const big = await submit(tpl, { data: { budget: '10000.01' } });
    const next = await decide(w.manager, big.id, { resourceRevision: 1 });
    expect(next.status).toBe('pending');
    expect(next.currentStep?.key).toBe('finance');
    expect(next.steps[1]?.activationResult).toMatchObject({
      activated: true,
      reason: 'condition_true',
    });

    // data that is missing makes the step required (fail safe)
    const missing = await submit(tpl, { data: {} });
    expect((await decide(w.manager, missing.id, { resourceRevision: 1 })).currentStep?.key).toBe(
      'finance',
    );
  });
});

describe('p.17 delegated path', () => {
  it('a delegate decides for the approver within the window; both are recorded', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('s', [person(w.fin1.id)])]));
    const req = await submit(tpl);
    const fin1 = await w.fin1.actor();
    const created = await w.delegations.create(fin1, {
      delegateMembershipId: w.delegate.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      resourceTypes: [tpl.resourceType],
    });
    expect(created.active).toBe(true);

    const detail = await w.approvals.get(await w.delegate.actor(), req.id);
    expect(detail.my).toMatchObject({
      canDecide: true,
      approverMembershipId: w.fin1.id,
      viaDelegationId: created.id,
    });

    const done = await decide(w.delegate, req.id, { resourceRevision: 1, onBehalfOf: w.fin1.id });
    expect(done.status).toBe('approved');
    expect(done.decisions[0]).toMatchObject({
      approver: { membershipId: w.fin1.id },
      actor: { membershipId: w.delegate.id },
      delegationId: created.id,
    });
    // and the audit trail has the delegated decision
    const audits = await auditOf(h, w.orgId, req.id);
    expect(audits.map((a) => a.operation)).toContain('approval.decision.approve');
  });
});

describe('p.17 escalation keeps the decision pending', () => {
  it('reminds, escalates once, adds the escalation approver and nobody is auto-approved', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('s', [person(w.manager.id)], {
          dueInHours: 48,
          escalation: {
            remindAfterHours: 24,
            escalateAfterHours: 48,
            escalateTo: person(w.ceo.id),
          },
        }),
      ]),
    );
    const req = await submit(tpl);
    const owner = await w.owner.actor();
    expect(await w.approvals.processTimers(owner)).toMatchObject({ reminders: 0, escalations: 0 });

    w.clock.advanceHours(25);
    expect(await w.approvals.processTimers(owner)).toEqual({
      processed: 1,
      reminders: 1,
      escalations: 0,
    });
    w.clock.advanceHours(24);
    expect(await w.approvals.processTimers(owner)).toEqual({
      processed: 1,
      reminders: 0,
      escalations: 1,
    });
    expect(await w.approvals.processTimers(owner)).toEqual({
      processed: 0,
      reminders: 0,
      escalations: 0,
    });

    const detail = await w.approvals.get(await w.requester.actor(), req.id);
    expect(detail.status).toBe('pending');
    expect(detail.steps[0]?.escalatedAt).not.toBeNull();
    expect(detail.steps[0]?.approvers.map((a) => [a.membershipId, a.source])).toEqual([
      [w.manager.id, 'resolved'],
      [w.ceo.id, 'escalation'],
    ]);

    const events = (await outboxOf(h, w.orgId, req.id)).map((e) => e.eventType);
    expect(events).toContain('approval.reminder.due');
    expect(events).toContain('approval.escalated');

    // the escalation approver settles the step
    const done = await decide(w.ceo, req.id, { resourceRevision: 1 });
    expect(done.status).toBe('approved');
    expect(done.steps[0]?.ruleResult).toMatchObject({ decidedBy: 'escalation' });
  });
});

describe('p.17 rejection reasons', () => {
  it('a reason is required to reject or request changes; either is final and closes the steps', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.manager.id)]), stepOf('b', [person(w.ceo.id)])]),
    );
    const r1 = await submit(tpl);
    for (const decision of ['reject', 'request_changes'] as const) {
      for (const reason of [undefined, '', '   ']) {
        await expectHttp(
          decide(w.manager, r1.id, {
            resourceRevision: 1,
            decision,
            ...(reason !== undefined ? { reason } : {}),
          }),
          422,
          'REASON_REQUIRED',
        );
      }
    }
    const rejected = await decide(w.manager, r1.id, {
      resourceRevision: 1,
      decision: 'reject',
      reason: 'Budget not justified',
    });
    expect(rejected).toMatchObject({ status: 'rejected', finalReason: 'Budget not justified' });
    expect(rejected.steps.map((s) => s.status)).toEqual(['rejected', 'closed']);
    expect(rejected.decisions[0]).toMatchObject({
      decision: 'reject',
      reason: 'Budget not justified',
    });
    await expectHttp(decide(w.ceo, r1.id, { resourceRevision: 1 }), 409, 'REQUEST_NOT_PENDING');

    const r2 = await submit(tpl);
    const changes = await decide(w.manager, r2.id, {
      resourceRevision: 1,
      decision: 'request_changes',
      reason: 'Attach the quote',
    });
    expect(changes).toMatchObject({ status: 'changes_requested', finalReason: 'Attach the quote' });
  });
});

describe('p.17 stale revisions', () => {
  it('a newer revision supersedes the pending request and old approvals cannot release work', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-stale',
    });
    w.hooks.register(resource.hook('doc-stale'));
    resource.outcomes.length = 0;
    const resourceId = newResourceId();

    resource.revision = 1;
    const r1 = await submit(tpl, { resourceId, revision: 1 });
    resource.revision = 2;
    const r2 = await submit(tpl, { resourceId, revision: 2 });
    expect(r2.supersedesRequestId).toBe(r1.id);
    const old = await w.approvals.get(await w.requester.actor(), r1.id);
    expect(old.status).toBe('superseded');
    expect(resource.outcomes).toEqual([
      expect.objectContaining({ requestId: r1.id, outcome: 'superseded', resourceRevision: 1 }),
    ]);

    // the approver still holding revision 1 cannot approve either request for it
    await expectHttp(decide(w.manager, r1.id, { resourceRevision: 1 }), 409, 'REQUEST_NOT_PENDING');
    await expectHttp(decide(w.manager, r2.id, { resourceRevision: 1 }), 409, 'STALE_REVISION');
    expect((await w.approvals.get(await w.requester.actor(), r2.id)).status).toBe('pending');
    expect(resource.outcomes.filter((o) => o.outcome === 'approved')).toEqual([]);

    const approved = await decide(w.manager, r2.id, { resourceRevision: 2 });
    expect(approved.status).toBe('approved');
    expect(resource.outcomes.at(-1)).toMatchObject({
      requestId: r2.id,
      outcome: 'approved',
      resourceRevision: 2,
    });
    expect(approved.revisions.map((r) => [r.resourceRevision, r.status])).toEqual([
      [1, 'superseded'],
      [2, 'approved'],
    ]);
  });

  it('a resource that moved on without a resubmission supersedes the request instead of releasing it', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-moved',
    });
    const own = new FakeResource();
    w.hooks.register(own.hook('doc-moved'));
    const resourceId = newResourceId();
    const req = await submit(tpl, { resourceId, revision: 1 });
    own.revision = 2; // edited after submission, never resubmitted
    await expectHttp(decide(w.manager, req.id, { resourceRevision: 1 }), 409, 'STALE_REVISION');
    const after = await w.approvals.get(await w.requester.actor(), req.id);
    expect(after.status).toBe('superseded');
    expect(own.outcomes.map((o) => o.outcome)).toEqual(['superseded']);
  });
});

describe('p.17 policy changes', () => {
  it('a new template version applies to new requests only; running requests keep their frozen rules', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('v1', [person(w.manager.id)])]));
    const running = await submit(tpl);
    const owner = await w.owner.actor();
    const v2 = await w.templates.createVersion(owner, tpl.id, {
      definition: def(w, [
        stepOf('v2a', [person(w.ceo.id)]),
        stepOf('v2b', [person(w.director.id)]),
      ]),
      expectedLatestVersion: 1,
    });
    expect(v2.latestVersion).toBe(2);
    expect(v2.versions.map((v) => v.version)).toEqual([1, 2]);

    const fresh = await submit(tpl);
    expect(fresh.templateVersion).toBe(2);
    expect(fresh.steps.map((s) => s.key)).toEqual(['v2a', 'v2b']);

    const stillV1 = await w.approvals.get(await w.requester.actor(), running.id);
    expect(stillV1.templateVersion).toBe(1);
    expect(stillV1.steps.map((s) => s.key)).toEqual(['v1']);
    const done = await decide(w.manager, running.id, { resourceRevision: 1 });
    expect(done.status).toBe('approved');
  });
});

describe('p.17 duplicate submissions', () => {
  it('the same revision cannot be submitted twice, concurrently or later', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]));
    const resourceId = newResourceId();
    const results = await Promise.allSettled([
      submit(tpl, { resourceId, revision: 1 }),
      submit(tpl, { resourceId, revision: 1 }),
      submit(tpl, { resourceId, revision: 1 }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(2);
    for (const f of failed) {
      expect((f.reason as { getStatus(): number }).getStatus()).toBe(409);
      expect((f.reason as { getResponse(): { code: string } }).getResponse().code).toBe(
        'DUPLICATE_SUBMISSION',
      );
    }
    const rows = await sys(h, w.orgId, (tx) => tx.approvalRequest.count({ where: { resourceId } }));
    expect(rows).toBe(1);
    await expectHttp(submit(tpl, { resourceId, revision: 1 }), 409, 'DUPLICATE_SUBMISSION');
    // an older revision than one already submitted is stale
    await submit(tpl, { resourceId, revision: 2 });
    await expectHttp(submit(tpl, { resourceId, revision: 1 }), 409, 'STALE_REVISION');
  });
});

describe('p.17 concurrent decisions', () => {
  it('two identical decisions by one approver: exactly one wins, no duplicate row', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.manager.id), person(w.ceo.id)])]),
    );
    const req = await submit(tpl);
    const results = await Promise.allSettled([
      decide(w.manager, req.id, { resourceRevision: 1 }),
      decide(w.manager, req.id, { resourceRevision: 1 }),
      decide(w.manager, req.id, { resourceRevision: 1 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect((r.reason as { getResponse(): { code: string } }).getResponse().code).toBe(
          'ALREADY_DECIDED',
        );
      }
    }
    const rows = await sys(h, w.orgId, (tx) =>
      tx.approvalDecision.count({ where: { requestId: req.id } }),
    );
    expect(rows).toBe(1);
  });

  it('two approvals racing on an "any" group: one outcome, the hook fires exactly once', async () => {
    const racer = new FakeResource();
    w.hooks.register(racer.hook('doc-race'));
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.fin1.id), person(w.fin2.id)], { rule: { mode: 'any' } })]),
      { resourceType: 'doc-race' },
    );
    for (let i = 0; i < 5; i++) {
      racer.outcomes.length = 0;
      const req = await submit(tpl);
      const results = await Promise.allSettled([
        decide(w.fin1, req.id, { resourceRevision: 1 }),
        decide(w.fin2, req.id, { resourceRevision: 1 }),
      ]);
      // 'any' + approve: the first approval completes the step; the second finds the request closed
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(racer.outcomes).toHaveLength(1);
      expect(racer.outcomes[0]?.outcome).toBe('approved');
      const rows = await sys(h, w.orgId, (tx) =>
        tx.approvalDecision.count({ where: { requestId: req.id } }),
      );
      expect(rows).toBe(1);
    }
  });

  it('parallel "all" approvals racing both succeed and the request completes once', async () => {
    const racer = new FakeResource();
    w.hooks.register(racer.hook('doc-all-race'));
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.fin1.id), person(w.fin2.id)], { rule: { mode: 'all' } })]),
      { resourceType: 'doc-all-race' },
    );
    const req = await submit(tpl);
    const results = await Promise.allSettled([
      decide(w.fin1, req.id, { resourceRevision: 1 }),
      decide(w.fin2, req.id, { resourceRevision: 1 }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(racer.outcomes).toHaveLength(1);
    const final = await w.approvals.get(await w.requester.actor(), req.id);
    expect(final.status).toBe('approved');
    expect(final.version).toBe(3); // submit=1, decision 1 -> 2, decision 2 -> 3
  });

  it('a decision racing a cancellation: one terminal state, never both', async () => {
    const racer = new FakeResource();
    w.hooks.register(racer.hook('doc-cancel-race'));
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]), {
      resourceType: 'doc-cancel-race',
    });
    const req = await submit(tpl);
    const requester = await w.requester.actor();
    const results = await Promise.allSettled([
      decide(w.manager, req.id, { resourceRevision: 1 }),
      w.approvals.cancel(requester, req.id, { reason: 'changed my mind' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(racer.outcomes).toHaveLength(1);
    const final = await w.approvals.get(requester, req.id);
    expect(['approved', 'cancelled']).toContain(final.status);
    expect(racer.outcomes[0]?.outcome).toBe(final.status);
  });
});

describe('p.17 separation of duties and authority', () => {
  it('the submitter cannot decide their own request, even if listed or holding the permission', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(w.both.id), person(w.manager.id)])]),
    );
    const own = await w.approvals.submit(await w.both.actor(), {
      templateId: tpl.id,
      resourceType: tpl.resourceType,
      resourceId: newResourceId(),
      resourceRevision: 1,
    });
    // never eligible in the first place (the exception owner substitutes)
    expect(own.steps[0]?.approvers.map((a) => a.membershipId).sort()).toEqual(
      [w.boss.id, w.manager.id].sort(),
    );
    await expectHttp(decide(w.both, own.id, { resourceRevision: 1 }), 403, 'SELF_APPROVAL');
    const denied = (await auditOf(h, w.orgId, own.id)).filter((a) => a.outcome === 'denied');
    expect(denied).toHaveLength(1);
    expect(denied[0]?.summary).toMatchObject({ code: 'SELF_APPROVAL' });
  });

  it('a member without approval.decide is stopped at the door; an assigned-looking stranger is not assigned', async () => {
    const tpl = await makeTemplate(w, def(w, [stepOf('a', [person(w.manager.id)])]));
    const req = await submit(tpl);
    await expectHttp(decide(w.stranger, req.id, { resourceRevision: 1 }), 403, 'FORBIDDEN');
    await expectHttp(decide(w.nobody, req.id, { resourceRevision: 1 }), 403, 'FORBIDDEN');
    await expectHttp(decide(w.delegate, req.id, { resourceRevision: 1 }), 403, 'NOT_ASSIGNED');
  });
});
