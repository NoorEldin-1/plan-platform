import { describe, expect, it } from 'vitest';
import { checkInBody, createKeyResultBody, createObjectiveBody } from './goals.schemas.js';

describe('goals schemas', () => {
  const ok = { title: 'Grow', periodStart: '2027-01-01', periodEnd: '2027-03-31' };
  it('accepts a minimal objective and rejects an inverted period', () => {
    expect(createObjectiveBody.safeParse(ok).success).toBe(true);
    expect(createObjectiveBody.safeParse({ ...ok, periodStart: '2027-04-01' }).success).toBe(false);
  });
  it('refuses unknown keys and impossible dates', () => {
    expect(createObjectiveBody.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(createObjectiveBody.safeParse({ ...ok, periodEnd: '2027-02-30' }).success).toBe(false);
  });
  it('defaults key result unit and start', () => {
    const r = createKeyResultBody.parse({ title: 'Leads', targetValue: 100 });
    expect(r.unit).toBe('number');
    expect(r.startValue).toBe(0);
  });
  it('check-in confidence defaults and is bounded', () => {
    expect(checkInBody.parse({ value: 5 }).confidence).toBe('on_track');
    expect(checkInBody.safeParse({ value: 5, confidence: 'great' }).success).toBe(false);
    expect(checkInBody.safeParse({ value: Infinity }).success).toBe(false);
  });
});
