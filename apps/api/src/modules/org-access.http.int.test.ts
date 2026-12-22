import 'reflect-metadata';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../testing/org-access-harness.js';

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrorBody {
  error: {
    code: string;
    message: string;
    correlationId: string;
    details?: Record<string, unknown>;
  };
}
const errorOf = (res: { body: unknown }): ErrorBody['error'] => (res.body as ErrorBody).error;

describe('authentication and organization selection', () => {
  const paths = ['departments', 'teams', 'members', 'roles', 'permissions'];

  it.each(paths)('GET %s without a token is 401 with the consistent error body', async (path) => {
    const res = await expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).get(path));
    expect(errorOf(res)).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(typeof errorOf(res).correlationId).toBe('string');
  });

  it('rejects expired, badly signed, wrong-audience and alg=none tokens', async () => {
    const claims = { sub: h.fx.orgA.users.owner.sub, email: h.fx.orgA.users.owner.email };
    for (const token of [
      await h.issuer.mintExpired(claims),
      await h.issuer.mintBadSignature(claims),
      await h.issuer.mintWrongAudience(claims),
      await h.issuer.mintAlgNone(claims),
    ]) {
      await expectUnauthorized(await h.api.withToken(token, h.fx.orgA.id).get('departments'));
    }
  });

  it('needs a well-formed X-Org-Id (400) and an active membership of that organization (403)', async () => {
    const owner = h.fx.orgA.users.owner;
    const missing = await h.api.as(owner, null).get('departments');
    expect(missing.status).toBe(400);
    expect(errorOf(missing).code).toBe('ORGANIZATION_REQUIRED');
    expect((await h.api.as(owner, 'not-a-uuid').get('departments')).status).toBe(400);
    await expectForbidden(await h.api.as(owner, h.fx.orgB.id).get('departments'));
    const suspended = await h.freshOrg();
    const s = await suspended.addMember('owner', { status: 'suspended' });
    const res = await expectForbidden(await h.api.as(s.user, suspended.org.id).get('members'));
    expect(errorOf(res).code).toBe('MEMBERSHIP_SUSPENDED');
  });
});

