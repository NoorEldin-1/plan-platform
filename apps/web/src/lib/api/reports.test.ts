import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpReportsApi, isReportType, REPORT_TYPES } from './reports';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpReportsApi', () => {
  it('runs a report with only the filters that are set', async () => {
    const { t, request } = transport(200, {});
    await createHttpReportsApi(t).run({
      type: 'budget_variance',
      from: '2026-03-01',
      projectId: '',
    });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/reports/run?type=budget_variance&from=2026-03-01',
    );
  });

  it('requests a CSV export with the same filters', async () => {
    const { t, request } = transport(202, {});
    await createHttpReportsApi(t).createExport({ type: 'task_throughput', granularity: 'week' });
    expect(request).toHaveBeenLastCalledWith('POST', '/reports/exports', {
      type: 'task_throughput',
      granularity: 'week',
      format: 'csv',
    });
  });

  it('encodes ids and sends schedule pauses as a PATCH', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpReportsApi(t);
    await api.download('a/b');
    expect(request).toHaveBeenLastCalledWith('GET', '/reports/exports/a%2Fb/download');
    await api.setScheduleActive('s1', false);
    expect(request).toHaveBeenLastCalledWith('PATCH', '/reports/schedules/s1', { active: false });
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const { t } = transport(403, { error: { code: 'EXPORT_ACCESS_REVOKED', message: 'No' } });
    const err = await createHttpReportsApi(t)
      .download('x')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 403, code: 'EXPORT_ACCESS_REVOKED' });
  });

  it('knows the report types', () => {
    expect(REPORT_TYPES.every(isReportType)).toBe(true);
    expect(isReportType('nope')).toBe(false);
  });
});
