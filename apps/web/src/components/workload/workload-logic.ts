import type { Totals } from '../../lib/api/capacity';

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

export type RowStatus = 'unavailable' | 'over' | 'within';

export const statusOf = (t: Pick<Totals, 'state'>): RowStatus => t.state;
