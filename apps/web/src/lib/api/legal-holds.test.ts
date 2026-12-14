import { describe, expect, it, vi } from 'vitest';
import { createHttpLegalHoldsApi } from './legal-holds';
import type { OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpLegalHoldsApi', () => {
  it('lists by status and unwraps the items', async () => {
    const { t, request } = transport(200, { items: [{ id: 'h1' }] });
    expect(await createHttpLegalHoldsApi(t).list('active')).toEqual([{ id: 'h1' }]);
    expect(request).toHaveBeenLastCalledWith('GET', '/legal-holds?status=active');
  });

  it('places a hold and releases it with the version it saw and a reason', async () => {
    const { t, request } = transport(200, { id: 'h/1' });
    const api = createHttpLegalHoldsApi(t);
    await api.place({ scope: 'user', userId: 'u1', reason: 'case' });
    expect(request).toHaveBeenLastCalledWith('POST', '/legal-holds', {
      scope: 'user',
      userId: 'u1',
      reason: 'case',
    });
    await api.release('h/1', 3, 'closed');
    expect(request).toHaveBeenLastCalledWith('POST', '/legal-holds/h%2F1/release', {
      expectedVersion: 3,
      reason: 'closed',
    });
  });

  it('turns an API error into an OrgApiError with the code', async () => {
    const { t } = transport(409, { error: { code: 'LEGAL_HOLD_ALREADY_PLACED', message: 'x' } });
    await expect(
      createHttpLegalHoldsApi(t).place({ scope: 'project', projectId: 'p', reason: 'r' }),
    ).rejects.toMatchObject({ status: 409, code: 'LEGAL_HOLD_ALREADY_PLACED' });
  });
});
