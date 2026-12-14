import { describe, expect, it, vi } from 'vitest';
import type { OrgTransport } from './org';
import { createHttpStudioInboxApi, syncReason } from './studio-inbox';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpStudioInboxApi', () => {
  it('lists with only the set filters and unwraps the sync states', async () => {
    const { t, request } = transport(200, { items: [], total: 0, hasMore: false });
    const api = createHttpStudioInboxApi(t);
    await api.list({ status: 'done', accountId: 'a1', limit: 10 });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/studio/inbox?status=done&accountId=a1&limit=10',
      undefined,
    );
    const s = transport(200, { items: [{ socialAccountId: 'a1' }] });
    expect(await createHttpStudioInboxApi(s.t).sync()).toEqual([{ socialAccountId: 'a1' }]);
    expect(s.request).toHaveBeenLastCalledWith('GET', '/studio/inbox/sync', undefined);
  });

  it('patches an item with its expected version', async () => {
    const { t, request } = transport(200, { id: 'i/1' });
    await createHttpStudioInboxApi(t).update('i/1', 3, {
      status: 'done',
      assigneeMembershipId: null,
    });
    expect(request).toHaveBeenLastCalledWith('PATCH', '/studio/inbox/i%2F1', {
      expectedVersion: 3,
      status: 'done',
      assigneeMembershipId: null,
    });
  });

  it('turns an API error into an OrgApiError', async () => {
    const { t } = transport(404, { error: { code: 'FEATURE_DISABLED', message: 'off' } });
    await expect(createHttpStudioInboxApi(t).list()).rejects.toMatchObject({
      status: 404,
      code: 'FEATURE_DISABLED',
    });
  });
});

describe('syncReason', () => {
  it('maps every poll outcome to a reason with a translation', () => {
    expect(syncReason(undefined)).toBe('pending');
    expect(syncReason({ lastStatus: 'ok', lastErrorCode: null })).toBe('ok');
    expect(
      syncReason({ lastStatus: 'skipped_capability', lastErrorCode: 'feature_disabled' }),
    ).toBe('featureOff');
    expect(
      syncReason({ lastStatus: 'skipped_capability', lastErrorCode: 'inbox_not_verified' }),
    ).toBe('notVerified');
    expect(syncReason({ lastStatus: 'reauthorization_required', lastErrorCode: 'revoked' })).toBe(
      'reauthorize',
    );
    expect(syncReason({ lastStatus: 'rate_limited', lastErrorCode: 'rate_limited' })).toBe(
      'rateLimited',
    );
    expect(syncReason({ lastStatus: 'skipped_no_adapter', lastErrorCode: null })).toBe(
      'notConfigured',
    );
    expect(syncReason({ lastStatus: 'skipped_not_connected', lastErrorCode: null })).toBe(
      'disconnected',
    );
    expect(syncReason({ lastStatus: 'transient', lastErrorCode: 'transient' })).toBe('failed');
  });
});
