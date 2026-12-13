import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import {
  WORKFLOW_LIST_CAP,
  createHttpAutomationApi,
  isReplayable,
  isRunStatus,
  listAllWorkflows,
} from './automation';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpAutomationApi', () => {
  it('calls the workflow routes with the expected version for every state change', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpAutomationApi(t);
    await api.listWorkflows();
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/workflows?limit=100');
    await api.createWorkflow({ name: 'W' });
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/workflows', { name: 'W' });
    await api.updateWorkflow('w/1', { expectedVersion: 2, definition: {} });
    expect(request).toHaveBeenLastCalledWith('PATCH', '/automation/workflows/w%2F1', {
      expectedVersion: 2,
      definition: {},
    });
    await api.validate('w1');
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/workflows/w1/validate', {});
    await api.publish('w1', 3);
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/workflows/w1/publish', {
      expectedVersion: 3,
    });
    await api.setEnabled('w1', 4, true);
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/workflows/w1/enable', {
      expectedVersion: 4,
    });
    await api.setEnabled('w1', 5, false);
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/workflows/w1/disable', {
      expectedVersion: 5,
    });
  });

  it('lists runs with only the filters that are set, the failed queue, replays and hooks', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpAutomationApi(t);
    await api.listRuns({ workflowId: 'w1', status: 'failed' });
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/runs?workflowId=w1&status=failed');
    await api.listRuns();
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/runs');
    await api.listFailedRuns({ cursor: 'c' });
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/runs/failed?cursor=c');
    await api.getRun('r1');
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/runs/r1');
    await api.replay('r1');
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/runs/r1/replay');
    await api.createHook('Inbound');
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/hooks', { name: 'Inbound' });
    await api.rotateHook('h1');
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/hooks/h1/rotate');
    await api.disableHook('h1');
    expect(request).toHaveBeenLastCalledWith('POST', '/automation/hooks/h1/disable');
    await api.actions();
    expect(request).toHaveBeenLastCalledWith('GET', '/automation/actions');
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const { t } = transport(404, { error: { code: 'FEATURE_DISABLED', message: 'Off' } });
    const err = await createHttpAutomationApi(t)
      .listWorkflows()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 404, code: 'FEATURE_DISABLED' });
  });
});

describe('run helpers', () => {
  it('only failed, blocked or cancelled runs can be replayed, never an intake-cap marker', () => {
    const run = (status: string, type = 'event') => ({ status, trigger: { type } }) as never;
    expect(isReplayable(run('failed'))).toBe(true);
    expect(isReplayable(run('blocked'))).toBe(true);
    expect(isReplayable(run('cancelled'))).toBe(true);
    expect(isReplayable(run('succeeded'))).toBe(false);
    expect(isReplayable(run('blocked', 'intake_capped'))).toBe(false);
    expect(isRunStatus('failed')).toBe(true);
    expect(isRunStatus('nope')).toBe(false);
  });
});

describe('listAllWorkflows', () => {
  const page = (n: number, next: string | null) => ({
    items: Array.from({ length: n }, (_, i) => ({ id: `w${i}` }) as never),
    nextCursor: next,
  });

  it('follows cursors until the last page', async () => {
    const listWorkflows = vi
      .fn()
      .mockResolvedValueOnce(page(100, 'c1'))
      .mockResolvedValueOnce(page(3, null));
    const r = await listAllWorkflows({ listWorkflows });
    expect(r.items).toHaveLength(103);
    expect(r.truncated).toBe(false);
    expect(listWorkflows).toHaveBeenLastCalledWith({ cursor: 'c1' });
  });

  it('stops at the cap and says the list is truncated', async () => {
    const listWorkflows = vi.fn().mockResolvedValue(page(100, 'more'));
    const r = await listAllWorkflows({ listWorkflows });
    expect(r.items).toHaveLength(WORKFLOW_LIST_CAP);
    expect(r.truncated).toBe(true);
    expect(listWorkflows).toHaveBeenCalledTimes(10);
  });
});
