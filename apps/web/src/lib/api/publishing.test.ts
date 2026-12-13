import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpPublishingApi, postTitles } from './publishing';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpPublishingApi', () => {
  it('lists with only the filters that are set', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpPublishingApi(t);
    await api.listJobs();
    expect(request).toHaveBeenLastCalledWith('GET', '/publishing/jobs', undefined);
    await api.listJobs({ status: 'failed', attention: false, limit: 25, offset: 50 });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/publishing/jobs?status=failed&attention=false&limit=25&offset=50',
      undefined,
    );
    await api.listSchedules({ from: '2026-12-06T00:00:00.000Z', status: 'active' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/publishing/schedules?from=2026-12-06T00%3A00%3A00.000Z&status=active',
      undefined,
    );
  });

  it('sends the optimistic version with every action and encodes ids', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpPublishingApi(t);
    await api.retryJob('j/1', 4);
    expect(request).toHaveBeenLastCalledWith('POST', '/publishing/jobs/j%2F1/retry', {
      expectedVersion: 4,
    });
    await api.reschedule('s1', 2, { localTime: '2026-12-14T10:00', disambiguation: 'later' });
    expect(request).toHaveBeenLastCalledWith('POST', '/publishing/schedules/s1/reschedule', {
      expectedVersion: 2,
      localTime: '2026-12-14T10:00',
      disambiguation: 'later',
    });
    await api.resolveJob('j1', 3, { outcome: 'not_published' });
    expect(request).toHaveBeenLastCalledWith('POST', '/publishing/jobs/j1/resolve', {
      expectedVersion: 3,
      outcome: 'not_published',
    });
  });

  it('keeps the error code and details (daylight saving, reconcile first)', async () => {
    const { t } = transport(409, {
      error: { code: 'PUBLISHING_RECONCILE_FIRST', message: 'x', details: { a: 1 } },
    });
    const err = await createHttpPublishingApi(t)
      .retryJob('j1', 1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'PUBLISHING_RECONCILE_FIRST' });
    expect((err as OrgApiError).details).toEqual({ a: 1 });
  });
});

describe('postTitles', () => {
  it('looks titles up by id in chunks of 100 and ignores duplicates', async () => {
    const listPosts = vi.fn(async ({ ids }: { ids?: readonly string[] }) => ({
      items: (ids ?? []).map((id) => ({ id, title: `T ${id}` })) as never[],
    }));
    const ids = Array.from({ length: 230 }, (_, i) => `p${i % 205}`);
    const titles = await postTitles({ listPosts }, ids);
    expect(listPosts).toHaveBeenCalledTimes(3);
    expect(Object.keys(titles)).toHaveLength(205);
    expect(titles.p7).toBe('T p7');
  });

  it('sends the ids as one comma separated filter', async () => {
    const { t, request } = transport(200, { items: [] });
    await createHttpPublishingApi(t).listPosts({ ids: ['a', 'b'], status: 'approved' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/content/posts?status=approved&ids=a%2Cb',
      undefined,
    );
  });
});

describe('metrics', () => {
  it('asks for the latest readings of the given provider posts', async () => {
    const { t, request } = transport(200, { items: [] });
    await createHttpPublishingApi(t).listMetrics({ accountId: 'a1', postIds: ['x', 'y'] });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/social/metrics?accountId=a1&postIds=x%2Cy',
      undefined,
    );
  });
});
