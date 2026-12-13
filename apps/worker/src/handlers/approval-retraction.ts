import { setTenantContext, type PrismaClient } from '@plan/database';
import { PermanentDeliveryError } from '../errors.js';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { EventHandler } from './registry.js';

export const APPROVER_WITHDRAWN_EVENT = 'approval.approver.withdrawn' as const;

export interface ApprovalRetractionHandlerDeps {
  db: PrismaClient;
  logger?: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null);

/**
 * `approval.approver.withdrawn` -> removes the "please decide" notification(s) the withdrawn approver got for that
 * request, so a member who lost access to the resource never opens a link that now answers 404.
 *
 * Ordering: when the ask is still queued, the notification handler itself skips an approver whose row is already
 * closed (see `withdrawnApprover` in notification.ts), so the order of the two events does not matter.
 * Idempotent: deleting nothing is a success.
 */
export function createApprovalRetractionHandler(deps: ApprovalRetractionHandlerDeps): EventHandler {
  const { db, logger } = deps;
  return {
    name: 'approval-retraction',
    eventTypes: [APPROVER_WITHDRAWN_EVENT],
    async handle(event) {
      const p = (event.payload ?? {}) as Record<string, unknown>;
      const requestId = uuid(p.requestId);
      const membershipId = uuid(p.approverMembershipId);
      if (!requestId || !membershipId)
        throw new PermanentDeliveryError('approval.approver.withdrawn: malformed payload');

      const removed = await inTenant(db, event.organizationId, async (tx) => {
        const member = await tx.membership.findFirst({
          where: { organizationId: event.organizationId, id: membershipId },
          select: { userId: true },
        });
        if (!member) return 0;
        // The recipient-only RLS policy needs app.user_id = the recipient for the delete to see the rows.
        await setTenantContext(tx, { orgId: event.organizationId, userId: member.userId });
        const where = {
          organizationId: event.organizationId,
          recipientUserId: member.userId,
          eventType: 'approval.requested',
          resourceType: 'approval_request',
          resourceId: requestId,
        };
        const ids = (await tx.notification.findMany({ where, select: { id: true } })).map(
          (n) => n.id,
        );
        if (ids.length === 0) return 0;
        // The e-mail delivery record stays (administrators' ledger); it just stops pointing at the removed notification.
        await tx.notificationDelivery.updateMany({
          where: { organizationId: event.organizationId, notificationId: { in: ids } },
          data: { notificationId: null },
        });
        const res = await tx.notification.deleteMany({ where: { ...where, id: { in: ids } } });
        return res.count;
      });
      logger?.info('approval notification retracted', { eventId: event.id, removed });
    },
  };
}
