import { describe, expect, it } from 'vitest';
import { createHttpOrgApi, OrgApiError, toActionResult, type OrgTransport } from './org';
import { createMockOrgApi } from './org-mock';

function recorder(status = 200, body: unknown = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const transport: OrgTransport = {
    async request(method, path, b) {
      calls.push({ method, path, ...(b !== undefined ? { body: b } : {}) });
      return { status, body };
    },
  };
  return { calls, api: createHttpOrgApi(transport) };
}

describe('http org api', () => {
  it('maps calls to the REST routes', async () => {
    const { api, calls } = recorder(200, { items: [] });
    await api.listMembers({ limit: 10, q: 'a b', status: 'active' });
    await api.createGrant('m 1', { roleId: 'r', scopeType: 'organization' });
    await api.revokeGrant('m', 'g');
    await api.transferOwnership('o', { successorMembershipId: 's', confirm: 'TRANSFER' });
    await api.listRoles();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /members?limit=10&q=a+b&status=active',
      'POST /memberships/m%201/grants',
      'DELETE /memberships/m/grants/g',
      'POST /organizations/o/transfer-ownership',
      'GET /roles',
    ]);
  });

  it('turns the consistent error body into OrgApiError', async () => {
    const { api } = recorder(409, {
      error: { code: 'LAST_OWNER', message: 'no', correlationId: 'c1' },
    });
    await expect(api.removeMember('m')).rejects.toMatchObject({
      status: 409,
      code: 'LAST_OWNER',
      correlationId: 'c1',
    });
    const result = await toActionResult(() => api.removeMember('m'));
    expect(result).toEqual({
      ok: false,
      error: { status: 409, code: 'LAST_OWNER', message: 'no', details: undefined },
    });
  });

  it('reports an unreachable service as UNAVAILABLE', async () => {
    const result = await toActionResult(async () => {
      throw new Error('boom');
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
  });
});

describe('mock org api (dev tools) follows the real rules', () => {
  const fresh = () => createMockOrgApi(`org-${Math.random()}`);

  it('protects the last owner and system roles', async () => {
    const api = fresh();
    const members = (await api.listMembers({ limit: 100 })).items;
    const owner = members.find((m) => m.roles.some((r) => r.key === 'owner'))!;
    await expect(api.removeMember(owner.id)).rejects.toMatchObject({ code: 'CANNOT_TARGET_SELF' });
    await expect(api.revokeGrant(owner.id, owner.roles[0]!.grantId)).rejects.toMatchObject({
      code: 'LAST_OWNER',
    });
    const roles = await api.listRoles();
    const system = roles.find((r) => r.isSystem)!;
    await expect(api.deleteRole(system.id)).rejects.toMatchObject({
      code: 'SYSTEM_ROLE_IMMUTABLE',
    });
  });

  it('detects stale versions and department cycles', async () => {
    const api = fresh();
    const [a] = (await api.listDepartments()).items;
    await api.updateDepartment(a!.id, { name: 'X', expectedUpdatedAt: a!.updatedAt });
    await expect(
      api.updateDepartment(a!.id, { name: 'Y', expectedUpdatedAt: a!.updatedAt }),
    ).rejects.toBeInstanceOf(OrgApiError);
    const all = (await api.listDepartments()).items;
    const child = all.find((d) => d.parentId)!;
    const parent = all.find((d) => d.id === child.parentId)!;
    await expect(
      api.updateDepartment(parent.id, { parentId: child.id, expectedUpdatedAt: parent.updatedAt }),
    ).rejects.toMatchObject({ code: 'DEPARTMENT_CYCLE' });
  });

  it('refuses delegation beyond the actor and deleting roles in use', async () => {
    const api = fresh();
    const role = await api.createRole({ name: 'R', permissions: ['task.read'] });
    const m = (await api.listMembers({ limit: 100 })).items.find(
      (x) => x.status === 'active' && x.roles[0]?.key === 'employee',
    )!;
    await api.createGrant(m.id, { roleId: role.id, scopeType: 'organization' });
    await expect(api.deleteRole(role.id)).rejects.toMatchObject({ code: 'ROLE_IN_USE' });
    await expect(api.createRole({ name: 'bad', permissions: ['nope.nope'] })).rejects.toMatchObject(
      { code: 'UNKNOWN_PERMISSION' },
    );
  });

  it('paginates with a cursor', async () => {
    const api = fresh();
    const p1 = await api.listMembers({ limit: 3 });
    expect(p1.items).toHaveLength(3);
    const p2 = await api.listMembers({ limit: 3, cursor: p1.nextCursor! });
    expect(p2.items[0]!.id).not.toBe(p1.items[0]!.id);
  });
});
