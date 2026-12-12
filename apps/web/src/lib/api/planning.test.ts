import { describe, expect, it, vi } from 'vitest';
import { createHttpPlanningApi } from './planning';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpPlanningApi', () => {
  it('addresses sprints, backlog and story points with encoded ids', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpPlanningApi(t);
    await api.listSprints('p/1');
    expect(request).toHaveBeenCalledWith('GET', '/projects/p%2F1/sprints', undefined);
    await api.startSprint('s1', 3);
    expect(request).toHaveBeenCalledWith('POST', '/sprints/s1/start', { expectedVersion: 3 });
    await api.closeSprint('s1', 4, { type: 'sprint', sprintId: 's2' });
    expect(request).toHaveBeenCalledWith('POST', '/sprints/s1/close', {
      expectedVersion: 4,
      moveTo: { type: 'sprint', sprintId: 's2' },
    });
    await api.setStoryPoints('t1', 2, null);
    expect(request).toHaveBeenCalledWith('PUT', '/tasks/t1/story-points', {
      expectedVersion: 2,
      storyPoints: null,
    });
  });

  it('moves a task by neighbour, not by index', async () => {
    const { t, request } = transport(200, {});
    await createHttpPlanningApi(t).moveTask('p1', {
      taskId: 't1',
      expectedVersion: 1,
      sprintId: null,
      afterTaskId: 't0',
    });
    expect(request).toHaveBeenCalledWith('POST', '/projects/p1/backlog/move', {
      taskId: 't1',
      expectedVersion: 1,
      sprintId: null,
      afterTaskId: 't0',
    });
  });

  it('sends money as decimal strings and keeps the optimistic version', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpPlanningApi(t);
    await api.createBudgetLine('p1', { name: 'Design', planned: '0.30' });
    expect(request).toHaveBeenCalledWith('POST', '/projects/p1/budget/lines', {
      name: 'Design',
      planned: '0.30',
    });
    await api.logExpense('l1', { amount: '0.10' });
    expect(request).toHaveBeenCalledWith('POST', '/budget/lines/l1/expenses', { amount: '0.10' });
    await api.updateBudgetLine('l1', 5, { planned: '1.00' });
    expect(request).toHaveBeenCalledWith('PATCH', '/budget/lines/l1', {
      expectedVersion: 5,
      planned: '1.00',
    });
    await api.deleteBudgetLine('l1');
    expect(request).toHaveBeenCalledWith('DELETE', '/budget/lines/l1', undefined);
  });

  it('covers risks and change requests', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpPlanningApi(t);
    await api.updateRisk('r1', 2, { status: 'mitigated' });
    expect(request).toHaveBeenCalledWith('PATCH', '/risks/r1', {
      expectedVersion: 2,
      status: 'mitigated',
    });
    await api.submitChangeRequest('c1', 1);
    expect(request).toHaveBeenCalledWith('POST', '/change-requests/c1/submit', {
      expectedVersion: 1,
    });
    await api.withdrawChangeRequest('c1', 2);
    expect(request).toHaveBeenCalledWith('POST', '/change-requests/c1/withdraw', {
      expectedVersion: 2,
    });
  });

  it('turns an error body into OrgApiError with code and status', async () => {
    const { t } = transport(422, {
      error: {
        code: 'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED',
        message: 'none',
        correlationId: 'c1',
      },
    });
    const e = await createHttpPlanningApi(t)
      .submitChangeRequest('c1', 1)
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({ status: 422, code: 'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED' });
  });

  it('falls back to a generic code when the body is not an error envelope', async () => {
    const { t } = transport(502, 'bad gateway');
    await expect(createHttpPlanningApi(t).getBudget('p1')).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });
  });
});
