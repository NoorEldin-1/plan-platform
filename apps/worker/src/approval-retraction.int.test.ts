import { randomUUID } from 'node:crypto';
import { withSystem, withTenant, type Tx } from '@plan/database';
import { ApprovalEngine, type TemplateDefinition } from '@plan/workflow-engine';
import { createRequestRows, PrismaDirectory } from '@plan/workflow-engine/store';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 3.3b: an approver withdrawn from a request (a client whose access was removed) must not keep, or later
// receive, the "please decide" notification for it, whatever order the two outbox events run in.

let h: Harness;

beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterEach(async () => {
  await h.stopAll();
});
afterAll(async () => {
  await h?.close();
});

interface Person {
  userId: string;
  membershipId: string;
  email: string;
}

const sys = <T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });

async function person(orgId: string): Promise<Person> {
  const email = `r-${randomUUID().slice(0, 8)}@members.test`;
  const user = await h.factories.user({ email, displayName: 'Approver' });
  const m = await h.factories.membership(orgId, user.id);
  return { userId: user.id, membershipId: m.id, email };
}

/** A pending request with one active `all` step decided by `approvers`. */
async function openRequest(orgId: string, submitter: Person, approvers: Person[]): Promise<string> {
  const definition: TemplateDefinition = {
    exceptionOwner: { type: 'person', membershipId: submitter.membershipId },
    separationOfDuties: true,
    steps: [
      {
        key: 'client',
        name: 'Client',
        approvers: approvers.map((a) => ({
          type: 'person' as const,
          membershipId: a.membershipId,
        })),
        rule: { mode: 'all' },
      },
    ],
  };
  return sys(orgId, async (tx) => {
    const template = await tx.approvalTemplate.create({
      data: {
        organizationId: orgId,
        key: `t-${randomUUID().slice(0, 8)}`,
        name: 'T',
        resourceType: 'doc',
      },
    });
    const version = await tx.approvalTemplateVersion.create({
      data: {
        organizationId: orgId,
        templateId: template.id,
        version: 1,
        definition: definition as never,
      },
    });
    const id = randomUUID();
    const engine = new ApprovalEngine(new PrismaDirectory(tx, orgId), () => new Date());
    const { state } = await engine.start({
      id,
      resourceType: 'doc',
      resourceRevision: 1,
      submitterId: submitter.membershipId,
      data: {},
      definition,
    });
    await createRequestRows(
      tx,
      {
        organizationId: orgId,
        templateId: template.id,
        templateVersionId: version.id,
        templateVersion: 1,
        templateKey: template.key,
        resourceType: 'doc',
        resourceId: randomUUID(),
        resourceRevision: 1,
        submitterMembershipId: submitter.membershipId,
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

/** What the API's engine persistence does on withdrawal: the approver row is closed, undecided. */
const closeApprover = (orgId: string, requestId: string, p: Person) =>
  sys(orgId, (tx) =>
    tx.approvalStepApprover.updateMany({
      where: { organizationId: orgId, requestId, membershipId: p.membershipId },
      data: { status: 'closed' },
    }),
  );

/** The ask exactly as the API's ApprovalNotifier raises it for a step activation. */
const ask = (requestId: string, recipients: Person[], suffix = ':portal') => ({
  version: 1,
  eventType: 'approval.requested',
  organizationName: 'Acme',
  title: { en: 'Your approval is needed', ar: 'مطلوب موافقتك' },
  link: '/portal/approvals',
  resource: { type: 'approval_request', id: requestId },
  data: { requestId },
  dedupKey: `approval:${requestId}:1:0${suffix}`,
  recipients: recipients.map((r) => ({ userId: r.userId, email: r.email, locale: 'en' })),
});

const withdrawn = (requestId: string, p: Person) => ({
  eventKey: `${requestId}:2:0`,
  requestId,
  stepIndex: 0,
  approverMembershipId: p.membershipId,
  reason: 'client access removed',
});

const inbox = (orgId: string, p: Person) =>
  withTenant(
    orgId,
    p.userId,
    (tx) => tx.notification.findMany({ where: { organizationId: orgId } }),
    { db: h.appDb },
  );

const dispatched = (orgId: string, id: string) =>
  h.waitForEvent(orgId, id, (r) => r.dispatchedAt !== null);

describe('approval.approver.withdrawn -> the withdrawn approver loses the "please decide" notification', () => {
  it('retracts an ask that was already delivered, only for that approver and that request', async () => {
    const org = await h.newOrg();
    const submitter = await person(org);
    const gone = await person(org);
    const stays = await person(org);
    const requestId = await openRequest(org, submitter, [gone, stays]);
    const otherRequest = await openRequest(org, submitter, [gone]);

    await h.start(h.config());
    await dispatched(
      org,
      await h.rawEvent(org, 'notification.requested', ask(requestId, [gone, stays])),
    );
    await dispatched(
      org,
      await h.rawEvent(org, 'notification.requested', ask(otherRequest, [gone])),
    );
    expect(await inbox(org, gone)).toHaveLength(2);

    await closeApprover(org, requestId, gone);
    const w = await h.rawEvent(org, 'approval.approver.withdrawn', withdrawn(requestId, gone));
    const row = await dispatched(org, w);
    expect(row.deadLetteredAt).toBeNull();

    expect((await inbox(org, gone)).map((n) => n.resourceId)).toEqual([otherRequest]);
    expect((await inbox(org, stays)).map((n) => n.resourceId)).toEqual([requestId]);

    // At-least-once delivery: handling the same withdrawal again changes nothing.
    await dispatched(
      org,
      await h.rawEvent(org, 'approval.approver.withdrawn', withdrawn(requestId, gone)),
    );
    expect(await inbox(org, gone)).toHaveLength(1);
  });

  it('never delivers an ask that is still queued when the approver is withdrawn (in-app and e-mail)', async () => {
    const org = await h.newOrg();
    const submitter = await person(org);
    const gone = await person(org);
    const stays = await person(org);
    const requestId = await openRequest(org, submitter, [gone, stays]);
    const queued = await h.rawEvent(org, 'notification.requested', ask(requestId, [gone, stays]));
    await closeApprover(org, requestId, gone);
    const w = await h.rawEvent(org, 'approval.approver.withdrawn', withdrawn(requestId, gone));

    await h.start(h.config());
    await dispatched(org, queued);
    await dispatched(org, w);
    expect(await inbox(org, gone)).toHaveLength(0);
    expect(await h.mailTo(gone.email)).toHaveLength(0);
    expect(await inbox(org, stays)).toHaveLength(1);
    await h.waitForMail(stays.email);
  });

  it('dead-letters a malformed withdrawal instead of retrying it', async () => {
    const org = await h.newOrg();
    const id = await h.rawEvent(org, 'approval.approver.withdrawn', { requestId: 'nope' });
    await h.start(h.config());
    const row = await h.waitForEvent(org, id, (r) => r.deadLetteredAt !== null);
    expect(row.lastError).toMatch(/malformed payload/);
  });
});
