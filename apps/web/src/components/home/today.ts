/**
 * Today's calendar date (`YYYY-MM-DD`) in an IANA time zone (the organization's), not in UTC and not in the
 * server's zone: right after local midnight the UTC date is still "yesterday" for people east of Greenwich.
 */
export function isoToday(timeZone = 'UTC', now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    // An unknown zone name: fall back to UTC rather than failing the whole page.
    return now.toISOString().slice(0, 10);
  }
}
