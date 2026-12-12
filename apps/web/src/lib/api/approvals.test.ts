import { describe, expect, it, vi } from 'vitest';
import { createHttpApprovalsApi } from './approvals';
import { createEmptyApprovalsApi } from './approvals-mock';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async (_m: string, _p: string, _b?: unknown) => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpApprovalsApi', () => {
  it('builds list queries and drops empty filters', async () => {
    const { t, request } = transport(200, { items: [], nextCursor: null });
    await createHttpApprovalsApi(t).listRequests({ scope: 'mine', status: 'pending', cursor: '' });
    expect(request).toHaveBeenCalledWith(
      'GET',
      '/approvals/requests?scope=mine&status=pending',
      undefined,
    );
  });

  it('passes inbox booleans through as strings', async () => {
    const { t, request } = transport(200, { items: [], nextCursor: null });
    await createHttpApprovalsApi(t).inbox({ overdue: true, resourceType: 'task' });
    expect(request).toHaveBeenCalledWith(
      'GET',
      '/approvals/inbox?overdue=true&resourceType=task',
      undefined,
    );
  });

  it('posts a decision with the revision and step the approver saw', async () => {
    const { t, request } = transport(200, {});
    await createHttpApprovalsApi(t).decide('r/1', {
      decision: 'request_changes',
      reason: 'fix the total',
      resourceRevision: 2,
      stepId: 's1',
    });
    expect(request).toHaveBeenCalledWith('POST', '/approvals/requests/r%2F1/decisions', {
      decision: 'request_changes',
      reason: 'fix the total',
      resourceRevision: 2,
      stepId: 's1',
    });
  });

  it('publishes a template version with the optimistic check', async () => {
    const { t, request } = transport(201, {});
    const definition = {
      steps: [],
      exceptionOwner: { type: 'role' as const, roleKey: 'owner' },
      separationOfDuties: true,
    };
    await createHttpApprovalsApi(t).createTemplateVersion('t1', {
      definition,
      expectedLatestVersion: 3,
    });
    expect(request).toHaveBeenCalledWith('POST', '/approvals/templates/t1/versions', {
      definition,
      expectedLatestVersion: 3,
    });
  });

  it('archives, cancels and revokes with POST', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpApprovalsApi(t);
    await api.archiveTemplate('a');
    await api.cancelRequest('b');
    await api.revokeDelegation('c');
    expect(request.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual([
      'POST /approvals/templates/a/archive',
      'POST /approvals/requests/b/cancel',
      'POST /approvals/delegations/c/revoke',
    ]);
  });

  it('turns an error body into OrgApiError with code and details', async () => {
    const { t } = transport(409, {
      error: {
        code: 'STALE_REVISION',
        message: 'no',
        details: { currentRevision: 3 },
        correlationId: 'c1',
      },
    });
    const e = await createHttpApprovalsApi(t)
      .getRequest('x')
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({
      status: 409,
      code: 'STALE_REVISION',
      details: { currentRevision: 3 },
      correlationId: 'c1',
    });
  });

  it('falls back to an HTTP code when the body has no error', async () => {
    const { t } = transport(502, undefined);
    await expect(createHttpApprovalsApi(t).inbox()).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });
  });
});

describe('createEmptyApprovalsApi (dev-tools mock session)', () => {
  it('lists nothing and answers lookups with not found', async () => {
    const api = createEmptyApprovalsApi();
    expect(await api.inbox()).toEqual({ items: [], nextCursor: null });
    await expect(api.getRequest('x')).rejects.toMatchObject({ status: 404 });
  });
});
