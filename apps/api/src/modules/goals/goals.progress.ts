/** Pure OKR arithmetic (task 3.13). Ratios are 0..1 and travel as 4-decimal strings, never floats on the wire. */

export type Confidence = 'on_track' | 'at_risk' | 'off_track';

const ORDER: Record<Confidence, number> = { on_track: 0, at_risk: 1, off_track: 2 };

/** Progress of one key result from start to target; works for decreasing targets too. Clamped to 0..1. */
export function keyResultProgress(start: number, target: number, current: number): number {
  if (target === start) return 0;
  const ratio = (current - start) / (target - start);
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

/** Mean progress of an objective's key results; `null` while it has none. */
export function objectiveProgress(ratios: readonly number[]): number | null {
  if (ratios.length === 0) return null;
  return ratios.reduce((a, b) => a + b, 0) / ratios.length;
}

/** The worst confidence among the key results; `null` while there are none. */
export function worstConfidence(values: readonly Confidence[]): Confidence | null {
  let worst: Confidence | null = null;
  for (const v of values) if (worst === null || ORDER[v] > ORDER[worst]) worst = v;
  return worst;
}

export type Pace = 'done' | 'on_track' | 'behind' | 'late';

/** How far behind the calendar a goal may be before it is called behind. */
const PACE_TOLERANCE = 0.15;

/** The share of the period that has passed on `today` (days as `yyyy-mm-dd`), 0..1. */
export function elapsedShare(start: string, end: string, today: string): number {
  const day = (s: string): number => Date.parse(`${s}T00:00:00Z`) / 86_400_000;
  const total = day(end) - day(start) + 1;
  return Math.min(1, Math.max(0, (day(today) - day(start)) / total));
}

/** Progress against the calendar: a goal nobody has measured yet counts as zero progress. */
export function paceOf(progress: number | null, start: string, end: string, today: string): Pace {
  const done = progress ?? 0;
  if (done >= 1) return 'done';
  if (today > end) return 'late';
  return done + PACE_TOLERANCE < elapsedShare(start, end, today) ? 'behind' : 'on_track';
}

export const ratioString = (r: number | null): string | null => (r === null ? null : r.toFixed(4));
