import { can, orgResource } from '@plan/permissions';
import {
  MAX_PERIOD_DAYS,
  dayInZone,
  daysBetween,
  isCalendarDay,
  resolvePeriod,
  type Granularity,
} from './period.js';
import { getReportType } from './registry.js';
import { resolveScope } from './scope.js';
import {
  ReportError,
  type ReportContext,
  type ReportParams,
  type ReportResult,
  type RunReportInput,
} from './types.js';

/** Default bucket: days for up to a month, weeks up to ~half a year, months beyond. */
export function defaultGranularity(from: string, to: string): Granularity {
  const days = daysBetween(from, to) + 1;
  return days <= 31 ? 'day' : days <= 190 ? 'week' : 'month';
}

/** Validates the period and fills the defaults (last 30 days ending today, tenant-local). */
export function resolveParams(
  params: ReportParams,
  today: string,
  timeZone: string,
): { period: ReturnType<typeof resolvePeriod>; granularity: Granularity } {
  const { from, to } = params;
  if ((from && !isCalendarDay(from)) || (to && !isCalendarDay(to)))
    throw new ReportError('invalid_period', 'from and to must be calendar days (yyyy-mm-dd)');
  const period = resolvePeriod(today, timeZone, from, to);
  if (period.from > period.to) throw new ReportError('invalid_period', 'from must not be after to');
  if (daysBetween(period.from, period.to) + 1 > MAX_PERIOD_DAYS)
    throw new ReportError('period_too_long', `a report covers at most ${MAX_PERIOD_DAYS} days`);
  return {
    period,
    granularity: params.granularity ?? defaultGranularity(period.from, period.to),
  };
}

/**
 * Runs one report inside the caller's tenant transaction. The figures cover exactly the projects the principal may
 * report on with `permission`; this is the SINGLE implementation behind the page, the export job and the scheduled
 * run, so a number can never differ between them.
 */
export async function runReport(input: RunReportInput): Promise<ReportResult> {
  const def = getReportType(input.type);
  const now = input.now ?? new Date();
  const org = await input.tx.organization.findFirstOrThrow({
    where: { id: input.organizationId },
    select: { timeZone: true },
  });
  const timeZone = org.timeZone;
  const today = dayInZone(now, timeZone);
  const { period, granularity } = resolveParams(input.params, today, timeZone);
  const filters = {
    ...(input.params.workspaceId ? { workspaceId: input.params.workspaceId } : {}),
    ...(input.params.departmentId ? { departmentId: input.params.departmentId } : {}),
    ...(input.params.projectId ? { projectId: input.params.projectId } : {}),
    ...(input.params.currency ? { currency: input.params.currency } : {}),
    ...(input.params.brandId ? { brandId: input.params.brandId } : {}),
  };
  if (def.requires && !can(input.principal, def.requires, orgResource(input.organizationId)))
    throw new ReportError('type_forbidden', 'This report is not available to you');
  const projects = await resolveScope(
    input.tx,
    input.organizationId,
    input.principal,
    input.permission,
    filters,
  );
  const ctx: ReportContext = {
    tx: input.tx,
    principal: input.principal,
    organizationId: input.organizationId,
    timeZone,
    now,
    today,
    period,
    granularity,
    filters,
    projects,
  };
  const body = await def.run(ctx);
  const truncated = input.maxRows !== undefined && body.rows.length > input.maxRows;
  const rows = truncated ? body.rows.slice(0, input.maxRows) : body.rows;
  const refs = rows.map((_, i) => body.refs?.[i] ?? null);
  return {
    type: def.id,
    generatedAt: now.toISOString(),
    timeZone,
    period: { from: period.from, to: period.to },
    granularity,
    filters,
    columns: body.columns,
    rows,
    totals: body.totals,
    scopeProjectIds: projects.map((p) => p.id),
    refs,
    rowCount: rows.length,
    truncated,
  };
}
