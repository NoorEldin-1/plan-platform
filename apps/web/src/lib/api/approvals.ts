/**
 * API client for the approval endpoints (task 2.9/2.10), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): `createHttpApprovalsApi` talks to the REST API through the same
 * injected transport the organization client uses, so it is unit-testable. Server wiring is `approvals.server.ts`.
 */
import { OrgApiError, type OrgTransport, type Page } from './org';

// -- template definition (mirrors packages/workflow-engine/src/types.ts) ----------------------------------------

export type ApproverSpec =
  | { type: 'person'; membershipId: string }
  | { type: 'role'; roleKey: string }
  | { type: 'reporting_line'; level: number }
  | { type: 'department_manager' }
  | { type: 'request_list'; field: string };
export type ExceptionOwnerSpec =
  { type: 'person'; membershipId: string } | { type: 'role'; roleKey: string };

export type ConditionOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'nin' | 'exists';
export type ConditionValue = string | number | boolean | null | (string | number)[];
export type Condition =
  | { field: string; op: ConditionOp; value?: ConditionValue }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export type StepRule = { mode: 'all' } | { mode: 'any' } | { mode: 'quorum'; required: number };

export interface StepDefinition {
  key: string;
  name: string;
  approvers: ApproverSpec[];
  rule: StepRule;
  condition?: Condition;
  dueInHours?: number;
  escalation?: {
    remindAfterHours?: number;
    escalateAfterHours?: number;
    escalateTo?: ExceptionOwnerSpec;
  };
}

export interface TemplateDefinition {
  steps: StepDefinition[];
  exceptionOwner: ExceptionOwnerSpec;
  separationOfDuties: boolean;
}

// -- DTOs -------------------------------------------------------------------------------------------------------

export interface TemplateVersion {
  id: string;
  version: number;
  definition: TemplateDefinition;
  createdByMembershipId: string | null;
  createdAt: string;
}
export interface ApprovalTemplate {
  id: string;
  key: string;
  name: string;
  resourceType: string;
  latestVersion: number;
  archivedAt: string | null;
  createdByMembershipId: string | null;
  createdAt: string;
  updatedAt: string;
  latest: TemplateVersion;
}
export interface ApprovalTemplateDetail extends ApprovalTemplate {
  versions: TemplateVersion[];
}

export interface MemberRef {
  membershipId: string;
  displayName: string | null;
}
export type RequestStatus =
  'pending' | 'approved' | 'rejected' | 'changes_requested' | 'cancelled' | 'superseded';
export type DecisionKind = 'approve' | 'reject' | 'request_changes';

export interface ApproverState extends MemberRef {
  source: string;
  status: string;
  decision: {
    decision: string;
    reason: string | null;
    actor: MemberRef;
    delegationId: string | null;
    decidedAt: string;
  } | null;
}
export interface ApprovalStep {
  id: string;
  index: number;
  key: string;
  name: string;
  status: string;
  rule: { mode: string; required?: number };
  activationResult: unknown;
  ruleResult: unknown;
  exceptionRouted: boolean;
  unroutable: boolean;
  activatedAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  remindedAt: string | null;
  escalatedAt: string | null;
  approvers: ApproverState[];
}
export interface ApprovalDecision {
  id: string;
  stepId: string;
  stepIndex: number;
  approver: MemberRef;
  actor: MemberRef;
  delegationId: string | null;
  decision: string;
  reason: string | null;
  resourceRevision: number;
  requestVersion: number;
  ruleResult: unknown;
  createdAt: string;
}
export interface RequestSummary {
  id: string;
  status: RequestStatus;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  templateId: string;
  templateKey: string;
  templateVersion: number;
  submitter: MemberRef;
  currentStep: { index: number; key: string; name: string; dueAt: string | null } | null;
  supersedesRequestId: string | null;
  createdAt: string;
  closedAt: string | null;
  /** What the request is about, named by the resource's module (procedure gates: project and gate). */
  subject?: ApprovalSubject | null;
}
/** A request's resource in both UI languages, with the page that shows it. */
export interface ApprovalSubject {
  title: string;
  titleAr: string;
  detail: string;
  detailAr: string;
  link: string;
}
export interface ApprovalRequest extends RequestSummary {
  version: number;
  data: Record<string, unknown>;
  finalReason: string | null;
  closedBy: MemberRef | null;
  updatedAt: string;
  steps: ApprovalStep[];
  decisions: ApprovalDecision[];
  revisions: { id: string; resourceRevision: number; status: string; createdAt: string }[];
  progress: { completed: number; total: number };
  my: {
    canDecide: boolean;
    approverMembershipId: string | null;
    viaDelegationId: string | null;
    canCancel: boolean;
  };
}
export interface InboxItem {
  approverMembershipId: string;
  viaDelegationId: string | null;
  assignedAt: string;
  request: Pick<
    RequestSummary,
    | 'id'
    | 'resourceType'
    | 'resourceId'
    | 'resourceRevision'
    | 'templateKey'
    | 'submitter'
    | 'createdAt'
    | 'subject'
  >;
  step: {
    id: string;
    index: number;
    key: string;
    name: string;
    dueAt: string | null;
    overdue: boolean;
  };
}
export interface Delegation {
  id: string;
  delegatorMembershipId: string;
  delegateMembershipId: string;
  startsAt: string;
  endsAt: string;
  resourceTypes: string[];
  reason: string | null;
  createdByMembershipId: string;
  revokedAt: string | null;
  revokedByMembershipId: string | null;
  createdAt: string;
  active: boolean;
}

