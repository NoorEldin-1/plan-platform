import type { Tx } from '@plan/database';
import type { ApprovalResourceHook } from '../approvals/index.js';
import type { BudgetsService } from '../budgets/index.js';
import { isProjectDeleted } from '../projects/index.js';
import type { ChangeRequestAppliers } from './change-requests.appliers.js';
import { CHANGE_REQUEST_RESOURCE } from './change-requests.constants.js';
import { notEditable } from './change-requests.errors.js';
import { auditChannel } from '../organizations/audit.js';

type Outcome = 'approved' | 'rejected' | 'changes_requested' | 'cancelled' | 'superseded';

/** Final CR status for an approval outcome (superseded sends the request back to draft). */
export function statusForOutcome(
  outcome: Outcome,
): 'approved' | 'rejected' | 'changes_requested' | 'cancelled' | 'draft' {
  return outcome === 'superseded' ? 'draft' : outcome;
}

/**
 * The approval engine's contract with change requests. Runs INSIDE the decision's transaction: the CR status, the
 * budget line an approval creates and the decision itself commit or roll back together.
 *  - `getSnapshot`: the content revision the request froze, plus what conditional steps may test (cost, time);
 *  - `beforeSubmit`: only a draft / changes-requested CR can be submitted;
 *  - `onOutcome`: approved -> CR approved (+ planned budget line for a positive cost), rejected / changes
 *    requested / cancelled / superseded -> the matching CR status. Idempotent per (request, outcome).
 */
export function changeRequestHook(
  budgets: BudgetsService,
  appliers?: ChangeRequestAppliers,
): ApprovalResourceHook {
  return {
    resourceType: CHANGE_REQUEST_RESOURCE,

    async getSnapshot(tx, ref) {
      const cr = await tx.changeRequest.findFirst({
        where: { id: ref.resourceId, organizationId: ref.organizationId },
      });
      if (!cr) return null;
      const project = await tx.project.findFirst({
        where: { id: cr.projectId, organizationId: ref.organizationId },
        select: { workspaceId: true, currency: true },
      });
      return {
        revision: cr.revision,
        // The engine compares decimal strings exactly, so the cost stays a string (never a float).
        data: {
          costImpact: cr.costImpact.toFixed(2),
          timeImpactDays: cr.timeImpactDays,
          currency: project?.currency ?? null,
          title: cr.title,
        },
        scope: { projectId: cr.projectId, workspaceId: project?.workspaceId ?? null },
      };
    },

    async beforeSubmit(ctx) {
      const cr = await ctx.tx.changeRequest.findFirst({
        where: { id: ctx.resourceId, organizationId: ctx.organizationId },
        select: { status: true, approvalRequestId: true },
      });
      // The service marks the CR pending (without a request id yet) right before it submits.
      const submitting = cr?.status === 'pending' && cr.approvalRequestId === null;
      if (cr && !submitting && cr.status !== 'draft' && cr.status !== 'changes_requested') {
        throw notEditable(cr.status);
      }
    },

    async onOutcome(ctx) {
      const tx: Tx = ctx.tx;
      await tx.$executeRaw`SELECT "id" FROM "change_requests" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${ctx.resourceId}::uuid FOR UPDATE`;
      const cr = await tx.changeRequest.findFirst({
        where: { id: ctx.resourceId, organizationId: ctx.organizationId },
      });
      // A decision on a request this CR does not point at (or one already applied) changes nothing. A CR whose
      // request id is not stored yet is being submitted right now (auto-approval decides inside the submission).
      if (!cr || cr.status !== 'pending') return;
      if (cr.approvalRequestId !== null && cr.approvalRequestId !== ctx.requestId) return;

      // The project was deleted: the request ends, the record stays as it was.
      if (
        ctx.outcome === 'cancelled' &&
        (await isProjectDeleted(tx, ctx.organizationId, cr.projectId))
      )
        return;

      const status = statusForOutcome(ctx.outcome);
      let appliedBudgetLineId: string | null = null;
      if (status === 'approved') {
        appliedBudgetLineId = await budgets.applyApprovedChange(
          tx,
          ctx.organizationId,
          cr.projectId,
          {
            id: cr.id,
            title: cr.title,
            costImpact: cr.costImpact,
            // An auto-approved request has no deciding member: the line is attributed to the requester.
            actorMembershipId: ctx.actorMembershipId ?? cr.requestedByMembershipId,
          },
        );
      }
      // A change of a special kind (procedure tailoring) takes effect with the approval, in this transaction.
      if (status === 'approved' && cr.kind !== 'general' && appliers) {
        await appliers.apply(cr.kind, {
          tx,
          organizationId: ctx.organizationId,
          changeRequestId: cr.id,
          projectId: cr.projectId,
          payload: cr.payload,
          actorMembershipId: ctx.actorMembershipId ?? cr.requestedByMembershipId,
          approvalRequestId: ctx.requestId,
        });
      }
      await tx.changeRequest.updateMany({
        where: { id: cr.id, organizationId: ctx.organizationId },
        data: {
          status,
          decidedAt: status === 'draft' ? null : ctx.occurredAt,
          decisionNote: ctx.reason,
          appliedBudgetLineId,
          approvalRequestId: status === 'draft' ? null : ctx.requestId,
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
          operation: `change_request.${status}`,
          resourceType: 'change_request',
          resourceId: cr.id,
          summary: {
            projectId: cr.projectId,
            approvalRequestId: ctx.requestId,
            outcome: ctx.outcome,
            reason: ctx.reason,
            costImpact: cr.costImpact.toFixed(2),
            timeImpactDays: cr.timeImpactDays,
            appliedBudgetLineId,
          },
          outcome: 'success',
          ...auditChannel(),
        },
      });
      await tx.outboxEvent.create({
        data: {
          organizationId: ctx.organizationId,
          eventType: `change_request.${status}`,
          resourceId: cr.id,
          payload: { projectId: cr.projectId, approvalRequestId: ctx.requestId, status },
        },
      });
    },
  };
}
