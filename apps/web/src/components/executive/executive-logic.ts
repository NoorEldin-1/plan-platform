import type { ExecutiveFilters } from '../../lib/api/executive';

/** Pure helpers of the executive dashboard (task 2.13): URL filters, periods and exact-decimal display. */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDay(v: string): boolean {
  if (!DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Keeps only valid filters from the URL: an invalid value is dropped, never forwarded to the API. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): ExecutiveFilters {
  const one = (k: string): string => {
    const v = sp[k];
    return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  };
  const out: ExecutiveFilters = {};
  const from = one('from');
  const to = one('to');
  const range = isDay(from) && isDay(to) && from > to ? false : true; // an inverted range is dropped whole
  if (range && isDay(from)) out.from = from;
  if (range && isDay(to)) out.to = to;
  if (UUID.test(one('departmentId'))) out.departmentId = one('departmentId').toLowerCase();
  if (UUID.test(one('projectId'))) out.projectId = one('projectId').toLowerCase();
  return out;
}

/** `?from=..&to=..` for links that keep the current filters ('' when there are none). */
export function filterQuery(filters: ExecutiveFilters, extra: ExecutiveFilters = {}): string {
  const merged = { ...filters, ...extra };
  const p = new URLSearchParams();
  for (const k of ['from', 'to', 'departmentId', 'projectId'] as const)
    if (merged[k]) p.set(k, merged[k] as string);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** The last `days` days ending `today` (both inclusive). */
export const presetRange = (today: string, days: number): { from: string; to: string } => ({
  from: addDays(today, -(days - 1)),
  to: today,
});

/** "0.6667" -> 0.6667 as a percent string for Intl ("66.67%"); null stays null (never shown as 0%). */
export function formatRatio(ratio: string | null, intlLocale: string): string | null {
  if (ratio === null) return null;
  return new Intl.NumberFormat(intlLocale, {
    style: 'percent',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(ratio as unknown as number);
}

/** 0..1 for a progress bar (display only: the exact value is the string). */
export const ratioValue = (ratio: string | null): number => (ratio === null ? 0 : Number(ratio));

/** Minutes -> whole hours and minutes ("2h 30m" data), kept numeric for the translated template. */
export const splitMinutes = (m: number): { h: number; m: number } => ({
  h: Math.floor(m / 60),
  m: m % 60,
});

/** A budget difference is "over" when it is negative (planned - actual < 0). */
export const isOver = (variance: string): boolean => variance.startsWith('-');
