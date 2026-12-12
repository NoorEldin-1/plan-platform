import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { TaskStatus } from '@plan/validation';
import { NotificationsService } from '../../notifications/index.js';
import type { Doer, TaskFacts } from './transition-store.js';
import type { TransitionAction } from './transition-table.js';

export interface NotifyTransitionInput {
  task: TaskFacts;
  from: TaskStatus | null;
  to: TaskStatus;
  action: TransitionAction;
  reason?: string | null | undefined;
  /** Memberships that make the task theirs: assignees first, then who reviews, then who created it. */
  assigneeMembershipIds: readonly string[];
  reviewerMembershipId: string | null;
  creatorMembershipId: string;
  projectOwnerMembershipId: string | null;
}

interface Copy {
  en: string;
  ar: string;
}

/** What each move tells the people it concerns (null: a self-driven move nobody needs to hear about). */
const TITLES: Partial<Record<TransitionAction, (code: string) => Copy>> = {
  submit: (c) => ({ en: `${c} was submitted for review`, ar: `تم تسليم المهمة ${c} للمراجعة` }),
  claim_review: (c) => ({ en: `Review of ${c} started`, ar: `بدأت مراجعة المهمة ${c}` }),
  request_changes: (c) => ({
    en: `Changes requested on ${c}`,
    ar: `مطلوب تعديلات على المهمة ${c}`,
  }),
  approval_changes: (c) => ({
    en: `Approval of ${c} asked for changes`,
    ar: `طلبت الموافقة تعديلات على المهمة ${c}`,
  }),
  reject: (c) => ({ en: `Approval of ${c} was rejected`, ar: `تم رفض الموافقة على المهمة ${c}` }),
  pass_review: (c) => ({
    en: `${c} passed review and awaits approval`,
    ar: `اجتازت المهمة ${c} المراجعة وتنتظر الموافقة`,
  }),
  complete: (c) => ({ en: `${c} is completed`, ar: `اكتملت المهمة ${c}` }),
  approve: (c) => ({
    en: `${c} was approved and completed`,
    ar: `تمت الموافقة على المهمة ${c} واكتملت`,
  }),
  reopen: (c) => ({ en: `${c} was reopened`, ar: `أُعيد فتح المهمة ${c}` }),
  block: (c) => ({ en: `${c} is blocked`, ar: `المهمة ${c} معطّلة` }),
  unblock: (c) => ({ en: `${c} is unblocked`, ar: `أُلغي تعطيل المهمة ${c}` }),
  cancel: (c) => ({ en: `${c} was cancelled`, ar: `أُلغيت المهمة ${c}` }),
  restore: (c) => ({ en: `${c} was restored`, ar: `استُعيدت المهمة ${c}` }),
  revise: (c) => ({
    en: `${c} was edited after approval and needs review again`,
    ar: `تم تعديل المهمة ${c} بعد الموافقة وتحتاج مراجعة جديدة`,
  }),
  approval_withdrawn: (c) => ({
    en: `The approval request of ${c} was withdrawn`,
    ar: `سُحب طلب الموافقة على المهمة ${c}`,
  }),
};

/** Who hears about an action. */
function audience(action: TransitionAction, i: NotifyTransitionInput): (string | null)[] {
  const team = [...i.assigneeMembershipIds];
  switch (action) {
    case 'submit':
      return [i.reviewerMembershipId ?? i.projectOwnerMembershipId];
    case 'revise':
    case 'approval_withdrawn':
      return [i.reviewerMembershipId ?? i.projectOwnerMembershipId];
    case 'complete':
    case 'approve':
      return [...team, i.creatorMembershipId];
    case 'block':
      return [...team, i.projectOwnerMembershipId];
    case 'cancel':
      return [...team, i.reviewerMembershipId, i.projectOwnerMembershipId];
    case 'claim_review':
    case 'request_changes':
    case 'approval_changes':
    case 'reject':
    case 'pass_review':
    case 'reopen':
    case 'unblock':
    case 'restore':
      return team;
    default:
      return [];
  }
}

/** Transition notifications, raised in the transition's own transaction (transactional outbox). */
@Injectable()
export class TransitionNotifier {
  constructor(private readonly notifications: NotificationsService) {}

  async notify(tx: Tx, who: Doer, input: NotifyTransitionInput): Promise<void> {
    const title = TITLES[input.action];
    if (!title) return;
    const targets = [
      ...new Set(audience(input.action, input).filter((m): m is string => !!m)),
    ].filter((m) => m !== who.membershipId);
    if (targets.length === 0) return;
    const people = await tx.membership.findMany({
      where: { organizationId: who.organizationId, id: { in: targets }, status: 'active' },
      select: { userId: true },
    });
    const recipients = people.map((p) => p.userId);
    if (recipients.length === 0) return;
    const { task } = input;
    await this.notifications.notify(
      tx,
      {
        organizationId: who.organizationId,
        ...(who.correlationId ? { correlationId: who.correlationId } : {}),
      },
      {
        eventType: 'task.status_changed',
        recipients,
        title: title(task.code),
        body: {
          en: (input.reason?.trim() ? `${task.title}: ${input.reason.trim()}` : task.title).slice(
            0,
            1500,
          ),
        },
        link: `/tasks/${task.id}`,
        resource: { type: 'task', id: task.id },
        data: {
          taskId: task.id,
          projectId: task.projectId,
          code: task.code,
          from: input.from,
          to: input.to,
          action: input.action,
        },
        dedupKey: `task:${task.id}:v${task.version}:${input.action}`,
      },
    );
  }
}
