import { afterEach, describe, expect, it, vi } from 'vitest';
import { isoToday } from './today';

afterEach(() => vi.useRealTimers());

describe('isoToday', () => {
  it('rolls over at local midnight of the given zone, not at UTC midnight', () => {
    // Riyadh is UTC+3 with no DST: local midnight is 21:00 UTC.
    const before = new Date('2026-12-14T20:59:59Z');
    const after = new Date('2026-12-14T21:00:00Z');
    expect(isoToday('Asia/Riyadh', before)).toBe('2026-12-14');
    expect(isoToday('Asia/Riyadh', after)).toBe('2026-12-15');
    // The UTC date is still the 14th for another three hours: this is the old bug.
    expect(isoToday('UTC', after)).toBe('2026-12-14');
  });

  it('works west of Greenwich as well (Los Angeles is UTC-8 in December)', () => {
    expect(isoToday('America/Los_Angeles', new Date('2026-12-15T07:59:59Z'))).toBe('2026-12-14');
    expect(isoToday('America/Los_Angeles', new Date('2026-12-15T08:00:00Z'))).toBe('2026-12-15');
  });

  it('uses the clock when no instant is given, across a local midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T21:59:59Z'));
    expect(isoToday('Africa/Cairo')).toBe('2026-12-31');
    vi.setSystemTime(new Date('2026-12-31T22:00:00Z'));
    expect(isoToday('Africa/Cairo')).toBe('2027-01-01');
  });

  it('falls back to the UTC date for an unknown zone', () => {
    expect(isoToday('Not/AZone', new Date('2026-12-14T10:00:00Z'))).toBe('2026-12-14');
  });
});
