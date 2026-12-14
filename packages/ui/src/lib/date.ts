/** Calendar-date helpers on `YYYY-MM-DD` strings (no time zones: a date is a date). */

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function validISO(s: string | undefined | null): s is string {
  if (!s) return false;
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return (
    d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!
  );
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function isoOf(y: number, m: number, d: number): string {
  return `${pad(y, 4)}-${pad(m + 1)}-${pad(d)}`;
}

export function parseISO(s: string): { y: number; m: number; d: number } {
  const m = ISO.exec(s)!;
  return { y: +m[1]!, m: +m[2]! - 1, d: +m[3]! };
}

export function toDate(s: string): Date {
  const p = parseISO(s);
  return new Date(Date.UTC(p.y, p.m, p.d));
}

export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return isoOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Adds months, clamping the day to the target month's length (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: string, n: number): string {
  const p = parseISO(s);
  const total = p.y * 12 + p.m + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return isoOf(y, m, Math.min(p.d, last));
}

/** Today in the visitor's local calendar. */
export function todayISO(): string {
  const n = new Date();
  return isoOf(n.getFullYear(), n.getMonth(), n.getDate());
}

export function formatDate(
  s: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
): string {
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(toDate(s));
}

/** `HH:mm` (24 h) from loose typing: 9, 9:30, 930, 9pm, 9:30 PM, Arabic digits and ص/م. Null when unreadable. */
export function parseTime(input: string): string | null {
  const ascii = input
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
    .trim()
    .toLowerCase();
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(a\.?m?\.?|p\.?m?\.?|ص|م)?$/.exec(ascii);
  if (!m) return null;
  let h = +m[1]!;
  const min = m[2] ? +m[2] : 0;
  const suffix = m[3];
  if (min > 59) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    const pm = suffix.startsWith('p') || suffix === 'م';
    h = (h % 12) + (pm ? 12 : 0);
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

export function formatTime(hhmm: string, locale: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  // Recent ICU puts a narrow no-break space before AM/PM; a plain space keeps typing and matching predictable.
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    .format(new Date(2000, 0, 1, h, m))
    .replace(/\u202f/g, ' ');
}
