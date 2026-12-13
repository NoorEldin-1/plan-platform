/**
 * API client for the executive dashboard (task 2.13). Pure module (no `server-only`, no Next imports): it talks to
 * the REST API through the injected transport, so it is unit-testable. Server wiring is `executive.server.ts`.
 * Money travels as exact decimal strings, ratios as 4-decimal strings; nothing here is ever a float.
 */
import { OrgApiError, type OrgTransport } from './org';

export type Health = 'on_track' | 'at_risk';
export type HealthReason = 'overdue_milestones' | 'blocking_risks' | 'budget_threshold';
export type ExceptionKind =
  | 'overdue_milestone'
  | 'blocking_risks'
  | 'budget_threshold'
  | 'escalated_approval'
  | 'overdue_approval';

export const DRILLDOWN_METRICS = [
  'active-projects',
  'at-risk-projects',
  'overdue-tasks',
  'completed-tasks',
  'on-time-milestones',
  'pending-approvals',
  'budget',
] as const;
export type DrilldownMetric = (typeof DRILLDOWN_METRICS)[number];
export const isDrilldownMetric = (v: string): v is DrilldownMetric =>
  (DRILLDOWN_METRICS as readonly string[]).includes(v);

export interface CurrencyTotal {
  currency: string;
  planned: string;
  actual: string;
  variance: string;
  projects: number;
}

export interface ProjectRow {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: string;
  health: Health | null;
  reasons: HealthReason[];
  progress: { completed: number; eligible: number; ratio: string | null };
  overdueMilestones: number;
  openRisks: number;
  blockingRisks: number;
  pendingChangeRequests: number;
  activeSprint: {
    name: string;
    endDate: string;
    completedPoints: number;
    plannedPoints: number;
  } | null;
  budget: {
    currency: string;
    planned: string;
    actual: string;
    variance: string;
    utilization: string | null;
    alertThreshold: string;
    overThreshold: boolean;
  } | null;
  href: string;
}

export interface Exception {
  kind: ExceptionKind;
  title: string;
  titleAr: string | null;
  projectId: string | null;
  projectCode: string | null;
  dueDate: string | null;
  daysLate: number | null;
  count: number | null;
  ageDays: number | null;
  href: string;
}

export interface ExecutiveDashboard {
  generatedAt: string;
  timeZone: string;
  today: string;
  period: { from: string; to: string };
  filters: { workspaceId: string | null; departmentId: string | null; projectId: string | null };
  visibleProjects: number;
  metrics: {
    activeProjects: { count: number; atRisk: number };
    overdueTasks: { count: number };
    completedTasks: { count: number };
    onTimeDelivery: {
      onTime: number;
      denominator: number;
      sampleSize: number;
      ratio: string | null;
    };
    pendingApprovals: {
      available: boolean;
      count: number | null;
      oldestAgeDays: number | null;
      oldestCreatedAt: string | null;
      escalated: number | null;
      overdue: number | null;
    };
    budget: { totals: CurrencyTotal[]; projects: number };
    workload: {
      assignedMinutes: number;
      assignedTasks: number;
      unestimatedTasks: number;
      availableMinutes: number | null;
      /** Basis points; null when nothing is available. */
      utilizationBp: number | null;
      capacity: 'available' | 'unavailable';
    };
    marketing: { available: false; reason: 'studio_not_enabled' };
  };
  projects: ProjectRow[];
  projectsTruncated: boolean;
  exceptions: Exception[];
}

export interface DrilldownItem {
  id: string;
  title: string;
  titleAr: string | null;
  projectId: string | null;
  projectCode: string | null;
  href: string;
  status: string | null;
  dueDate: string | null;
  at: string | null;
  onTime: boolean | null;
  ageDays: number | null;
  escalated: boolean | null;
  overdue: boolean | null;
  money: { currency: string; planned: string; actual: string; variance: string } | null;
}

export interface Drilldown {
  metric: string;
  total: number;
  items: DrilldownItem[];
}

export interface ExecutiveFilters {
  from?: string;
  to?: string;
  departmentId?: string;
  projectId?: string;
  limit?: number;
}

export interface ExecutiveApi {
  get(filters?: ExecutiveFilters): Promise<ExecutiveDashboard>;
  drilldown(metric: DrilldownMetric, filters?: ExecutiveFilters): Promise<Drilldown>;
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
  return new OrgApiError(status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${status})`);
}

const qs = (filters: ExecutiveFilters = {}): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters))
    if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export function createHttpExecutiveApi(transport: OrgTransport): ExecutiveApi {
  async function call<T>(path: string): Promise<T> {
    const res = await transport.request('GET', path);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  return {
    get: (filters) => call(`/dashboards/executive${qs(filters)}`),
    drilldown: (metric, filters) =>
      call(`/dashboards/executive/drilldown/${encodeURIComponent(metric)}${qs(filters)}`),
  };
}
