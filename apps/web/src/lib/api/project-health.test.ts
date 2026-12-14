import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpProjectHealthApi } from './project-health';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpProjectHealthApi', () => {
  it('reads the health of a project', async () => {
    const { t, request } = transport(200, { effective: 'on_track' });
    await createHttpProjectHealthApi(t).getHealth('p/1');
    expect(request).toHaveBeenCalledWith('GET', '/projects/p%2F1/health', undefined);
  });

  it('sends the override with its reason and the version, and resets by version', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpProjectHealthApi(t);
    const body = { value: 'at_risk' as const, reason: 'Vendor late', expectedVersion: 4 };
    await api.setOverride('p1', body);
    expect(request).toHaveBeenCalledWith('PUT', '/projects/p1/health/override', body);
    await api.resetOverride('p1', 5);
    expect(request).toHaveBeenCalledWith(
      'DELETE',
      '/projects/p1/health/override?expectedVersion=5',
      undefined,
    );
  });

  it('turns an error body into an OrgApiError', async () => {
    const { t } = transport(409, { error: { code: 'STALE_VERSION', message: 'old' } });
    const e = await createHttpProjectHealthApi(t)
      .resetOverride('p1', 1)
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({ status: 409, code: 'STALE_VERSION' });
  });
});
