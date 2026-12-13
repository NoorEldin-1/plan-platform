import { describe, expect, it } from 'vitest';
import { addDays, bpToPercent, isDay, parsePeriod } from './workload-logic';

describe('workload logic', () => {
  it('shows basis points as an exact two decimal percentage', () => {
    expect(bpToPercent(8730)).toBe('87.30');
    expect(bpToPercent(298)).toBe('2.98');
    expect(bpToPercent(5)).toBe('0.05');
    expect(bpToPercent(0)).toBe('0.00');
    expect(bpToPercent(15000)).toBe('150.00');
    expect(bpToPercent(null)).toBeNull();
  });

  it('validates days and periods', () => {
    expect(isDay('2027-01-04')).toBe(true);
    expect(isDay('2027-02-30')).toBe(false);
    expect(addDays('2027-01-04', 6)).toBe('2027-01-10');
    expect(parsePeriod({ from: '2027-01-04', to: '2027-01-10' })).toEqual({
      from: '2027-01-04',
      to: '2027-01-10',
    });
    expect(parsePeriod({ from: '2027-01-10', to: '2027-01-04' })).toEqual({});
    expect(parsePeriod({ from: 'x', to: '2027-01-04' })).toEqual({});
    expect(parsePeriod({})).toEqual({});
  });
});

import { buildDays, formatTime, parseTime, weeklyMinutes } from './schedules-logic';

describe('schedule form logic', () => {
  it('parses times and builds the same shift on several weekdays', () => {
    expect(parseTime('09:30')).toBe(570);
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('9:30')).toBeNull();
    expect(formatTime(1800)).toBe('06:00');
    const days = buildDays([3, 1, 1], '09:00', '17:00', 60);
    expect(days).toEqual([
      { weekday: 1, startMinute: 540, endMinute: 1020, breakMinutes: 60 },
      { weekday: 3, startMinute: 540, endMinute: 1020, breakMinutes: 60 },
    ]);
    expect(weeklyMinutes(days ?? [])).toBe(840);
  });

  it('a shift that ends before it starts runs overnight; impossible ones are refused', () => {
    expect(buildDays([6], '22:00', '06:00', 0)).toEqual([
      { weekday: 6, startMinute: 1320, endMinute: 1800, breakMinutes: 0 },
    ]);
    expect(buildDays([1], '09:00', '10:00', 60)).toBeNull();
    expect(buildDays([1], 'nope', '10:00', 0)).toBeNull();
  });
});
