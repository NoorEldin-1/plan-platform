import { describe, expect, it } from 'vitest';
import { createFormat } from './format';

describe('createFormat (en)', () => {
  const f = createFormat('en');

  it('formats numbers, money and percent with Latin digits', () => {
    expect(f.num(1234567)).toBe('1,234,567');
    expect(f.money(1200.5, 'USD')).toBe('$1,200.50');
    expect(f.pct(0.68)).toBe('68%');
  });

  it('formats dates in UTC regardless of host zone', () => {
    expect(f.date('2026-12-10T23:30:00Z')).toBe('Dec 10');
    expect(f.dateLong('2026-12-10T00:00:00Z')).toBe('Dec 10, 2026');
    expect(f.date('2026-12-10', { weekday: 'long', month: 'long', day: 'numeric' })).toBe(
      'Thursday, December 10',
    );
  });

  it('formats time in a given zone', () => {
    expect(f.time('2026-12-10T09:30:00Z', 'UTC')).toMatch(/09:30/);
    expect(f.time('2026-12-10T09:30:00Z', 'Africa/Cairo')).toMatch(/11:30/);
  });

  it('formats relative time against a fixed clock', () => {
    const now = new Date('2026-12-10T09:30:00Z');
    expect(f.rel('2026-12-11T09:30:00Z', now)).toBe('tomorrow');
    expect(f.rel('2026-12-07T09:30:00Z', now)).toBe('3 days ago');
    expect(f.rel('2026-12-10T12:30:00Z', now)).toBe('in 3 hours');
    expect(f.rel('2026-12-10T09:25:00Z', now)).toBe('5 minutes ago');
  });

  it('formats minutes', () => {
    expect(f.mins(150)).toBe('2h 30m');
    expect(f.mins(59)).toBe('0h 59m');
  });
});

describe('createFormat (ar)', () => {
  const f = createFormat('ar');

  it('uses Arabic-Indic digits like the reference (ar-EG)', () => {
    expect(f.num(1234)).toBe('١٬٢٣٤');
    expect(f.pct(0.5)).toBe('٥٠٪؜');
    expect(f.intlLocale).toBe('ar-EG');
  });

  it('formats Arabic dates', () => {
    expect(f.dateLong('2026-12-10T00:00:00Z')).toBe('١٠‏/١٢‏/٢٠٢٦');
  });

  it('formats minutes in Arabic', () => {
    expect(f.mins(150)).toBe('٢س ٣٠د');
  });

  it('formats relative time in Arabic', () => {
    expect(f.rel('2026-12-11T09:30:00Z', new Date('2026-12-10T09:30:00Z'))).toBe('غدًا');
  });
});
