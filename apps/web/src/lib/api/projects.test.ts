import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpProjectsApi } from './projects';
import { createMockProjectsApi } from './projects-mock';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpProjectsApi', () => {
  it('builds list queries and drops empty filters', async () => {
    const { t, request } = transport(200, { items: [], nextCursor: null });
    await createHttpProjectsApi(t).listProjects({ q: 'web', status: 'all', departmentId: '' });
    expect(request).toHaveBeenCalledWith('GET', '/projects?q=web&status=all', undefined);
  });

  it('posts transitions and encodes ids', async () => {
    const { t, request } = transport(200, {});
    await createHttpProjectsApi(t).transitionProject('a/b', { to: 'active', expectedVersion: 2 });
    expect(request).toHaveBeenCalledWith('POST', '/projects/a%2Fb/transitions', {
      to: 'active',
      expectedVersion: 2,
    });
  });

  it('unwraps the template list', async () => {
    const { t } = transport(200, { items: [{ key: 'website' }] });
    expect(await createHttpProjectsApi(t).listTemplates()).toEqual([{ key: 'website' }]);
  });

  it('turns an error body into OrgApiError with code and details', async () => {
    const { t } = transport(422, {
      error: {
        code: 'DELIVERY_GATES_NOT_MET',
        message: 'no',
        details: { blockers: [] },
        correlationId: 'c1',
      },
    });
    const e = await createHttpProjectsApi(t)
      .getProject('x')
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect(e).toMatchObject({ status: 422, code: 'DELIVERY_GATES_NOT_MET', correlationId: 'c1' });
  });

  it('falls back to an HTTP code when the body has no error', async () => {
    const { t } = transport(502, undefined);
    await expect(createHttpProjectsApi(t).getProject('x')).rejects.toMatchObject({
      code: 'HTTP_502',
    });
  });
});

describe('mock projects api', () => {
  const owner = ['*'];
  let n = 0;
  const api = (perms: string[] = owner) => createMockProjectsApi(`unit-${++n}`, perms);
  const base = {
    title: 'T',
    code: 'TTT',
    ownerMembershipId: '00000000-0000-4000-8000-000000000301',
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
  };

  it('hides archived projects by default and shows them on request', async () => {
    const a = api();
    expect((await a.listProjects()).items.some((p) => p.status === 'archived')).toBe(false);
    expect((await a.listProjects({ status: 'archived' })).items.map((p) => p.code)).toEqual([
      'OLD',
    ]);
  });

  it('rejects a duplicate code and keeps lifecycle rules', async () => {
    const a = api();
    await expect(a.createProject({ ...base, code: 'web' })).rejects.toMatchObject({
      code: 'PROJECT_CODE_TAKEN',
    });
    const p = await a.createProject(base);
    expect(p.status).toBe('draft');
    await expect(a.transitionProject(p.id, { to: 'delivered' })).rejects.toMatchObject({
      code: 'ILLEGAL_TRANSITION',
    });
    const active = await a.transitionProject(p.id, { to: 'active', expectedVersion: p.version });
    await expect(
      a.transitionProject(p.id, { to: 'on_hold', expectedVersion: p.version }),
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect(active.status).toBe('active');
  });

  it('blocks delivery while required deliverables are open and makes archived read-only', async () => {
    const a = api();
    const web = (await a.listProjects()).items.find((p) => p.code === 'WEB')!;
    await expect(a.transitionProject(web.id, { to: 'delivered' })).rejects.toMatchObject({
      code: 'DELIVERY_GATES_NOT_MET',
    });
    const d = await a.getProject(web.id);
    await a.updateDeliverable(web.id, d.deliverables.find((x) => x.required)!.id, {
      status: 'done',
    });
    expect((await a.transitionProject(web.id, { to: 'delivered' })).status).toBe('delivered');
    const archived = await a.transitionProject(web.id, { to: 'archived' });
    expect(archived.readOnly).toBe(true);
    await expect(
      a.updateMilestone(web.id, d.milestones[0]!.id, { status: 'achieved' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
  });

  it('expands a template on create and needs project.create', async () => {
    const a = api();
    const p = await a.createProject({ ...base, templateKey: 'website' });
    expect(p.phases.length).toBe(5);
    expect(p.milestones.every((m) => m.dueDate <= base.targetDate)).toBe(true);
    await expect(
      api(['project.read']).createProject({ ...base, code: 'ZZZ' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('only offers transitions the caller may perform', async () => {
    const a = api(['project.read', 'project.update']);
    const web = (await a.listProjects()).items.find((p) => p.code === 'WEB')!;
    expect(web.transitions).toEqual(['on_hold']);
  });
});
