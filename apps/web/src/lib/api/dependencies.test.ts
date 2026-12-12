import { describe, expect, it, vi } from 'vitest';
import { createHttpDependenciesApi } from './dependencies';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpDependenciesApi', () => {
  it('addresses the timeline and the task links with encoded ids', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpDependenciesApi(t);
    await api.getTimeline('p/1');
    expect(request).toHaveBeenCalledWith('GET', '/projects/p%2F1/timeline', undefined);
    await api.getTaskDependencies('t1');
    expect(request).toHaveBeenCalledWith('GET', '/tasks/t1/dependencies', undefined);
  });

  it('adds a link on the successor naming the predecessor, and removes by link id', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpDependenciesApi(t);
    await api.addDependency('succ', 'pred');
    expect(request).toHaveBeenCalledWith('POST', '/tasks/succ/dependencies', {
      predecessorId: 'pred',
    });
    await api.removeDependency('succ', 'd1');
    expect(request).toHaveBeenCalledWith('DELETE', '/tasks/succ/dependencies/d1', undefined);
  });

  it('turns an error body into OrgApiError with the details (cycle path)', async () => {
    const { t } = transport(422, {
      error: {
        code: 'TASK_DEPENDENCY_CYCLE',
        message: 'cycle',
        details: { path: [{ id: 'a', code: 'W-1' }] },
        correlationId: 'c1',
      },
    });
    const e = await createHttpDependenciesApi(t)
      .addDependency('a', 'b')
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({
      status: 422,
      code: 'TASK_DEPENDENCY_CYCLE',
      details: { path: [{ id: 'a', code: 'W-1' }] },
      correlationId: 'c1',
    });
  });

  it('falls back to a generic error for a body without one', async () => {
    const { t } = transport(500, undefined);
    await expect(createHttpDependenciesApi(t).getTimeline('p')).rejects.toMatchObject({
      status: 500,
      code: 'HTTP_500',
    });
  });
});
