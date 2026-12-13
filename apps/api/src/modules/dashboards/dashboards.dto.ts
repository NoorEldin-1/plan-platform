import type { CurrencyTotal } from '../budgets/index.js';
import type { HealthReason, ProjectHealth } from './dashboards.math.js';

/** Every amount is an exact decimal string; every ratio a 4-decimal string (half up) or null for a zero denominator. */

export interface ProgressDto {
  completed: number;
  eligible: number;
  /** completed / eligible leaf tasks (cancelled excluded); null when nothing is eligible. */
  ratio: string | null;
}

export interface ProjectBudgetDto {
  currency: string;
  planned: string;
  actual: string;
  /** planned - actual (positive = under budget). */
  variance: string;
  utilization: string | null;
  alertThreshold: string;
  overThreshold: boolean;
}

export interface ProjectRowDto {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: string;
  health: ProjectHealth | null;
  reasons: HealthReason[];
  progress: ProgressDto;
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
  budget: ProjectBudgetDto | null;
  href: string;
}

export type ExceptionKind =
  | 'overdue_milestone'
  | 'blocking_risks'
  | 'budget_threshold'
  | 'escalated_approval'
  | 'overdue_approval';

export interface ExceptionDto {
  kind: ExceptionKind;
  title: string;
  titleAr: string | null;
  projectId: string | null;
  projectCode: string | null;
  /** Due day (milestones) or the count/age context, as plain facts the UI formats. */
  dueDate: string | null;
  daysLate: number | null;
  count: number | null;
  ageDays: number | null;
  href: string;
}

export interface ApprovalsMetricDto {
  /** False when the caller may not see organization-wide approval requests (nothing is counted then). */
  available: boolean;
  count: number | null;
  oldestAgeDays: number | null;
  oldestCreatedAt: string | null;
  escalated: number | null;
  overdue: number | null;
}

export interface ExecutiveDashboardDto {
  generatedAt: string;
  timeZone: string;
  today: string;
  period: { from: string; to: string };
  filters: { workspaceId: string | null; departmentId: string | null; projectId: string | null };
  /** Projects the caller may report on, after filters (archived projects never count). */
  visibleProjects: number;
  metrics: {
    activeProjects: { count: number; atRisk: number };
    overdueTasks: { count: number };
    completedTasks: { count: number };
    onTimeDelivery: {
      onTime: number;
      /** Eligible completed milestones with a baseline. */
      denominator: number;
      sampleSize: number;
      ratio: string | null;
    };
    pendingApprovals: ApprovalsMetricDto;
    budget: { totals: CurrencyTotal[]; projects: number };
    workload: {
      assignedMinutes: number;
      assignedTasks: number;
      unestimatedTasks: number;
      /**
       * Scheduled minutes minus holidays and approved leave of the people holding the assigned work, over the report
       * period (task 3.10). null when nobody holds assigned work.
       */
      availableMinutes: number | null;
      /** Assigned / available in basis points (half up); null when nothing is available. */
      utilizationBp: number | null;
      /** `unavailable` when available minutes are zero or unknown: never divided by. */
      capacity: 'available' | 'unavailable';
    };
    marketing: { available: false; reason: 'studio_not_enabled' };
  };
  projects: ProjectRowDto[];
  projectsTruncated: boolean;
  exceptions: ExceptionDto[];
}

export interface DrilldownItemDto {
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

export interface DrilldownDto {
  metric: string;
  total: number;
  items: DrilldownItemDto[];
}
