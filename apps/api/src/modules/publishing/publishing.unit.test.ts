import { describe, expect, it } from 'vitest';
import { localTimeOf, offsetLabel, resolveLocalTime } from './schedule-time.js';
import { jobIdempotencyKey, sanitizeMessage } from './publishing.rules.js';

// Daylight-saving behaviour of publication times. Zone rules used (tzdata):
//  - America/New_York: 2026-03-08 02:00 -> 03:00 (EST -5 -> EDT -4); 2026-11-01 02:00 -> 01:00 (EDT -> EST)
//  - Europe/London:    2026-03-29 01:00 -> 02:00 (GMT -> BST);       2026-10-25 02:00 -> 01:00
//  - Australia/Lord_Howe: half-hour DST shift (2026-04-05 02:00 -> 01:30)
//  - Africa/Cairo: summer time in 2026 (last Friday of April 00:00 -> 01:00)
describe('resolveLocalTime: ordinary times', () => {
  it('maps a wall time to exactly one UTC instant and records the offset', () => {
    expect(resolveLocalTime('2026-07-01T09:00', 'America/New_York')).toEqual({
      kind: 'ok',
      utc: new Date('2026-07-01T13:00:00Z'),
      offsetMinutes: -240,
    });
    expect(resolveLocalTime('2026-01-15T09:00', 'America/New_York')).toEqual({
      kind: 'ok',
      utc: new Date('2026-01-15T14:00:00Z'),
      offsetMinutes: -300,
    });
    expect(resolveLocalTime('2026-12-31T23:59', 'UTC')).toEqual({
      kind: 'ok',
      utc: new Date('2026-12-31T23:59:00Z'),
      offsetMinutes: 0,
    });
  });

  it('a disambiguation given for an unambiguous time is ignored', () => {
    expect(resolveLocalTime('2026-07-01T09:00', 'Europe/London', 'later')).toMatchObject({
      kind: 'ok',
      utc: new Date('2026-07-01T08:00:00Z'),
    });
  });

  it('round-trips through localTimeOf', () => {
    const r = resolveLocalTime('2026-05-20T18:45', 'Asia/Kolkata');
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') {
      expect(r.offsetMinutes).toBe(330);
      expect(localTimeOf(r.utc, 'Asia/Kolkata')).toBe('2026-05-20T18:45');
    }
  });
});

describe('resolveLocalTime: nonexistent times (spring forward) are rejected', () => {
  it.each([
    ['2026-03-08T02:00', 'America/New_York', '2026-03-08T03:00'],
    ['2026-03-08T02:30', 'America/New_York', '2026-03-08T03:00'],
    ['2026-03-08T02:59', 'America/New_York', '2026-03-08T03:00'],
    ['2026-03-29T01:30', 'Europe/London', '2026-03-29T02:00'],
  ])('%s in %s does not exist (next valid %s)', (local, zone, next) => {
    expect(resolveLocalTime(local, zone)).toEqual({
      kind: 'nonexistent',
      nextValidLocalTime: next,
    });
    // a disambiguation does not make a nonexistent time valid
    expect(resolveLocalTime(local, zone, 'earlier').kind).toBe('nonexistent');
  });

  it('the minutes right around the gap are valid', () => {
    expect(resolveLocalTime('2026-03-08T01:59', 'America/New_York')).toMatchObject({
      kind: 'ok',
      utc: new Date('2026-03-08T06:59:00Z'),
      offsetMinutes: -300,
    });
    expect(resolveLocalTime('2026-03-08T03:00', 'America/New_York')).toMatchObject({
      kind: 'ok',
      utc: new Date('2026-03-08T07:00:00Z'),
      offsetMinutes: -240,
    });
  });
});

describe('resolveLocalTime: ambiguous times (fall back) need an explicit choice', () => {
  it('lists both occurrences with their offsets when no choice is given', () => {
    expect(resolveLocalTime('2026-11-01T01:30', 'America/New_York')).toEqual({
      kind: 'ambiguous',
      earlier: { utc: new Date('2026-11-01T05:30:00Z'), offsetMinutes: -240 },
      later: { utc: new Date('2026-11-01T06:30:00Z'), offsetMinutes: -300 },
    });
  });

  it('earlier = the first occurrence (summer offset), later = the second (winter offset)', () => {
    expect(resolveLocalTime('2026-11-01T01:30', 'America/New_York', 'earlier')).toEqual({
      kind: 'ok',
      utc: new Date('2026-11-01T05:30:00Z'),
      offsetMinutes: -240,
    });
    expect(resolveLocalTime('2026-11-01T01:30', 'America/New_York', 'later')).toEqual({
      kind: 'ok',
      utc: new Date('2026-11-01T06:30:00Z'),
      offsetMinutes: -300,
    });
    expect(resolveLocalTime('2026-10-25T01:15', 'Europe/London', 'later')).toEqual({
      kind: 'ok',
      utc: new Date('2026-10-25T01:15:00Z'),
      offsetMinutes: 0,
    });
  });

  it('the boundaries: 01:00 is ambiguous, 02:00 is not (the repeated hour is [01:00, 02:00))', () => {
    expect(resolveLocalTime('2026-11-01T01:00', 'America/New_York').kind).toBe('ambiguous');
    expect(resolveLocalTime('2026-11-01T00:59', 'America/New_York').kind).toBe('ok');
    expect(resolveLocalTime('2026-11-01T02:00', 'America/New_York')).toMatchObject({
      kind: 'ok',
      utc: new Date('2026-11-01T07:00:00Z'),
    });
  });

  it('half-hour shifts (Lord Howe) are handled the same way', () => {
    const r = resolveLocalTime('2026-04-05T01:45', 'Australia/Lord_Howe');
    expect(r.kind).toBe('ambiguous');
    if (r.kind === 'ambiguous') {
      expect(r.later.utc.getTime() - r.earlier.utc.getTime()).toBe(30 * 60_000);
    }
  });
});

describe('resolveLocalTime: invalid input', () => {
  it.each([
    ['2026-02-30T10:00', 'UTC', 'date'],
    ['2026-13-01T10:00', 'UTC', 'date'],
    ['2026-01-01T24:00', 'UTC', 'format'],
    ['2026-01-01 10:00', 'UTC', 'format'],
    ['2026-01-01T10:00:00', 'UTC', 'format'],
    ['2026-01-01T10:00', 'Mars/Olympus', 'zone'],
  ])('%s in %s is invalid (%s)', (local, zone, reason) => {
    expect(resolveLocalTime(local, zone)).toEqual({ kind: 'invalid', reason });
  });
});

describe('helpers', () => {
  it('offsetLabel', () => {
    expect(offsetLabel(120)).toBe('+02:00');
    expect(offsetLabel(-300)).toBe('-05:00');
    expect(offsetLabel(330)).toBe('+05:30');
    expect(offsetLabel(0)).toBe('+00:00');
  });

  it('job idempotency keys are stable per job and retry generation', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(jobIdempotencyKey(id, 0)).toBe(`pj:${id}:0`);
    expect(jobIdempotencyKey(id, 2)).toBe(`pj:${id}:2`);
  });

  it('sanitizeMessage strips secrets, control characters and caps the length', () => {
    expect(sanitizeMessage('Bearer abc.def-123 failed')).toBe('Bearer [redacted] failed');
    expect(sanitizeMessage('token=s3cr3t&x=1')).toBe('token=[redacted]&x=1');
    expect(sanitizeMessage('a\u0000b\nc')).toBe('a b c');
    expect(sanitizeMessage('x'.repeat(900))?.length).toBe(500);
    expect(sanitizeMessage(undefined)).toBeNull();
  });
});
