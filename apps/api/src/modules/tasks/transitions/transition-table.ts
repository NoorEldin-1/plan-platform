import type { Permission } from '@plan/permissions';
import { TASK_STATUSES, type TaskStatus } from '@plan/validation';

/**
 * The task state machine as DATA (spec p.5). Everything the API decides about a transition that does not need
 * the database lives here, so it can be tested exhaustively (every pair of states, every role).
 *
 * Channels:
 *  - `user`:   `POST /tasks/:id/transitions`;
 *  - `submit`: `POST /tasks/:id/submit` (a transition that creates a frozen submission);
 *  - `engine`: applied by the approval engine's outcome hook; never callable by a person.
 */
export type TransitionChannel = 'user' | 'submit' | 'engine';

export const TRANSITION_ACTIONS = [
  'plan',
  'unplan',
  'start',
  'resume',
  'submit',
  'claim_review',
  'request_changes',
  'pass_review',
  'complete',
  'reopen',
  'block',
  'unblock',
  'cancel',
  'restore',
  'approve',
  'reject',
  'approval_changes',
  'approval_withdrawn',
  // Not a move a person asks for and not a table rule: a material edit after approval reopens review.
  'revise',
] as const;
export type TransitionAction = (typeof TRANSITION_ACTIONS)[number];

export interface TransitionRule {
  readonly from: TaskStatus;
  readonly to: TaskStatus;
  readonly action: TransitionAction;
  readonly channel: TransitionChannel;
  /** ALL of these must be held on the task (participant-only grants count for assignees and the creator). */
  readonly permissions: readonly Permission[];
  /** The caller must say why (it is stored in the history and shown to the assignee). */
  readonly reasonRequired: boolean;
}

const rule = (
  from: TaskStatus,
  to: TaskStatus,
  action: TransitionAction,
  channel: TransitionChannel,
  permissions: readonly Permission[],
  reasonRequired = false,
): TransitionRule => Object.freeze({ from, to, action, channel, permissions, reasonRequired });

const MOVE: readonly Permission[] = ['task.transition'];
const REVIEW: readonly Permission[] = ['task.review'];
/** Cancelling and restoring need management authority on top of the right to move tasks. */
const MANAGE: readonly Permission[] = ['task.transition', 'task.assign'];

/** States a task can be cancelled from: everything that is not already closed. */
export const CANCELLABLE: readonly TaskStatus[] = [
  'backlog',
  'todo',
  'in_progress',
  'submitted',
  'in_review',
  'pending_approval',
  'changes_requested',
  'blocked',
];

/** Active work that can be blocked, and what a block can be lifted to. */
export const BLOCKABLE: readonly TaskStatus[] = ['todo', 'in_progress', 'changes_requested'];
/** An unblock may always resume work; it may also return to the exact state the block interrupted. */
export const UNBLOCK_TARGETS: readonly TaskStatus[] = ['todo', 'in_progress', 'changes_requested'];

export const TRANSITION_RULES: readonly TransitionRule[] = Object.freeze([
  // Planning and work
  rule('backlog', 'todo', 'plan', 'user', MOVE),
  rule('todo', 'backlog', 'unplan', 'user', MOVE),
  rule('backlog', 'in_progress', 'start', 'user', MOVE),
  rule('todo', 'in_progress', 'start', 'user', MOVE),
  rule('changes_requested', 'in_progress', 'resume', 'user', MOVE),
  // Submission: validates deliverables and acceptance criteria, freezes a revision
  rule('in_progress', 'submitted', 'submit', 'submit', ['task.submit']),
  rule('changes_requested', 'submitted', 'submit', 'submit', ['task.submit']),
  // Review
  rule('submitted', 'in_review', 'claim_review', 'user', REVIEW),
  rule('in_review', 'changes_requested', 'request_changes', 'user', REVIEW, true),
  rule('in_review', 'pending_approval', 'pass_review', 'user', REVIEW),
  rule('in_review', 'completed', 'complete', 'user', REVIEW),
  // Approval outcomes (the engine; never a person)
  rule('pending_approval', 'completed', 'approve', 'engine', []),
  rule('pending_approval', 'changes_requested', 'approval_changes', 'engine', [], true),
  rule('pending_approval', 'changes_requested', 'reject', 'engine', [], true),
  rule('pending_approval', 'in_review', 'approval_withdrawn', 'engine', []),
  // Reopening finished work
  rule('completed', 'in_progress', 'reopen', 'user', REVIEW, true),
  // Blocked / unblocked
  ...BLOCKABLE.map((from) => rule(from, 'blocked', 'block', 'user', MOVE, true)),
  ...UNBLOCK_TARGETS.map((to) => rule('blocked', to, 'unblock', 'user', MOVE)),
  // Cancelled / restored
  ...CANCELLABLE.map((from) => rule(from, 'cancelled', 'cancel', 'user', MANAGE, true)),
  rule('cancelled', 'backlog', 'restore', 'user', MANAGE, true),
]);

