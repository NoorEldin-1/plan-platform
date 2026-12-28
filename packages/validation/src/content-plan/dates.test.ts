import { describe, expect, it } from 'vitest';
import { detectDateOrder, parseDateCell, parseTimeCell } from './dates.js';

describe('spreadsheet dates and times', () => {
  it.each([
    ['2026-03-29', 'dmy', '2026-03-29'],
    ['29/3/2026', 'dmy', '2026-03-29'],
    ['3/29/2026', 'mdy', '2026-03-29'],
    ['٢٩/٠٣/٢٠٢٦', 'dmy', '2026-03-29'],
    ['29.03.26', 'dmy', '2026-03-29'],
    ['31/02/2026', 'dmy', null],
    ['', 'dmy', null],
    ['قريبًا', 'dmy', null],
  ] as const)('%s (%s) -> %s', (cell, order, out) => expect(parseDateCell(cell, order)).toBe(out));
  it('reads real Excel dates without a day shift', () => {
    expect(parseDateCell(new Date(Date.UTC(2026, 2, 29)), 'dmy')).toBe('2026-03-29');
  });
  it('tells day-first from month-first, or says it cannot', () => {
    expect(detectDateOrder(['01/02/2026', '29/03/2026'])).toBe('dmy');
    expect(detectDateOrder(['01/02/2026', '03/29/2026'])).toBe('mdy');
    expect(detectDateOrder(['01/02/2026', '03/04/2026'])).toBe('ambiguous');
    expect(detectDateOrder(['2026-03-29'])).toBe('dmy');
  });
  it.each([
    ['21:00', '21:00'],
    ['9:05', '09:05'],
    ['9 PM', '21:00'],
    ['9:30 م', '21:30'],
    ['12:00 AM', '00:00'],
    ['21:00:00', '21:00'],
    [0.875, '21:00'],
    ['25:00', null],
  ])('%s -> %s', (c, out) => expect(parseTimeCell(c)).toBe(out));
});
