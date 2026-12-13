/**
 * Pure helpers of the Studio calendar and queue: day arithmetic on `YYYY-MM-DD` strings (no time zone is involved, a
 * calendar day is a label), the visible grid, the UTC window to query, grouping by the account-local day, and the
 * reading of the scheduling API's daylight-saving answers. Unit-tested in `studio-calendar.test.ts`.
 */
import type { Disambiguation, JobStatus, PublishingSchedule } from './api/publishing';

export type CalendarView = 'week' | 'month';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_DAY = 86_400_000;

/** A valid calendar day, or null. */
export function parseDay(value: string | undefined | null): string | null {
  const m = value ? DAY.exec(value) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value ? value : null;
}

const toMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const fromMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const addDays = (day: string, n: number): string => fromMs(toMs(day) + n * MS_DAY);

/** 0 = Monday ... 6 = Sunday. */
export const weekdayIndex = (day: string): number => (new Date(toMs(day)).getUTCDay() + 6) % 7;

export const weekStart = (day: string): string => addDays(day, -weekdayIndex(day));

export function addMonths(day: string, n: number): string {
  const d = new Date(toMs(day));
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return target.toISOString().slice(0, 10);
}

/** The days a view shows: seven for a week, whole weeks covering the month for a month. */
export function gridDays(view: CalendarView, anchor: string): string[] {
  if (view === 'week') {
    const start = weekStart(anchor);
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }
  const first = `${anchor.slice(0, 7)}-01`;
  const lastDay = addDays(addMonths(first, 1), -1);
  const start = weekStart(first);
  const end = addDays(weekStart(lastDay), 6);
  const count = (toMs(end) - toMs(start)) / MS_DAY + 1;
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}

export const shiftAnchor = (view: CalendarView, anchor: string, dir: -1 | 1): string =>
  view === 'week' ? addDays(anchor, 7 * dir) : addMonths(anchor, dir);

/**
 * The UTC window that contains every schedule whose LOCAL day is in the grid, in any zone: a day in a zone from -12h to
 * +14h of UTC, so one day of margin on each side is enough. Placement then uses the stored local wall time.
 */
export function queryWindow(days: readonly string[]): { from: string; to: string } {
  const first = days[0] as string;
  const last = days[days.length - 1] as string;
  return {
    from: `${addDays(first, -1)}T00:00:00.000Z`,
    to: `${addDays(last, 2)}T00:00:00.000Z`,
  };
}

/** Schedules by the day of their own wall time (the account-local day), earliest first. */
export function groupByLocalDay(
  schedules: readonly PublishingSchedule[],
): Map<string, PublishingSchedule[]> {
  const map = new Map<string, PublishingSchedule[]>();
  for (const s of schedules) {
    const day = s.localTime.slice(0, 10);
    const list = map.get(day) ?? [];
    list.push(s);
    map.set(day, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.localTime.localeCompare(b.localTime));
  return map;
}

export const localClock = (localTime: string): string => localTime.slice(11, 16);

export interface DstOption {
  disambiguation: Disambiguation;
  utc: string;
  utcOffset: string;
}
export type TimeProblem =
  | { kind: 'nonexistent'; nextValidLocalTime: string | null }
  | { kind: 'ambiguous'; options: DstOption[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Reads the daylight-saving answers of the scheduling API (422 `SCHEDULE_TIME_NONEXISTENT` / `_AMBIGUOUS`). */
export function timeProblem(code: string, details: unknown): TimeProblem | null {
  if (code === 'SCHEDULE_TIME_NONEXISTENT') {
    const next = isRecord(details) ? details.nextValidLocalTime : undefined;
    return {
      kind: 'nonexistent',
      nextValidLocalTime:
        typeof next === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(next) ? next : null,
    };
  }
  if (code === 'SCHEDULE_TIME_AMBIGUOUS') {
    const raw = isRecord(details) && Array.isArray(details.options) ? details.options : [];
    const options = raw.flatMap((o): DstOption[] => {
      if (!isRecord(o)) return [];
      const { disambiguation, utc, utcOffset } = o;
      if (
        (disambiguation === 'earlier' || disambiguation === 'later') &&
        typeof utc === 'string' &&
        typeof utcOffset === 'string'
      ) {
        return [{ disambiguation, utc, utcOffset }];
      }
      return [];
    });
    return { kind: 'ambiguous', options };
  }
  return null;
}

type Tone = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'violet';
export const JOB_TONE: Record<JobStatus, Tone> = {
  scheduled: 'blue',
  running: 'violet',
  retry_wait: 'amber',
  pending_provider: 'violet',
  reconciliation_required: 'red',
  published: 'green',
  failed: 'red',
  cancelled: 'gray',
};

/** The metrics of a published post cannot be linked: its provider id could not be established (task 3.5). */
export const isMetricsLinkPending = (job: {
  status: JobStatus;
  providerPostId: string | null;
  lastErrorCode: string | null;
}): boolean =>
  job.status === 'published' &&
  (job.lastErrorCode === 'metrics_link_pending' || job.providerPostId === null);

/** The calendar's schedule status filter (`all` = no filter; the default is the live schedules). */
export const CALENDAR_STATUSES = ['active', 'cancelled', 'invalidated', 'all'] as const;
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number];
