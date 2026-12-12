import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayInZone,
  daysBetween,
  isCalendarDay,
  resolvePeriod,
  startOfDayUtc,
} from './dashboards.dates.js';
import { achievedOnTime, projectHealth, ratio } from './dashboards.math.js';

describe('tenant-local dates', () => {
  it('maps an instant to the tenant day', () => {
    const i = new Date('2026-12-12T22:30:00Z');
    expect(dayInZone(i, 'UTC')).toBe('2026-12-12');
    expect(dayInZone(i, 'Africa/Cairo')).toBe('2026-12-13'); // UTC+2 in winter
    expect(dayInZone(i, 'America/New_York')).toBe('2026-12-12');
  });

  it('finds the UTC instant a tenant day starts at', () => {
    expect(startOfDayUtc('2026-12-13', 'UTC').toISOString()).toBe('2026-12-13T00:00:00.000Z');
    expect(startOfDayUtc('2026-12-13', 'Africa/Cairo').toISOString()).toBe(
      '2026-12-12T22:00:00.000Z',
    );
    expect(startOfDayUtc('2026-12-13', 'America/New_York').toISOString()).toBe(
      '2026-12-13T05:00:00.000Z',
    );
  });

  it('handles daylight saving changes', () => {
    // New York springs forward on 2026-03-08 (02:00 local): midnight that day is still UTC-5, the next is UTC-4.
    expect(startOfDayUtc('2026-03-08', 'America/New_York').toISOString()).toBe(
      '2026-03-08T05:00:00.000Z',
    );
    expect(startOfDayUtc('2026-03-09', 'America/New_York').toISOString()).toBe(
      '2026-03-09T04:00:00.000Z',
    );
  });

  it('does calendar arithmetic and validation', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-12-01', '2026-12-12')).toBe(11);
    expect(isCalendarDay('2026-02-29')).toBe(false);
    expect(isCalendarDay('2028-02-29')).toBe(true);
    expect(isCalendarDay('2026-1-1')).toBe(false);
    expect(isCalendarDay('2026-13-40')).toBe(false);
    expect(isCalendarDay('2026-00-10')).toBe(false);
  });

  it('defaults the period to the last 30 days ending today, end exclusive', () => {
    const p = resolvePeriod('2026-12-12', 'UTC');
    expect(p.from).toBe('2026-11-13');
    expect(p.to).toBe('2026-12-12');
    expect(p.start.toISOString()).toBe('2026-11-13T00:00:00.000Z');
    expect(p.end.toISOString()).toBe('2026-12-13T00:00:00.000Z');
    const c = resolvePeriod('2026-12-12', 'Africa/Cairo', '2026-12-01', '2026-12-05');
    expect(c.start.toISOString()).toBe('2026-11-30T22:00:00.000Z');
    expect(c.end.toISOString()).toBe('2026-12-05T22:00:00.000Z');
  });
});

describe('ratio', () => {
  it('is null for a zero denominator and rounds half up to 4 decimals', () => {
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(3, 0)).toBeNull();
    expect(ratio(0, 5)).toBe('0.0000');
    expect(ratio(2, 3)).toBe('0.6667');
    expect(ratio(1, 3)).toBe('0.3333');
    expect(ratio(5, 5)).toBe('1.0000');
    expect(ratio(1, 8)).toBe('0.1250');
  });
});

describe('project health [p.4]', () => {
  const none = { overdueMilestones: 0, blockingRisks: 0, budgetOverThreshold: false };
  it('is on track without signals', () => {
    expect(projectHealth('active', none)).toEqual({ health: 'on_track', reasons: [] });
  });
  it('flags each signal and keeps them all', () => {
    expect(projectHealth('active', { ...none, overdueMilestones: 1 }).reasons).toEqual([
      'overdue_milestones',
    ]);
    expect(projectHealth('active', { ...none, blockingRisks: 2 }).reasons).toEqual([
      'blocking_risks',
    ]);
    expect(projectHealth('active', { ...none, budgetOverThreshold: true }).reasons).toEqual([
      'budget_threshold',
    ]);
    expect(
      projectHealth('active', {
        overdueMilestones: 1,
        blockingRisks: 1,
        budgetOverThreshold: true,
      }),
    ).toEqual({
      health: 'at_risk',
      reasons: ['overdue_milestones', 'blocking_risks', 'budget_threshold'],
    });
  });
  it('has no health unless the project is active', () => {
    for (const s of ['draft', 'on_hold', 'delivered', 'archived'])
      expect(projectHealth(s, { ...none, blockingRisks: 3 })).toEqual({
        health: null,
        reasons: [],
      });
  });
});

describe('on-time milestone', () => {
  it('counts the baseline day itself as on time', () => {
    expect(achievedOnTime('2026-12-10', '2026-12-10')).toBe(true);
    expect(achievedOnTime('2026-12-09', '2026-12-10')).toBe(true);
    expect(achievedOnTime('2026-12-11', '2026-12-10')).toBe(false);
  });
});
