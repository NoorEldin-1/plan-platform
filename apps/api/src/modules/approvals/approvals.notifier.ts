import { Injectable, Optional } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { APPROVAL_EVENT, type OutboxDraft } from '@plan/workflow-engine/store';
import { NotificationsService } from '../notifications/index.js';
import { ApprovalHooks } from './approvals.hooks.js';

interface Context {
  organizationId: string;
  correlationId?: string | null | undefined;
  /** The person whose action produced the events: never told about their own move. */
  actorMembershipId?: string | null | undefined;
}

/** Resource type of a client's decision (task 3.11). */
const CLIENT_RESOURCE_TYPE = 'client_deliverable';

type Payload = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];

/**
 * Turns the engine's domain events into notifications, in the SAME transaction that wrote them (transactional outbox):
 *  - a step that becomes active asks its approvers for a decision (`approval.requested`),
 *  - a request that closes as approved / rejected / changes requested tells whoever submitted it (`approval.decided`).
 * Reminders and escalations are raised by the worker's timer job (it owns that path), not here.
 */
@Injectable()
export class ApprovalNotifier {
  constructor(
    private readonly notifications: NotificationsService,
    /** Names the resource in the request text when its module registered a describer. */
    @Optional() private readonly hooks?: ApprovalHooks,
  ) {}

  async afterEvents(tx: Tx, ctx: Context, drafts: readonly OutboxDraft[]): Promise<void> {
    for (const draft of drafts) {
      const p = draft.payload as Payload;
      if (draft.eventType === APPROVAL_EVENT.STEP_ACTIVATED) await this.stepActivated(tx, ctx, p);
      else if (draft.eventType === APPROVAL_EVENT.REQUEST_CLOSED) await this.closed(tx, ctx, p);
    }
  }

  private async userIds(tx: Tx, ctx: Context, membershipIds: readonly string[]): Promise<string[]> {
    const targets = [...new Set(membershipIds)].filter((m) => m !== ctx.actorMembershipId);
    if (targets.length === 0) return [];
    const people = await tx.membership.findMany({
      where: { organizationId: ctx.organizationId, id: { in: targets }, status: 'active' },
      select: { userId: true },
    });
    return people.map((x) => x.userId);
  }

  private base(ctx: Context, p: Payload) {
    const requestId = str(p.requestId) ?? '';
    return {
      notifyCtx: {
        organizationId: ctx.organizationId,
        ...(ctx.correlationId ? { correlationId: ctx.correlationId } : {}),
      },
      requestId,
      link: `/approvals/requests/${requestId}`,
      resource: { type: 'approval_request', id: requestId },
      data: {
        requestId,
        resourceType: str(p.resourceType),
        resourceId: str(p.resourceId),
        resourceRevision: typeof p.resourceRevision === 'number' ? p.resourceRevision : null,
      },
    };
  }

  /** Members that are client accounts (they hold the client role and nothing else): they decide in the portal. */
  private async clientMembers(
    tx: Tx,
    ctx: Context,
    membershipIds: readonly string[],
  ): Promise<Set<string>> {
    if (membershipIds.length === 0) return new Set();
    const rows = await tx.membership.findMany({
      where: {
        organizationId: ctx.organizationId,
        id: { in: [...membershipIds] },
        grants: {
          some: { revokedAt: null, role: { key: 'client' } },
          none: { revokedAt: null, role: { key: { not: 'client' } } },
        },
      },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  private async stepActivated(tx: Tx, ctx: Context, p: Payload): Promise<void> {
    const approvers = strings(p.approverMembershipIds);
    const b = this.base(ctx, p);
    // A client decides in the portal: the staff approval screens are closed to them. Everyone else keeps the staff
    // link. On a content approval the approvers are sorted by who they are (client accounts), not by the step key, so
    // an organization that renames or adds a client step still sends its clients to the portal.
    const portalType = str(p.resourceType) === CLIENT_RESOURCE_TYPE;
    const portalStep = str(p.resourceType) === 'content_post';
    const clients = portalType
      ? new Set(approvers)
      : portalStep
        ? await this.clientMembers(tx, ctx, approvers)
        : new Set<string>();
    const groups: { ids: string[]; link: string; suffix: string }[] = [
      { ids: approvers.filter((m) => !clients.has(m)), link: b.link, suffix: '' },
      {
        ids: approvers.filter((m) => clients.has(m)),
        link: '/portal/approvals',
        suffix: ':portal',
      },
    ];
    const type = str(p.resourceType);
    const id = str(p.resourceId);
    const subject =
      type && id && this.hooks
        ? (
            await this.hooks.describe(tx, ctx.organizationId, [
              { resourceType: type, resourceId: id },
            ])
          ).get(`${type}:${id}`)
        : undefined;
    for (const g of groups) {
      const recipients = await this.userIds(tx, ctx, g.ids);
      if (recipients.length === 0) continue;
      await this.notifications.notify(tx, b.notifyCtx, {
        eventType: 'approval.requested',
        recipients,
        title: { en: 'Your approval is needed', ar: 'مطلوب موافقتك' },
        body: subject
          ? {
              en: `${subject.title} · ${subject.detail} is waiting for your decision.`,
              ar: `${subject.titleAr} · ${subject.detailAr} بانتظار قرارك.`,
            }
          : {
              en: `A ${str(p.resourceType) ?? 'request'} is waiting for your decision (step ${str(p.stepKey) ?? ''}).`.replace(
                ' (step )',
                '',
              ),
              ar: `طلب بانتظار قرارك${str(p.stepKey) ? ` (الخطوة ${str(p.stepKey)})` : ''}.`,
            },
        link: g.link,
        resource: b.resource,
        data: b.data,
        dedupKey: `approval:${str(p.eventKey) ?? b.requestId}${g.suffix}`,
      });
    }
  }

  private async closed(tx: Tx, ctx: Context, p: Payload): Promise<void> {
    const status = str(p.status);
    const copy =
      status === 'approved'
        ? { en: 'Your request was approved', ar: 'تمت الموافقة على طلبك' }
        : status === 'rejected'
          ? { en: 'Your request was rejected', ar: 'تم رفض طلبك' }
          : status === 'changes_requested'
            ? { en: 'Changes were requested on your request', ar: 'طُلبت تعديلات على طلبك' }
            : null;
    const submitter = str(p.submitterMembershipId);
    if (!copy || !submitter) return;
    const recipients = await this.userIds(tx, ctx, [submitter]);
    if (recipients.length === 0) return;
    const b = this.base(ctx, p);
    const reason = str(p.reason);
    await this.notifications.notify(tx, b.notifyCtx, {
      eventType: 'approval.decided',
      recipients,
      title: copy,
      ...(reason ? { body: { en: reason.slice(0, 1500) } } : {}),
      link: b.link,
      resource: b.resource,
      data: { ...b.data, status },
      dedupKey: `approval:${str(p.eventKey) ?? b.requestId}`,
    });
  }
}
