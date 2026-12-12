/**
 * API client for "My workspace" (task 2.12) and the audit log read side. Pure module (no Next imports): it talks
 * to the REST API through the same injected transport as the other clients, so it is unit-testable.
 */
import { OrgApiError, type OrgTransport } from './org';

export interface MyTask {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  overdue: boolean;
  project: { id: string; code: string; title: string; titleAr: string | null };
}

export interface MyTasksPage {
  items: MyTask[];
  truncated: boolean;
}

export interface MyTasksQuery {
  view?: 'open' | 'all';
  from?: string;
  to?: string;
  limit?: number;
}

export interface AuditEntry {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  resourceRevision: number | null;
  actorUserId: string | null;
  actorName?: string | null;
  summary: unknown;
  correlationId: string | null;
  createdAt: string;
  outcome: 'success' | 'failure' | 'denied';
}

export interface AuditPage {
  items: AuditEntry[];
  nextCursor: string | null;
}

export interface AuditQuery {
  limit?: number;
  cursor?: string;
  operation?: string;
  actorUserId?: string;
  resourceType?: string;
  resourceId?: string;
  from?: string;
  to?: string;
}

export interface MyWorkApi {
  myTasks(query?: MyTasksQuery): Promise<MyTasksPage>;
  auditLogs(query?: AuditQuery): Promise<AuditPage>;
}

export function qs(
  query: Record<string, string | number | boolean | undefined> | undefined,
): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '');
  return entries.length
    ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`
    : '';
}

export function createHttpMyWorkApi(transport: OrgTransport): MyWorkApi {
  async function get<T>(path: string): Promise<T> {
    const res = await transport.request('GET', path);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (res.body as { error?: { code?: string; message?: string; details?: unknown } })
      ?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
    );
  }
  return {
    myTasks: (q) => get(`/me/tasks${qs({ ...q })}`),
    auditLogs: (q) => get(`/audit-logs${qs({ ...q })}`),
  };
}
