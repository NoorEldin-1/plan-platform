import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import {
  buildWorld,
  def,
  expectHttp,
  makeTemplate,
  newResourceId,
  person,
  stepOf,
  type Person,
  type World,
} from './approvals.test-support.js';

// Separation of duties through the delegation graph: nobody may decide a request they submitted, neither
// directly, nor as a delegate, nor through a chain of delegations; and such work never shows up in their inbox.

let h: OrgAccessHarness;
let w: World;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  w = await buildWorld(h);
});
afterAll(async () => {
  await h?.close();
});

const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();

/** `delegator` hands their approvals to `delegate` (the owner acts for people who cannot delegate themselves). */
async function delegate(delegator: Person, to: Person) {
  return w.delegations.create(await w.owner.actor(), {
    delegatorMembershipId: delegator.id,
    delegateMembershipId: to.id,
    endsAt: inOneHour(),
    resourceTypes: [],
  });
}

async function submitAs(by: Person, approvers: Person[]) {
  const tpl = await makeTemplate(
    w,
    def(w, [
      stepOf(
        'a',
        approvers.map((p) => person(p.id)),
      ),
    ]),
  );
  const req = await w.approvals.submit(await by.actor(), {
    templateId: tpl.id,
    resourceType: tpl.resourceType,
    resourceId: newResourceId(),
    resourceRevision: 1,
    data: {},
  });
  return req;
}

const inboxIds = async (p: Person) =>
  (await w.approvals.inbox(await p.actor(), { limit: 100, includeDelegated: true })).items.map(
    (i) => i.request.id,
  );

describe('a delegate who is also the submitter', () => {
  it('does not see the delegated work in the inbox, and cannot decide it', async () => {
    const approver = await w.person(['finance'], { label: 'SoD approver', departmentId: null });
    const sub = await w.person(['both'], { reportsTo: w.manager, label: 'SoD submitter' });
    await delegate(approver, sub);

    const req = await submitAs(sub, [approver]);

    // the approver (the real assignee) sees it, the submitter-delegate does not
    expect(await inboxIds(approver)).toContain(req.id);
    expect(await inboxIds(sub)).not.toContain(req.id);

    const detail = await w.approvals.get(await sub.actor(), req.id);
    expect(detail.my.canDecide).toBe(false);
    expect(detail.my.viaDelegationId).toBeNull();

    for (const decision of ['approve', 'reject', 'request_changes'] as const) {
      const ex = await expectHttp(
        w.approvals.decide(await sub.actor(), req.id, {
          decision,
          reason: 'x',
          resourceRevision: 1,
          onBehalfOf: approver.id,
        }),
        403,
        'SELF_APPROVAL',
      );
      expect(ex.getStatus()).toBe(403);
    }
    // and without naming the delegator
    await expectHttp(
      w.approvals.decide(await sub.actor(), req.id, { decision: 'approve', resourceRevision: 1 }),
      403,
    );

    const after = await w.approvals.get(await approver.actor(), req.id);
    expect(after.status).toBe('pending');
    expect(after.decisions).toEqual([]);

    // the legitimate approver can still decide
    const done = await w.approvals.decide(await approver.actor(), req.id, {
      decision: 'approve',
      resourceRevision: 1,
    });
    expect(done.status).toBe('approved');
  });

  it("still sees other people's delegated work", async () => {
    const approver = await w.person(['finance'], { label: 'Other approver', departmentId: null });
    const sub = await w.person(['both'], { reportsTo: w.manager, label: 'Dual role' });
    await delegate(approver, sub);
    const others = await submitAs(w.requester, [approver]);
    const own = await submitAs(sub, [approver]);
    const ids = await inboxIds(sub);
    expect(ids).toContain(others.id);
    expect(ids).not.toContain(own.id);
  });

  it('is refused through a delegation chain as well (approver -> middle -> submitter)', async () => {
    const approver = await w.person(['finance'], { label: 'Chain head', departmentId: null });
    const middle = await w.person(['approver'], { label: 'Chain middle' });
    const sub = await w.person(['both'], { reportsTo: w.manager, label: 'Chain tail' });
    await delegate(approver, middle);
    await delegate(middle, sub);

    const req = await submitAs(sub, [approver]);

    // delegation is not transitive: the tail neither sees the item nor can act for the head or the middle
    expect(await inboxIds(sub)).not.toContain(req.id);
    for (const onBehalfOf of [approver.id, middle.id]) {
      const ex = await expectHttp(
        w.approvals.decide(await sub.actor(), req.id, {
          decision: 'approve',
          resourceRevision: 1,
          onBehalfOf,
        }),
        403,
      );
      expect(['SELF_APPROVAL', 'DELEGATION_INVALID']).toContain(
        (ex.getResponse() as { code: string }).code,
      );
    }

    // the middle person holds their own delegation from the head, so they MAY act for the head
    expect(await inboxIds(middle)).toContain(req.id);
    expect(
      (
        await w.approvals.decide(await middle.actor(), req.id, {
          decision: 'approve',
          resourceRevision: 1,
          onBehalfOf: approver.id,
        })
      ).status,
    ).toBe('approved');
  });
});

describe('a delegation granted by the submitter', () => {
  it("gives its delegate no authority over the submitter's own request", async () => {
    const approver = await w.person(['finance'], { label: 'Plain approver', departmentId: null });
    const sub = await w.person(['both'], { reportsTo: w.manager, label: 'Delegating submitter' });
    const stand = await w.person(['decider'], { label: 'Stand-in' });
    await delegate(sub, stand);

    const req = await submitAs(sub, [approver]);

    expect(await inboxIds(stand)).not.toContain(req.id);
    await expectHttp(
      w.approvals.decide(await stand.actor(), req.id, {
        decision: 'approve',
        resourceRevision: 1,
        onBehalfOf: sub.id,
      }),
      403,
    );
    await expectHttp(
      w.approvals.decide(await stand.actor(), req.id, { decision: 'approve', resourceRevision: 1 }),
      403,
      'NOT_ASSIGNED',
    );
  });
});

describe('a template that switches separation of duties off', () => {
  it('lets the submitter-delegate see and decide the item', async () => {
    const approver = await w.person(['finance'], { label: 'Relaxed approver', departmentId: null });
    const sub = await w.person(['both'], { reportsTo: w.manager, label: 'Relaxed submitter' });
    await delegate(approver, sub);
    const tpl = await makeTemplate(
      w,
      def(w, [stepOf('a', [person(approver.id)])], { separationOfDuties: false }),
    );
    const req = await w.approvals.submit(await sub.actor(), {
      templateId: tpl.id,
      resourceType: tpl.resourceType,
      resourceId: newResourceId(),
      resourceRevision: 1,
      data: {},
    });
    expect(await inboxIds(sub)).toContain(req.id);
    const done = await w.approvals.decide(await sub.actor(), req.id, {
      decision: 'approve',
      resourceRevision: 1,
      onBehalfOf: approver.id,
    });
    expect(done.status).toBe('approved');
  });
});
