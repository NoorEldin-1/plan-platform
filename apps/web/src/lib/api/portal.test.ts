import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpPortalApi } from './portal';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpPortalApi', () => {
  it('reads through the portal routes with encoded ids', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpPortalApi(t);
    await api.listProjects();
    expect(request).toHaveBeenLastCalledWith('GET', '/portal/projects', undefined);
    await api.getProject('a/b');
    expect(request).toHaveBeenLastCalledWith('GET', '/portal/projects/a%2Fb', undefined);
    await api.listApprovals();
    expect(request).toHaveBeenLastCalledWith('GET', '/portal/approvals', undefined);
    await api.download('p1', 'd/1');
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/portal/projects/p1/deliverables/d%2F1/download',
      undefined,
    );
  });

  it('decides on the revision the client reviewed', async () => {
    const { t, request } = transport(200, { requestId: 'r', status: 'approved' });
    await createHttpPortalApi(t).decide('r1', { decision: 'approve', resourceRevision: 2 });
    expect(request).toHaveBeenLastCalledWith('POST', '/portal/approvals/r1/decisions', {
      decision: 'approve',
      resourceRevision: 2,
    });
  });

  it('reads and decides content approvals through the portal routes', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpPortalApi(t);
    await api.listContentApprovals();
    expect(request).toHaveBeenLastCalledWith('GET', '/portal/content-approvals', undefined);
    await api.getContentApproval('r/1');
    expect(request).toHaveBeenLastCalledWith('GET', '/portal/content-approvals/r%2F1', undefined);
    await api.downloadContentFile('r1', 'f/1');
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/portal/content-approvals/r1/files/f%2F1/download',
      undefined,
    );
    await api.decideContent('r1', {
      decision: 'request_changes',
      reason: 'Fix the logo',
      resourceRevision: 4,
    });
    expect(request).toHaveBeenLastCalledWith('POST', '/portal/content-approvals/r1/decisions', {
      decision: 'request_changes',
      reason: 'Fix the logo',
      resourceRevision: 4,
    });
  });

  it('manages access and shares on the staff routes', async () => {
    const { t, request } = transport(204, undefined);
    const api = createHttpPortalApi(t);
    await api.accessOverview('p');
    expect(request).toHaveBeenLastCalledWith('GET', '/projects/p/client-access', undefined);
    await api.grantAccess('p', { membershipId: 'm' });
    expect(request).toHaveBeenLastCalledWith('POST', '/projects/p/client-access/grants', {
      membershipId: 'm',
    });
    await api.inviteClient('p', { email: 'c@x.io', locale: 'ar' });
    expect(request).toHaveBeenLastCalledWith('POST', '/projects/p/client-access/invitations', {
      email: 'c@x.io',
      locale: 'ar',
    });
    await api.revokeAccess('p', 'g');
    expect(request).toHaveBeenLastCalledWith(
      'DELETE',
      '/projects/p/client-access/grants/g',
      undefined,
    );
    await api.share('p', { resourceType: 'deliverable', resourceId: 'd', revision: 2 });
    expect(request).toHaveBeenLastCalledWith('PUT', '/projects/p/client-access/shares', {
      resourceType: 'deliverable',
      resourceId: 'd',
      revision: 2,
    });
    await api.unshare('p', 's');
    expect(request).toHaveBeenLastCalledWith(
      'DELETE',
      '/projects/p/client-access/shares/s',
      undefined,
    );
    await api.requestApproval('p', 'd');
    expect(request).toHaveBeenLastCalledWith('POST', '/projects/p/client-access/approvals', {
      deliverableId: 'd',
    });
  });

  it('turns an API error into an OrgApiError with its code', async () => {
    const { t } = transport(409, { error: { code: 'STALE_REVISION', message: 'moved' } });
    await expect(
      createHttpPortalApi(t).decide('r', { decision: 'approve', resourceRevision: 1 }),
    ).rejects.toMatchObject({
      constructor: OrgApiError,
      status: 409,
      code: 'STALE_REVISION',
    });
  });
});
