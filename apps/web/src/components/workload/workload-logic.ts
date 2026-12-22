import type { MemberWorkload, Totals, Workload } from '../../lib/api/capacity';

/** Pure helpers of the workload view (task 3.10). */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(v: string): boolean {
  if (!DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Basis points as a percentage with two decimals using plain integer arithmetic ("87.30"), or null. */
export function bpToPercent(bp: number | null): string | null {
  if (bp === null) return null;
  const whole = Math.floor(bp / 100);
  const frac = String(bp % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/** Valid `from` / `to` from the URL; an invalid or inverted pair is dropped whole. */
export function parsePeriod(sp: Record<string, string | string[] | undefined>): {
  from?: string;
  to?: string;
} {
  const one = (k: string): string => {
    const v = sp[k];
    return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  };
  const from = one('from');
  const to = one('to');
  if (!isDay(from) || !isDay(to) || from > to) return {};
  return { from, to };
}

export const WEEK_CHOICES = [1, 4, 8] as const;

/** Monday of the week `day` is in. */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** Whole weeks in a period, or null when it is not made of whole weeks. */
export function weeksOf(from: string, to: string): number | null {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return weekStart(from) === from && days % 7 === 0 ? days / 7 : null;
}

export interface WorkloadFilters {
  departmentId?: string;
  projectId?: string;
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseFilters(sp: Record<string, string | string[] | undefined>): WorkloadFilters {
  const one = (k: string): string => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const departmentId = one('departmentId');
  const projectId = one('projectId');
  return {
    ...(ID.test(departmentId) ? { departmentId } : {}),
    ...(ID.test(projectId) ? { projectId } : {}),
  };
}

export function workloadHref(from: string, to: string, filters: WorkloadFilters): string {
  return `/workload?${new URLSearchParams({ from, to, ...filters }).toString()}`;
}

/** What keeps the figures from being right, over everybody shown (a shared task counts once). */
export function dataGaps(data: Pick<Workload, 'members'>): {
  overdue: number;
  noEstimate: number;
  noDates: number;
} {
  const sets = {
    overdue: new Set<string>(),
    noEstimate: new Set<string>(),
    noDates: new Set<string>(),
  };
  for (const m of data.members)
    for (const x of m.items) {
      if (x.overdue) sets.overdue.add(x.taskId);
      if (x.minutes === null) sets.noEstimate.add(x.taskId);
      if (!x.scheduled) sets.noDates.add(x.taskId);
    }
  return {
    overdue: sets.overdue.size,
    noEstimate: sets.noEstimate.size,
    noDates: sets.noDates.size,
  };
}

/** Busiest first: conflicts, then utilization, then the number of open tasks. */
export function byLoad(a: MemberWorkload, b: MemberWorkload): number {
  const rank = (m: MemberWorkload): number =>
    m.totals.conflictWeeks > 0 ? 1_000_000 : (m.totals.utilizationBp ?? 0);
  return (
    rank(b) - rank(a) || b.openTasks - a.openTasks || a.displayName.localeCompare(b.displayName)
  );
}

export type RowStatus = 'unavailable' | 'over' | 'within';

export const statusOf = (t: Pick<Totals, 'state'>): RowStatus => t.state;
