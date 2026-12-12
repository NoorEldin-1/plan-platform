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

// ---- granularity buckets (calendar arithmetic on local days: DST cannot shift a day, it has no clock time) ------

export const GRANULARITIES = ['day', 'week', 'month'] as const;
export type Granularity = (typeof GRANULARITIES)[number];

/** Monday (ISO week start) of the week containing `day`. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

export const monthStart = (day: string): string => `${day.slice(0, 7)}-01`;

/** First local day of the bucket that contains `day`. */
export function bucketStart(day: string, granularity: Granularity): string {
  if (granularity === 'week') return weekStart(day);
  if (granularity === 'month') return monthStart(day);
  return day;
}

function nextBucket(start: string, granularity: Granularity): string {
  if (granularity === 'day') return addDays(start, 1);
  if (granularity === 'week') return addDays(start, 7);
  const y = Number(start.slice(0, 4));
  const m = Number(start.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/** Every bucket start from the bucket of `from` through the bucket of `to`, in order (empty buckets included). */
export function bucketKeys(from: string, to: string, granularity: Granularity): string[] {
  const out: string[] = [];
  for (let k = bucketStart(from, granularity); k <= to; k = nextBucket(k, granularity)) out.push(k);
  return out;
}

// ---- schedules ------------------------------------------------------------------------------------------------

/**
 * The UTC instant of local wall time `day` `hour`:00 in `timeZone`. A wall time that does not exist (spring-forward
 * gap) resolves to the same offset the day has after the change, i.e. it runs at the first valid instant after the
 * gap; an ambiguous one (fall-back) resolves to its first occurrence.
 */
export function zonedWallTimeToUtc(day: string, hour: number, timeZone: string): Date {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`not a calendar day: ${day}`);
  const local = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour);
  // Two candidates: the offsets in force a day before and a day after; prefer the one that round-trips (first
  // occurrence when both do), otherwise the gap case: the later offset places it after the gap.
  const before = local - offsetMs(local - 86_400_000, timeZone);
  const after = local - offsetMs(local + 86_400_000, timeZone);
  const roundTrips = (t: number): boolean => local === t + offsetMs(t, timeZone);
  if (roundTrips(before)) return new Date(Math.min(before, roundTrips(after) ? after : before));
  if (roundTrips(after)) return new Date(after);
  return new Date(Math.max(before, after));
}

export type Cadence = 'daily' | 'weekly' | 'monthly';

export interface ScheduleTiming {
  cadence: Cadence;
  /** Tenant-local hour, 0-23. */
  hour: number;
  /** ISO weekday 1 (Monday) - 7 (Sunday), weekly only. */
  weekday?: number | null;
  /** 1-28, monthly only. */
  dayOfMonth?: number | null;
}

function matchesDay(day: string, t: ScheduleTiming): boolean {
  if (t.cadence === 'daily') return true;
  if (t.cadence === 'weekly') {
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
    return dow === t.weekday;
  }
  return Number(day.slice(8, 10)) === t.dayOfMonth;
}

/** The first run instant strictly after `after`, evaluated on the tenant's local calendar. */
export function nextRunAfter(after: Date, t: ScheduleTiming, timeZone: string): Date {
  let day = addDays(dayInZone(after, timeZone), -1);
  for (let i = 0; i < 400; i++) {
    day = addDays(day, 1);
    if (!matchesDay(day, t)) continue;
    const at = zonedWallTimeToUtc(day, t.hour, timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error('no run instant within 400 days');
}

export const WINDOWS = ['last_7_days', 'last_30_days', 'month_to_date', 'previous_month'] as const;
export type ReportWindow = (typeof WINDOWS)[number];

/** A relative window as concrete inclusive local days, resolved on `today` (tenant-local). */
export function resolveWindow(window: ReportWindow, today: string): { from: string; to: string } {
  switch (window) {
    case 'last_7_days':
      return { from: addDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addDays(today, -29), to: today };
    case 'month_to_date':
      return { from: monthStart(today), to: today };
    case 'previous_month': {
      const firstOfThis = monthStart(today);
      const to = addDays(firstOfThis, -1);
      return { from: monthStart(to), to };
    }
  }
}
