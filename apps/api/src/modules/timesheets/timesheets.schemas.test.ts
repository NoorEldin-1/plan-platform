import { describe, expect, it } from 'vitest';
import {
  EDITABLE_STATUSES,
  exportQuery,
  isMonday,
  periodStartParam,
  reopenBody,
  submitBody,
} from './timesheets.schemas.js';

describe('timesheet schemas', () => {
  it('periods start on a Monday', () => {
    expect(isMonday('2026-12-07')).toBe(true);
    expect(isMonday('2026-12-08')).toBe(false);
    expect(periodStartParam.safeParse('2026-12-07').success).toBe(true);
    expect(periodStartParam.safeParse('2026-12-13').success).toBe(false);
    expect(periodStartParam.safeParse('nope').success).toBe(false);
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
