/**
 * API client for workflow automation (task 4.2 UI on the task 4.1 API). Pure module (no `server-only`, no Next
 * imports): it talks to the REST API through the injected transport, so it is unit-testable. Server wiring is
 * `automation.server.ts`. The API owns every decision (permissions, the `automation` flag, validation).
 */
import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'skipped',
  'failed',
  'blocked',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const isRunStatus = (v: string): v is RunStatus =>
  (RUN_STATUSES as readonly string[]).includes(v);

/** Runs that can be replayed (the API refuses others with 409 AUTOMATION_RUN_NOT_REPLAYABLE). */
export const REPLAYABLE_STATUSES: readonly string[] = ['failed', 'blocked', 'cancelled'];

/** Intake-cap markers count dropped triggers; they never ran and can never be replayed. */
export function isReplayable(run: Pick<Run, 'status' | 'trigger'>): boolean {
  return REPLAYABLE_STATUSES.includes(run.status) && run.trigger.type !== 'intake_capped';
}

export interface ActionInfo {
  key: string;
  requiredPermission: string;
  /** JSON Schema of the action input (the builder generates its form from it). */
  inputSchema?: Record<string, unknown>;
}

export interface Workflow {
  id: string;
  name: string;
  description: string | null;
  definition: unknown;
  enabled: boolean;
  latestVersion: number;
  currentVersionId: string | null;
  triggerType: string | null;
  nextFireAt: string | null;
  runAsMembershipId: string | null;
  archived: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersion {
  id: string;
  version: number;
  definition: unknown;
  publishedByMembershipId: string;
  publishedAt: string;
}

export type WorkflowDetail = Workflow & { versions: WorkflowVersion[] };

export interface SanitizedError {
  code: string;
  message: string | null;
}

export interface Run {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  definitionVersion: number | null;
  runAsMembershipId: string;
  status: string;
  trigger: {
    type: string;
    eventType: string | null;
    eventId: string | null;
    resourceId: string | null;
  };
  correlationId: string;
  depth: number;
  parentRunId: string | null;
  originRunId: string | null;
  replayOfRunId: string | null;
  attempts: number;
  maxAttempts: number;
  retryCount: number;
  nextAttemptAt: string | null;
  error: SanitizedError | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Step {
  stepIndex: number;
  actionKey: string;
  attempt: number;
  status: string;
  output: unknown;
  error: SanitizedError | null;
  startedAt: string;
  finishedAt: string | null;
}

export type RunDetail = Run & { steps: Step[] };

export interface Hook {
  id: string;
  name: string;
  enabled: boolean;
  path: string;
  rotatedAt: string | null;
  createdAt: string;
  version: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface RunsQuery {
  workflowId?: string;
  status?: RunStatus;
  cursor?: string;
  limit?: number;
}

/** A draft built from a description, with what it will do in plain sentences. */
export interface DescribedWorkflow {
  workflow: Workflow;
  steps: string[];
  questions: string[];
  valid: boolean;
  issues: ValidationIssue[];
}

export interface DescribeWorkflowInput {
  description: string;
  locale: 'en' | 'ar';
  timezone: string;
}

export interface AutomationApi {
  describeWorkflow(input: DescribeWorkflowInput): Promise<DescribedWorkflow>;
  archiveWorkflow(id: string, expectedVersion: number): Promise<void>;
  actions(): Promise<{ items: ActionInfo[] }>;
  listWorkflows(q?: { cursor?: string; limit?: number }): Promise<Page<Workflow>>;
  getWorkflow(id: string): Promise<WorkflowDetail>;
  createWorkflow(input: { name: string; description?: string }): Promise<Workflow>;
  updateWorkflow(
    id: string,
    input: {
      expectedVersion: number;
      name?: string;
      description?: string | null;
      definition?: Record<string, unknown>;
    },
  ): Promise<Workflow>;
  validate(id: string): Promise<{ valid: boolean; issues: ValidationIssue[] }>;
  publish(id: string, expectedVersion: number): Promise<Workflow>;
  setEnabled(id: string, expectedVersion: number, enabled: boolean): Promise<Workflow>;
  listRuns(q?: RunsQuery): Promise<Page<Run>>;
  listFailedRuns(q?: Omit<RunsQuery, 'status'>): Promise<Page<Run>>;
  getRun(id: string): Promise<RunDetail>;
  replay(id: string): Promise<Run>;
  listHooks(): Promise<{ items: Hook[] }>;
  createHook(name: string): Promise<{ hook: Hook; secret: string }>;
  rotateHook(id: string): Promise<{ hook: Hook; secret: string }>;
  disableHook(id: string): Promise<Hook>;
}

const seg = encodeURIComponent;

export function createHttpAutomationApi(transport: OrgTransport): AutomationApi {
  const call = makeCall(transport);
  return {
    actions: () => call('GET', '/automation/actions'),
    listWorkflows: (q = {}) =>
      call('GET', `/automation/workflows${qs({ cursor: q.cursor, limit: q.limit ?? 100 })}`),
    getWorkflow: (id) => call('GET', `/automation/workflows/${seg(id)}`),
    describeWorkflow: (input) => call('POST', '/automation/workflows/describe', input),
    archiveWorkflow: async (id, expectedVersion) => {
      await call('DELETE', `/automation/workflows/${seg(id)}`, { expectedVersion });
    },
    createWorkflow: (input) => call('POST', '/automation/workflows', input),
    updateWorkflow: (id, input) => call('PATCH', `/automation/workflows/${seg(id)}`, input),
    validate: (id) => call('POST', `/automation/workflows/${seg(id)}/validate`, {}),
    publish: (id, expectedVersion) =>
      call('POST', `/automation/workflows/${seg(id)}/publish`, { expectedVersion }),
    setEnabled: (id, expectedVersion, enabled) =>
      call('POST', `/automation/workflows/${seg(id)}/${enabled ? 'enable' : 'disable'}`, {
        expectedVersion,
      }),
    listRuns: (q = {}) =>
      call(
        'GET',
        `/automation/runs${qs({ workflowId: q.workflowId, status: q.status, cursor: q.cursor, limit: q.limit })}`,
      ),
    listFailedRuns: (q = {}) =>
      call(
        'GET',
        `/automation/runs/failed${qs({ workflowId: q.workflowId, cursor: q.cursor, limit: q.limit })}`,
      ),
    getRun: (id) => call('GET', `/automation/runs/${seg(id)}`),
    replay: (id) => call('POST', `/automation/runs/${seg(id)}/replay`),
    listHooks: () => call('GET', '/automation/hooks'),
    createHook: (name) => call('POST', '/automation/hooks', { name }),
    rotateHook: (id) => call('POST', `/automation/hooks/${seg(id)}/rotate`),
    disableHook: (id) => call('POST', `/automation/hooks/${seg(id)}/disable`),
  };
}

/** At most this many workflows are listed (10 pages of 100); the list says so when there are more. */
export const WORKFLOW_LIST_CAP = 1000;

/** Every workflow up to {@link WORKFLOW_LIST_CAP}; `truncated` when the API has more. */
export async function listAllWorkflows(
  api: Pick<AutomationApi, 'listWorkflows'>,
): Promise<{ items: Workflow[]; truncated: boolean }> {
  const items: Workflow[] = [];
  let cursor: string | undefined;
  while (items.length < WORKFLOW_LIST_CAP) {
    const page = await api.listWorkflows(cursor ? { cursor } : {});
    items.push(...page.items);
    if (!page.nextCursor) return { items, truncated: false };
    cursor = page.nextCursor;
  }
  return { items: items.slice(0, WORKFLOW_LIST_CAP), truncated: true };
}
