import { describe, expect, it } from 'vitest';
import {
  firstOccurrence,
  localDateOf,
  localToUtc,
  nextOccurrence,
  occurrenceDate,
  recurrenceInput,
  recurrenceRule,
  type RecurrenceRule,
} from './recurrence.js';
import { createTaskTemplate, updateTaskTemplate } from './templates.js';

const rule = (over: Partial<RecurrenceRule> = {}): RecurrenceRule =>
  recurrenceRule.parse({ frequency: 'daily', time: '09:00', startsOn: '2027-01-01', ...over });

describe('recurrence rule', () => {
  it('validates the shape', () => {
    expect(
      recurrenceRule.safeParse({ frequency: 'daily', time: '9:00', startsOn: '2027-01-01' })
        .success,
    ).toBe(false);
    expect(
      recurrenceRule.safeParse({
        frequency: 'daily',
        time: '09:00',
        startsOn: '2027-01-01',
        weekdays: [1],
      }).success,
    ).toBe(false);
    expect(
      recurrenceRule.safeParse({
        frequency: 'weekly',
        time: '09:00',
        startsOn: '2027-01-02',
        endsOn: '2027-01-01',
      }).success,
    ).toBe(false);
    expect(rule().interval).toBe(1);
  });

  it('rejects an unknown time zone', () => {
    const r = { frequency: 'daily', time: '09:00', startsOn: '2027-01-01' };
    expect(recurrenceInput.safeParse({ rule: r, timeZone: 'Mars/Base' }).success).toBe(false);
    expect(recurrenceInput.parse({ rule: r, timeZone: 'Africa/Cairo' }).enabled).toBe(true);
  });
});

describe('localToUtc', () => {
  it('converts wall-clock time using the zone offset of that day', () => {
    expect(localToUtc('2027-01-15', '09:00', 'UTC').toISOString()).toBe('2027-01-15T09:00:00.000Z');
    expect(localToUtc('2027-01-15', '09:00', 'America/New_York').toISOString()).toBe(
      '2027-01-15T14:00:00.000Z',
    );
    expect(localToUtc('2027-07-15', '09:00', 'America/New_York').toISOString()).toBe(
      '2027-07-15T13:00:00.000Z',
    );
  });

  it('shifts a time skipped by a daylight-saving jump past the gap', () => {
    // 2027-03-14 02:30 does not exist in New York (clocks jump 02:00 -> 03:00).
    expect(localToUtc('2027-03-14', '02:30', 'America/New_York').toISOString()).toBe(
      '2027-03-14T07:30:00.000Z',
    );
  });

  it('takes the first of a repeated hour', () => {
    // 2027-11-07 01:30 happens twice in New York; the first is still daylight time (UTC-4).
    expect(localToUtc('2027-11-07', '01:30', 'America/New_York').toISOString()).toBe(
      '2027-11-07T05:30:00.000Z',
    );
  });

  it('reads the local date of an instant', () => {
    expect(localDateOf(new Date('2027-01-15T23:30:00Z'), 'Asia/Tokyo')).toBe('2027-01-16');
    expect(localDateOf(new Date('2027-01-15T23:30:00Z'), 'America/New_York')).toBe('2027-01-15');
  });
});

