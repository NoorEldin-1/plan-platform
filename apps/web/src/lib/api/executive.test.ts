import { describe, expect, it, vi } from 'vitest';
import { createHttpExecutiveApi, DRILLDOWN_METRICS, isDrilldownMetric } from './executive';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpExecutiveApi', () => {
  it('requests the dashboard with only the filters that are set', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpExecutiveApi(t);
    await api.get();
    expect(request).toHaveBeenLastCalledWith('GET', '/dashboards/executive');
    await api.get({ from: '2026-12-01', to: '2026-12-12', departmentId: '', projectId: 'p1' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/dashboards/executive?from=2026-12-01&to=2026-12-12&projectId=p1',
    );
  });

  it('requests a drill-down by metric with an encoded name and a limit', async () => {
    const { t, request } = transport(200, {});
    await createHttpExecutiveApi(t).drilldown('overdue-tasks', { limit: 100 });
    expect(request).toHaveBeenCalledWith(
      'GET',
      '/dashboards/executive/drilldown/overdue-tasks?limit=100',
    );
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const { t } = transport(403, { error: { code: 'FORBIDDEN', message: 'Access denied' } });
    const err = await createHttpExecutiveApi(t)
      .get()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('knows the drill-down metrics', () => {
    for (const m of DRILLDOWN_METRICS) expect(isDrilldownMetric(m)).toBe(true);
    expect(isDrilldownMetric('nope')).toBe(false);
  });
});
