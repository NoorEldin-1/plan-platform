import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpStudioApi } from './studio';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpStudioApi', () => {
  it('lists brands and campaigns with only the filters that are set', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpStudioApi(t);
    await api.listBrands();
    expect(request).toHaveBeenLastCalledWith('GET', '/brands', undefined);
    await api.listBrands({ status: 'all', q: 'a b' });
    expect(request).toHaveBeenLastCalledWith('GET', '/brands?status=all&q=a+b', undefined);
    await api.listCampaigns({ brandId: 'b/1', status: 'all' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/campaigns?brandId=b%2F1&status=all',
      undefined,
    );
  });

  it('creates and updates with the optimistic version and encoded ids', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpStudioApi(t);
    await api.createBrand({ name: 'A', timezone: 'UTC' });
    expect(request).toHaveBeenLastCalledWith('POST', '/brands', { name: 'A', timezone: 'UTC' });
    await api.updateBrand('x/1', 3, { status: 'archived' });
    expect(request).toHaveBeenLastCalledWith('PATCH', '/brands/x%2F1', {
      expectedVersion: 3,
      status: 'archived',
    });
    await api.updateCampaign('c1', 2, { name: 'N' });
    expect(request).toHaveBeenLastCalledWith('PATCH', '/campaigns/c1', {
      expectedVersion: 2,
      name: 'N',
    });
  });

  it('turns an error body into an OrgApiError with its code', async () => {
    const { t } = transport(409, { error: { code: 'BRAND_NAME_TAKEN', message: 'taken' } });
    const err = await createHttpStudioApi(t)
      .createBrand({ name: 'A', timezone: 'UTC' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'BRAND_NAME_TAKEN' });
  });
});
