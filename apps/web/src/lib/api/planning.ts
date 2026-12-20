/**
 * API client for sprints, backlog, risks, change requests and budgets (task 2.6), until a generated client
 * replaces it. Pure module (no `server-only`, no Next imports): it talks to the REST API through the injected
 * transport, so it is unit-testable. Server wiring is `planning.server.ts`. Money always travels as exact decimal
 * strings, never as numbers.
 */
import { OrgApiError, type OrgTransport } from './org';

export type SprintStatus = 'planned' | 'active' | 'closed';

export interface Sprint {
  id: string;
  projectId: string;
  name: string;
  goal: string | null;
  status: SprintStatus;
  startDate: string;
  endDate: string;
  startedAt: string | null;
  closedAt: string | null;
  closeTargetSprintId: string | null;
  carriedCount: number | null;
  points: { planned: number; completed: number };
  taskCount: number;
  unfinishedCount: number;
  version: number;
  readOnly: boolean;
}

export interface PlanningTask {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  storyPoints: number | null;
  rank: string | null;
  version: number;
  position: number;
  dueDate: string | null;
  assignees: { membershipId: string; displayName: string }[];
}

export interface SprintDetail extends Sprint {
  tasks: PlanningTask[];
}

export interface SprintList {
  items: Sprint[];
  canPlan: boolean;
}

export interface Backlog {
  items: PlanningTask[];
  totals: { count: number; points: number };
  canPlan: boolean;
  readOnly: boolean;
}

export type CloseTarget = { type: 'backlog' } | { type: 'sprint'; sprintId: string };

export interface MoveInput {
  taskId: string;
  expectedVersion: number;
  /** Target sprint id, or null for the backlog. */
  sprintId: string | null;
  /** Place the task right after this one; null = first. */
  afterTaskId: string | null;
}

export type RiskStatus = 'open' | 'mitigated' | 'accepted' | 'closed';
export type RiskZone = 'high' | 'med' | 'low';

export interface Risk {
  id: string;
  projectId: string;
  code: string;
  title: string;
  description: string | null;
  probability: number;
  impact: number;
  score: number;
  zone: RiskZone;
  owner: { membershipId: string; displayName: string };
  response: string | null;
  dueDate: string | null;
  overdue: boolean;
  status: RiskStatus;
  isBlocking: boolean;
  version: number;
}

export interface RiskList {
  items: Risk[];
  stats: { open: number; blocking: number; overdue: number; topScore: number };
  canEdit: boolean;
  readOnly: boolean;
}

export interface RiskInput {
  title: string;
  description?: string | null;
  probability: number;
  impact: number;
  ownerMembershipId: string;
  response?: string | null;
  dueDate?: string | null;
  status?: RiskStatus;
  isBlocking?: boolean;
}

export type ChangeRequestStatus =
  'draft' | 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'cancelled';

export interface ChangeRequest {
  id: string;
  projectId: string;
  code: string;
  /** `general`, or `procedure_tailoring` (applied to the delivery procedure when approved). */
  kind?: string;
  title: string;
  description: string | null;
  timeImpactDays: number;
  /** Exact decimal string. */
  costImpact: string;
  currency: string | null;
  deliverables: string[];
  status: ChangeRequestStatus;
  revision: number;
  approvalRequestId: string | null;
  decisionNote: string | null;
  appliedBudgetLineId: string | null;
  requestedBy: { membershipId: string; displayName: string };
  version: number;
  capabilities: { edit: boolean; submit: boolean; withdraw: boolean };
}

export interface ChangeRequestList {
  items: ChangeRequest[];
  canManage: boolean;
  readOnly: boolean;
}

export interface ChangeRequestInput {
  title: string;
  description?: string | null;
  timeImpactDays: number;
  costImpact: string;
  deliverables: string[];
  submit?: boolean;
}

export type BudgetStatus = 'ok' | 'near' | 'over';

export interface BudgetFigures {
  planned: string;
  actual: string;
  variance: string;
  utilization: string | null;
  status: BudgetStatus;
}

export interface BudgetLine extends BudgetFigures {
  id: string;
  name: string;
  nameAr: string | null;
  changeRequestId: string | null;
  expenseCount: number;
  version: number;
}

export interface Budget {
  currency: string | null;
  alertThreshold: string;
  settingsVersion: number | null;
  projectBudget: string | null;
  lines: BudgetLine[];
  totals: BudgetFigures;
  canEdit: boolean;
  readOnly: boolean;
}

export interface Expense {
  id: string;
  lineId: string;
  amount: string;
  note: string | null;
  incurredOn: string;
  createdAt: string;
}

