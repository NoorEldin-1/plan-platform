import type { Tx } from '@plan/database';
import type { Principal } from '@plan/permissions';
import type { Granularity, ReportPeriod } from './period.js';

export type Cell = string | number | null;
export type CellKind = 'text' | 'integer' | 'decimal' | 'money' | 'date' | 'ratio';

export interface ReportColumn {
  /** Stable machine key (the CSV header; the UI translates `reports.columns.<key>`). */
  key: string;
  kind: CellKind;
}

export type ReportRow = Record<string, Cell>;

/** A total. Money is only ever totalled per currency, so each money total carries its currency (null = no money). */
export interface ReportTotal {
  currency: string | null;
  values: Record<string, Cell>;
}

export interface ReportFilters {
  workspaceId?: string | undefined;
  departmentId?: string | undefined;
  projectId?: string | undefined;
  /** Budget reports only: keep one currency. */
  currency?: string | undefined;
}

export interface ReportParams extends ReportFilters {
  /** Inclusive tenant-local days. */
  from?: string | undefined;
  to?: string | undefined;
  granularity?: Granularity | undefined;
}

/** A project the principal may report on. */
export interface ScopedProject {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: Date;
  /** The principal also holds `task.read` here (task figures are only counted for these). */
  taskReadable: boolean;
}

export interface ReportContext {
  tx: Tx;
  organizationId: string;
  timeZone: string;
  now: Date;
  today: string;
  period: ReportPeriod;
  granularity: Granularity;
  filters: ReportFilters;
  projects: ScopedProject[];
}

export interface ReportBody {
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportTotal[];
}

/**
 * A report type. Types are registered in `registry.ts`; later tasks (timesheets, capacity) add theirs there without
 * touching the engine, the API or the export job.
 */
export interface ReportTypeDefinition {
  id: string;
  run(ctx: ReportContext): Promise<ReportBody>;
}

export interface ReportResult extends ReportBody {
  type: string;
  generatedAt: string;
  timeZone: string;
  period: { from: string; to: string };
  granularity: Granularity;
  filters: ReportFilters;
  /** Projects whose figures are in this result (what an export is later re-authorized against). */
  scopeProjectIds: string[];
  rowCount: number;
  /** True when the row cap cut the result (only the interactive view is capped). */
  truncated: boolean;
}

export interface RunReportInput {
  tx: Tx;
  organizationId: string;
  principal: Principal;
  type: string;
  params: ReportParams;
  /** `report.read` for the page, `report.export` for exports and schedules. */
  permission: 'report.read' | 'report.export';
  now?: Date;
  /** Cut the rows after this many (the page shows a notice; exports pass none). */
  maxRows?: number;
}

export class ReportError extends Error {
  constructor(
    readonly code:
      'unknown_report_type' | 'project_not_found' | 'invalid_period' | 'period_too_long',
    message: string,
  ) {
    super(message);
    this.name = 'ReportError';
  }
}
