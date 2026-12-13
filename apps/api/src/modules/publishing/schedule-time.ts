/**
 * Publication times (spec "Scheduling and retry semantics"): a publisher picks a LOCAL wall time in an IANA zone; it is
 * stored as the UTC instant plus the zone, the wall time and the offset that was in force.
 *
 * Daylight-saving rules, explicit:
 *  - NONEXISTENT local time (the clock jumps over it, e.g. 02:30 on a spring-forward night): rejected. The answer names
 *    the first valid wall time after the gap so a client can offer it; nothing is shifted silently.
 *  - AMBIGUOUS local time (it happens twice, e.g. 01:30 on a fall-back night): rejected UNLESS the caller states which
 *    occurrence it means: `earlier` (the first, with the summer offset) or `later` (the second, with the winter offset).
 *    The answer lists both candidates with their offsets so the client can ask the person.
 *  - Every other wall time maps to exactly one instant; a `disambiguation` given for it is ignored.
 *
 * Pure and deterministic: only the platform time zone database (Intl) is consulted.
 */

export type Disambiguation = 'earlier' | 'later';

export interface ResolvedTime {
  /** The UTC instant. */
  utc: Date;
  /** Minutes east of UTC at that instant (e.g. +120 for Cairo in summer). */
  offsetMinutes: number;
}

export type LocalTimeResolution =
  | ({ kind: 'ok' } & ResolvedTime)
  | { kind: 'nonexistent'; nextValidLocalTime: string }
  | { kind: 'ambiguous'; earlier: ResolvedTime; later: ResolvedTime }
  | { kind: 'invalid'; reason: 'format' | 'date' | 'zone' };

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** The zone's wall clock at `ms`, read back as if it were UTC (milliseconds). */
function wallAsUtc(ms: number, zone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
}

/** Minutes east of UTC in `zone` at the instant `ms`. */
export function offsetMinutesAt(ms: number, zone: string): number {
  const floored = Math.floor(ms / 1000) * 1000;
  return Math.round((wallAsUtc(floored, zone) - floored) / MINUTE);
}

/** `YYYY-MM-DDTHH:mm` of the instant in `zone`. */
export function localTimeOf(utc: Date, zone: string): string {
  return new Date(wallAsUtc(utc.getTime(), zone)).toISOString().slice(0, 16);
}

export function isKnownZone(zone: string): boolean {
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** Every instant whose wall time in `zone` is exactly `naive` (the wall time read as UTC). */
function candidates(naive: number, zone: string): ResolvedTime[] {
  // Offsets in force around that day; a transition changes the offset at most once within a few hours.
  const offsets = new Set<number>([
    offsetMinutesAt(naive - 36 * HOUR, zone),
    offsetMinutesAt(naive - 12 * HOUR, zone),
    offsetMinutesAt(naive, zone),
    offsetMinutesAt(naive + 12 * HOUR, zone),
    offsetMinutesAt(naive + 36 * HOUR, zone),
  ]);
  const out: ResolvedTime[] = [];
  for (const off of offsets) {
    const utc = naive - off * MINUTE;
    if (offsetMinutesAt(utc, zone) === off && !out.some((c) => c.utc.getTime() === utc)) {
      out.push({ utc: new Date(utc), offsetMinutes: off });
    }
  }
  return out.sort((a, b) => a.utc.getTime() - b.utc.getTime());
}

export function resolveLocalTime(
  local: string,
  zone: string,
  disambiguation?: Disambiguation,
): LocalTimeResolution {
  const m = LOCAL.exec(local);
  if (!m) return { kind: 'invalid', reason: 'format' };
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (h > 23 || mi > 59) return { kind: 'invalid', reason: 'format' };
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(naive);
  // rejects 2026-02-30, 2026-13-01, ...
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return { kind: 'invalid', reason: 'date' };
  }
  if (!isKnownZone(zone)) return { kind: 'invalid', reason: 'zone' };

  const found = candidates(naive, zone);
  if (found.length === 0) {
    // In a gap: the clock lands on the wall time one minute after the last minute that existed before the jump.
    let probe = naive - MINUTE;
    let before = candidates(probe, zone);
    for (let i = 0; i < 24 * 60 && before.length === 0; i++) {
      probe -= MINUTE;
      before = candidates(probe, zone);
    }
    const lastBefore = before[before.length - 1] as ResolvedTime;
    return {
      kind: 'nonexistent',
      nextValidLocalTime: localTimeOf(new Date(lastBefore.utc.getTime() + MINUTE), zone),
    };
  }
  if (found.length === 1) return { kind: 'ok', ...(found[0] as ResolvedTime) };
  const earlier = found[0] as ResolvedTime;
  const later = found[found.length - 1] as ResolvedTime;
  if (disambiguation === 'earlier') return { kind: 'ok', ...earlier };
  if (disambiguation === 'later') return { kind: 'ok', ...later };
  return { kind: 'ambiguous', earlier, later };
}

/** `+02:00` style label for an offset in minutes. */
export function offsetLabel(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}
