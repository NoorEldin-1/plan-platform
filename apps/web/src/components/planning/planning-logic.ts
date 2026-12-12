import type { Risk } from '../../lib/api/planning';

/**
 * Pure helpers for the planning pages (backlog order, exact money display, risk matrix). No React, no I/O, so they
 * are unit-tested directly.
 */

export interface Ordered {
  id: string;
}

/**
 * Moves `id` to `toIndex` (its index AFTER the move) and names the task it now follows, which is what the API
 * takes (`afterTaskId`; null = first). Returns null when nothing changes.
 */
export function planMove<T extends Ordered>(
  items: readonly T[],
  id: string,
  toIndex: number,
): { items: T[]; afterTaskId: string | null } | null {
  const from = items.findIndex((i) => i.id === id);
  if (from < 0) return null;
  const to = Math.max(0, Math.min(items.length - 1, toIndex));
  if (to === from) return null;
  const next = items.slice();
  const [moved] = next.splice(from, 1) as [T];
  next.splice(to, 0, moved);
  return { items: next, afterTaskId: to === 0 ? null : (next[to - 1] as T).id };
}

/** A decimal string such as "-1234.50" formatted for a locale without ever converting it to a float. */
export function formatMoneyExact(
  amount: string,
  currency: string | null,
  intlLocale: string,
): string {
  const nf = new Intl.NumberFormat(intlLocale, {
    ...(currency ? { style: 'currency' as const, currency } : {}),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  // Intl accepts exact decimal strings (NumberFormat v3); the typings only list number | bigint.
  return nf.format(amount as unknown as number);
}

/** "0.8125" -> 81 (floor: never shows a budget as less used than it is). */
export function utilizationPercent(utilization: string | null): number | null {
  if (utilization === null) return null;
  const [whole = '0', frac = ''] = utilization.split('.');
  return Number(whole) * 100 + Number(`${frac}00`.slice(0, 2));
}

export interface HeatCell {
  probability: number;
  impact: number;
  score: number;
  zone: 'high' | 'med' | 'low';
  count: number;
}

/** 5x5 grid (probability rows 5..1, impact columns 1..5) counting the risks still open. */
export function heatCells(risks: readonly Risk[]): HeatCell[] {
  const cells: HeatCell[] = [];
  for (let p = 5; p >= 1; p--) {
    for (let i = 1; i <= 5; i++) {
      const score = p * i;
      cells.push({
        probability: p,
        impact: i,
        score,
        zone: score >= 15 ? 'high' : score >= 8 ? 'med' : 'low',
        count: risks.filter((r) => r.status === 'open' && r.probability === p && r.impact === i)
          .length,
      });
    }
  }
  return cells;
}

/** Digits only, optional minus and up to 2 decimals: what the API accepts as an amount. */
export const isAmount = (v: string): boolean => /^-?\d{1,16}(\.\d{1,2})?$/.test(v.trim());
