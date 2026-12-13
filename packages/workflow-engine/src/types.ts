// Domain types of the approval engine [spec p.6]. Pure data: no I/O, no framework.

export const REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'changes_requested',
  'cancelled',
  'superseded',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type TerminalStatus = Exclude<RequestStatus, 'pending'>;

export const DECISION_KINDS = ['approve', 'reject', 'request_changes'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

export const STEP_STATUSES = [
  'waiting',
  'active',
  'approved',
  'rejected',
  'changes_requested',
  'skipped',
  'closed',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/** How an approver ended up on a step. */
export const APPROVER_SOURCES = ['resolved', 'exception_owner', 'escalation'] as const;
export type ApproverSource = (typeof APPROVER_SOURCES)[number];

export type ApproverStatus = 'pending' | 'decided' | 'closed';

// ---------------------------------------------------------------------------
// Template definition (what a versioned template stores)
// ---------------------------------------------------------------------------

export type ApproverSpec =
  | { type: 'person'; membershipId: string }
  | { type: 'role'; roleKey: string }
  /** `level` 1 = the submitter's direct manager, 2 = that manager's manager, ... */
  | { type: 'reporting_line'; level: number }
  | { type: 'department_manager' }
  /**
   * An explicit list of members the resource module put into the request data under `field` (an array of
   * membership ids). The resource module owns who is on the list; the engine only keeps the ACTIVE ones.
   * Used by content approvals for brand and client approvers.
   */
  | { type: 'request_list'; field: string };

export type ExceptionOwnerSpec = Extract<ApproverSpec, { type: 'person' | 'role' }>;

export type GroupRule = { mode: 'all' } | { mode: 'any' } | { mode: 'quorum'; required: number };

export type ConditionOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'nin' | 'exists';
export type ConditionValue = string | number | boolean | null | ReadonlyArray<string | number>;

export interface ConditionLeaf {
  /** Dot path into the recorded request data, e.g. `budget.amount`. */
  field: string;
  op: ConditionOp;
  value?: ConditionValue;
}
export type Condition =
  ConditionLeaf | { all: Condition[] } | { any: Condition[] } | { not: Condition };

export interface EscalationPolicy {
  /** Hours after step activation at which a reminder is sent. */
  remindAfterHours?: number;
  /** Hours after step activation at which the step escalates. Requires `escalateTo`. */
  escalateAfterHours?: number;
  escalateTo?: ExceptionOwnerSpec;
}

export interface StepDefinition {
  key: string;
  name: string;
  approvers: ApproverSpec[];
  rule: GroupRule;
  /** The step is REQUIRED when the condition holds; skipped when it is definitely false. */
  condition?: Condition;
  /** Deadline shown to approvers (hours after activation). */
  dueInHours?: number;
  escalation?: EscalationPolicy;
}

export interface TemplateDefinition {
  steps: StepDefinition[];
  /** Used when a required approver cannot be resolved. */
  exceptionOwner: ExceptionOwnerSpec;
  /** Block the submitter from deciding their own request. Default true. */
  separationOfDuties: boolean;
}

// ---------------------------------------------------------------------------
// Runtime state of a request (the aggregate the engine operates on)
// ---------------------------------------------------------------------------

export interface RecordedDecision {
  kind: DecisionKind;
  /** The member who actually acted (an approver, or their delegate). */
  actorId: string;
  delegationId: string | null;
  reason: string | null;
  at: Date;
}

export interface ApproverState {
  membershipId: string;
  source: ApproverSource;
  status: ApproverStatus;
  decision: RecordedDecision | null;
}

export interface ConditionTrace {
  result: boolean | 'unknown';
  detail: unknown;
}

export interface StepState {
  index: number;
  key: string;
  name: string;
  status: StepStatus;
  rule: GroupRule;
  approvers: ApproverState[];
  /** Recorded decision to activate or skip, and why. */
  activationResult: Record<string, unknown> | null;
  /** Final group outcome. */
  ruleResult: Record<string, unknown> | null;
  exceptionRouted: boolean;
  /** Active step with nobody who can decide (not even the exception owner). */
  unroutable: boolean;
  activatedAt: Date | null;
  dueAt: Date | null;
  reminderAt: Date | null;
  escalationAt: Date | null;
  remindedAt: Date | null;
  escalatedAt: Date | null;
  completedAt: Date | null;
}

export interface RequestState {
  id: string;
  status: RequestStatus;
  resourceType: string;
  resourceRevision: number;
  submitterId: string;
  data: Record<string, unknown>;
  /** Frozen at submission together with the template version. */
  definition: TemplateDefinition;
  currentStepIndex: number | null;
  steps: StepState[];
  finalReason: string | null;
  closedByMembershipId: string | null;
  closedAt: Date | null;
}

export interface DelegationContext {
  id: string;
  delegatorId: string;
  delegateId: string;
  startsAt: Date;
  endsAt: Date;
  revokedAt: Date | null;
  /** Empty = every resource type. */
  resourceTypes: readonly string[];
}

// ---------------------------------------------------------------------------
// Directory port: the only thing the engine needs from the outside world
// ---------------------------------------------------------------------------

export interface MemberInfo {
  id: string;
  active: boolean;
  departmentId: string | null;
  reportsToId: string | null;
}

/** Where the resource lives, so role approvers can also be resolved from workspace / project grants. */
export interface ResourceScope {
  workspaceId?: string | null;
  projectId?: string | null;
}

export interface DirectoryPort {
  getMember(membershipId: string): Promise<MemberInfo | null>;
  /**
   * ACTIVE members holding a live (unrevoked, unexpired) grant of the role at organization scope,
   * at department scope for `departmentId`, at workspace scope for `scope.workspaceId`, or at project
   * scope for `scope.projectId`. A grant at any other scope (another department, workspace or project)
   * never counts.
   */
  membersWithRole(
    roleKey: string,
    departmentId: string | null,
    scope?: ResourceScope,
  ): Promise<string[]>;
  departmentManager(departmentId: string): Promise<string | null>;
}

// ---------------------------------------------------------------------------
// Effects: what happened, for persistence, audit and outbox
// ---------------------------------------------------------------------------

export interface GroupEvaluation {
  rule: GroupRule['mode'];
  required: number;
  approvals: number;
  rejections: number;
  changeRequests: number;
  pending: number;
  total: number;
  outcome: 'pending' | 'approved' | 'rejected';
}

export type EngineEffect =
  | { type: 'step_skipped'; stepIndex: number; result: Record<string, unknown> }
  | {
      type: 'step_activated';
      stepIndex: number;
      approverIds: string[];
      exceptionRouted: boolean;
      unroutable: boolean;
    }
  | {
      type: 'decision_recorded';
      stepIndex: number;
      approverId: string;
      actorId: string;
      delegationId: string | null;
      decision: DecisionKind;
      reason: string | null;
      ruleResult: Record<string, unknown>;
    }
  | {
      type: 'step_completed';
      stepIndex: number;
      outcome: 'approved' | 'rejected' | 'changes_requested';
      ruleResult: Record<string, unknown>;
    }
  | { type: 'approver_withdrawn'; stepIndex: number; approverId: string; reason: string | null }
  | { type: 'request_closed'; status: TerminalStatus }
  | { type: 'reminder_due'; stepIndex: number; approverIds: string[] }
  | { type: 'escalated'; stepIndex: number; approverIds: string[]; unresolved: boolean };

export interface EngineResult {
  state: RequestState;
  effects: EngineEffect[];
}
