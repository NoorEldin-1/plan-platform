import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpDailyReportsApi } from './daily-reports';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpDailyReportsApi', () => {
  it('reads my report for a day and the team view', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpDailyReportsApi(t);
    await api.mine();
    await api.mine('2026-12-14');
    await api.team('2026-12-13');
    expect(request).toHaveBeenNthCalledWith(1, 'GET', '/daily-reports/mine', undefined);
    expect(request).toHaveBeenNthCalledWith(
      2,
      'GET',
      '/daily-reports/mine?date=2026-12-14',
      undefined,
    );
    expect(request).toHaveBeenNthCalledWith(
      3,
      'GET',
      '/daily-reports/team?date=2026-12-13',
      undefined,
    );
  });

  it('saves with PUT and sends the body as is', async () => {
    const { t, request } = transport(200, {});
    await createHttpDailyReportsApi(t).save({
      accomplished: 'x',
      submit: true,
      expectedVersion: 2,
    });
    expect(request).toHaveBeenCalledWith('PUT', '/daily-reports/mine', {
      accomplished: 'x',
      submit: true,
      expectedVersion: 2,
    });
  });

  it('turns an error body into OrgApiError', async () => {
    const { t } = transport(409, { error: { code: 'STALE_VERSION', message: 'old' } });
    await expect(createHttpDailyReportsApi(t).mine()).rejects.toMatchObject({
      status: 409,
      code: 'STALE_VERSION',
    });
    await expect(createHttpDailyReportsApi(t).mine()).rejects.toBeInstanceOf(OrgApiError);
  });
});
