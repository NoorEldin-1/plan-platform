import { z } from 'zod';

// ---------------------------------------------------------------------------
// Recurring tasks. A task template may carry a recurrence rule: the rule, the local time zone and the next
// occurrence are stored on the template; the worker materialises one task per occurrence and the unique
// (template, occurrence key) pair keeps a retried or concurrent run from creating a second one.
// Pure rules shared by the API (validation, next occurrence) and the worker (advancing the schedule).
// ---------------------------------------------------------------------------

export const RECURRENCE_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

const dateOnly = z.iso.date();
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM (24 hours)');

/** True for an IANA time zone name this runtime knows. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isTimeZone, 'unknown time zone (use an IANA name such as Africa/Cairo)');

/** The repeat rule. `weekdays` are 0 (Sunday) to 6 (Saturday); `monthDay` clamps to the last day of short months. */
export const recurrenceRule = z
  .object({
    frequency: z.enum(RECURRENCE_FREQUENCIES),
    interval: z.number().int().min(1).max(52).default(1),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    monthDay: z.number().int().min(1).max(31).optional(),
    /** Local wall-clock time of the occurrence in the rule's time zone. */
    time: localTime,
    /** First local date the rule may fire on. */
    startsOn: dateOnly,
    /** Last local date the rule may fire on (inclusive); open-ended when omitted. */
    endsOn: dateOnly.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.frequency !== 'weekly' && v.weekdays !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['weekdays'],
        message: 'weekdays apply to weekly rules only',
      });
    }
    if (v.frequency !== 'monthly' && v.monthDay !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['monthDay'],
        message: 'monthDay applies to monthly rules only',
      });
    }
    if (v.endsOn !== undefined && v.endsOn < v.startsOn) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsOn'],
        message: 'the end date must be on or after the start date',
      });
    }
    if (v.weekdays && new Set(v.weekdays).size !== v.weekdays.length) {
      ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'weekdays must be unique' });
    }
  });
export type RecurrenceRule = z.output<typeof recurrenceRule>;

/** What the API accepts: the rule plus its time zone and an on/off switch. */
export const recurrenceInput = z
  .object({
    rule: recurrenceRule,
    timeZone: timeZoneName,
    enabled: z.boolean().default(true),
  })
  .strict();
export type RecurrenceInput = z.output<typeof recurrenceInput>;

const DAY_MS = 86_400_000;

function parseDate(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

const utcDay = (iso: string): number => {
  const { y, m, d } = parseDate(iso);
  return Date.UTC(y, m - 1, d);
};

const isoOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Offset (ms) of `timeZone` from UTC at the given instant. */
function zoneOffsetMs(instant: number, timeZone: string): number {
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
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The UTC instant of a local date and wall-clock time. A local time skipped by a daylight-saving jump resolves to
 * the first valid instant after the gap; a repeated one resolves to its first occurrence.
 */
export function localToUtc(date: string, time: string, timeZone: string): Date {
  const { y, m, d } = parseDate(date);
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const before = wall - zoneOffsetMs(wall - DAY_MS, timeZone);
  const after = wall - zoneOffsetMs(wall + DAY_MS, timeZone);
  // A candidate is valid when the zone's offset at that instant maps it back to the same wall time.
  const valid = [before, after].filter((c) => c + zoneOffsetMs(c, timeZone) === wall);
  if (valid.length === 0) return new Date(before); // inside a spring-forward gap: shift past it
  return new Date(Math.min(...valid)); // a repeated hour resolves to its first occurrence
}

/** The local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDateOf(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const weekdayOf = (iso: string): number => new Date(utcDay(iso)).getUTCDay();

/** Monday-based week number counted from the epoch, so "every 2 weeks" counts whole calendar weeks. */
const weekIndex = (iso: string): number => Math.floor((utcDay(iso) / DAY_MS + 3) / 7);

const monthIndex = (iso: string): number => {
  const { y, m } = parseDate(iso);
  return y * 12 + (m - 1);
};

/** Does the rule fire on this local date? (Ignores the end date; the caller bounds the search.) */
export function ruleFiresOn(rule: RecurrenceRule, date: string): boolean {
  if (date < rule.startsOn) return false;
  switch (rule.frequency) {
    case 'daily':
      return Math.round((utcDay(date) - utcDay(rule.startsOn)) / DAY_MS) % rule.interval === 0;
    case 'weekly': {
      const days = rule.weekdays ?? [weekdayOf(rule.startsOn)];
      if (!days.includes(weekdayOf(date))) return false;
      return (weekIndex(date) - weekIndex(rule.startsOn)) % rule.interval === 0;
    }
    case 'monthly': {
      if ((monthIndex(date) - monthIndex(rule.startsOn)) % rule.interval !== 0) return false;
      const { y, m, d } = parseDate(date);
      const wanted = rule.monthDay ?? parseDate(rule.startsOn).d;
      return d === Math.min(wanted, daysInMonth(y, m));
    }
  }
}

/** Longest stretch searched for the next occurrence (a monthly rule every 52 months needs about 4.5 years). */
const SEARCH_DAYS = 6 * 366;

/**
 * The first occurrence strictly after `after`, as `{ at, key }` (`key` is the local date: one occurrence per local
 * day, stable when time-zone rules change), or null when the rule has ended.
 */
export function nextOccurrence(
  rule: RecurrenceRule,
  timeZone: string,
  after: Date,
): { at: Date; key: string } | null {
  // Start one day before the local date of `after`: the occurrence may still lie ahead on that date.
  const from = Math.max(utcDay(rule.startsOn), utcDay(localDateOf(after, timeZone)) - DAY_MS);
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const date = isoOf(from + i * DAY_MS);
    if (rule.endsOn && date > rule.endsOn) return null;
    if (!ruleFiresOn(rule, date)) continue;
    const at = localToUtc(date, rule.time, timeZone);
    if (at.getTime() > after.getTime()) return { at, key: date };
  }
  return null;
}

/** The occurrence at or after `from` (inclusive): the first fire time of a new or re-enabled rule. */
export function firstOccurrence(
  rule: RecurrenceRule,
  timeZone: string,
  from: Date,
): { at: Date; key: string } | null {
  return nextOccurrence(rule, timeZone, new Date(from.getTime() - 1));
}

/** The local date an occurrence's key stands for, plus `offsetDays` (a due date relative to the occurrence). */
export function occurrenceDate(key: string, offsetDays = 0): string {
  return isoOf(utcDay(key) + offsetDays * DAY_MS);
}
