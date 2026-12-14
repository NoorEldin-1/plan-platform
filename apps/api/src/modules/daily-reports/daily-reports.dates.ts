import { dayInZone } from '@plan/reports';

const DAY_MS = 86_400_000;

/** The organization's calendar day (yyyy-mm-dd) of an instant. An unknown zone falls back to UTC. */
export function orgDay(instant: Date, timeZone: string): string {
  try {
    return dayInZone(instant, timeZone);
  } catch {
    return instant.toISOString().slice(0, 10);
  }
}

/** `day` shifted by whole days (calendar arithmetic on the ISO date, no zone involved). */
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Is `date` one of the `window` most recent days ending at `today` (today included)? */
export function withinWindow(date: string, today: string, window: number): boolean {
  return date <= today && date >= shiftDay(today, -(window - 1));
}
