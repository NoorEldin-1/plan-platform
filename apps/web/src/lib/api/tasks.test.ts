import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpTasksApi } from './tasks';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpTasksApi', () => {
  it('builds list queries and drops empty filters', async () => {
    const { t, request } = transport(200, { items: [], nextCursor: null });
    await createHttpTasksApi(t).listTasks('p1', { q: 'copy', status: 'todo', tag: '' });
    expect(request).toHaveBeenCalledWith('GET', '/projects/p1/tasks?q=copy&status=todo', undefined);
  });

  it('sends the expected version on update and delete and encodes ids', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTasksApi(t);
    await api.updateTask('a/b', { expectedVersion: 3, title: 'x' });
    expect(request).toHaveBeenCalledWith('PATCH', '/tasks/a%2Fb', {
      expectedVersion: 3,
      title: 'x',
    });
    await api.deleteTask('t1', 4);
    expect(request).toHaveBeenCalledWith('DELETE', '/tasks/t1?expectedVersion=4', undefined);
  });

  it('posts a bulk edit to the project', async () => {
    const { t, request } = transport(200, { succeeded: 1, failed: 0, results: [] });
    const body = {
      items: [{ id: 't1', expectedVersion: 2 }],
      changes: { priority: 'high' as const },
    };
    await createHttpTasksApi(t).bulkUpdateTasks('p/1', body);
    expect(request).toHaveBeenCalledWith('POST', '/projects/p%2F1/tasks/bulk', body);
  });

  it('addresses checklist items', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTasksApi(t);
    await api.addChecklistItem('t1', 'One');
    expect(request).toHaveBeenCalledWith('POST', '/tasks/t1/checklist', { text: 'One' });
    await api.updateChecklistItem('t1', 'i1', { done: true });
    expect(request).toHaveBeenCalledWith('PATCH', '/tasks/t1/checklist/i1', { done: true });
    await api.deleteChecklistItem('t1', 'i1');
    expect(request).toHaveBeenCalledWith('DELETE', '/tasks/t1/checklist/i1', undefined);
  });

  it('turns a stale-version body into OrgApiError with the refresh context', async () => {
    const { t } = transport(409, {
      error: {
        code: 'STALE_VERSION',
        message: 'changed',
        details: { expectedVersion: 1, currentVersion: 2 },
        correlationId: 'c1',
      },
    });
    const e = await createHttpTasksApi(t)
      .updateTask('t1', { expectedVersion: 1, title: 'x' })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({
      status: 409,
      code: 'STALE_VERSION',
      details: { currentVersion: 2 },
      correlationId: 'c1',
    });
  });

  it('falls back to an HTTP code when the body is not an API error', async () => {
    const { t } = transport(502, '<html>');
    await expect(createHttpTasksApi(t).getTask('t1')).rejects.toMatchObject({ code: 'HTTP_502' });
  });
});
