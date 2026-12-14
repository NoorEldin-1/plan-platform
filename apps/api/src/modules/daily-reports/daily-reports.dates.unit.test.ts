import { describe, expect, it } from 'vitest';
import { orgDay, shiftDay, withinWindow } from './daily-reports.dates.js';

describe('daily report dates', () => {
  it('uses the organization zone, not UTC, for "today"', () => {
    const instant = new Date('2026-12-14T22:30:00Z');
    expect(orgDay(instant, 'UTC')).toBe('2026-12-14');
    expect(orgDay(instant, 'Asia/Riyadh')).toBe('2026-12-15');
    expect(orgDay(instant, 'America/Los_Angeles')).toBe('2026-12-14');
  });

  it('falls back to UTC for an unknown zone instead of failing', () => {
    expect(orgDay(new Date('2026-12-14T10:00:00Z'), 'Not/AZone')).toBe('2026-12-14');
  });

  it('shifts calendar days across month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2027-03-01', -1)).toBe('2027-02-28');
    expect(shiftDay('2026-12-14', 0)).toBe('2026-12-14');
  });

  it('accepts today and the two days before, nothing else', () => {
    expect(withinWindow('2026-12-14', '2026-12-14', 3)).toBe(true);
    expect(withinWindow('2026-12-12', '2026-12-14', 3)).toBe(true);
    expect(withinWindow('2026-12-11', '2026-12-14', 3)).toBe(false);
    expect(withinWindow('2026-12-15', '2026-12-14', 3)).toBe(false);
  });
});
