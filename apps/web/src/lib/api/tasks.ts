/**
 * API client for the task endpoints (task 2.2), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): `createHttpTasksApi` talks to the REST API through the same
 * injected transport the organization client uses, so it is unit-testable. Server wiring is `tasks.server.ts`.
 */
import type { CustomFieldType, TaskPriority, TaskStatus } from '@plan/validation';
import { OrgApiError, type OrgTransport, type Page } from './org';

export type { CustomFieldType, TaskPriority, TaskStatus };

export interface TaskPerson {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
}

export interface TaskCapabilities {
  update: boolean;
  assign: boolean;
  delete: boolean;
}

export interface CustomFieldDefinition {
  id: string;
  key: string;
  label: string;
  labelAr: string | null;
  type: CustomFieldType;
  options: { value: string; label: string; labelAr?: string }[];
  required: boolean;
  position: number;
  archived: boolean;
}

export interface TaskSummary {
  id: string;
  projectId: string;
  code: string;
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  parentId: string | null;
  departmentId: string | null;
  phaseId: string | null;
  assignees: TaskPerson[];
  reviewer: TaskPerson | null;
  approver: TaskPerson | null;
  startDate: string | null;
  dueDate: string | null;
  overdue: boolean;
  estimateMinutes: number | null;
  /** Delivery procedure stage (`S7` = build) and build track, when the project follows a procedure. */
  stageCode?: string | null;
  buildTrack?: string | null;
  actualMinutes: number;
  acceptanceCriteria: { id: string; text: string; done: boolean }[];
  tags: string[];
  customFields: Record<string, string | number | boolean>;
  subtasks: { total: number; completed: number };
  checklist: { total: number; done: number };
  version: number;
  completedAt: string | null;
  createdBy: TaskPerson | null;
  updatedBy: TaskPerson | null;
  createdAt: string;
  updatedAt: string;
  readOnly: boolean;
  capabilities: TaskCapabilities;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  position: number;
  doneAt: string | null;
}

export interface TaskDetail extends TaskSummary {
  project: { id: string; code: string; title: string; titleAr: string | null; status: string };
  parent: { id: string; code: string; title: string } | null;
  checklistItems: ChecklistItem[];
  subtaskList: {
    id: string;
    code: string;
    title: string;
    status: TaskStatus;
    assignees: TaskPerson[];
  }[];
  customFieldDefinitions: CustomFieldDefinition[];
}

export interface CreateTaskBody {
  title: string;
  description?: string;
  status?: 'backlog' | 'todo';
  priority?: TaskPriority;
  parentId?: string | null;
  assigneeMembershipIds?: string[];
  dueDate?: string | null;
  tags?: string[];
  stageCode?: string | null;
}

export interface UpdateTaskBody {
  expectedVersion: number;
  title?: string;
  description?: string | null;
  priority?: TaskPriority;
  parentId?: string | null;
  phaseId?: string | null;
  assigneeMembershipIds?: string[];
  reviewerMembershipId?: string | null;
  approverMembershipId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  estimateMinutes?: number | null;
  acceptanceCriteria?: { id?: string; text: string; done?: boolean }[];
  tags?: string[];
  customFields?: Record<string, string | number | boolean | null>;
  stageCode?: string | null;
  buildTrack?: string | null;
}

export interface TaskListQuery {
  limit?: number;
  cursor?: string;
  q?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assigneeMembershipId?: string;
  parentId?: string;
  tag?: string;
}

export interface BulkTaskBody {
  items: { id: string; expectedVersion: number }[];
  changes: {
    status?: TaskStatus;
    reason?: string;
    priority?: TaskPriority;
    assignees?: { mode: 'set' | 'add' | 'remove'; membershipIds: string[] };
    startDate?: string | null;
    dueDate?: string | null;
    addTags?: string[];
    removeTags?: string[];
  };
}

export interface BulkTaskResult {
  id: string;
  ok: boolean;
  version?: number;
  applied: string[];
  error?: { code: string; status: number; message: string };
}

export interface BulkTasksResponse {
  succeeded: number;
  failed: number;
  results: BulkTaskResult[];
}

export interface TasksApi {
  getTask(id: string): Promise<TaskDetail>;
  listTasks(projectId: string, query?: TaskListQuery): Promise<Page<TaskSummary>>;
  createTask(projectId: string, body: CreateTaskBody): Promise<TaskDetail>;
  updateTask(id: string, body: UpdateTaskBody): Promise<TaskDetail>;
  deleteTask(id: string, expectedVersion: number): Promise<void>;
  bulkUpdateTasks(projectId: string, body: BulkTaskBody): Promise<BulkTasksResponse>;
  addChecklistItem(taskId: string, text: string): Promise<ChecklistItem>;
  updateChecklistItem(
    taskId: string,
    itemId: string,
    body: { text?: string; done?: boolean; position?: number },
  ): Promise<ChecklistItem>;
  deleteChecklistItem(taskId: string, itemId: string): Promise<void>;
}

function qs(query: Record<string, string | number | undefined> | undefined): string {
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

export function createHttpTasksApi(transport: OrgTransport): TasksApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    getTask: (tid) => call('GET', `/tasks/${id(tid)}`),
    listTasks: (pid, q) => call('GET', `/projects/${id(pid)}/tasks${qs({ ...q })}`),
    createTask: (pid, body) => call('POST', `/projects/${id(pid)}/tasks`, body),
    updateTask: (tid, body) => call('PATCH', `/tasks/${id(tid)}`, body),
    bulkUpdateTasks: (pid, body) => call('POST', `/projects/${id(pid)}/tasks/bulk`, body),
    deleteTask: async (tid, v) => {
      await call('DELETE', `/tasks/${id(tid)}?expectedVersion=${v}`);
    },
    addChecklistItem: (tid, text) => call('POST', `/tasks/${id(tid)}/checklist`, { text }),
    updateChecklistItem: (tid, iid, body) =>
      call('PATCH', `/tasks/${id(tid)}/checklist/${id(iid)}`, body),
    deleteChecklistItem: async (tid, iid) => {
      await call('DELETE', `/tasks/${id(tid)}/checklist/${id(iid)}`);
    },
  };
}
