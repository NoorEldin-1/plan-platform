import { describe, expect, it } from 'vitest';
import {
  addDays,
  bucketKeys,
  bucketStart,
  dayInZone,
  nextRunAfter,
  resolvePeriod,
  resolveWindow,
  startOfDayUtc,
  weekStart,
  zonedWallTimeToUtc,
} from './period.js';

const NY = 'America/New_York';
const BERLIN = 'Europe/Berlin';
const hours = (a: Date, b: Date): number => (b.getTime() - a.getTime()) / 3_600_000;

describe('tenant-local day boundaries', () => {
  it('cuts the day in the tenant zone, not in UTC', () => {
    expect(startOfDayUtc('2026-01-15', NY).toISOString()).toBe('2026-01-15T05:00:00.000Z');
    expect(startOfDayUtc('2026-07-15', NY).toISOString()).toBe('2026-07-15T04:00:00.000Z');
    expect(startOfDayUtc('2026-07-15', 'Asia/Dubai').toISOString()).toBe(
      '2026-07-14T20:00:00.000Z',
    );
    // 23:30 UTC on 14 July is already the 15th in Dubai and still the 14th in New York.
    const at = new Date('2026-07-14T23:30:00Z');
    expect(dayInZone(at, 'Asia/Dubai')).toBe('2026-07-15');
    expect(dayInZone(at, NY)).toBe('2026-07-14');
  });

  it('a spring-forward day is 23 hours and a fall-back day 25 (New York, Berlin)', () => {
    expect(hours(startOfDayUtc('2026-03-08', NY), startOfDayUtc('2026-03-09', NY))).toBe(23);
    expect(hours(startOfDayUtc('2026-11-01', NY), startOfDayUtc('2026-11-02', NY))).toBe(25);
    expect(hours(startOfDayUtc('2026-03-29', BERLIN), startOfDayUtc('2026-03-30', BERLIN))).toBe(
      23,
    );
    expect(hours(startOfDayUtc('2026-10-25', BERLIN), startOfDayUtc('2026-10-26', BERLIN))).toBe(
      25,
    );
  });

  it('adjacent periods tile exactly across a DST change (no instant lost or counted twice)', () => {
    const a = resolvePeriod('2026-03-20', NY, '2026-03-01', '2026-03-08');
    const b = resolvePeriod('2026-03-20', NY, '2026-03-09', '2026-03-15');
    expect(a.end.getTime()).toBe(b.start.getTime());
    expect(a.start.toISOString()).toBe('2026-03-01T05:00:00.000Z');
    expect(b.end.toISOString()).toBe('2026-03-16T04:00:00.000Z');
  });

  it('an instant one millisecond before local midnight belongs to the earlier day', () => {
    const midnight = startOfDayUtc('2026-03-09', NY);
    expect(dayInZone(new Date(midnight.getTime() - 1), NY)).toBe('2026-03-08');
    expect(dayInZone(midnight, NY)).toBe('2026-03-09');
  });
});

describe('buckets', () => {
  it('weeks start on Monday', () => {
    expect(weekStart('2026-03-08')).toBe('2026-03-02'); // a Sunday
    expect(weekStart('2026-03-09')).toBe('2026-03-09'); // a Monday
    expect(weekStart('2026-01-01')).toBe('2025-12-29'); // across the year boundary
  });

  it('lists every bucket including empty ones, in order', () => {
    expect(bucketKeys('2026-02-28', '2026-03-10', 'week')).toEqual([
      '2026-02-23',
      '2026-03-02',
      '2026-03-09',
    ]);
    expect(bucketKeys('2026-11-15', '2027-01-02', 'month')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
    ]);
    expect(bucketKeys('2026-03-07', '2026-03-09', 'day')).toEqual([
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
    ]);
    expect(bucketStart('2026-12-31', 'month')).toBe('2026-12-01');
  });

  it('day arithmetic is calendar based (a DST day is still one day)', () => {
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('relative windows', () => {
  it('resolve on the tenant-local today', () => {
    expect(resolveWindow('last_7_days', '2026-03-15')).toEqual({
      from: '2026-03-09',
      to: '2026-03-15',
    });
    expect(resolveWindow('last_30_days', '2026-03-15')).toEqual({
      from: '2026-02-14',
      to: '2026-03-15',
    });
    expect(resolveWindow('month_to_date', '2026-03-15')).toEqual({
      from: '2026-03-01',
      to: '2026-03-15',
    });
    expect(resolveWindow('previous_month', '2026-03-15')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(resolveWindow('previous_month', '2026-01-10')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
});

describe('schedule instants', () => {
  it('a wall time becomes the right UTC instant on either side of a DST change', () => {
    expect(zonedWallTimeToUtc('2026-03-07', 8, NY).toISOString()).toBe('2026-03-07T13:00:00.000Z');
    expect(zonedWallTimeToUtc('2026-03-08', 8, NY).toISOString()).toBe('2026-03-08T12:00:00.000Z');
  });

  it('a nonexistent wall time (spring-forward gap) runs at the first valid instant after the gap', () => {
    expect(zonedWallTimeToUtc('2026-03-08', 2, NY).toISOString()).toBe('2026-03-08T07:00:00.000Z'); // 03:00 EDT
    expect(zonedWallTimeToUtc('2026-03-29', 2, BERLIN).toISOString()).toBe(
      '2026-03-29T01:00:00.000Z',
    ); // 03:00 CEST
  });

  it('an ambiguous wall time (fall-back) runs once, at its first occurrence', () => {
    expect(zonedWallTimeToUtc('2026-11-01', 1, NY).toISOString()).toBe('2026-11-01T05:00:00.000Z');
    expect(zonedWallTimeToUtc('2026-10-25', 2, BERLIN).toISOString()).toBe(
      '2026-10-25T00:00:00.000Z',
    );
  });

  it('daily: next run is strictly after the reference instant', () => {
    const t = { cadence: 'daily' as const, hour: 8 };
    // 09:00 EST on 7 March: today's 08:00 has passed -> tomorrow, which is already EDT.
    expect(nextRunAfter(new Date('2026-03-07T14:00:00Z'), t, NY).toISOString()).toBe(
      '2026-03-08T12:00:00.000Z',
    );
    // exactly at the run instant -> the next day
    expect(nextRunAfter(new Date('2026-03-08T12:00:00Z'), t, NY).toISOString()).toBe(
      '2026-03-09T12:00:00.000Z',
    );
    expect(nextRunAfter(new Date('2026-03-08T11:59:59Z'), t, NY).toISOString()).toBe(
      '2026-03-08T12:00:00.000Z',
    );
  });

  it('weekly and monthly follow the tenant calendar', () => {
    const weekly = { cadence: 'weekly' as const, hour: 9, weekday: 1 };
    expect(nextRunAfter(new Date('2026-03-04T10:00:00Z'), weekly, 'UTC').toISOString()).toBe(
      '2026-03-09T09:00:00.000Z',
    );
    const monthly = { cadence: 'monthly' as const, hour: 0, dayOfMonth: 15 };
    expect(nextRunAfter(new Date('2026-12-15T00:00:00Z'), monthly, 'UTC').toISOString()).toBe(
      '2027-01-15T00:00:00.000Z',
    );
    // Sunday 23:30 UTC is already Monday in Dubai: a Monday 09:00 Dubai run is 05:00Z Monday 9 March.
    expect(nextRunAfter(new Date('2026-03-08T23:30:00Z'), weekly, 'Asia/Dubai').toISOString()).toBe(
      '2026-03-09T05:00:00.000Z',
    );
  });
});