// -- inputs -----------------------------------------------------------------------------------------------------

export interface RequestListQuery {
  limit?: number;
  cursor?: string;
  scope?: 'mine' | 'assigned' | 'all';
  status?: RequestStatus;
  resourceType?: string;
  resourceId?: string;
}
export interface InboxQuery {
  limit?: number;
  cursor?: string;
  resourceType?: string;
  overdue?: boolean;
  includeDelegated?: boolean;
}
export interface SubmitInput {
  templateId?: string;
  templateKey?: string;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  data?: Record<string, unknown>;
}
export interface DecideInput {
  decision: DecisionKind;
  reason?: string;
  resourceRevision: number;
  stepId?: string;
  onBehalfOf?: string;
}
export interface CreateDelegationInput {
  delegatorMembershipId?: string;
  delegateMembershipId: string;
  startsAt?: string;
  endsAt: string;
  resourceTypes?: string[];
  reason?: string;
}

export interface ApprovalsApi {
  listTemplates(query?: {
    resourceType?: string;
    includeArchived?: boolean;
    limit?: number;
    cursor?: string;
  }): Promise<Page<ApprovalTemplate>>;
  getTemplate(id: string): Promise<ApprovalTemplateDetail>;
  createTemplate(input: {
    key: string;
    name: string;
    resourceType: string;
    definition: TemplateDefinition;
  }): Promise<ApprovalTemplateDetail>;
  createTemplateVersion(
    id: string,
    input: { definition: TemplateDefinition; expectedLatestVersion?: number },
  ): Promise<ApprovalTemplateDetail>;
  archiveTemplate(id: string): Promise<ApprovalTemplateDetail>;
  listRequests(query?: RequestListQuery): Promise<Page<RequestSummary>>;
  getRequest(id: string): Promise<ApprovalRequest>;
  submitRequest(input: SubmitInput): Promise<ApprovalRequest>;
  decide(id: string, input: DecideInput): Promise<ApprovalRequest>;
  cancelRequest(id: string, input?: { reason?: string }): Promise<ApprovalRequest>;
  inbox(query?: InboxQuery): Promise<Page<InboxItem>>;
  listDelegations(query?: {
    scope?: 'mine' | 'all';
    activeOnly?: boolean;
    limit?: number;
    cursor?: string;
  }): Promise<Page<Delegation>>;
  createDelegation(input: CreateDelegationInput): Promise<Delegation>;
  revokeDelegation(id: string): Promise<Delegation>;
}

function qs(query: Record<string, string | number | boolean | undefined> | undefined): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '');
  return entries.length
    ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`
    : '';
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (
    body as
      | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
      | undefined
  )?.error;
  return new OrgApiError(
    status,
    e?.code ?? `HTTP_${status}`,
    e?.message ?? 'Request failed',
    e?.details,
    e?.correlationId,
  );
}

export function createHttpApprovalsApi(transport: OrgTransport): ApprovalsApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  const base = '/approvals';
  return {
    listTemplates: (q) => call('GET', `${base}/templates${qs({ ...q })}`),
    getTemplate: (tid) => call('GET', `${base}/templates/${id(tid)}`),
    createTemplate: (input) => call('POST', `${base}/templates`, input),
    createTemplateVersion: (tid, input) =>
      call('POST', `${base}/templates/${id(tid)}/versions`, input),
    archiveTemplate: (tid) => call('POST', `${base}/templates/${id(tid)}/archive`, {}),
    listRequests: (q) => call('GET', `${base}/requests${qs({ ...q })}`),
    getRequest: (rid) => call('GET', `${base}/requests/${id(rid)}`),
    submitRequest: (input) => call('POST', `${base}/requests`, input),
    decide: (rid, input) => call('POST', `${base}/requests/${id(rid)}/decisions`, input),
    cancelRequest: (rid, input) => call('POST', `${base}/requests/${id(rid)}/cancel`, input ?? {}),
    inbox: (q) => call('GET', `${base}/inbox${qs({ ...q })}`),
    listDelegations: (q) => call('GET', `${base}/delegations${qs({ ...q })}`),
    createDelegation: (input) => call('POST', `${base}/delegations`, input),
    revokeDelegation: (did) => call('POST', `${base}/delegations/${id(did)}/revoke`, {}),
  };
}
