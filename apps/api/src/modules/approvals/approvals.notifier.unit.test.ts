import type { Tx } from '@plan/database';
import { APPROVAL_EVENT, type OutboxDraft } from '@plan/workflow-engine/store';
import { describe, expect, it } from 'vitest';
import type { NotificationsService } from '../notifications/index.js';
import { ApprovalHooks } from './approvals.hooks.js';
import { ApprovalNotifier } from './approvals.notifier.js';

// The bridge from the approval engine's events to people: approvers are asked, the submitter hears the outcome, and
// nobody is told about their own move.
const ORG = '00000000-0000-4000-8000-0000000000a1';
const REQUEST = '00000000-0000-4000-8000-0000000000b1';
const memberships = new Map([
  ['m-approver', 'u-approver'],
  ['m-submitter', 'u-submitter'],
  ['m-actor', 'u-actor'],
  ['m-client', 'u-client'],
]);

function setup(hooks?: ApprovalHooks) {
  const calls: {
    eventType: string;
    recipients: readonly string[];
    title: { en: string; ar?: string };
    body?: { en: string; ar?: string };
    link?: string;
    dedupKey?: string;
  }[] = [];
  const notifications = {
    notify: async (_tx: unknown, _ctx: unknown, input: (typeof calls)[number]) => {
      calls.push(input);
      return { eventId: 'e', recipientCount: input.recipients.length };
    },
  } as unknown as NotificationsService;
  const tx = {
    membership: {
      findMany: async (args: { where: { id: { in: string[] }; grants?: unknown } }) =>
        args.where.id.in.flatMap((id) =>
          // the client-account lookup (it filters on grants) answers only for the client member
          args.where.grants
            ? id === 'm-client'
              ? [{ id }]
              : []
            : memberships.has(id)
              ? [{ id, userId: memberships.get(id)! }]
              : [],
        ),
    },
  } as unknown as Tx;
  return { calls, tx, notifier: new ApprovalNotifier(notifications, hooks) };
}
const draft = (eventType: string, payload: Record<string, unknown>): OutboxDraft =>
  ({
    eventType,
    payload: {
      requestId: REQUEST,
      resourceType: 'task',
      resourceId: REQUEST,
      resourceRevision: 2,
      eventKey: `${REQUEST}:1:0`,
      ...payload,
    },
  }) as OutboxDraft;
const ctx = { organizationId: ORG, actorMembershipId: 'm-actor' };

describe('ApprovalNotifier', () => {
  it('asks the approvers of an activated step, in both languages, linking to the request', async () => {
    const { calls, tx, notifier } = setup();
    await notifier.afterEvents(tx, ctx, [
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        stepKey: 'lead',
        approverMembershipIds: ['m-approver', 'm-actor'],
      }),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      eventType: 'approval.requested',
      recipients: ['u-approver'], // the actor is never notified of their own move
      title: { en: 'Your approval is needed', ar: 'مطلوب موافقتك' },
      link: `/approvals/requests/${REQUEST}`,
      dedupKey: `approval:${REQUEST}:1:0`,
    });
  });

  it('names the resource in the request text when its module describes it', async () => {
    const hooks = new ApprovalHooks();
    hooks.registerDescriber('procedure_gate', async (_tx, _org, ids) => {
      return new Map(
        ids.map((id) => [
          id,
          {
            title: 'HRSD Portal',
            titleAr: 'بوابة HRSD',
            detail: 'G1 Management approval',
            detailAr: 'G1 اعتماد الإدارة',
            link: '/projects/p/procedure',
          },
        ]),
      );
    });
    const { calls, tx, notifier } = setup(hooks);
    await notifier.afterEvents(tx, ctx, [
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        resourceType: 'procedure_gate',
        stepKey: 'gate',
        approverMembershipIds: ['m-approver'],
      }),
    ]);
    expect(calls[0]?.body).toEqual({
      en: 'HRSD Portal · G1 Management approval is waiting for your decision.',
      ar: 'بوابة HRSD · G1 اعتماد الإدارة بانتظار قرارك.',
    });
  });

  it('sends the client step of a content approval to the portal, and no other content step', async () => {
    const { calls, tx, notifier } = setup();
    await notifier.afterEvents(tx, ctx, [
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        resourceType: 'content_post',
        stepKey: 'client',
        approverMembershipIds: ['m-client'],
      }),
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        resourceType: 'content_post',
        stepKey: 'qa',
        approverMembershipIds: ['m-approver'],
        eventKey: `${REQUEST}:1:1`,
      }),
    ]);
    expect(calls.map((c) => c.link)).toEqual([
      '/portal/approvals',
      `/approvals/requests/${REQUEST}`,
    ]);
  });

  it('a client approver of the content client step gets the portal link, staff on the same step the staff link', async () => {
    const { calls, tx, notifier } = setup();
    await notifier.afterEvents(tx, ctx, [
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        resourceType: 'content_post',
        stepKey: 'client',
        approverMembershipIds: ['m-approver', 'm-client'],
      }),
    ]);
    const byLink = Object.fromEntries(calls.map((c) => [c.link, c.recipients]));
    expect(byLink).toEqual({
      [`/approvals/requests/${REQUEST}`]: ['u-approver'],
      '/portal/approvals': ['u-client'],
    });
  });

  it('routes client accounts to the portal on any content step, whatever the step is called', async () => {
    const { calls, tx, notifier } = setup();
    await notifier.afterEvents(tx, ctx, [
      draft(APPROVAL_EVENT.STEP_ACTIVATED, {
        resourceType: 'content_post',
        stepKey: 'customer-signoff',
        approverMembershipIds: ['m-client', 'm-approver'],
      }),
    ]);
    const byLink = Object.fromEntries(calls.map((c) => [c.link, c.recipients]));
    expect(byLink).toEqual({
      [`/approvals/requests/${REQUEST}`]: ['u-approver'],
      '/portal/approvals': ['u-client'],
    });
  });

  it('tells the submitter how the request ended (approved, rejected, changes requested) and stays silent otherwise', async () => {
    const { calls, tx, notifier } = setup();
    for (const status of ['approved', 'rejected', 'changes_requested', 'cancelled', 'superseded'])
      await notifier.afterEvents(tx, ctx, [
        draft(APPROVAL_EVENT.REQUEST_CLOSED, {
          status,
          submitterMembershipId: 'm-submitter',
          reason: 'because',
        }),
      ]);
    expect(calls.map((c) => c.title.en)).toEqual([
      'Your request was approved',
      'Your request was rejected',
      'Changes were requested on your request',
    ]);
    expect(calls.every((c) => c.recipients[0] === 'u-submitter')).toBe(true);
  });

  it('does not notify the submitter of a request they closed themselves, nor unroutable steps', async () => {
    const { calls, tx, notifier } = setup();
    await notifier.afterEvents(tx, { ...ctx, actorMembershipId: 'm-submitter' }, [
      draft(APPROVAL_EVENT.REQUEST_CLOSED, {
        status: 'approved',
        submitterMembershipId: 'm-submitter',
      }),
      draft(APPROVAL_EVENT.STEP_ACTIVATED, { approverMembershipIds: [] }),
      draft(APPROVAL_EVENT.DECISION_RECORDED, {}),
    ]);
    expect(calls).toEqual([]);
  });
});
