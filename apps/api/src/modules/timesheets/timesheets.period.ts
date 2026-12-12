import { localDate } from '../time/time.zone.js';

export const PERIOD_KINDS = ['weekly', 'monthly'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

const DAY = 86_400_000;
const at = (d: string): Date => new Date(`${d}T00:00:00Z`);
const iso = (d: Date): string => d.toISOString().slice(0, 10);

export const addDays = (d: string, n: number): string => iso(new Date(at(d).getTime() + n * DAY));

/** The period (calendar dates, no time of day: DST cannot move a boundary) that contains `date`. */
export function periodOf(kind: PeriodKind, date: string): { start: string; end: string } {
  const d = at(date);
  if (kind === 'weekly') {
    const start = addDays(date, -((d.getUTCDay() + 6) % 7));
    return { start, end: addDays(start, 6) };
  }
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return { start: iso(new Date(Date.UTC(y, m, 1))), end: iso(new Date(Date.UTC(y, m + 1, 0))) };
}

/** Start of the period `steps` periods away from the one starting at `start`. */
export function shiftPeriod(kind: PeriodKind, start: string, steps: number): string {
  if (kind === 'weekly') return addDays(start, 7 * steps);
  const d = at(start);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + steps, 1)));
}

/**
 * A period can be submitted once it is over EVERYWHERE it was logged: its last day must be before "today" in the
 * organization zone and in the zone of every entry (a member logging from UTC+14 against a UTC-10 organization).
 */
export function periodEnded(periodEnd: string, now: Date, zones: readonly string[]): boolean {
  return [...new Set(zones)].every((z) => periodEnd < localDate(now, z));
}
