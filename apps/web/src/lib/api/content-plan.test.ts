import { describe, expect, it, vi } from 'vitest';
import { createHttpContentPlanApi } from './content-plan';
import { OrgApiError } from './org';

const setup = (status = 200, body: unknown = {}) => {
  const request = vi.fn(async () => ({ status, body }));
  return { request, api: createHttpContentPlanApi({ request } as never) };
};

describe('content plan client', () => {
  it('encodes filters and leaves empty ones out', async () => {
    const { api, request } = setup();
    await api.listPosts({ month: '2026-12', scope: 'all', q: 'عرض & 50%', late: 'true' });
    const [method, path] = request.mock.calls[0] as unknown as [string, string];
    expect(method).toBe('GET');
    const url = new URL(path, 'http://x');
    expect(url.pathname).toBe('/content-plan/posts');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      month: '2026-12',
      scope: 'all',
      q: 'عرض & 50%',
      late: 'true',
    });
  });

  it.each([
    [
      'updatePost',
      ['p', 3, { heading: 'x' }],
      'PATCH',
      '/content-plan/posts/p',
      { heading: 'x', expectedVersion: 3 },
    ],
    ['archivePost', ['p', 3], 'POST', '/content-plan/posts/p/archive', { expectedVersion: 3 }],
    ['restorePost', ['p', 4], 'POST', '/content-plan/posts/p/restore', { expectedVersion: 4 }],
    [
      'convertIdea',
      ['i', { expectedVersion: 1, plannedDate: '2026-12-01' }],
      'POST',
      '/content-plan/ideas/i/convert',
      { expectedVersion: 1, plannedDate: '2026-12-01' },
    ],
    [
      'stageRows',
      ['m', [{ rowNo: 2, data: {} }]],
      'PUT',
      '/content-plan/imports/m/rows',
      { rows: [{ rowNo: 2, data: {} }] },
    ],
    ['connectOneOs', ['k'], 'PUT', '/content-plan/one-os', { apiKey: 'k' }],
    ['sendToOneOs', [['a', 'b']], 'POST', '/content-plan/one-os/send', { postIds: ['a', 'b'] }],
    ['takeBack', ['p', 5], 'POST', '/content-plan/posts/p/take-back', { expectedVersion: 5 }],
    ['commitImport', ['m', []], 'POST', '/content-plan/imports/m/commit', { decisions: [] }],
  ])('%s calls its route', async (name, args, method, path, body) => {
    const { api, request } = setup();
    await (api as never as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!(...args);
    expect(request).toHaveBeenCalledWith(method, path, body);
  });

  it('turns an API failure into an error with its code', async () => {
    const { api } = setup(409, { error: { code: 'STALE_VERSION', message: 'changed' } });
    const failure = await api.updatePost('p', 1, {}).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(OrgApiError);
    expect(failure).toMatchObject({ status: 409, code: 'STALE_VERSION' });
  });
});
