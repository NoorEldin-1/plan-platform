/**
 * API client for task templates and recurring tasks, until a generated client replaces it. Pure module over the
 * injected transport (unit-testable); server wiring is `task-templates.server.ts`.
 */
import type {
  RecurrenceInput,
  RecurrenceRule,
  TaskBlueprint,
  TaskPriority,
} from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';
import type { TaskDetail } from './tasks';

export type { RecurrenceInput, RecurrenceRule, TaskBlueprint };

export interface TaskTemplate {
  id: string;
  projectId: string;
  name: string;
  blueprint: TaskBlueprint;
  recurrence: {
    rule: RecurrenceRule;
    timeZone: string;
    enabled: boolean;
    nextOccurrenceAt: string | null;
    lastGeneratedAt: string | null;
  } | null;
  createdBy: { membershipId: string; displayName: string };
  canEdit: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateOccurrence {
  id: string;
  key: string;
  scheduledFor: string;
  outcome: 'created' | 'skipped';
  reason: string | null;
  taskId: string | null;
}

export interface TemplateBody {
  name: string;
  blueprint: {
    title: string;
    description?: string;
    status?: 'backlog' | 'todo';
    priority?: TaskPriority;
    assigneeMembershipIds?: string[];
    estimateMinutes?: number;
    tags?: string[];
    acceptanceCriteria?: string[];
    checklist?: string[];
    dueOffsetDays?: number;
  };
  recurrence?: RecurrenceInput | null;
}

export interface TaskTemplatesApi {
  listTemplates(projectId: string): Promise<TaskTemplate[]>;
  createTemplate(projectId: string, body: TemplateBody): Promise<TaskTemplate>;
  updateTemplate(
    id: string,
    body: Partial<TemplateBody> & { expectedVersion: number },
  ): Promise<TaskTemplate>;
  deleteTemplate(id: string, expectedVersion: number): Promise<void>;
  listOccurrences(id: string): Promise<TemplateOccurrence[]>;
  createTaskFromTemplate(
    id: string,
    body: { title?: string; dueDate?: string | null; assigneeMembershipIds?: string[] },
  ): Promise<TaskDetail>;
}

export function createHttpTaskTemplatesApi(transport: OrgTransport): TaskTemplatesApi {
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
    listTemplates: async (pid) =>
      (await call<{ items: TaskTemplate[] }>('GET', `/projects/${id(pid)}/task-templates`)).items,
    createTemplate: (pid, body) => call('POST', `/projects/${id(pid)}/task-templates`, body),
    updateTemplate: (tid, body) => call('PATCH', `/task-templates/${id(tid)}`, body),
    deleteTemplate: async (tid, v) => {
      await call('DELETE', `/task-templates/${id(tid)}?expectedVersion=${v}`);
    },
    listOccurrences: async (tid) =>
      (await call<{ items: TemplateOccurrence[] }>('GET', `/task-templates/${id(tid)}/occurrences`))
        .items,
    createTaskFromTemplate: (tid, body) => call('POST', `/task-templates/${id(tid)}/tasks`, body),
  };
}
