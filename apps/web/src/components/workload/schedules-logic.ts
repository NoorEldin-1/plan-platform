import type { ShiftDay } from '../../lib/api/capacity';

/** "09:30" -> 570 (minutes after midnight), or null when it is not a time of day. */
export function parseTime(v: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

export function formatTime(minute: number): string {
  const m = minute % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * The same shift on the chosen ISO weekdays. A shift that ends at or before its start ends the next day (night
 * shift). Returns null when the times are invalid or the shift is longer than 24 hours.
 */
export function buildDays(
  weekdays: readonly number[],
  start: string,
  end: string,
  breakMinutes: number,
): ShiftDay[] | null {
  const s = parseTime(start);
  const e = parseTime(end);
  if (s === null || e === null || !Number.isInteger(breakMinutes) || breakMinutes < 0) return null;
  const endMinute = e > s ? e : e + 1440;
  if (breakMinutes >= endMinute - s) return null;
  return [...new Set(weekdays)]
    .sort((a, b) => a - b)
    .map((weekday) => ({ weekday, startMinute: s, endMinute, breakMinutes }));
}

/** Nominal weekly minutes of a schedule (before daylight-saving effects). */
export const weeklyMinutes = (days: readonly ShiftDay[]): number =>
  days.reduce((sum, d) => sum + Math.max(0, d.endMinute - d.startMinute - d.breakMinutes), 0);
