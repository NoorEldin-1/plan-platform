import { describe, expect, it } from 'vitest';
import { createPlanPostBody, planPostQuery } from './schemas.js';

const ok = (extra: object) =>
  createPlanPostBody.safeParse({ plannedDate: '2026-12-28', ...extra }).success;

describe('content plan schemas', () => {
  it('accepts only http links', () => {
    expect(ok({ designUrl: 'https://example.com/a' })).toBe(true);
    expect(ok({ designUrl: 'javascript:alert(1)' })).toBe(false);
    expect(ok({ designUrl: 'ftp://example.com/a' })).toBe(false);
  });
  it('accepts only real times and dates', () => {
    expect(ok({ plannedTime: '23:59' })).toBe(true);
    expect(ok({ plannedTime: '24:00' })).toBe(false);
    expect(ok({ plannedDate: '2026-02-30' })).toBe(false);
  });
  it('refuses the same platform twice', () => {
    expect(ok({ channels: [{ channel: 'x' }, { channel: 'facebook' }] })).toBe(true);
    expect(ok({ channels: [{ channel: 'x' }, { channel: 'x' }] })).toBe(false);
  });
  it('checks the month and defaults the scope', () => {
    expect(planPostQuery.safeParse({ month: '2026-13' }).success).toBe(false);
    expect(planPostQuery.parse({}).scope).toBe('all');
  });
});
