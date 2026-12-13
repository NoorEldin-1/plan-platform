import { describe, expect, it, vi } from 'vitest';
import { createHttpContentApi } from './content';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpContentApi', () => {
  it('lists with only the filters that are set and returns the page', async () => {
    const { t, request } = transport(200, { items: [{ id: 'i' }], total: 1 });
    const api = createHttpContentApi(t);
    expect(await api.listIdeas()).toEqual({ items: [{ id: 'i' }], total: 1 });
    expect(request).toHaveBeenLastCalledWith('GET', '/content/ideas', undefined);
    await api.listPosts({ status: 'all', page: 3, pageSize: 20 });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/content/posts?status=all&page=3&pageSize=20',
      undefined,
    );
    await api.listAssets({ kind: 'image', page: 2 });
    expect(request).toHaveBeenLastCalledWith('GET', '/content/media?kind=image&page=2', undefined);
    await api.listIdeas({ brandId: 'b/1', status: 'all', q: 'a b' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/content/ideas?brandId=b%2F1&status=all&q=a+b',
      undefined,
    );
    await api.listPostJobs('p1');
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/publishing/jobs?postId=p1&limit=50',
      undefined,
    );
    await api.getVersion('p 1', 'v1');
    expect(request).toHaveBeenLastCalledWith('GET', '/content/posts/p%201/versions/v1', undefined);
    await api.listAccounts('b1');
    expect(request).toHaveBeenLastCalledWith('GET', '/social/accounts?brandId=b1', undefined);
  });

  it('sends the optimistic version on updates and posts transitions', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpContentApi(t);
    await api.updatePost('p1', 4, { title: 'X' });
    expect(request).toHaveBeenLastCalledWith('PATCH', '/content/posts/p1', {
      expectedVersion: 4,
      title: 'X',
    });
    await api.submitPost('p1', 4, 'please');
    expect(request).toHaveBeenLastCalledWith('POST', '/content/posts/p1/submit', {
      expectedVersion: 4,
      note: 'please',
    });
    await api.submitPost('p1');
    expect(request).toHaveBeenLastCalledWith('POST', '/content/posts/p1/submit', {});
    await api.withdrawPost('p1', 5);
    expect(request).toHaveBeenLastCalledWith('POST', '/content/posts/p1/transitions', {
      to: 'in_production',
      expectedVersion: 5,
    });
    await api.convertIdea('i1', 'Title');
    expect(request).toHaveBeenLastCalledWith('POST', '/content/ideas/i1/convert', {
      title: 'Title',
    });
  });

  it('turns an error response into an OrgApiError with its code', async () => {
    const { t } = transport(409, {
      error: { code: 'CONTENT_APPROVAL_NO_CHANGES', message: 'no', correlationId: 'c' },
    });
    const err = await createHttpContentApi(t)
      .submitPost('p')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'CONTENT_APPROVAL_NO_CHANGES' });
  });
});

describe('members and provider limits', () => {
  it('maps members to id and name, and returns none when the caller may not list them', async () => {
    const ok = transport(200, { items: [{ id: 'm1', displayName: 'Ann', email: 'a@x' }] });
    expect(await createHttpContentApi(ok.t).listMembers()).toEqual([
      { id: 'm1', displayName: 'Ann' },
    ]);
    const denied = transport(403, { error: { code: 'FORBIDDEN' } });
    expect(await createHttpContentApi(denied.t).listMembers()).toEqual([]);
  });
  it('flattens the account types of every provider with their limits', async () => {
    const { t } = transport(200, {
      items: [
        {
          provider: 'x',
          accountTypes: [{ accountType: 'profile', limits: { maxTextLength: 280, maxMedia: 4 } }],
        },
      ],
    });
    expect(await createHttpContentApi(t).listProviderLimits()).toEqual([
      { provider: 'x', accountType: 'profile', maxTextLength: 280, maxMedia: 4 },
    ]);
  });
});