export interface PlanningApi {
  listSprints(projectId: string): Promise<SprintList>;
  getSprint(id: string): Promise<SprintDetail>;
  createSprint(
    projectId: string,
    input: { name: string; goal?: string | null; startDate: string; endDate: string },
  ): Promise<SprintDetail>;
  startSprint(id: string, expectedVersion: number): Promise<SprintDetail>;
  closeSprint(id: string, expectedVersion: number, moveTo: CloseTarget): Promise<SprintDetail>;
  getBacklog(projectId: string): Promise<Backlog>;
  moveTask(projectId: string, input: MoveInput): Promise<{ item: PlanningTask }>;
  setStoryPoints(
    taskId: string,
    expectedVersion: number,
    storyPoints: number | null,
  ): Promise<{ id: string; storyPoints: number | null; version: number }>;
  listRisks(projectId: string): Promise<RiskList>;
  createRisk(projectId: string, input: RiskInput): Promise<Risk>;
  updateRisk(id: string, expectedVersion: number, input: Partial<RiskInput>): Promise<Risk>;
  listChangeRequests(projectId: string): Promise<ChangeRequestList>;
  createChangeRequest(projectId: string, input: ChangeRequestInput): Promise<ChangeRequest>;
  updateChangeRequest(
    id: string,
    expectedVersion: number,
    input: Partial<ChangeRequestInput>,
  ): Promise<ChangeRequest>;
  submitChangeRequest(id: string, expectedVersion: number): Promise<ChangeRequest>;
  withdrawChangeRequest(id: string, expectedVersion: number): Promise<ChangeRequest>;
  getBudget(projectId: string): Promise<Budget>;
  updateBudgetSettings(
    projectId: string,
    input: { expectedVersion?: number; currency?: string; alertThreshold?: string },
  ): Promise<Budget>;
  createBudgetLine(projectId: string, input: { name: string; planned: string }): Promise<Budget>;
  updateBudgetLine(
    id: string,
    expectedVersion: number,
    input: { name?: string; planned?: string },
  ): Promise<Budget>;
  deleteBudgetLine(id: string): Promise<Budget>;
  logExpense(
    lineId: string,
    input: { amount: string; note?: string | null; incurredOn?: string },
  ): Promise<Budget>;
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

export function createHttpPlanningApi(transport: OrgTransport): PlanningApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    listSprints: (pid) => call('GET', `/projects/${id(pid)}/sprints`),
    getSprint: (sid) => call('GET', `/sprints/${id(sid)}`),
    createSprint: (pid, input) => call('POST', `/projects/${id(pid)}/sprints`, input),
    startSprint: (sid, expectedVersion) =>
      call('POST', `/sprints/${id(sid)}/start`, { expectedVersion }),
    closeSprint: (sid, expectedVersion, moveTo) =>
      call('POST', `/sprints/${id(sid)}/close`, { expectedVersion, moveTo }),
    getBacklog: (pid) => call('GET', `/projects/${id(pid)}/backlog`),
    moveTask: (pid, input) => call('POST', `/projects/${id(pid)}/backlog/move`, input),
    setStoryPoints: (tid, expectedVersion, storyPoints) =>
      call('PUT', `/tasks/${id(tid)}/story-points`, { expectedVersion, storyPoints }),
    listRisks: (pid) => call('GET', `/projects/${id(pid)}/risks`),
    createRisk: (pid, input) => call('POST', `/projects/${id(pid)}/risks`, input),
    updateRisk: (rid, expectedVersion, input) =>
      call('PATCH', `/risks/${id(rid)}`, { expectedVersion, ...input }),
    listChangeRequests: (pid) => call('GET', `/projects/${id(pid)}/change-requests`),
    createChangeRequest: (pid, input) =>
      call('POST', `/projects/${id(pid)}/change-requests`, input),
    updateChangeRequest: (cid, expectedVersion, input) =>
      call('PATCH', `/change-requests/${id(cid)}`, { expectedVersion, ...input }),
    submitChangeRequest: (cid, expectedVersion) =>
      call('POST', `/change-requests/${id(cid)}/submit`, { expectedVersion }),
    withdrawChangeRequest: (cid, expectedVersion) =>
      call('POST', `/change-requests/${id(cid)}/withdraw`, { expectedVersion }),
    getBudget: (pid) => call('GET', `/projects/${id(pid)}/budget`),
    updateBudgetSettings: (pid, input) =>
      call('PUT', `/projects/${id(pid)}/budget/settings`, input),
    createBudgetLine: (pid, input) => call('POST', `/projects/${id(pid)}/budget/lines`, input),
    updateBudgetLine: (lid, expectedVersion, input) =>
      call('PATCH', `/budget/lines/${id(lid)}`, { expectedVersion, ...input }),
    deleteBudgetLine: (lid) => call('DELETE', `/budget/lines/${id(lid)}`),
    logExpense: (lid, input) => call('POST', `/budget/lines/${id(lid)}/expenses`, input),
  };
}
