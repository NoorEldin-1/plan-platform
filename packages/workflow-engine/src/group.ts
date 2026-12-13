import type { ApproverState, GroupEvaluation, GroupRule } from './types.js';

/** Members whose decisions count toward the group rule (escalation approvers sit outside it). */
export function groupMembers(approvers: readonly ApproverState[]): ApproverState[] {
  // an approver withdrawn from the open step (closed without ever deciding) no longer takes part in the rule
  return approvers.filter(
    (a) => a.source !== 'escalation' && !(a.status === 'closed' && a.decision === null),
  );
}

/** Number of approvals a rule needs from `total` group members. */
export function requiredApprovals(rule: GroupRule, total: number): number {
  switch (rule.mode) {
    case 'all':
      return total;
    case 'any':
      return Math.min(1, total);
    case 'quorum':
      return Math.min(rule.required, total);
  }
}

/**
 * Evaluates a parallel group:
 * - `all`: every member approves; one rejection is final.
 * - `any`: one approval is enough; a rejection is final only when nobody can approve any more.
 * - `quorum`: N approvals; a rejection is final only when N approvals became unreachable.
 * A group with no members never completes by itself (it waits for the exception owner).
 */
export function evaluateGroup(
  rule: GroupRule,
  approvers: readonly ApproverState[],
): GroupEvaluation {
  const members = groupMembers(approvers);
  const total = members.length;
  const approvals = members.filter((a) => a.decision?.kind === 'approve').length;
  const rejections = members.filter((a) => a.decision?.kind === 'reject').length;
  const changeRequests = members.filter((a) => a.decision?.kind === 'request_changes').length;
  const pending = members.filter((a) => a.decision === null).length;
  const required = requiredApprovals(rule, total);

  let outcome: GroupEvaluation['outcome'] = 'pending';
  if (total > 0) {
    if (approvals >= required) outcome = 'approved';
    else if (approvals + pending < required) outcome = 'rejected';
  }
  return {
    rule: rule.mode,
    required,
    approvals,
    rejections,
    changeRequests,
    pending,
    total,
    outcome,
  };
}
