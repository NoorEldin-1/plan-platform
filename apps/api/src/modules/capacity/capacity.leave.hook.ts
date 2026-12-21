import type { ApprovalResourceHook } from '../approvals/index.js';
import { auditChannel } from '../organizations/audit.js';

export const LEAVE_RESOURCE = 'leave_request';

/** Leave status for a closing approval outcome; null = leave the entry alone (a superseded request is replaced). */
export function statusForOutcome(outcome: string): 'approved' | 'rejected' | 'cancelled' | null {
  if (outcome === 'approved') return 'approved';
  if (outcome === 'rejected' || outcome === 'changes_requested') return 'rejected';
  if (outcome === 'cancelled') return 'cancelled';
  return null;
}

/**
 * The approval engine's contract with leave requests (resource type `leave_request`). Runs INSIDE the decision's
 * transaction, so the decision, the leave status (and with it the member's availability) and the audit row commit or
 * roll back together. Only a pending request changes; a request already applied is left alone, so the hook is
 * idempotent per (request, outcome) and approve/cancel races end with exactly one winner.
 */
export function leaveRequestHook(): ApprovalResourceHook {
  return {
    resourceType: LEAVE_RESOURCE,

    async getSnapshot(tx, ref) {
      const leave = await tx.leaveEntry.findFirst({
        where: { id: ref.resourceId, organizationId: ref.organizationId },
      });
      if (!leave) return null;
      // The content of a request never changes (a different request is a new entry), so its revision is fixed.
      return {
        revision: 1,
        data: {
          kind: leave.kind,
          membershipId: leave.membershipId,
          startDate: leave.startDate.toISOString().slice(0, 10),
          endDate: leave.endDate.toISOString().slice(0, 10),
        },
      };
    },

    async onOutcome(ctx) {
      const tx = ctx.tx;
      await tx.$executeRaw`SELECT "id" FROM "leave_entries" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${ctx.resourceId}::uuid FOR UPDATE`;
      const leave = await tx.leaveEntry.findFirst({
        where: { id: ctx.resourceId, organizationId: ctx.organizationId },
      });
      if (!leave || leave.status !== 'pending') return;
      // A decision on a request this entry does not point at is ignored. An entry whose request id is not stored yet
      // is being submitted right now (an auto-approving template decides inside the submission).
      if (leave.approvalRequestId !== null && leave.approvalRequestId !== ctx.requestId) return;
      const status = statusForOutcome(ctx.outcome);
      if (!status) return;
      await tx.leaveEntry.updateMany({
        where: { id: leave.id, organizationId: ctx.organizationId },
        data: {
          status,
          decidedAt: ctx.occurredAt,
          decisionNote: ctx.reason,
          approvalRequestId: ctx.requestId,
        },
      });
      const actorUser = ctx.actorMembershipId
        ? await tx.membership.findFirst({
            where: { id: ctx.actorMembershipId, organizationId: ctx.organizationId },
            select: { userId: true },
          })
        : null;
      await tx.auditLog.create({
        data: {
          organizationId: ctx.organizationId,
          actorUserId: actorUser?.userId ?? null,
          operation: `capacity.leave.${status}`,
          ...auditChannel(),
          resourceType: 'leave_entry',
          resourceId: leave.id,
          summary: {
            membershipId: leave.membershipId,
            approvalRequestId: ctx.requestId,
            outcome: ctx.outcome,
            reason: ctx.reason,
          },
        },
      });
    },
  };
}
