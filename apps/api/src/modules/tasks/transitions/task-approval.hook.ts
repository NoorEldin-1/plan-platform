import { Injectable } from '@nestjs/common';
import { realtimeRooms } from '@plan/notifications';
import type { Tx } from '@plan/database';
import type {
  OutcomeContext,
  ResourceRef,
  ResourceSnapshot,
  ResourceTransitionHook,
  SubmissionContext,
} from '@plan/workflow-engine';
import { RealtimeService } from '../../../realtime/realtime.service.js';
import { afterCommit } from '../../../database/after-commit.js';
import { isArchivedViolation, projectArchived } from '../../projects/projects.errors.js';
import { isProjectDeleted } from '../../projects/project-close.hooks.js';
import { TASK_INCLUDE } from '../tasks.dto.js';
import { TransitionNotifier } from './transition-notifier.js';
import { currentRevision, lockTask, writeTransition, type Doer } from './transition-store.js';
import type { TransitionAction } from './transition-table.js';
import { notPendingApproval } from './transitions.errors.js';
import type { TaskStatus } from '@plan/validation';

/**
 * The approval engine's view of a task (resource type `task`, spec p.6): the REVISION a request freezes is the
 * revision of the task's latest submission, so a resubmission supersedes every older request, and the outcome
 * hook only releases work for the revision that was approved.
 *
 * Every method runs inside the engine's transaction (see `ResourceTransitionHook`): the task change commits or
 * rolls back together with the decision. Lock order is request -> task (the same as a user's cancellation).
 */
@Injectable()
export class TaskApprovalHook implements ResourceTransitionHook<Tx> {
  readonly resourceType = 'task';

  constructor(
    private readonly notifier: TransitionNotifier,
    private readonly realtime: RealtimeService,
  ) {}

  /** Tells the people watching the task that an approval outcome moved it, once the transaction has committed. */
  private announce(
    tx: Tx,
    organizationId: string,
    taskId: string,
    status: TaskStatus,
    version: number,
  ) {
    afterCommit(tx, () =>
      this.realtime.publish(
        realtimeRooms.resource(organizationId, 'task', taskId),
        'task.status_changed',
        { resourceType: 'task', resourceId: taskId, status, version },
      ),
    );
  }

  async getSnapshot(tx: Tx, ref: ResourceRef): Promise<ResourceSnapshot | null> {
    const task = await tx.task.findFirst({
      where: { id: ref.resourceId, organizationId: ref.organizationId, deletedAt: null },
      select: { projectId: true, priority: true, departmentId: true, code: true },
    });
    if (!task) return null;
    const project = await tx.project.findFirst({
      where: { id: task.projectId, organizationId: ref.organizationId },
      select: { workspaceId: true, departmentId: true },
    });
    return {
      revision: await currentRevision(tx, ref.organizationId, ref.resourceId),
      data: { priority: task.priority, code: task.code },
      scope: { projectId: task.projectId, workspaceId: project?.workspaceId ?? null },
    };
  }

  /**
   * A task can only be submitted for approval by the state machine, from the moment its review passed. Anything
   * else (a direct `POST /approvals` for a task in another state) is refused.
   */
  async beforeSubmit(ctx: SubmissionContext<Tx>): Promise<void> {
    const task = await lockTask(ctx.tx, ctx.organizationId, ctx.resourceId);
    if (!task || task.status !== 'pending_approval') throw notPendingApproval();
  }

  async onOutcome(ctx: OutcomeContext<Tx>): Promise<void> {
    const { tx } = ctx;
    // Superseded: a newer revision replaced this request; the task is already on that path.
    if (ctx.outcome === 'superseded') return;
    const task = await lockTask(tx, ctx.organizationId, ctx.resourceId);
    if (!task) return;
    // Nothing to release for a task that moved on (cancelled, reopened...). Idempotent for retried consumers.
    if (task.status !== 'pending_approval') return;
    // The project was deleted: the request ends, the task stays as it was.
    if (
      ctx.outcome === 'cancelled' &&
      (await isProjectDeleted(tx, ctx.organizationId, task.projectId))
    )
      return;
    // Approvals for superseded revisions cannot release work.
    const revision = await currentRevision(tx, ctx.organizationId, ctx.resourceId);
    if (revision !== ctx.resourceRevision) return;

    const map: Record<
      Exclude<OutcomeContext<Tx>['outcome'], 'superseded'>,
      { to: TaskStatus; action: TransitionAction }
    > = {
      approved: { to: 'completed', action: 'approve' },
      rejected: { to: 'changes_requested', action: 'reject' },
      changes_requested: { to: 'changes_requested', action: 'approval_changes' },
      cancelled: { to: 'in_review', action: 'approval_withdrawn' },
    };
    const step = map[ctx.outcome];

    const member = ctx.actorMembershipId
      ? await tx.membership.findFirst({
          where: { organizationId: ctx.organizationId, id: ctx.actorMembershipId },
          select: { userId: true },
        })
      : null;
    const who: Doer = {
      organizationId: ctx.organizationId,
      membershipId: ctx.actorMembershipId,
      userId: member?.userId ?? null,
    };

    try {
      const res = await tx.task.updateMany({
        where: {
          id: ctx.resourceId,
          organizationId: ctx.organizationId,
          status: 'pending_approval',
          deletedAt: null,
        },
        data: {
          status: step.to,
          ...(step.to === 'completed' ? { completedAt: ctx.occurredAt } : {}),
          ...(ctx.actorMembershipId ? { updatedByMembershipId: ctx.actorMembershipId } : {}),
        },
      });
      if (res.count !== 1) return;
    } catch (e) {
      if (isArchivedViolation(e)) throw projectArchived();
      throw e;
    }

    const row = await tx.task.findFirstOrThrow({
      where: { id: ctx.resourceId, organizationId: ctx.organizationId },
      include: TASK_INCLUDE,
    });
    const project = await tx.project.findFirst({
      where: { id: row.projectId, organizationId: ctx.organizationId },
      select: { ownerMembershipId: true },
    });
    const facts = {
      id: row.id,
      projectId: row.projectId,
      code: row.code,
      title: row.title,
      version: row.version,
    };
    await writeTransition(tx, who, {
      task: facts,
      from: 'pending_approval',
      to: step.to,
      action: step.action,
      reason: ctx.reason,
      revision,
      approvalRequestId: ctx.requestId,
      meta: {
        outcome: ctx.outcome,
        templateKey: ctx.templateKey,
        templateVersion: ctx.templateVersion,
      },
    });
    this.announce(tx, ctx.organizationId, ctx.resourceId, step.to, row.version);
    await this.notifier.notify(tx, who, {
      task: facts,
      from: 'pending_approval',
      to: step.to,
      action: step.action,
      reason: ctx.reason,
      assigneeMembershipIds: row.assignees.map((a) => a.membershipId),
      reviewerMembershipId: row.reviewerMembershipId,
      creatorMembershipId: row.createdByMembershipId,
      projectOwnerMembershipId: project?.ownerMembershipId ?? null,
    });
  }
}
