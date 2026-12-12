import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpSavedViewsApi } from './saved-views';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpSavedViewsApi', () => {
  it('addresses views with encoded ids and the optimistic version', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpSavedViewsApi(t);
    await api.list('p/1');
    expect(request).toHaveBeenCalledWith('GET', '/projects/p%2F1/saved-views', undefined);
    const input = {
      name: 'Mine',
      kind: 'board' as const,
      filters: { status: 'todo' as const },
      shared: false,
    };
    await api.create('p1', input);
    expect(request).toHaveBeenCalledWith('POST', '/projects/p1/saved-views', input);
    await api.update('v1', 3, { name: 'New' });
    expect(request).toHaveBeenCalledWith('PATCH', '/saved-views/v1', {
      expectedVersion: 3,
      name: 'New',
    });
    await api.remove('v1', 4);
    expect(request).toHaveBeenCalledWith('DELETE', '/saved-views/v1?expectedVersion=4', undefined);
  });

  it('turns an error body into an OrgApiError with its code', async () => {
    const { t } = transport(409, { error: { code: 'SAVED_VIEW_NAME_TAKEN', message: 'taken' } });
    const err = await createHttpSavedViewsApi(t)
      .list('p1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'SAVED_VIEW_NAME_TAKEN' });
  });
});
