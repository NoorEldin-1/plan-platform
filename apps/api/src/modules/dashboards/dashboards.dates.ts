/**
 * Tenant-local report boundaries (spec p.10): timestamps are stored in UTC, but "today", "overdue" and the report
 * period are evaluated in the organization's IANA time zone. Pure functions, no I/O.
 */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Offset of `timeZone` from UTC at `instant`, in milliseconds (positive east of Greenwich). */
function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The calendar day (yyyy-mm-dd) `instant` falls on in `timeZone`. */
export function dayInZone(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const v = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${v('year')}-${v('month')}-${v('day')}`;
}

/** The UTC instant at which calendar day `day` (yyyy-mm-dd) starts in `timeZone`. */
export function startOfDayUtc(day: string, timeZone: string): Date {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`not a calendar day: ${day}`);
  const local = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const first = local - offsetMs(local, timeZone);
  // The offset may differ at the resulting instant (a DST change that day): settle on the second estimate.
  return new Date(local - offsetMs(first, timeZone));
}

export function addDays(day: string, days: number): string {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`not a calendar day: ${day}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days))
    .toISOString()
    .slice(0, 10);
}

export function isCalendarDay(value: string): boolean {
  if (!DAY_RE.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export interface ReportPeriod {
  /** First day, inclusive (tenant-local). */
  from: string;
  /** Last day, inclusive (tenant-local). */
  to: string;
  /** UTC instant the period starts at (inclusive). */
  start: Date;
  /** UTC instant the period ends at (exclusive): the start of the day after `to`. */
  end: Date;
}

export const DEFAULT_PERIOD_DAYS = 30;
export const MAX_PERIOD_DAYS = 366;

/** The default period is the last 30 days ending today (both inclusive), in the tenant's time zone. */
export function resolvePeriod(
  today: string,
  timeZone: string,
  from?: string,
  to?: string,
): ReportPeriod {
  const last = to ?? today;
  const first = from ?? addDays(last, -(DEFAULT_PERIOD_DAYS - 1));
  return {
    from: first,
    to: last,
    start: startOfDayUtc(first, timeZone),
    end: startOfDayUtc(addDays(last, 1), timeZone),
  };
}
