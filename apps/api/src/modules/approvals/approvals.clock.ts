/** Injection token for the clock the approval services use (overridable in tests). */
export const APPROVAL_CLOCK = Symbol.for('plan:approvals:clock');

export interface ApprovalClock {
  now(): Date;
}

export const systemClock: ApprovalClock = { now: () => new Date() };