describe('403: insufficient permission', () => {
  it('lets an employee read their organization but nothing administrative', async () => {
    const emp = h.fx.orgA.users.employee;
    const api = h.api.as(emp, h.fx.orgA.id);
    expect((await api.get(`organizations/${h.fx.orgA.id}`)).status).toBe(200);
    for (const path of ['members', 'departments', 'teams', 'roles', 'permissions']) {
      expect((await api.get(path)).status, path).toBe(403);
    }
    const expectedUpdatedAt = new Date().toISOString();
    for (const [method, path, body] of [
      ['PATCH', `organizations/${h.fx.orgA.id}`, { name: 'x', expectedUpdatedAt }],
      [
        'POST',
        `organizations/${h.fx.orgA.id}/transfer-ownership`,
        { successorMembershipId: h.fx.orgA.memberships.executive.id, confirm: 'TRANSFER' },
      ],
      ['POST', 'organizations', { name: 'x' }],
      ['POST', 'departments', { name: 'x' }],
      ['POST', 'teams', { name: 'x' }],
      ['POST', 'roles', { name: 'x', permissions: [] }],
      ['PATCH', `roles/${h.fx.orgA.roles.employee.id}`, { name: 'x', expectedUpdatedAt }],
      ['DELETE', `roles/${h.fx.orgA.roles.employee.id}`, undefined],
      ['POST', `members/${h.fx.orgA.memberships.executive.id}/suspend`, {}],
      ['DELETE', `members/${h.fx.orgA.memberships.executive.id}`, undefined],
      [
        'POST',
        `memberships/${h.fx.orgA.memberships.executive.id}/grants`,
        { roleId: h.fx.orgA.roles.employee.id, scopeType: 'organization' },
      ],
    ] as const) {
      const res = await api.request(method, path, body === undefined ? {} : { body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(errorOf(res).code).toBe('FORBIDDEN');
    }
  });

  it('denies a role that does not carry the exact permission (executive cannot suspend or edit the org)', async () => {
    const exec = h.api.as(h.fx.orgA.users.executive, h.fx.orgA.id);
    expect((await exec.get('members')).status).toBe(200);
    expect(
      (await exec.post(`members/${h.fx.orgA.memberships.employee.id}/suspend`, {})).status,
    ).toBe(403);
    expect(
      (
        await exec.patch(`organizations/${h.fx.orgA.id}`, {
          name: 'x',
          expectedUpdatedAt: new Date().toISOString(),
        })
      ).status,
    ).toBe(403);
  });

  it('only an organization owner gives roles: a department manager cannot, not even in their own department', async () => {
    const t = await h.freshOrg();
    const owner = h.api.as(t.owner.user, t.org.id);
    const d1 = (await owner.post<{ id: string }>('departments', { name: 'D1' })).body;
    const d2 = (await owner.post<{ id: string }>('departments', { name: 'D2' })).body;
    const mgr = await t.addMember('department_manager', {
      scope: { type: 'department', id: d1.id },
      departmentId: d1.id,
    });
    const emp = await t.addMember('employee');
    const api = h.api.as(mgr.user, t.org.id);

    const inOwnDepartment = {
      roleId: t.roles.employee.id,
      scopeType: 'department',
      scopeId: d1.id,
    };
    const given = await owner.post<{ id: string }>(
      `memberships/${emp.membership.id}/grants`,
      inOwnDepartment,
    );
    expect(given.status).toBe(201);
    const taken = await api.delete(`memberships/${emp.membership.id}/grants/${given.body.id}`);
    expect(taken.status).toBe(403);
    expect(errorOf(taken).code).toBe('DELEGATION_DENIED');
    for (const body of [
      inOwnDepartment,
      { roleId: t.roles.employee.id, scopeType: 'department', scopeId: d2.id },
      { roleId: t.roles.employee.id, scopeType: 'organization' },
      { roleId: t.roles.owner.id, scopeType: 'department', scopeId: d1.id },
    ]) {
      const res = await api.post(`memberships/${emp.membership.id}/grants`, body);
      expect(res.status).toBe(403);
      expect(errorOf(res).code).toBe('DELEGATION_DENIED');
    }
    // no role.manage: cannot define roles at all
    expect((await api.post('roles', { name: 'x', permissions: [] })).status).toBe(403);
  });
});

describe('happy paths over HTTP', () => {
  it('organization profile and department/team CRUD with cursor pagination', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const org = (
      await api.get<{ updatedAt: string; memberCount: number }>(`organizations/${t.org.id}`)
    ).body;
    expect(org.memberCount).toBe(1);
    const patched = await api.patch<{ name: string }>(`organizations/${t.org.id}`, {
      name: 'Acme',
      defaultLocale: 'ar',
      expectedUpdatedAt: org.updatedAt,
    });
    expect(patched.status).toBe(200);
    expect(patched.body.name).toBe('Acme');

    for (const n of ['a', 'b', 'c'])
      expect((await api.post('departments', { name: n })).status).toBe(201);
    const p1 = (
      await api.get<{ items: { id: string }[]; nextCursor: string | null }>('departments', {
        query: { limit: 2 },
      })
    ).body;
    expect(p1.items).toHaveLength(2);
    const p2 = (
      await api.get<{ items: { id: string }[]; nextCursor: string | null }>('departments', {
        query: { limit: 2, cursor: p1.nextCursor! },
      })
    ).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();

    const d = p1.items[0]!.id;
    const team = (
      await api.post<{ id: string; updatedAt: string }>('teams', { name: 'Alpha', departmentId: d })
    ).body;
    expect(
      (await api.patch(`teams/${team.id}`, { name: 'Beta', expectedUpdatedAt: team.updatedAt }))
        .status,
    ).toBe(200);
    expect((await api.delete(`teams/${team.id}`)).status).toBe(204);
    expect((await api.get(`teams/${team.id}`)).status).toBe(404);
  });

  it('members, grants and roles flow end to end', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const emp = await t.addMember('employee');
    const list = (await api.get<{ items: { id: string; roles: { key: string }[] }[] }>('members'))
      .body;
    expect(list.items.map((m) => m.id)).toContain(emp.membership.id);

    const role = await api.post<{ id: string; updatedAt: string; permissions: string[] }>('roles', {
      name: 'Reviewer',
      permissions: ['task.read', 'task.review'],
    });
    expect(role.status).toBe(201);
    const grant = await api.post<{ id: string }>(`memberships/${emp.membership.id}/grants`, {
      roleId: role.body.id,
      scopeType: 'organization',
    });
    expect(grant.status).toBe(201);
    expect(
      (
        await api.post(`memberships/${emp.membership.id}/grants`, {
          roleId: role.body.id,
          scopeType: 'organization',
        })
      ).status,
    ).toBe(409);
    expect((await api.delete(`roles/${role.body.id}`)).status).toBe(409); // in use
    expect(
      (await api.delete(`memberships/${emp.membership.id}/grants/${grant.body.id}`)).status,
    ).toBe(204);

    expect((await api.post(`members/${emp.membership.id}/suspend`, { reason: 'x' })).status).toBe(
      200,
    );
    expect((await h.api.as(emp.user, t.org.id).get(`organizations/${t.org.id}`)).status).toBe(403);
    expect((await api.post(`members/${emp.membership.id}/reactivate`, {})).status).toBe(200);
    expect((await h.api.as(emp.user, t.org.id).get(`organizations/${t.org.id}`)).status).toBe(200);
    expect((await api.delete(`members/${emp.membership.id}`)).status).toBe(204);
    expect((await h.api.as(emp.user, t.org.id).get(`organizations/${t.org.id}`)).status).toBe(403);
    expect((await api.delete(`roles/${role.body.id}`)).status).toBe(204);
  });

  it('gives a custom role a social/studio catalog permission that is effective for the member', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const emp = await t.addMember('employee');
    const role = await api.post<{ id: string; permissions: string[] }>('roles', {
      name: 'Studio reader',
      permissions: ['social.read'],
    });
    expect(role.status).toBe(201);
    expect(role.body.permissions).toEqual(['social.read']);
    expect(
      (
        await api.post(`memberships/${emp.membership.id}/grants`, {
          roleId: role.body.id,
          scopeType: 'organization',
        })
      ).status,
    ).toBe(201);
    const me = await h.api
      .as(emp.user, t.org.id)
      .get<{ activeOrganization: { permissions: string[] } }>('me');
    expect(me.status).toBe(200);
    expect(me.body.activeOrganization.permissions).toContain('social.read');
  });

  it('lets an owner create a new organization and become its owner', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const res = await api.post<{ id: string; name: string; slug: string; memberCount: number }>(
      'organizations',
      { name: 'Acme Studio', defaultLocale: 'ar' },
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Acme Studio', memberCount: 1 });
    expect(res.body.slug).toMatch(/^acme-studio-[0-9a-f]{8}$/);
    const created = res.body.id;
    expect(created).not.toBe(t.org.id);

    // The creator is an active owner of the new organization: they can administer it.
    const inNew = h.api.as(t.owner.user, created);
    expect((await inNew.get(`organizations/${created}`)).status).toBe(200);
    const roles = await inNew.get<{ items: { key: string }[] }>('roles');
    expect(roles.status).toBe(200);
    expect(roles.body.items.map((r) => r.key)).toEqual(
      expect.arrayContaining(['owner', 'employee', 'client']),
    );
    const members = await inNew.get<{ items: { id: string }[] }>('members');
    expect(members.status).toBe(200);
    expect(members.body.items).toHaveLength(1);
    expect((await inNew.post('departments', { name: 'Design' })).status).toBe(201);

    // Nobody else is a member: the old organization's other people and other tenants see nothing.
    const other = await t.addMember('executive');
    await expectForbidden(await h.api.as(other.user, created).get('departments'));
    await expectForbidden(await h.api.as(h.fx.orgB.users.owner, created).get('departments'));
  });

  it('transfers ownership', async () => {
    const t = await h.freshOrg();
    const succ = await t.addMember('executive');
    const api = h.api.as(t.owner.user, t.org.id);
    const res = await api.post<{ ownerMembershipId: string }>(
      `organizations/${t.org.id}/transfer-ownership`,
      {
        successorMembershipId: succ.membership.id,
        confirm: 'TRANSFER',
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.ownerMembershipId).toBe(succ.membership.id);
    expect(
      (
        await api.post(`organizations/${t.org.id}/transfer-ownership`, {
          successorMembershipId: succ.membership.id,
          confirm: 'TRANSFER',
        })
      ).status,
    ).toBe(403);
  });
});

