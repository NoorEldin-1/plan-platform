import { Injectable, Logger } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { ApprovalsService } from '../../approvals/index.js';
import type { Actor } from '../../organizations/actor.js';
import type { MaterialEdit, TaskEditHook } from '../task-edit-hooks.js';
import { TransitionNotifier } from './transition-notifier.js';
import { currentRevision, lockTask, writeTransition, type Doer } from './transition-store.js';

/**
 * Material edits after approval (spec p.5): a title, description or acceptance-criteria change on a task that is
 * waiting for approval or already completed opens a NEW REVISION and puts the task back in review.
 *  - an open approval request (for the old revision) is withdrawn first, with the same lock order as an approver's
 *    decision (request -> task);
 *  - a completed task leaves `completed` (its completion time is cleared);
 *  - the history gets a `revise` row at the new revision, so passing the review again submits ONE new request.
 */
@Injectable()
export class TaskRevisionHook implements TaskEditHook {
  private readonly logger = new Logger(TaskRevisionHook.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly notifier: TransitionNotifier,
  ) {}

  async beforeMaterialEdit(
    tx: Tx,
    actor: Actor,
    edit: MaterialEdit,
    version: number,
  ): Promise<number> {
    const org = actor.organizationId;
    const task = await tx.task.findFirstOrThrow({
      where: { id: edit.taskId, organizationId: org },
      select: { status: true },
    });
    let withdrawnRequestId: string | null = null;
    if (task.status === 'pending_approval') {
      const pending = await tx.approvalRequest.findFirst({
        where: {
          organizationId: org,
          resourceType: 'task',
          resourceId: edit.taskId,
          status: 'pending',
        },
        select: { id: true },
      });
      if (pending) {
        await this.approvals.cancelInTx(tx, actor, pending.id, 'The task was edited');
        withdrawnRequestId = pending.id;
      }
    }
    const locked = await lockTask(tx, org, edit.taskId);
    if (!locked) return version;
    const from = locked.status;
    if (from !== 'completed' && from !== 'in_review') return locked.version;
    if (from === 'completed') {
      await tx.task.updateMany({
        where: { id: edit.taskId, organizationId: org, status: 'completed' },
        data: { status: 'in_review', completedAt: null, updatedByMembershipId: actor.membershipId },
      });
    }
    const row = await tx.task.findFirstOrThrow({
      where: { id: edit.taskId, organizationId: org },
      select: { version: true, code: true, title: true },
    });
    const revision = (await currentRevision(tx, org, edit.taskId)) + 1;
    const who: Doer = {
      organizationId: org,
      membershipId: actor.membershipId,
      userId: actor.userId,
    };
    const facts = {
      id: edit.taskId,
      projectId: edit.projectId,
      code: row.code,
      title: row.title,
      version: row.version,
    };
    await writeTransition(tx, who, {
      task: facts,
      from,
      to: 'in_review',
      action: 'revise',
      reason: `Material edit: ${edit.fields.join(', ')}`,
      revision,
      approvalRequestId: withdrawnRequestId,
      meta: { fields: edit.fields, withdrawnApprovalRequestId: withdrawnRequestId },
    });
    const full = await tx.task.findFirstOrThrow({
      where: { id: edit.taskId, organizationId: org },
      include: { assignees: true },
    });
    const project = await tx.project.findFirst({
      where: { id: edit.projectId, organizationId: org },
      select: { ownerMembershipId: true },
    });
    await this.notifier.notify(tx, who, {
      task: facts,
      from,
      to: 'in_review',
      action: 'revise',
      reason: `Material edit: ${edit.fields.join(', ')}`,
      assigneeMembershipIds: full.assignees.map((a) => a.membershipId),
      reviewerMembershipId: full.reviewerMembershipId,
      creatorMembershipId: full.createdByMembershipId,
      projectOwnerMembershipId: project?.ownerMembershipId ?? null,
    });
    this.logger.debug(`task ${edit.taskId} reopened at revision ${revision}`);
    return row.version;
  }
}
