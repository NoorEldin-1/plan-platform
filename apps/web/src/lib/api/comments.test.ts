import { describe, expect, it, vi } from 'vitest';
import { createHttpCommentsApi } from './comments';

const ok = (body: unknown = {}, status = 200) => ({ status, body });
const doc = { type: 'doc' as const, content: [] };

describe('createHttpCommentsApi', () => {
  it('builds paths and query strings, encoding ids', async () => {
    const request = vi.fn(async () => ok({ items: [], nextCursor: null }));
    const api = createHttpCommentsApi({ request });
    await api.listComments({ resourceType: 'project', resourceId: 'a/b' }, { cursor: 'c=' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/comments?resourceType=project&resourceId=a%2Fb&cursor=c%3D',
      undefined,
    );
    await api.projectActivity('p 1');
    expect(request).toHaveBeenLastCalledWith('GET', '/projects/p%201/activity', undefined);
    await api.resourceActivity({ resourceType: 'deliverable', resourceId: 'd' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/activity?resourceType=deliverable&resourceId=d',
      undefined,
    );
    await api.mentionCandidates({ resourceType: 'project', resourceId: 'p' }, '');
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/comments/mention-candidates?resourceType=project&resourceId=p',
      undefined,
    );
    await api.commentHistory('x/y');
    expect(request).toHaveBeenLastCalledWith('GET', '/comments/x%2Fy/history', undefined);
  });

  it('sends bodies for create, update and delete', async () => {
    const request = vi.fn(async () => ok({}, 201));
    const api = createHttpCommentsApi({ request });
    await api.createComment({ resourceType: 'project', resourceId: 'p' }, doc, 'parent');
    expect(request).toHaveBeenLastCalledWith('POST', '/comments', {
      resourceType: 'project',
      resourceId: 'p',
      body: doc,
      parentId: 'parent',
    });
    await api.createComment({ resourceType: 'project', resourceId: 'p' }, doc);
    expect(request).toHaveBeenLastCalledWith('POST', '/comments', {
      resourceType: 'project',
      resourceId: 'p',
      body: doc,
    });
    await api.updateComment('c', doc, 4);
    expect(request).toHaveBeenLastCalledWith('PATCH', '/comments/c', {
      body: doc,
      expectedVersion: 4,
    });
    await api.deleteComment('c');
    expect(request).toHaveBeenLastCalledWith('DELETE', '/comments/c', undefined);
  });

  it('turns API errors into OrgApiError with the stable code', async () => {
    const request = vi.fn(async () => ({
      status: 409,
      body: { error: { code: 'PROJECT_ARCHIVED', message: 'read only' } },
    }));
    await expect(createHttpCommentsApi({ request }).deleteComment('c')).rejects.toMatchObject({
      status: 409,
      code: 'PROJECT_ARCHIVED',
      message: 'read only',
    });
    const bare = vi.fn(async () => ({ status: 502, body: undefined }));
    await expect(
      createHttpCommentsApi({ request: bare }).projectActivity('p'),
    ).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });
  });
});
