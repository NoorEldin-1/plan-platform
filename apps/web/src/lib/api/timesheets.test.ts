import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpTimesheetsApi, shiftWeek, weekStartOf } from './timesheets';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpTimesheetsApi', () => {
  it('addresses periods, submit, withdraw, review and reopen', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTimesheetsApi(t);
    await api.period('2026-12-07');
    expect(request).toHaveBeenCalledWith('GET', '/timesheets/period/2026-12-07', undefined);
    await api.submit('2026-12-07', 'k');
    expect(request).toHaveBeenCalledWith('POST', '/timesheets/period/2026-12-07/submit', {
      templateKey: 'k',
    });
    await api.withdraw('a/b');
    expect(request).toHaveBeenCalledWith('POST', '/timesheets/a%2Fb/withdraw', {});
    await api.review({ status: 'approved' });
    expect(request).toHaveBeenCalledWith('GET', '/timesheets?status=approved', undefined);
    await api.reopen('t1', 'fix hours', 4);
    expect(request).toHaveBeenCalledWith('POST', '/timesheets/t1/reopen', {
      reason: 'fix hours',
      expectedVersion: 4,
    });
  });

  it('turns an error body into OrgApiError', async () => {
    const { t } = transport(409, { error: { code: 'TIMESHEET_PERIOD_LOCKED', message: 'locked' } });
    await expect(createHttpTimesheetsApi(t).period('2026-12-07')).rejects.toMatchObject({
      status: 409,
      code: 'TIMESHEET_PERIOD_LOCKED',
    });
    expect(OrgApiError).toBeDefined();
  });
});

describe('week helpers', () => {
  it('finds the Monday and shifts by weeks', () => {
    expect(weekStartOf('2026-12-13')).toBe('2026-12-07');
    expect(weekStartOf('2026-12-07')).toBe('2026-12-07');
    expect(shiftWeek('2026-12-07', -1)).toBe('2026-11-30');
    expect(shiftWeek('2026-12-07', 2)).toBe('2026-12-21');
  });
});