describe('nextOccurrence', () => {
  it('walks a daily rule and reports the local date as the key', () => {
    const a = nextOccurrence(rule(), 'UTC', new Date('2027-01-01T08:00:00Z'))!;
    expect(a.at.toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(a.key).toBe('2027-01-01');
    const b = nextOccurrence(rule(), 'UTC', a.at)!;
    expect(b.key).toBe('2027-01-02');
  });

  it('is strictly after the instant given, and firstOccurrence is inclusive', () => {
    const at = new Date('2027-01-01T09:00:00Z');
    expect(nextOccurrence(rule(), 'UTC', at)!.key).toBe('2027-01-02');
    expect(firstOccurrence(rule(), 'UTC', at)!.key).toBe('2027-01-01');
  });

  it('does not fire before the start date', () => {
    expect(
      nextOccurrence(rule({ startsOn: '2027-03-01' }), 'UTC', new Date('2027-01-01T00:00:00Z'))!
        .key,
    ).toBe('2027-03-01');
  });

  it('honours the interval', () => {
    const r = rule({ interval: 3 });
    const keys: string[] = [];
    let at = new Date('2026-12-31T00:00:00Z');
    for (let i = 0; i < 3; i++) {
      const n = nextOccurrence(r, 'UTC', at)!;
      keys.push(n.key);
      at = n.at;
    }
    expect(keys).toEqual(['2027-01-01', '2027-01-04', '2027-01-07']);
  });

  it('handles weekly rules on chosen weekdays and week intervals', () => {
    // 2027-01-04 is a Monday.
    const r = rule({ frequency: 'weekly', weekdays: [1, 3], startsOn: '2027-01-04', interval: 2 });
    const keys: string[] = [];
    let at = new Date('2027-01-03T00:00:00Z');
    for (let i = 0; i < 4; i++) {
      const n = nextOccurrence(r, 'UTC', at)!;
      keys.push(n.key);
      at = n.at;
    }
    expect(keys).toEqual(['2027-01-04', '2027-01-06', '2027-01-18', '2027-01-20']);
  });

  it('defaults a weekly rule to the weekday of its start date', () => {
    const r = rule({ frequency: 'weekly', startsOn: '2027-01-05' }); // Tuesday
    expect(nextOccurrence(r, 'UTC', new Date('2027-01-05T10:00:00Z'))!.key).toBe('2027-01-12');
  });

  it('clamps a monthly rule to the last day of short months', () => {
    const r = rule({ frequency: 'monthly', monthDay: 31, startsOn: '2027-01-31' });
    const keys: string[] = [];
    let at = new Date('2027-01-01T00:00:00Z');
    for (let i = 0; i < 4; i++) {
      const n = nextOccurrence(r, 'UTC', at)!;
      keys.push(n.key);
      at = n.at;
    }
    expect(keys).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('supports monthly intervals', () => {
    const r = rule({ frequency: 'monthly', interval: 2, startsOn: '2027-01-15' });
    const a = nextOccurrence(r, 'UTC', new Date('2027-01-16T00:00:00Z'))!;
    expect(a.key).toBe('2027-03-15');
  });

  it('stops after the end date', () => {
    const r = rule({ endsOn: '2027-01-02' });
    expect(nextOccurrence(r, 'UTC', new Date('2027-01-02T09:00:00Z'))).toBeNull();
    expect(nextOccurrence(r, 'UTC', new Date('2027-01-01T09:00:00Z'))!.key).toBe('2027-01-02');
  });

  it('keeps the local wall-clock time across a daylight-saving change', () => {
    const r = rule({ startsOn: '2027-03-12' });
    const a = nextOccurrence(r, 'America/New_York', new Date('2027-03-12T14:00:00Z'))!;
    expect(a.key).toBe('2027-03-13');
    expect(a.at.toISOString()).toBe('2027-03-13T14:00:00.000Z'); // EST
    const b = nextOccurrence(r, 'America/New_York', a.at)!;
    expect(b.key).toBe('2027-03-14');
    expect(b.at.toISOString()).toBe('2027-03-14T13:00:00.000Z'); // EDT
  });

  it('finds an occurrence that is still ahead on the local date of a zone ahead of UTC', () => {
    // 22:30Z is already 01:30 next day in Cairo (+3 in summer 2027); the 09:00 slot of that day is ahead.
    const n = nextOccurrence(rule(), 'Africa/Cairo', new Date('2027-07-01T22:30:00Z'))!;
    expect(n.key).toBe('2027-07-02');
  });
});

describe('occurrenceDate', () => {
  it('adds an offset to an occurrence key', () => {
    expect(occurrenceDate('2027-01-30', 3)).toBe('2027-02-02');
    expect(occurrenceDate('2027-01-30')).toBe('2027-01-30');
  });
});

describe('task template bodies', () => {
  const blueprint = { title: 'Weekly report' };
  it('applies blueprint defaults', () => {
    const t = createTaskTemplate.parse({ name: 'Report', blueprint });
    expect(t.blueprint.status).toBe('backlog');
    expect(t.blueprint.priority).toBe('normal');
    expect(t.recurrence).toBeUndefined();
  });

  it('rejects unknown fields and a blank name', () => {
    expect(createTaskTemplate.safeParse({ name: ' ', blueprint }).success).toBe(false);
    expect(
      createTaskTemplate.safeParse({ name: 'x', blueprint: { ...blueprint, foo: 1 } }).success,
    ).toBe(false);
  });

  it('allows clearing the recurrence on update but needs a change', () => {
    expect(
      updateTaskTemplate.parse({ recurrence: null, expectedVersion: 1 }).recurrence,
    ).toBeNull();
    expect(updateTaskTemplate.safeParse({ expectedVersion: 1 }).success).toBe(false);
  });
});
