/**
 * Calendar and zone arithmetic for capacity (task 3.10). Pure functions, no I/O. Calendar days are `yyyy-mm-dd`
 * strings (tenant-local, zone-less); instants are only needed to measure a shift that may cross a daylight-saving change.
 */
export { addDays, daysBetween, isCalendarDay } from '../dashboards/dashboards.dates.js';
import { addDays } from '../dashboards/dashboards.dates.js';

const MIN = 60_000;
const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Offset of `timeZone` from UTC at the instant `ms`, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return wall - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which the wall clock of `timeZone` reads `minute` minutes after midnight of `day` (`minute` may
 * exceed 1440: it then falls on a following day). Rulings for daylight-saving changes:
 * - a wall time that happens twice (clocks go back) means its FIRST occurrence;
 * - a wall time that never happens (clocks go forward) is moved forward by the length of the gap.
 */
export function localInstant(day: string, minute: number, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d) + minute * MIN;
  const before = zoneOffsetMs(wall - DAY_MS, timeZone);
  const after = zoneOffsetMs(wall + DAY_MS, timeZone);
  const valid = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((t) => zoneOffsetMs(t, timeZone) === wall - t);
  if (valid.length > 0) return new Date(Math.min(...valid));
  return new Date(wall - before);
}

/** ISO weekday of a calendar day: Monday = 1 ... Sunday = 7. */
export function isoWeekday(day: string): number {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** The Monday of the ISO week that contains `day`. */
export function weekStart(day: string): string {
  return addDays(day, 1 - isoWeekday(day));
}

/** Every calendar day from `from` to `to`, inclusive (empty when `to` < `from`). */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
