import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpTaskWorkflowApi } from './task-workflow';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpTaskWorkflowApi', () => {
  it('addresses the workflow, transition and submit endpoints', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTaskWorkflowApi(t);
    await api.getWorkflow('a/b');
    expect(request).toHaveBeenCalledWith('GET', '/tasks/a%2Fb/workflow', undefined);
    await api.transition('t1', { to: 'blocked', expectedVersion: 2, reason: 'why' });
    expect(request).toHaveBeenCalledWith('POST', '/tasks/t1/transitions', {
      to: 'blocked',
      expectedVersion: 2,
      reason: 'why',
    });
    await api.submit('t1', { expectedVersion: 3, fileIds: ['f1'] });
    expect(request).toHaveBeenCalledWith('POST', '/tasks/t1/submit', {
      expectedVersion: 3,
      fileIds: ['f1'],
    });
  });

  it('turns an error body into OrgApiError with the machine code', async () => {
    const { t } = transport(409, { error: { code: 'STALE_VERSION', message: 'stale' } });
    await expect(createHttpTaskWorkflowApi(t).getWorkflow('t1')).rejects.toMatchObject({
      status: 409,
      code: 'STALE_VERSION',
    });
    await expect(createHttpTaskWorkflowApi(t).getWorkflow('t1')).rejects.toBeInstanceOf(
      OrgApiError,
    );
  });
});
