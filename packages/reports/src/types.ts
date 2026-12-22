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
  /** Campaign reports only (projects have no brand): keep one brand's campaigns. */
  brandId?: string | undefined;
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
  /** The principal may open the project itself (`project.read`), so a drill-down link to it is allowed. */
  readable: boolean;
}

/** Where a row can be opened (drill-down). Only records the principal may read are ever referenced. */
export interface RowRef {
  kind: 'project' | 'campaign' | 'task';
  id: string;
}

export interface ReportContext {
  tx: Tx;
  principal: Principal;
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
  /** Parallel to `rows`: the record each row drills down to (null = none the principal may open). */
  refs?: (RowRef | null)[];
}

/**
 * A report type. Types are registered in `registry.ts`; later tasks (timesheets, capacity) add theirs there without
 * touching the engine, the API or the export job.
 */
export interface ReportTypeDefinition {
  id: string;
  /** Org-level permission needed on top of the report permission (re-checked when a file is downloaded). */
  requires?: 'social.read';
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
  /** Parallel to `rows` (see ReportBody.refs). */
  refs: (RowRef | null)[];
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
      | 'unknown_report_type'
      | 'project_not_found'
      | 'invalid_period'
      | 'period_too_long'
      | 'type_forbidden',
    message: string,
  ) {
    super(message);
    this.name = 'ReportError';
  }
}
