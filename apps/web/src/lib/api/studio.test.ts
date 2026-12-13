import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpStudioApi, needsReconnect } from './studio';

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
    await api.listBrands({ limit: 12, cursor: 'abc' });
    expect(request).toHaveBeenLastCalledWith('GET', '/brands?limit=12&cursor=abc', undefined);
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

  it('reads a brand and manages its members and accounts', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpStudioApi(t);
    await api.getBrand('b/1');
    expect(request).toHaveBeenLastCalledWith('GET', '/brands/b%2F1', undefined);
    await api.addBrandMember('b1', 'm1');
    expect(request).toHaveBeenLastCalledWith('POST', '/brands/b1/members', { membershipId: 'm1' });
    await api.removeBrandMember('b1', 'm1');
    expect(request).toHaveBeenLastCalledWith('DELETE', '/brands/b1/members/m1', undefined);
    await api.assignBrandAccount('b1', 'a1');
    expect(request).toHaveBeenLastCalledWith('POST', '/brands/b1/accounts', {
      socialAccountId: 'a1',
    });
    await api.unassignBrandAccount('b1', 'a1');
    expect(request).toHaveBeenLastCalledWith('DELETE', '/brands/b1/accounts/a1', undefined);
    await api.getCampaign('c1');
    expect(request).toHaveBeenLastCalledWith('GET', '/campaigns/c1', undefined);
  });
});

describe('listJobs', () => {
  it('asks for the soonest scheduled jobs with order and runFrom', async () => {
    const { t, request } = transport(200, { items: [], total: 0 });
    await createHttpStudioApi(t).listJobs({
      status: 'scheduled',
      order: 'run_at',
      runFrom: '2031-01-01T00:00:00.000Z',
      limit: 200,
    });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/publishing/jobs?status=scheduled&order=run_at&runFrom=2031-01-01T00%3A00%3A00.000Z&limit=200',
      undefined,
    );
  });
});

describe('needsReconnect', () => {
  it('is true only for the exact codes the publishing runner writes', () => {
    expect(needsReconnect({ lastErrorCode: 'revoked' })).toBe(true);
    expect(needsReconnect({ lastErrorCode: 'reauthorization_required' })).toBe(true);
    for (const code of ['permission_denied_content', 'token_budget', 'auth_revoked', null]) {
      expect(needsReconnect({ lastErrorCode: code })).toBe(false);
    }
  });
});
