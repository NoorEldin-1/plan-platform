import { describe, expect, it } from 'vitest';
import { isIanaZone, manualEntryBody, correctEntryBody } from './time.schemas.js';
import { localDate } from './time.zone.js';

describe('time schemas', () => {
  it('accepts IANA zones only', () => {
    expect(isIanaZone('Africa/Cairo')).toBe(true);
    expect(isIanaZone('UTC')).toBe(true);
    expect(isIanaZone('Mars/Base')).toBe(false);
    expect(isIanaZone('EST')).toBe(false);
  });

  it('manual entries are either dated durations or intervals', () => {
    const p = '00000000-0000-4000-8000-000000000001';
    expect(
      manualEntryBody.safeParse({ projectId: p, workDate: '2026-12-01', durationMinutes: 5 })
        .success,
    ).toBe(true);
    expect(
      manualEntryBody.safeParse({
        projectId: p,
        startedAt: '2026-12-01T10:00:00Z',
        endedAt: '2026-12-01T10:05:00Z',
      }).success,
    ).toBe(true);
    expect(manualEntryBody.safeParse({ projectId: p, workDate: '2026-12-01' }).success).toBe(false);
    expect(
      manualEntryBody.safeParse({ projectId: p, workDate: '2026-02-31', durationMinutes: 5 })
        .success,
    ).toBe(false);
  });

  it('a correction needs a reason and a change', () => {
    expect(correctEntryBody.safeParse({ expectedVersion: 1, note: 'x' }).success).toBe(false);
    expect(correctEntryBody.safeParse({ expectedVersion: 1, reason: 'abc' }).success).toBe(false);
    expect(
      correctEntryBody.safeParse({ expectedVersion: 1, reason: 'abc', note: 'x' }).success,
    ).toBe(true);
  });

  it('the work date follows the zone, including across midnight', () => {
    const at = new Date('2026-12-02T22:30:00Z');
    expect(localDate(at, 'UTC')).toBe('2026-12-02');
    expect(localDate(at, 'Africa/Cairo')).toBe('2026-12-03');
    expect(localDate(at, 'America/New_York')).toBe('2026-12-02');
  });
});
