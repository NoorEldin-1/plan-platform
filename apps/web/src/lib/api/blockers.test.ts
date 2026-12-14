import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpBlockersApi } from './blockers';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpBlockersApi', () => {
  it('flags a blocker with POST on the task and sends the body as is', async () => {
    const { t, request } = transport(200, {});
    await createHttpBlockersApi(t).flag('t-1', {
      expectedVersion: 3,
      reason: 'Waiting',
      impact: 'high',
    });
    expect(request).toHaveBeenCalledWith('POST', '/tasks/t-1/blockers', {
      expectedVersion: 3,
      reason: 'Waiting',
      impact: 'high',
    });
  });

  it('lists the caller scope', async () => {
    const { t, request } = transport(200, { items: [], truncated: false });
    const api = createHttpBlockersApi(t);
    await api.list('mine');
    await api.list('team', 20);
    expect(request).toHaveBeenNthCalledWith(1, 'GET', '/blockers?scope=mine', undefined);
    expect(request).toHaveBeenNthCalledWith(2, 'GET', '/blockers?scope=team&limit=20', undefined);
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const { t } = transport(409, { error: { code: 'STALE_VERSION', message: 'old' } });
    await expect(
      createHttpBlockersApi(t).flag('t', { expectedVersion: 1, reason: 'x', impact: 'low' }),
    ).rejects.toMatchObject({ status: 409, code: 'STALE_VERSION' } satisfies Partial<OrgApiError>);
  });
});
