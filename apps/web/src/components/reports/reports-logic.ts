import {
  GRANULARITIES,
  isReportType,
  type Cell,
  type CellKind,
  type ReportFilters,
  type ReportResult,
  type ReportType,
} from '../../lib/api/reports';

/** Pure helpers of the reports page (task 3.12): URL filters and exact-decimal display. */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDay(v: string): boolean {
  if (!DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export const DEFAULT_TYPE = 'projects_overview' as const;

/** Keeps only valid filters from the URL: an invalid value is dropped, never forwarded to the API. */
export function parseReportFilters(
  sp: Record<string, string | string[] | undefined>,
): ReportFilters {
  const one = (k: string): string => {
    const v = sp[k];
    return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  };
  const type = one('type');
  const out: ReportFilters = { type: isReportType(type) ? type : DEFAULT_TYPE };
  const from = one('from');
  const to = one('to');
  const inverted = isDay(from) && isDay(to) && from > to; // an inverted range is dropped whole
  if (!inverted && isDay(from)) out.from = from;
  if (!inverted && isDay(to)) out.to = to;
  const g = one('granularity');
  if ((GRANULARITIES as readonly string[]).includes(g)) out.granularity = g as never;
  if (UUID.test(one('projectId'))) out.projectId = one('projectId').toLowerCase();
  if (/^[A-Za-z]{3}$/.test(one('currency'))) out.currency = one('currency').toUpperCase();
  if (UUID.test(one('brandId'))) out.brandId = one('brandId').toLowerCase();
  return out;
}

/** `?type=..&from=..` for links that keep the current filters. */
export function filterQuery(filters: ReportFilters, extra: Partial<ReportFilters> = {}): string {
  const merged = { ...filters, ...extra };
  const p = new URLSearchParams();
  for (const k of [
    'type',
    'from',
    'to',
    'granularity',
    'projectId',
    'currency',
    'brandId',
  ] as const)
    if (merged[k]) p.set(k, merged[k] as string);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The last `days` days ending `today` (both inclusive). */
export const presetRange = (today: string, days: number): { from: string; to: string } => ({
  from: addDays(today, -(days - 1)),
  to: today,
});

/**
 * One cell for display. Money and ratios are exact decimal strings and are formatted by Intl WITHOUT passing through a
 * float; a missing value is a dash, never zero.
 */
export function formatCell(
  cell: Cell,
  kind: CellKind,
  intlLocale: string,
  currency: string | null,
): string {
  if (cell === null || cell === undefined || cell === '') return '–';
  switch (kind) {
    case 'money':
      return new Intl.NumberFormat(intlLocale, {
        ...(currency ? { style: 'currency' as const, currency } : {}),
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(cell as unknown as number);
    case 'ratio':
      return new Intl.NumberFormat(intlLocale, {
        style: 'percent',
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }).format(cell as unknown as number);
    case 'decimal':
      return new Intl.NumberFormat(intlLocale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(cell as unknown as number);
    case 'integer':
      return new Intl.NumberFormat(intlLocale).format(Number(cell));
    case 'date':
      return new Intl.DateTimeFormat(intlLocale, {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(new Date(`${String(cell)}T00:00:00Z`));
    default:
      return String(cell);
  }
}

/** Where a drill-down link goes (the pages enforce their own authorization). */
export const refHref = (ref: { kind: 'project' | 'campaign' | 'task'; id: string }): string =>
  ref.kind === 'campaign'
    ? `/studio/campaigns/${ref.id}`
    : `/${ref.kind === 'task' ? 'tasks' : 'projects'}/${ref.id}`;

/** What the chart above a report draws: its label column and at most two measures. No entry = no chart. */
export const CHARTS: Partial<
  Record<
    ReportType,
    { label: string; series: [string, ...string[]]; kind: CellKind; time?: boolean }
  >
> = {
  projects_overview: { label: 'title', series: ['tasksOpen', 'tasksOverdue'], kind: 'integer' },
  task_throughput: {
    label: 'bucket',
    series: ['created', 'completed'],
    kind: 'integer',
    time: true,
  },
  time_by_period: { label: 'bucket', series: ['hours'], kind: 'decimal', time: true },
  team_performance: { label: 'person', series: ['completed', 'tasksOverdue'], kind: 'integer' },
};

export interface ChartRow {
  label: string;
  values: number[];
}

/** The ten biggest rows of a report (or every period, in order), with rows of the same label added up. */
export function chartRows(result: Pick<ReportResult, 'rows' | 'type'>, ar: boolean): ChartRow[] {
  const spec = isReportType(result.type) ? CHARTS[result.type] : undefined;
  if (!spec) return [];
  const byLabel = new Map<string, number[]>();
  for (const row of result.rows) {
    const label = spec.label === 'title' ? rowTitle(row, ar) : String(row[spec.label] ?? '');
    const values = byLabel.get(label) ?? spec.series.map(() => 0);
    byLabel.set(
      label,
      values.map((v, i) => v + Number(row[spec.series[i]!] ?? 0)),
    );
  }
  const rows = [...byLabel].map(([label, values]) => ({ label, values }));
  if (rows.every((r) => r.values.every((v) => v === 0))) return [];
  if (spec.time) return rows;
  return rows.sort((a, b) => Math.max(...b.values) - Math.max(...a.values)).slice(0, 10);
}

/** The Arabic title column is merged into the title cell (shown instead of the English one in Arabic). */
export const hiddenColumn = (key: string): boolean => key === 'titleAr';

/** The title to show for a row: the Arabic one when the page is Arabic and the row has one. */
export const rowTitle = (row: Record<string, Cell>, ar: boolean): string =>
  String((ar && row.titleAr ? row.titleAr : row.title) ?? '');
