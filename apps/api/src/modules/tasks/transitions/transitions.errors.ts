import { ForbiddenException } from '@nestjs/common';
import { conflict, unprocessable } from '../../organizations/errors.js';
import { TRANSITION_DENIAL, type TransitionDenial } from './transition-table.js';

/** Machine-readable codes added by the task state machine API (part of the contract). */
export const TRANSITION_ERROR = {
  ...TRANSITION_DENIAL,
  ACCEPTANCE_INCOMPLETE: 'TASK_ACCEPTANCE_INCOMPLETE',
  DELIVERABLE_REQUIRED: 'TASK_DELIVERABLE_REQUIRED',
  SUBMISSION_ITEM_INVALID: 'TASK_SUBMISSION_ITEM_INVALID',
  APPROVAL_POLICY_MISSING: 'TASK_APPROVAL_POLICY_MISSING',
  NO_SUBMISSION: 'TASK_NO_SUBMISSION',
  NOT_PENDING_APPROVAL: 'TASK_NOT_PENDING_APPROVAL',
  SELF_REVIEW: 'TASK_SELF_REVIEW',
  NOT_DESIGNATED_REVIEWER: 'TASK_NOT_DESIGNATED_REVIEWER',
  GUARD_REFUSED: 'TASK_TRANSITION_REFUSED',
} as const;

/** Refusals that depend on the CURRENT state: another request may have changed it, so they are 409s. */
const STATE_CONFLICTS: ReadonlySet<TransitionDenial> = new Set([
  TRANSITION_DENIAL.SAME_STATE,
  TRANSITION_DENIAL.NOT_ALLOWED,
  TRANSITION_DENIAL.ENGINE_ONLY,
]);

export const isStateConflict = (code: TransitionDenial): boolean => STATE_CONFLICTS.has(code);

/** A transition the state machine does not allow: 409 for state conflicts, 422 for a malformed request. */
export function transitionDenied(
  code: TransitionDenial,
  message: string,
  details: Record<string, unknown>,
): Error {
  return isStateConflict(code)
    ? conflict(code, message, details)
    : unprocessable(code, message, details);
}

export const acceptanceIncomplete = (open: { id: string; text: string }[]): Error =>
  unprocessable(
    TRANSITION_ERROR.ACCEPTANCE_INCOMPLETE,
    'Every acceptance criterion must be done before the task is submitted',
    { open },
  );

export const deliverableRequired = (): Error =>
  unprocessable(
    TRANSITION_ERROR.DELIVERABLE_REQUIRED,
    'Write a note about what was done, or attach a clean file or a deliverable version, to submit the task',
    { fields: { note: ['a note, a file or a deliverable version is required'] } },
  );

export const submissionItemInvalid = (
  invalid: { id: string; kind: 'file' | 'deliverableVersion'; reason: string }[],
): Error =>
  unprocessable(
    TRANSITION_ERROR.SUBMISSION_ITEM_INVALID,
    'Some deliverables cannot be submitted: they must be clean files of this task or versions of this project',
    { invalid },
  );

export const approvalPolicyMissing = (): Error =>
  unprocessable(
    TRANSITION_ERROR.APPROVAL_POLICY_MISSING,
    'The task needs an approval but the organization has no active approval template for tasks',
  );

export const noSubmission = (): Error =>
  conflict(TRANSITION_ERROR.NO_SUBMISSION, 'The task has never been submitted');

export const notPendingApproval = (): Error =>
  conflict(
    TRANSITION_ERROR.NOT_PENDING_APPROVAL,
    'Approval can only be requested for a task that passed its review',
  );

export const notDesignatedReviewer = (): ForbiddenException =>
  new ForbiddenException({
    code: TRANSITION_ERROR.NOT_DESIGNATED_REVIEWER,
    message:
      'Only the designated reviewer (or a project manager who can review) can claim this review',
  });

export const guardRefused = (guard: string, message: string): Error =>
  conflict(TRANSITION_ERROR.GUARD_REFUSED, message, { guard });

export const selfReview = (): ForbiddenException =>
  new ForbiddenException({
    code: TRANSITION_ERROR.SELF_REVIEW,
    message: 'The assignee or submitter of a revision cannot review it (separation of duties)',
  });
