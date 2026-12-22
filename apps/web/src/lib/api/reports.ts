/**
 * API client for reports and exports (task 3.12). Pure module (no `server-only`, no Next imports): it talks to the
 * REST API through the injected transport, so it is unit-testable. Server wiring is `reports.server.ts`.
 * Money travels as exact decimal strings and ratios as 4-decimal strings; nothing here is ever a float.
 */
import { OrgApiError, type OrgTransport } from './org';

export const REPORT_TYPES = [
  'projects_overview',
  'overdue_tasks',
  'task_throughput',
  'team_performance',
  'risks_overview',
  'budget_variance',
  'time_by_period',
  'campaigns_overview',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export const isReportType = (v: string): v is ReportType =>
  (REPORT_TYPES as readonly string[]).includes(v);

export const GRANULARITIES = ['day', 'week', 'month'] as const;
export type Granularity = (typeof GRANULARITIES)[number];

export const WINDOWS = ['last_7_days', 'last_30_days', 'month_to_date', 'previous_month'] as const;
export type ReportWindow = (typeof WINDOWS)[number];

export type CellKind = 'text' | 'integer' | 'decimal' | 'money' | 'date' | 'ratio';
export type Cell = string | number | null;

export interface ReportFilters {
  type: ReportType;
  from?: string;
  to?: string;
  granularity?: Granularity;
  projectId?: string;
  currency?: string;
  /** Campaign reports only. */
  brandId?: string;
}

/** Where a row drills down to (only records the caller may open). */
export interface RowRef {
  kind: 'project' | 'campaign' | 'task';
  id: string;
}

export interface ReportResult {
  type: string;
  generatedAt: string;
  timeZone: string;
  period: { from: string; to: string };
  granularity: Granularity;
  columns: { key: string; kind: CellKind }[];
  rows: Record<string, Cell>[];
  totals: { currency: string | null; values: Record<string, Cell> }[];
  scopeProjectIds: string[];
  /** Parallel to `rows`. */
  refs: (RowRef | null)[];
  rowCount: number;
  truncated: boolean;
}

export interface ExportJob {
  id: string;
  type: string;
  format: string;
  params: Record<string, string>;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'denied';
  rowCount: number | null;
  sizeBytes: number | null;
  fileName: string | null;
  errorCode: string | null;
  scheduleId: string | null;
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  downloadable: boolean;
}

export interface Schedule {
  id: string;
  name: string;
  type: string;
  params: Record<string, string>;
  cadence: 'daily' | 'weekly' | 'monthly';
  hour: number;
  weekday: number | null;
  dayOfMonth: number | null;
  active: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  recipientMembershipIds: string[];
  version: number;
}

export interface ScheduleInput {
  name: string;
  type: ReportType;
  /** Campaign reports only. */
  brandId?: string;
  window: ReportWindow;
  cadence: 'daily' | 'weekly' | 'monthly';
  hour: number;
  weekday?: number;
  dayOfMonth?: number;
  recipientMembershipIds: string[];
}

export interface ReportsApi {
  run(filters: ReportFilters): Promise<ReportResult>;
  listExports(): Promise<{ items: ExportJob[] }>;
  createExport(filters: ReportFilters): Promise<ExportJob>;
  download(id: string): Promise<{ url: string; expiresAt: string; fileName: string }>;
  listSchedules(): Promise<{ items: Schedule[] }>;
  createSchedule(input: ScheduleInput): Promise<Schedule>;
  setScheduleActive(id: string, active: boolean): Promise<Schedule>;
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
  return new OrgApiError(status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${status})`);
}

const qs = (filters: ReportFilters): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters))
    if (v !== undefined && v !== '') p.set(k, String(v));
  return p.toString();
};

export function createHttpReportsApi(transport: OrgTransport): ReportsApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res =
      body === undefined
        ? await transport.request(method, path)
        : await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  return {
    run: (filters) => call('GET', `/reports/run?${qs(filters)}`),
    listExports: () => call('GET', '/reports/exports'),
    createExport: (filters) => call('POST', '/reports/exports', { ...filters, format: 'csv' }),
    download: (id) => call('GET', `/reports/exports/${encodeURIComponent(id)}/download`),
    listSchedules: () => call('GET', '/reports/schedules'),
    createSchedule: (input) => call('POST', '/reports/schedules', input),
    setScheduleActive: (id, active) =>
      call('PATCH', `/reports/schedules/${encodeURIComponent(id)}`, { active }),
  };
}
