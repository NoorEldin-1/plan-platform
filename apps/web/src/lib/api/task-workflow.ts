/**
 * API client for the task state machine (task 2.3): status moves, submissions and the workflow view.
 *
 * Pure module over the injected transport (unit-testable); server wiring is `task-workflow.server.ts`.
 * Board moves (task 2.5) use `transition` too: it is the one way a task changes status.
 */
import type { TaskStatus } from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';
import type { TaskDetail, TaskPerson } from './tasks';

export type TransitionAction =
  | 'plan'
  | 'unplan'
  | 'start'
  | 'resume'
  | 'submit'
  | 'claim_review'
  | 'request_changes'
  | 'pass_review'
  | 'complete'
  | 'reopen'
  | 'block'
  | 'unblock'
  | 'cancel'
  | 'restore'
  | 'approve'
  | 'reject'
  | 'approval_changes'
  | 'approval_withdrawn';

export interface AvailableTransition {
  to: TaskStatus;
  action: TransitionAction;
  channel: 'user' | 'submit' | 'engine';
  reasonRequired: boolean;
}

export interface HistoryEntry {
  id: string;
  from: TaskStatus | null;
  to: TaskStatus;
  action: TransitionAction | string;
  actor: TaskPerson | null;
  reason: string | null;
  revision: number;
  submissionId: string | null;
  approvalRequestId: string | null;
  taskVersion: number;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface SubmissionItem {
  id: string;
  fileId: string;
  deliverableVersionId: string | null;
  fileName: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
}

export interface Submission {
  id: string;
  revision: number;
  submittedAt: string;
  submittedBy: TaskPerson | null;
  note: string | null;
  acceptance: { id: string; text: string; done: boolean }[];
  items: SubmissionItem[];
}

export interface Workflow {
  taskId: string;
  status: TaskStatus;
  version: number;
  revision: number;
  approvalRequired: boolean;
  approvalPolicyMissing: boolean;
  transitions: AvailableTransition[];
  warnings: { openSubtasks: number };
  blocked: {
    reason: string | null;
    previousStatus: TaskStatus | null;
    at: string;
    by: TaskPerson | null;
  } | null;
  review: { owner: TaskPerson | null; claimedAt: string; dueAt: string | null } | null;
  approval: { requestId: string; status: string; resourceRevision: number } | null;
  submissions: Submission[];
  history: HistoryEntry[];
}

export interface TransitionBody {
  to: TaskStatus;
  expectedVersion: number;
  reason?: string;
  reviewDueAt?: string;
  approvalTemplateKey?: string;
}

export interface SubmitBody {
  expectedVersion: number;
  note?: string;
  fileIds?: string[];
  deliverableVersionIds?: string[];
}

export interface TaskWorkflowApi {
  getWorkflow(taskId: string): Promise<Workflow>;
  transition(
    taskId: string,
    body: TransitionBody,
  ): Promise<{ task: TaskDetail; entry: HistoryEntry }>;
  submit(
    taskId: string,
    body: SubmitBody,
  ): Promise<{ task: TaskDetail; submission: Submission; entry: HistoryEntry }>;
}

export function createHttpTaskWorkflowApi(transport: OrgTransport): TaskWorkflowApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as
        | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
        | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
      e?.correlationId,
    );
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    getWorkflow: (tid) => call('GET', `/tasks/${id(tid)}/workflow`),
    transition: (tid, body) => call('POST', `/tasks/${id(tid)}/transitions`, body),
    submit: (tid, body) => call('POST', `/tasks/${id(tid)}/submit`, body),
  };
}
