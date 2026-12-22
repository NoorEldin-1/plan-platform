import { describe, expect, it } from 'vitest';
import type { MemberWorkload } from '../../lib/api/capacity';
import {
  addDays,
  bpToPercent,
  byLoad,
  dataGaps,
  isDay,
  parseFilters,
  parsePeriod,
  weekStart,
  weeksOf,
  workloadHref,
} from './workload-logic';

const member = (
  name: string,
  over: Partial<MemberWorkload> & { bp?: number; conflicts?: number },
) =>
  ({
    displayName: name,
    openTasks: 0,
    items: [],
    ...over,
    totals: { utilizationBp: over.bp ?? 0, conflictWeeks: over.conflicts ?? 0 },
  }) as unknown as MemberWorkload;

describe('workload logic', () => {
  it('shows basis points as an exact two decimal percentage', () => {
    expect(bpToPercent(8730)).toBe('87.30');
    expect(bpToPercent(298)).toBe('2.98');
    expect(bpToPercent(5)).toBe('0.05');
    expect(bpToPercent(0)).toBe('0.00');
    expect(bpToPercent(15000)).toBe('150.00');
    expect(bpToPercent(null)).toBeNull();
  });

  it('works in whole weeks starting on Monday', () => {
    expect(weekStart('2027-01-10')).toBe('2027-01-04');
    expect(weekStart('2027-01-04')).toBe('2027-01-04');
    expect(weeksOf('2027-01-04', '2027-01-31')).toBe(4);
    expect(weeksOf('2027-01-05', '2027-01-11')).toBeNull();
  });

  it('keeps valid filters in the link and drops the rest', () => {
    const departmentId = '0b8a5b1e-3c55-4c1e-9d3b-0f0a51d8c001';
    expect(parseFilters({ departmentId, projectId: 'x' })).toEqual({ departmentId });
    expect(workloadHref('2027-01-04', '2027-01-10', { departmentId })).toBe(
      `/workload?from=2027-01-04&to=2027-01-10&departmentId=${departmentId}`,
    );
  });

  it('counts a shared task once and puts the busiest people first', () => {
    const items = [{ taskId: 'a', minutes: null, overdue: true, scheduled: true }];
    const people = [
      member('Idle', { items }),
      member('Busy', { bp: 9000, items }),
      member('Over', { bp: 100, conflicts: 1 }),
    ];
    expect(dataGaps({ members: people })).toEqual({ overdue: 1, noEstimate: 1, noDates: 0 });
    expect([...people].sort(byLoad).map((m) => m.displayName)).toEqual(['Over', 'Busy', 'Idle']);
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
