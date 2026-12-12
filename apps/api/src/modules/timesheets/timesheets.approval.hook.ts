import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type {
  OutcomeContext,
  ResourceRef,
  ResourceSnapshot,
  ResourceTransitionHook,
  SubmissionContext,
} from '@plan/workflow-engine';
import { conflict } from '../organizations/errors.js';
import { TimesheetNotifier } from './timesheets.notify.js';
import { TIMESHEET_ERROR } from './timesheets.errors.js';
import { frozenEntries, lockTimesheet, snapshotJson, unlinkEntries } from './timesheets.store.js';

type Outcome = Exclude<OutcomeContext<Tx>['outcome'], 'superseded'>;

/**
 * The approval engine's view of a timesheet (resource type `timesheet`). The revision a request freezes is the
 * timesheet's submission counter, so a decision for an old submission can never release a newer one.
 *
 * Runs inside the engine's transaction: the timesheet change commits or rolls back together with the decision.
 * Lock order is request -> timesheet, the same as a withdrawal; a correction (reopen) only takes the timesheet.
 */
@Injectable()
export class TimesheetApprovalHook implements ResourceTransitionHook<Tx> {
  readonly resourceType = 'timesheet';

  constructor(private readonly notifier: TimesheetNotifier) {}

  async getSnapshot(tx: Tx, ref: ResourceRef): Promise<ResourceSnapshot | null> {
    const t = await tx.timesheet.findFirst({
      where: { id: ref.resourceId, organizationId: ref.organizationId },
    });
    if (!t) return null;
    return {
      revision: t.revision,
      data: {
        membershipId: t.membershipId,
        periodStart: t.periodStart.toISOString().slice(0, 10),
        periodEnd: t.periodEnd.toISOString().slice(0, 10),
        totalMinutes: t.totalMinutes,
        entryCount: t.entryCount,
      },
    };
  }

  /** A timesheet reaches the engine only through its own submit (which freezes the week first). */
  async beforeSubmit(ctx: SubmissionContext<Tx>): Promise<void> {
    const t = await lockTimesheet(ctx.tx, ctx.organizationId, ctx.resourceId);
    if (!t || t.status !== 'submitted' || t.membershipId !== ctx.submitterMembershipId) {
      throw conflict(
        TIMESHEET_ERROR.NOT_SUBMITTED,
        'A timesheet is submitted for approval from its own page',
      );
    }
  }

  async onOutcome(ctx: OutcomeContext<Tx>): Promise<void> {
    const { tx } = ctx;
    if (ctx.outcome === 'superseded') return;
    const t = await lockTimesheet(tx, ctx.organizationId, ctx.resourceId);
    // Idempotent for retried consumers, and a decision for an older submission releases nothing.
    if (!t || t.status !== 'submitted' || t.revision !== ctx.resourceRevision) return;

    const outcome: Outcome = ctx.outcome;
    const next = {
      approved: 'approved',
      rejected: 'rejected',
      changes_requested: 'changes_requested',
      cancelled: 'open',
    } as const;
    const status = next[outcome];
    const ownWithdrawal = outcome === 'cancelled' && ctx.actorMembershipId === t.membershipId;
    const kind = outcome === 'cancelled' ? (ownWithdrawal ? 'withdrawn' : 'cancelled') : outcome;

    const res = await tx.timesheet.updateMany({
      where: { id: t.id, organizationId: ctx.organizationId, status: 'submitted' },
      data: {
        status,
        approvalRequestId: ctx.requestId,
        decidedAt: outcome === 'cancelled' ? null : ctx.occurredAt,
        decidedByMembershipId: outcome === 'cancelled' ? null : ctx.actorMembershipId,
      },
    });
    if (res.count !== 1) return;

    const entries = await frozenEntries(tx, ctx.organizationId, t.id);
    // Approved keeps its entries linked (frozen); every other outcome gives the week back to the member.
    if (status !== 'approved') await unlinkEntries(tx, ctx.organizationId, t.id);

    await tx.timesheetEvent.create({
      data: {
        organizationId: ctx.organizationId,
        timesheetId: t.id,
        revision: t.revision,
        kind,
        actorMembershipId: ctx.actorMembershipId,
        reason: ctx.reason,
        approvalRequestId: ctx.requestId,
        snapshot: snapshotJson(
          entries,
          entries.reduce((n, e) => n + e.durationMinutes, 0),
        ),
      },
    });
    const sheet = await tx.timesheet.findFirstOrThrow({
      where: { id: t.id, organizationId: ctx.organizationId },
    });
    await this.notifier.notifyMember(
      tx,
      { organizationId: ctx.organizationId, membershipId: ctx.actorMembershipId },
      {
        timesheetId: t.id,
        membershipId: t.membershipId,
        periodStart: sheet.periodStart.toISOString().slice(0, 10),
        periodEnd: sheet.periodEnd.toISOString().slice(0, 10),
        revision: t.revision,
        kind,
        reason: ctx.reason,
      },
    );
  }
}
