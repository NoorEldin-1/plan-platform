import { describe, expect, it } from 'vitest';
import {
  EDITABLE_STATUSES,
  exportQuery,
  periodDateParam,
  settingsBody,
  reopenBody,
  submitBody,
} from './timesheets.schemas.js';

describe('timesheet schemas', () => {
  it('the period parameter is any calendar date', () => {
    expect(periodDateParam.safeParse('2026-12-08').success).toBe(true);
    expect(periodDateParam.safeParse('2026-13-08').success).toBe(false);
    expect(periodDateParam.safeParse('nope').success).toBe(false);
  });

  it('the setting is weekly or monthly', () => {
    expect(settingsBody.safeParse({ period: 'monthly' }).success).toBe(true);
    expect(settingsBody.safeParse({ period: 'daily' }).success).toBe(false);
    expect(settingsBody.safeParse({}).success).toBe(false);
  });

  it('a correction needs a reason of at least three characters', () => {
    expect(reopenBody.safeParse({ reason: 'ab' }).success).toBe(false);
    expect(reopenBody.safeParse({ reason: 'fix hours', expectedVersion: 3 }).success).toBe(true);
    expect(reopenBody.safeParse({ reason: 'fix hours', extra: 1 }).success).toBe(false);
  });

  it('submit and export reject unknown fields and incomplete ranges', () => {
    expect(submitBody.safeParse({ templateKey: 'k' }).success).toBe(true);
    expect(submitBody.safeParse({ nope: 1 }).success).toBe(false);
    expect(exportQuery.safeParse({ from: '2026-12-07' }).success).toBe(false);
    expect(exportQuery.safeParse({ from: '2026-12-07', to: '2026-12-13' }).success).toBe(true);
  });

  it('only unlocked states are editable', () => {
    expect(EDITABLE_STATUSES).not.toContain('submitted');
    expect(EDITABLE_STATUSES).not.toContain('approved');
    expect(EDITABLE_STATUSES).toContain('reopened');
  });
});