describe('409: conflicts', () => {
  it('stale updates, last owner, system roles', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const org = (await api.get<{ updatedAt: string }>(`organizations/${t.org.id}`)).body;
    expect(
      (
        await api.patch(`organizations/${t.org.id}`, {
          name: 'one',
          expectedUpdatedAt: org.updatedAt,
        })
      ).status,
    ).toBe(200);
    const stale = await api.patch(`organizations/${t.org.id}`, {
      name: 'two',
      expectedUpdatedAt: org.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale).code).toBe('STALE_VERSION');

    const grants = (await api.get<{ id: string }[]>(`memberships/${t.owner.membership.id}/grants`))
      .body;
    const lastOwner = await api.delete(
      `memberships/${t.owner.membership.id}/grants/${grants[0]!.id}`,
    );
    expect(lastOwner.status).toBe(409);
    expect(errorOf(lastOwner).code).toBe('LAST_OWNER');
    expect((await api.post(`members/${t.owner.membership.id}/suspend`, {})).status).toBe(409);

    const system = await api.patch(`roles/${t.roles.employee.id}`, {
      name: 'x',
      expectedUpdatedAt: new Date().toISOString(),
    });
    expect(system.status).toBe(409);
    expect(errorOf(system).code).toBe('SYSTEM_ROLE_IMMUTABLE');
  });

  it('two racing updates: exactly one wins', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const d = (await api.post<{ id: string; updatedAt: string }>('departments', { name: 'Race' }))
      .body;
    const [a, b] = await Promise.all([
      api.patch(`departments/${d.id}`, { name: 'A', expectedUpdatedAt: d.updatedAt }),
      api.patch(`departments/${d.id}`, { name: 'B', expectedUpdatedAt: d.updatedAt }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});

describe('422 / 400: validation', () => {
  it('returns field errors for invalid bodies and queries', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const cases: [string, string, unknown][] = [
      ['PATCH', `organizations/${t.org.id}`, { expectedUpdatedAt: new Date().toISOString() }],
      [
        'PATCH',
        `organizations/${t.org.id}`,
        { name: 'x', timeZone: 'Mars/Base', expectedUpdatedAt: new Date().toISOString() },
      ],
      ['PATCH', `organizations/${t.org.id}`, { name: 'x' }],
      [
        'PATCH',
        `organizations/${t.org.id}`,
        { name: 'x', hacked: true, expectedUpdatedAt: new Date().toISOString() },
      ],
      ['POST', 'organizations', { name: '   ' }],
      ['POST', 'organizations', { name: 'x', slug: 'mine' }],
      ['POST', 'departments', { name: '   ' }],
      ['POST', 'departments', { name: 'x', parentId: 'nope' }],
      ['POST', 'teams', {}],
      ['POST', 'roles', { name: 'x', permissions: 'all' }],
      ['POST', 'roles', { name: 'x', permissions: ['not.a_permission'] }],
      [
        'POST',
        `memberships/${t.owner.membership.id}/grants`,
        { roleId: t.roles.employee.id, scopeType: 'department' },
      ],
      [
        'POST',
        `memberships/${t.owner.membership.id}/grants`,
        { roleId: t.roles.employee.id, scopeType: 'galaxy', scopeId: t.org.id },
      ],
      [
        'POST',
        `organizations/${t.org.id}/transfer-ownership`,
        { successorMembershipId: t.owner.membership.id, confirm: 'yes' },
      ],
    ];
    for (const [method, path, body] of cases) {
      const res = await api.request(method, path, { body });
      expect(res.status, `${method} ${path} ${JSON.stringify(body)}`).toBe(422);
      expect(['VALIDATION_FAILED', 'UNKNOWN_PERMISSION']).toContain(errorOf(res).code);
    }
    const bad = await api.post('departments', { name: '' });
    expect(errorOf(bad).details).toMatchObject({ fields: { name: expect.any(Array) } });
    expect((await api.get('members', { query: { limit: 0 } })).status).toBe(422);
    expect((await api.get('members', { query: { status: 'gone' } })).status).toBe(422);
  });

  it('answers malformed ids and cursors with 400', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    expect((await api.get('departments/not-a-uuid')).status).toBe(400);
    expect((await api.get('members/123')).status).toBe(400);
    expect((await api.get('departments', { query: { cursor: '%%%' } })).status).toBe(400);
  });
});

describe('cross-tenant isolation (404 / 403)', () => {
  const resourcesOf = (fx: typeof h.fx.orgA, orgId: string): MatrixResource[] => {
    const expectedUpdatedAt = new Date().toISOString();
    return [
      { name: 'organization', orgId, path: `organizations/${orgId}` },
      {
        name: 'organization update',
        orgId,
        method: 'PATCH',
        path: `organizations/${orgId}`,
        body: { name: 'pwned', expectedUpdatedAt },
      },
      {
        name: 'ownership transfer',
        orgId,
        method: 'POST',
        path: `organizations/${orgId}/transfer-ownership`,
        body: { successorMembershipId: fx.memberships.executive.id, confirm: 'TRANSFER' },
      },
      { name: 'department', orgId, path: `departments/${fx.department.id}` },
      {
        name: 'department update',
        orgId,
        method: 'PATCH',
        path: `departments/${fx.department.id}`,
        body: { name: 'pwned', expectedUpdatedAt },
      },
      {
        name: 'department delete',
        orgId,
        method: 'DELETE',
        path: `departments/${fx.department.id}`,
      },
      { name: 'team', orgId, path: `teams/${fx.team.id}` },
      {
        name: 'team update',
        orgId,
        method: 'PATCH',
        path: `teams/${fx.team.id}`,
        body: { name: 'pwned', expectedUpdatedAt },
      },
      { name: 'team delete', orgId, method: 'DELETE', path: `teams/${fx.team.id}` },
      { name: 'member', orgId, path: `members/${fx.memberships.employee.id}` },
      {
        name: 'member update',
        orgId,
        method: 'PATCH',
        path: `members/${fx.memberships.employee.id}`,
        body: { departmentId: null, expectedUpdatedAt },
      },
      {
        name: 'member suspend',
        orgId,
        method: 'POST',
        path: `members/${fx.memberships.employee.id}/suspend`,
        body: {},
      },
      {
        name: 'member reactivate',
        orgId,
        method: 'POST',
        path: `members/${fx.memberships.employee.id}/reactivate`,
        body: {},
      },
      {
        name: 'member remove',
        orgId,
        method: 'DELETE',
        path: `members/${fx.memberships.employee.id}`,
      },
      { name: 'member grants', orgId, path: `memberships/${fx.memberships.employee.id}/grants` },
      {
        name: 'grant create',
        orgId,
        method: 'POST',
        path: `memberships/${fx.memberships.employee.id}/grants`,
        body: { roleId: fx.roles.employee.id, scopeType: 'organization' },
      },
      {
        name: 'grant revoke',
        orgId,
        method: 'DELETE',
        path: `memberships/${fx.memberships.employee.id}/grants/${fx.roles.employee.id}`,
      },
      { name: 'role', orgId, path: `roles/${fx.roles.employee.id}` },
      {
        name: 'role update',
        orgId,
        method: 'PATCH',
        path: `roles/${fx.roles.employee.id}`,
        body: { name: 'pwned', expectedUpdatedAt },
      },
      { name: 'role delete', orgId, method: 'DELETE', path: `roles/${fx.roles.employee.id}` },
    ];
  };

  const cases = (): ReturnType<typeof crossTenantMatrix> =>
    crossTenantMatrix(
      [...resourcesOf(h.fx.orgA, h.fx.orgA.id), ...resourcesOf(h.fx.orgB, h.fx.orgB.id)],
      [
        { name: 'owner A', user: h.fx.orgA.users.owner, orgId: h.fx.orgA.id },
        { name: 'owner B', user: h.fx.orgB.users.owner, orgId: h.fx.orgB.id },
      ],
    );

  it('every foreign id looks absent (404) and every foreign org header is refused (403)', async () => {
    let count = 0;
    for (const c of cases()) {
      await c.check(h.api).catch((e: Error) => {
        e.message = `${c.title}: ${e.message}`;
        throw e;
      });
      count++;
    }
    expect(count).toBe(20 * 2 * 2);
  });

  it('lists only ever contain the caller organization', async () => {
    const api = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    const foreignDept = h.fx.orgB.department.id;
    const depts = (await api.get<{ items: { id: string }[] }>('departments')).body.items;
    expect(depts.some((d) => d.id === foreignDept)).toBe(false);
    const roles = (await api.get<{ items: { id: string }[] }>('roles')).body.items;
    expect(roles.some((r) => Object.values(h.fx.orgB.roles).some((x) => x.id === r.id))).toBe(
      false,
    );
    const mem = (await api.get<{ items: { id: string }[] }>('members', { query: { limit: 100 } }))
      .body.items;
    expect(mem.some((m) => Object.values(h.fx.orgB.memberships).some((x) => x.id === m.id))).toBe(
      false,
    );
  });

  it('a foreign id inside an own-org body is a reference error, never a link', async () => {
    const api = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    expect(
      (await api.post('teams', { name: 'x', departmentId: h.fx.orgB.department.id })).status,
    ).toBe(422);
    expect(
      (
        await api.post(`memberships/${h.fx.orgA.memberships.employee.id}/grants`, {
          roleId: h.fx.orgB.roles.employee.id,
          scopeType: 'organization',
        })
      ).status,
    ).toBe(404);
    await expectNotFound(await api.get(`departments/${h.fx.orgB.department.id}`));
  });
});

describe('GET /me: permissions held only at a narrower scope', () => {
  it('reports them separately, so the UI can offer the pages of a department Employee without widening any access', async () => {
    const t = await h.freshOrg();
    const dept = await h.factories.department(t.org.id);
    const scoped = await t.addMember('employee', { scope: { type: 'department', id: dept.id } });
    const res = await h.api.as(scoped.user, t.org.id).get<{
      activeOrganization: { permissions: string[]; scopedPermissions: string[] };
    }>('me');
    expect(res.status).toBe(200);
    const { permissions, scopedPermissions } = res.body.activeOrganization;
    // nothing is held organization-wide; the Employee's work permissions are held at the department
    expect(permissions).not.toContain('task.read');
    expect(scopedPermissions).toEqual(expect.arrayContaining(['project.read', 'task.read']));
    expect(scopedPermissions).not.toContain('role.manage');
    // an organization-wide holder gets nothing extra to report for what they already hold everywhere
    const owner = await h.api.as(t.owner.user, t.org.id).get<{
      activeOrganization: { permissions: string[]; scopedPermissions: string[] };
    }>('me');
    expect(owner.body.activeOrganization.permissions).toContain('role.manage');
    expect(owner.body.activeOrganization.scopedPermissions).toEqual([]);
  });
});