/** Machine-readable codes of a refused transition (the HTTP layer maps them to 409 / 422). */
export const TRANSITION_DENIAL = {
  SAME_STATE: 'TASK_ALREADY_IN_STATE',
  NOT_ALLOWED: 'TASK_TRANSITION_ILLEGAL',
  USE_SUBMIT: 'TASK_USE_SUBMIT',
  ENGINE_ONLY: 'TASK_APPROVAL_DECIDES',
  REASON_REQUIRED: 'TASK_REASON_REQUIRED',
  APPROVAL_REQUIRED: 'TASK_APPROVAL_REQUIRED',
  APPROVAL_NOT_REQUIRED: 'TASK_APPROVAL_NOT_REQUIRED',
  UNBLOCK_TARGET: 'TASK_UNBLOCK_TARGET_INVALID',
} as const;
export type TransitionDenial = (typeof TRANSITION_DENIAL)[keyof typeof TRANSITION_DENIAL];

export interface TransitionRequest {
  from: TaskStatus;
  to: TaskStatus;
  /** Who is asking: a person through `/transitions` (`user`) or `/submit` (`submit`), or the engine. */
  channel: TransitionChannel;
  /** The reason as typed (blank counts as missing). */
  reason?: string | null | undefined;
  /** Whether an approval policy gates completion of this task. */
  approvalRequired: boolean;
  /** The state a blocked task was in before it was blocked (null when unknown). */
  previousStatus?: TaskStatus | null | undefined;
}

export type TransitionVerdict =
  { ok: true; rule: TransitionRule } | { ok: false; code: TransitionDenial; message: string };

const deny = (code: TransitionDenial, message: string): TransitionVerdict => ({
  ok: false,
  code,
  message,
});

/** Every rule that moves `from` to `to`, in table order. */
export function rulesBetween(from: TaskStatus, to: TaskStatus): TransitionRule[] {
  return TRANSITION_RULES.filter((r) => r.from === from && r.to === to);
}

/** The states a task in `from` can be moved to by a person through the given channel. */
export function targetsFrom(from: TaskStatus, channel: TransitionChannel = 'user'): TaskStatus[] {
  return [
    ...new Set(
      TRANSITION_RULES.filter((r) => r.from === from && r.channel === channel).map((r) => r.to),
    ),
  ];
}

/**
 * Decides whether `from -> to` is legal for the channel, with the data the rules depend on. Pure: permissions
 * are NOT checked here (see {@link requiredPermissions}); this is only about the state machine.
 */
export function evaluateTransition(req: TransitionRequest): TransitionVerdict {
  const { from, to } = req;
  if (from === to) return deny(TRANSITION_DENIAL.SAME_STATE, `The task is already ${from}`);
  const candidates = rulesBetween(from, to);
  if (candidates.length === 0)
    return deny(TRANSITION_DENIAL.NOT_ALLOWED, `A task cannot move from ${from} to ${to}`);

  // The channel decides which rule applies; a person asking for an engine/submit move gets a precise code.
  const own = candidates.find((r) => r.channel === req.channel);
  if (!own) {
    if (candidates.some((r) => r.channel === 'engine'))
      return deny(
        TRANSITION_DENIAL.ENGINE_ONLY,
        'The approval decision moves the task out of pending approval',
      );
    if (candidates.some((r) => r.channel === 'submit'))
      return deny(TRANSITION_DENIAL.USE_SUBMIT, 'Submit the task with its deliverables instead');
    return deny(TRANSITION_DENIAL.NOT_ALLOWED, `A task cannot move from ${from} to ${to}`);
  }

  // `in_review -> completed` and `in_review -> pending_approval` are two faces of one decision: the policy picks.
  if (own.action === 'complete' && req.approvalRequired)
    return deny(
      TRANSITION_DENIAL.APPROVAL_REQUIRED,
      'An approval policy applies: pass the review to request approval instead of completing',
    );
  if (own.action === 'pass_review' && !req.approvalRequired)
    return deny(
      TRANSITION_DENIAL.APPROVAL_NOT_REQUIRED,
      'No approval policy applies: complete the task instead',
    );

  if (own.reasonRequired && !(req.reason ?? '').trim())
    return deny(TRANSITION_DENIAL.REASON_REQUIRED, `A reason is required to ${own.action}`);

  if (own.action === 'unblock' && req.previousStatus && to !== req.previousStatus) {
    // Only the interrupted state or a plain restart of the work are valid targets.
    if (to !== 'todo' && to !== 'in_progress')
      return deny(
        TRANSITION_DENIAL.UNBLOCK_TARGET,
        `A task blocked from ${req.previousStatus} resumes there, or restarts as todo or in progress`,
      );
  }
  if (own.action === 'unblock' && !req.previousStatus && to === 'changes_requested')
    return deny(
      TRANSITION_DENIAL.UNBLOCK_TARGET,
      'The task was not blocked from changes requested',
    );
  return { ok: true, rule: own };
}

/** Permissions a person needs for the transition (all of them, on the task). Empty for engine moves. */
export function requiredPermissions(from: TaskStatus, to: TaskStatus, channel: TransitionChannel) {
  const r = rulesBetween(from, to).find((x) => x.channel === channel);
  return r ? r.permissions : [];
}

/** True when `status` is one a task can no longer leave except by reopening or restoring. */
export const isClosed = (status: TaskStatus): boolean =>
  status === 'completed' || status === 'cancelled';

/** All statuses in table order (for exhaustive tests and UI ordering). */
export const ALL_STATUSES: readonly TaskStatus[] = TASK_STATUSES;
