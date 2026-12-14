import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpMyWorkApi } from './my-work';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpMyWorkApi', () => {
  it('builds my-task queries and drops empty values', async () => {
    const { t, request } = transport(200, { items: [], truncated: false });
    await createHttpMyWorkApi(t).myTasks({ view: 'open', from: '2026-12-01', to: '' });
    expect(request).toHaveBeenCalledWith('GET', '/me/tasks?view=open&from=2026-12-01');
  });

  it('reads my projects, goals and documents', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpMyWorkApi(t);
    await api.myProjects({ view: 'all', limit: 20 });
    await api.myGoals({ view: 'open' });
    await api.myDocuments({ status: 'draft' });
    expect(request).toHaveBeenNthCalledWith(1, 'GET', '/me/projects?view=all&limit=20');
    expect(request).toHaveBeenNthCalledWith(2, 'GET', '/me/goals?view=open');
    expect(request).toHaveBeenNthCalledWith(3, 'GET', '/me/documents?status=draft');
  });

  it('builds audit queries', async () => {
    const { t, request } = transport(200, { items: [], nextCursor: null });
    await createHttpMyWorkApi(t).auditLogs({ operation: 'a.b', cursor: 'c', limit: 25 });
    expect(request).toHaveBeenCalledWith('GET', '/audit-logs?operation=a.b&cursor=c&limit=25');
  });

  it('turns an error body into OrgApiError', async () => {
    const { t } = transport(403, { error: { code: 'FORBIDDEN', message: 'no' } });
    await expect(createHttpMyWorkApi(t).auditLogs()).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(createHttpMyWorkApi(t).auditLogs()).rejects.toBeInstanceOf(OrgApiError);
  });
});
