import { describe, expect, it } from 'vitest';
import { addDays, periodEnded, periodOf, shiftPeriod } from './timesheets.period.js';

describe('periodOf', () => {
  it('weekly: Monday to Sunday around the date', () => {
    expect(periodOf('weekly', '2026-12-07')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(periodOf('weekly', '2026-12-13')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(periodOf('weekly', '2026-12-14').start).toBe('2026-12-14');
  });

  it('monthly: first to last day, including February and leap years', () => {
    expect(periodOf('monthly', '2026-12-15')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(periodOf('monthly', '2027-02-28')).toEqual({ start: '2027-02-01', end: '2027-02-28' });
    expect(periodOf('monthly', '2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
    expect(periodOf('monthly', '2026-04-30')).toEqual({ start: '2026-04-01', end: '2026-04-30' });
  });

  it('a week that spans a month end belongs to its own Monday-based period', () => {
    expect(periodOf('weekly', '2026-12-31')).toEqual({ start: '2026-12-28', end: '2027-01-03' });
  });

  it('shifts across year ends', () => {
    expect(shiftPeriod('monthly', '2026-12-01', 1)).toBe('2027-01-01');
    expect(shiftPeriod('monthly', '2026-01-01', -1)).toBe('2025-12-01');
    expect(shiftPeriod('weekly', '2026-12-28', 1)).toBe('2027-01-04');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('periodEnded', () => {
  it('uses the organization day: New York fall-back (DST ends 2026-11-01)', () => {
    // 04:30Z is still 23:30 on Sunday 1 Nov in New York (after the clock went back)
    const before = new Date('2026-11-02T04:30:00Z');
    const after = new Date('2026-11-02T05:30:00Z');
    expect(periodEnded('2026-11-01', before, ['America/New_York'])).toBe(false);
    expect(periodEnded('2026-11-01', after, ['America/New_York'])).toBe(true);
  });

  it('spring-forward day does not shift the boundary (Cairo, DST starts 2026-04-24)', () => {
    expect(periodEnded('2026-04-26', new Date('2026-04-26T21:30:00Z'), ['Africa/Cairo'])).toBe(
      true,
    );
    expect(periodEnded('2026-04-26', new Date('2026-04-26T20:30:00Z'), ['Africa/Cairo'])).toBe(
      false,
    );
  });

  it('month end: 31 January is over on 1 February local time only', () => {
    expect(periodEnded('2027-01-31', new Date('2027-01-31T23:00:00Z'), ['UTC'])).toBe(false);
    expect(periodEnded('2027-01-31', new Date('2027-02-01T00:00:00Z'), ['UTC'])).toBe(true);
  });

  it('every zone involved must agree', () => {
    const now = new Date('2026-12-14T02:00:00Z'); // Monday in UTC and Kiritimati, still Sunday in Pago Pago
    expect(periodEnded('2026-12-13', now, ['UTC', 'Pacific/Kiritimati'])).toBe(true);
    expect(periodEnded('2026-12-13', now, ['UTC', 'Pacific/Pago_Pago'])).toBe(false);
  });
});
