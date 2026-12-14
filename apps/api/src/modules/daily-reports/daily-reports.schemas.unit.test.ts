import { describe, expect, it } from 'vitest';
import { dayQuery, saveReportBody } from './daily-reports.schemas.js';

describe('daily report schemas', () => {
  it('accepts a minimal draft and trims the text', () => {
    const parsed = saveReportBody.parse({ accomplished: '  did things ', submit: false });
    expect(parsed).toMatchObject({ accomplished: 'did things', hasBlocker: false, submit: false });
  });

  it('refuses unknown fields, malformed dates and out of range minutes', () => {
    expect(saveReportBody.safeParse({ accomplished: 'x', submit: true, extra: 1 }).success).toBe(
      false,
    );
    expect(
      saveReportBody.safeParse({ accomplished: 'x', submit: true, date: '2026-13-40' }).success,
    ).toBe(false);
    expect(
      saveReportBody.safeParse({ accomplished: 'x', submit: true, minutesLogged: 1441 }).success,
    ).toBe(false);
    expect(saveReportBody.safeParse({ accomplished: 'x' }).success).toBe(false);
  });

  it('validates the day filter', () => {
    expect(dayQuery.safeParse({ date: '2026-12-14' }).success).toBe(true);
    expect(dayQuery.safeParse({ date: 'today' }).success).toBe(false);
    expect(dayQuery.safeParse({ nope: '1' }).success).toBe(false);
  });
});
