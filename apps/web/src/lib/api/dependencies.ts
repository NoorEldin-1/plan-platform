/**
 * API client for task dependencies and the project timeline (task 2.4), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): it talks to the REST API through the injected transport the
 * other clients use, so it is unit-testable. Server wiring is `dependencies.server.ts`.
 */
import type { DependencyType, TaskStatus } from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';

export type { DependencyType };

export interface ScheduleViolation {
  /** Days the successor starts before the predecessor is due (>= 1). */
  overlapDays: number;
  predecessorDueDate: string;
  successorStartDate: string;
}

export interface TimelineTask {
  id: string;
  code: string;
  title: string;
  status: TaskStatus;
  startDate: string | null;
  dueDate: string | null;
  parentId: string | null;
  phaseId: string | null;
  scheduled: boolean;
  scheduleViolation: boolean;
}

export interface TimelineMilestone {
  id: string;
  name: string;
  nameAr: string | null;
  dueDate: string;
  status: string;
}

export interface TimelineDependency {
  id: string;
  projectId: string;
  predecessorId: string;
  successorId: string;
  type: DependencyType;
  violation: ScheduleViolation | null;
  createdAt: string;
}

export interface TimelineViolation extends ScheduleViolation {
  dependencyId: string;
  predecessorId: string;
  successorId: string;
}

export interface Timeline {
  projectId: string;
  range: { start: string; end: string } | null;
  tasks: TimelineTask[];
  unscheduled: string[];
  milestones: TimelineMilestone[];
  dependencies: TimelineDependency[];
  violations: TimelineViolation[];
  truncated: boolean;
  readOnly: boolean;
  canManage: boolean;
}

export interface TaskDependencyItem {
  id: string;
  type: DependencyType;
  task: {
    id: string;
    code: string;
    title: string;
    status: TaskStatus;
    startDate: string | null;
    dueDate: string | null;
  };
  violation: ScheduleViolation | null;
  createdAt: string;
}

export interface TaskDependencies {
  taskId: string;
  predecessors: TaskDependencyItem[];
  successors: TaskDependencyItem[];
  startsTooEarly: boolean;
  blocksViolatingTasks: boolean;
  readOnly: boolean;
  canManage: boolean;
}

export interface DependenciesApi {
  getTimeline(projectId: string): Promise<Timeline>;
  getTaskDependencies(taskId: string): Promise<TaskDependencies>;
  /** `taskId` is the successor (the task that waits); `predecessorId` is its blocker. */
  addDependency(taskId: string, predecessorId: string): Promise<TimelineDependency>;
  removeDependency(taskId: string, dependencyId: string): Promise<void>;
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

export function createHttpDependenciesApi(transport: OrgTransport): DependenciesApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    getTimeline: (pid) => call('GET', `/projects/${id(pid)}/timeline`),
    getTaskDependencies: (tid) => call('GET', `/tasks/${id(tid)}/dependencies`),
    addDependency: (tid, predecessorId) =>
      call('POST', `/tasks/${id(tid)}/dependencies`, { predecessorId }),
    removeDependency: async (tid, did) => {
      await call('DELETE', `/tasks/${id(tid)}/dependencies/${id(did)}`);
    },
  };
}
