import { describe, expect, it } from 'vitest';
import type { PublishingSchedule } from './api/publishing';
import {
  addDays,
  addMonths,
  groupByLocalDay,
  gridDays,
  isMetricsLinkPending,
  parseDay,
  queryWindow,
  shiftAnchor,
  timeProblem,
  weekStart,
} from './studio-calendar';

const sched = (id: string, localTime: string): PublishingSchedule =>
  ({ id, localTime }) as PublishingSchedule;

describe('day arithmetic', () => {
  it('accepts only real calendar days', () => {
    expect(parseDay('2026-12-13')).toBe('2026-12-13');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('13-12-2026')).toBeNull();
    expect(parseDay(undefined)).toBeNull();
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('clamps months to their length', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
  });

  it('starts weeks on Monday', () => {
    expect(weekStart('2026-12-13')).toBe('2026-12-07'); // a Sunday
    expect(weekStart('2026-12-07')).toBe('2026-12-07');
  });
});

describe('grid', () => {
  it('shows seven days for a week', () => {
    const d = gridDays('week', '2026-12-13');
    expect(d).toHaveLength(7);
    expect(d[0]).toBe('2026-12-07');
    expect(d[6]).toBe('2026-12-13');
  });

  it('covers a month with whole weeks', () => {
    const d = gridDays('month', '2026-12-13');
    expect(d.length % 7).toBe(0);
    expect(d[0]).toBe('2026-11-30');
    expect(d[d.length - 1]).toBe('2027-01-03');
  });

  it('steps by view', () => {
    expect(shiftAnchor('week', '2026-12-13', 1)).toBe('2026-12-20');
    expect(shiftAnchor('month', '2026-12-13', -1)).toBe('2026-11-13');
  });

  it('queries one day of margin each side', () => {
    expect(queryWindow(['2026-12-07', '2026-12-13'])).toEqual({
      from: '2026-12-06T00:00:00.000Z',
      to: '2026-12-15T00:00:00.000Z',
    });
  });
});

describe('placement', () => {
  it('groups by the wall-time day and orders by clock', () => {
    const map = groupByLocalDay([
      sched('b', '2026-12-13T18:30'),
      sched('a', '2026-12-13T09:00'),
      sched('c', '2026-12-14T00:05'),
    ]);
    expect(map.get('2026-12-13')?.map((s) => s.id)).toEqual(['a', 'b']);
    expect(map.get('2026-12-14')?.map((s) => s.id)).toEqual(['c']);
  });
});

describe('daylight saving answers', () => {
  it('reads the suggested next valid time of a skipped time', () => {
    expect(
      timeProblem('SCHEDULE_TIME_NONEXISTENT', { nextValidLocalTime: '2026-03-29T03:00' }),
    ).toEqual({ kind: 'nonexistent', nextValidLocalTime: '2026-03-29T03:00' });
    expect(timeProblem('SCHEDULE_TIME_NONEXISTENT', { nextValidLocalTime: 'x' })).toEqual({
      kind: 'nonexistent',
      nextValidLocalTime: null,
    });
  });

  it('reads both occurrences of an ambiguous time and drops malformed ones', () => {
    const p = timeProblem('SCHEDULE_TIME_AMBIGUOUS', {
      options: [
        { disambiguation: 'earlier', utc: '2026-10-25T22:30:00.000Z', utcOffset: '+03:00' },
        { disambiguation: 'later', utc: '2026-10-25T23:30:00.000Z', utcOffset: '+02:00' },
        { disambiguation: 'sideways', utc: 'x', utcOffset: 'y' },
      ],
    });
    expect(p).toMatchObject({ kind: 'ambiguous' });
    expect(p?.kind === 'ambiguous' && p.options.map((o) => o.disambiguation)).toEqual([
      'earlier',
      'later',
    ]);
  });

  it('ignores other codes', () => {
    expect(timeProblem('SCHEDULE_TIME_IN_PAST', {})).toBeNull();
  });
});

describe('metrics link', () => {
  it('flags a published job without a provider id', () => {
    expect(
      isMetricsLinkPending({
        status: 'published',
        providerPostId: null,
        lastErrorCode: 'metrics_link_pending',
      }),
    ).toBe(true);
    expect(
      isMetricsLinkPending({ status: 'published', providerPostId: 'p1', lastErrorCode: null }),
    ).toBe(false);
    expect(
      isMetricsLinkPending({ status: 'failed', providerPostId: null, lastErrorCode: 'x' }),
    ).toBe(false);
  });
});
