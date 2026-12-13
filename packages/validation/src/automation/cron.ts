// Five-field cron expressions (minute hour day-of-month month day-of-week), evaluated in UTC. Shared by the API (it
// computes the first fire time on publish) and the worker (it advances the schedule after each fire), so both agree.

export class CronError extends Error {
  override readonly name = 'CronError';
}

export interface CronSchedule {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  /** Both day fields restricted: a day matches when EITHER matches (classic cron semantics). */
  readonly dayOr: boolean;
}

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },
] as const;

function parseField(
  text: string,
  f: (typeof FIELDS)[number],
): { values: Set<number>; star: boolean } {
  const values = new Set<number>();
  let star = false;
  for (const part of text.split(',')) {
    const m = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!m) throw new CronError(`Invalid ${f.name} field: ${text}`);
    const step = m[4] === undefined ? 1 : Number(m[4]);
    if (step < 1) throw new CronError(`Invalid step in ${f.name} field`);
    let lo: number;
    let hi: number;
    if (m[1] === '*') {
      lo = f.min;
      hi = f.max;
      if (m[4] === undefined) star = true;
    } else {
      lo = Number(m[2]);
      hi = m[3] === undefined ? (m[4] === undefined ? lo : f.max) : Number(m[3]);
    }
    if (lo < f.min || hi > f.max || lo > hi) throw new CronError(`Out of range ${f.name}: ${part}`);
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, star };
}

/** Parses a 5-field expression. Throws {@link CronError} for anything else (no names, no seconds, no macros). */
export function parseCron(expression: string): CronSchedule {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new CronError('A cron expression has exactly 5 fields');
  const [mi, h, dom, mo, dow] = parts.map((p, i) => parseField(p, FIELDS[i]!));
  const daysOfWeek = new Set([...dow!.values].map((d) => (d === 7 ? 0 : d)));
  return {
    minutes: mi!.values,
    hours: h!.values,
    daysOfMonth: dom!.values,
    months: mo!.values,
    daysOfWeek,
    dayOr: !dom!.star && !dow!.star,
  };
}

function dayMatches(s: CronSchedule, d: Date): boolean {
  const dom = s.daysOfMonth.has(d.getUTCDate());
  const dow = s.daysOfWeek.has(d.getUTCDay());
  return s.dayOr ? dom || dow : dom && dow;
}

const MINUTE = 60_000;
/** Search horizon: a valid expression that never fires within 5 years (e.g. 31 February) is rejected. */
const HORIZON_MS = 5 * 366 * 24 * 60 * MINUTE;

/** First instant strictly after `after` (minute precision, UTC) that the schedule fires at. */
export function nextCronTime(schedule: CronSchedule | string, after: Date): Date {
  const s = typeof schedule === 'string' ? parseCron(schedule) : schedule;
  const t = new Date(Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE);
  const limit = after.getTime() + HORIZON_MS;
  while (t.getTime() <= limit) {
    if (!s.months.has(t.getUTCMonth() + 1)) {
      t.setUTCMonth(t.getUTCMonth() + 1, 1);
      t.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(s, t)) {
      t.setUTCDate(t.getUTCDate() + 1);
      t.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!s.hours.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!s.minutes.has(t.getUTCMinutes())) {
      t.setTime(t.getTime() + MINUTE);
      continue;
    }
    return t;
  }
  throw new CronError('The expression never fires');
}

/** Smallest gap between consecutive fire times over the next `samples` fires (volume limit for schedules). */
export function minCronIntervalMs(expression: string, from: Date, samples = 50): number {
  const s = parseCron(expression);
  let prev = nextCronTime(s, from);
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < samples; i++) {
    const next = nextCronTime(s, prev);
    min = Math.min(min, next.getTime() - prev.getTime());
    prev = next;
  }
  return min;
}
