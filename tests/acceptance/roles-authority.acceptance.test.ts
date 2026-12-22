/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ActingClient, TwoOrgsFixture, UserHandle } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditRows,
  bodyOf,
  bootWorld,
  expectError,
  expectOk,
  type World,
} from './support/harness.js';
import { routes } from './support/routes.js';

/**
 * Spec p.17, scenario "Roles and authority":
 *   "Create a scoped custom role, grant it, test allowed and denied actions, revoke it, and confirm access changes.
 *    Verify last-owner protection and the configured self-approval rule."
 * plus p.3 "Restrict role administration so users can delegate permissions only within their grantable scope. Prevent
 * removing the last active owner. Log grants, revocations, and role changes."
 */
let w: World;
let t: TwoOrgsFixture;
beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
});
afterAll(async () => {
  await w?.close();
});

let seq = 0;
const label = (s: string): string => `${s} ${Date.now().toString(36)}${++seq}`;

/** A new internal member of org A (placed in `departmentId`) holding the given system role at organization scope. */
async function memberOf(
  org: TwoOrgsFixture['orgA'],
  departmentId: string | null,
  roleKey: string | null,
): Promise<{ user: UserHandle; membershipId: string; client: ActingClient }> {
  const user = await w.factories.user({
    issuer: w.idp.issuer,
    email: `${label('person').replace(/ /g, '-')}@people.test`,
  });
  const membership = await w.factories.membership(org.id, user.id, { departmentId });
  if (roleKey) await w.factories.grantRole(org.id, membership.id, roleKey);
  return { user, membershipId: membership.id, client: w.as(user, org.id) };
}

describe('a scoped custom role: create, grant, allowed and denied, revoke', () => {
  let deptD1: string;
  let deptD2: string;
  let person: Awaited<ReturnType<typeof memberOf>>;
  let inD1: Awaited<ReturnType<typeof memberOf>>;
  let inD2: Awaited<ReturnType<typeof memberOf>>;
  let owner: ActingClient;
  let role: any;
  let grant: any;

  beforeAll(async () => {
    const { orgA } = t;
    owner = w.as(orgA.users.owner, orgA.id);
    deptD1 = orgA.department.id;
    deptD2 = (await w.factories.department(orgA.id, { name: label('Second department') })).id;
    person = await memberOf(orgA, deptD1, 'employee');
    inD1 = await memberOf(orgA, deptD1, 'employee');
    inD2 = await memberOf(orgA, deptD2, 'employee');
  });

  it('creates a custom role from catalogue permissions (owner only) and lists it', async () => {
    const { orgA } = t;
    role = expectOk(
      await owner.post(routes.roles, {
        name: 'Department directory reader',
        permissions: ['member.read', 'department.manage', 'member.read'],
      }),
      201,
    );
    expect(role).toMatchObject({
      name: 'Department directory reader',
      isSystem: false,
      memberCount: 0,
    });
    expect(role.permissions).toEqual(['department.manage', 'member.read']); // de-duplicated
    const listed = bodyOf(await owner.get(routes.roles)).items.map((r: any) => r.id);
    expect(listed).toContain(role.id);
    expect(expectOk(await owner.get(routes.role(role.id))).id).toBe(role.id);

    // Not for everyone, and only real catalogue permissions.
    expectError(
      await w.as(orgA.users.employee, orgA.id).post(routes.roles, { name: 'x', permissions: [] }),
      403,
    );
    expectError(
      await owner.post(routes.roles, {
        name: 'Bad',
        permissions: ['project.read', 'nope.nothing'],
      }),
      422,
      'UNKNOWN_PERMISSION',
    );
    expectError(await owner.post(routes.roles, { name: '', permissions: [] }), 422);
    const catalogue = bodyOf(await owner.get(routes.permissions)).items.map((p: any) => p.key);
    expect(catalogue).toEqual(
      expect.arrayContaining([
        'project.read',
        'task.assign',
        'approval.decide',
        'social.publish',
        'report.export',
        'role.manage',
      ]),
    );
  });

  it('before the grant the person is denied', async () => {
    expectError(await person.client.get(routes.members), 403);
    expectError(await person.client.get(routes.department(deptD1)), 403);
  });

  it('grants the role at department scope (an unknown department is refused, a grant is not duplicated)', async () => {
    expectError(
      await owner.post(routes.grants(person.membershipId), {
        roleId: role.id,
        scopeType: 'department',
      }),
      422,
    );
    expectError(
      await owner.post(routes.grants(person.membershipId), {
        roleId: role.id,
        scopeType: 'department',
        scopeId: t.orgB.department.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
    grant = expectOk(
      await owner.post(routes.grants(person.membershipId), {
        roleId: role.id,
        scopeType: 'department',
        scopeId: deptD1,
      }),
      201,
    );
    expect(grant).toMatchObject({ roleId: role.id, scopeType: 'department', scopeId: deptD1 });
    expectError(
      await owner.post(routes.grants(person.membershipId), {
        roleId: role.id,
        scopeType: 'department',
        scopeId: deptD1,
      }),
      409,
      'GRANT_EXISTS',
    );
    const grants = bodyOf(await owner.get(routes.grants(person.membershipId)));
    expect(grants.map((g: any) => g.id)).toContain(grant.id);
  });

  it('allowed inside the granted scope', async () => {
    const list = bodyOf(await person.client.get(routes.members, { query: { limit: 100 } }));
    const ids = list.items.map((m: any) => m.id);
    expect(ids).toContain(inD1.membershipId);
    expect(ids).toContain(person.membershipId);
    expect(ids).not.toContain(inD2.membershipId); // other department stays invisible
    expectOk(await person.client.get(routes.member(inD1.membershipId)));
    expectOk(await person.client.get(routes.department(deptD1)));
    const depts = bodyOf(await person.client.get(routes.departments)).items.map((d: any) => d.id);
    expect(depts).toEqual([deptD1]);
  });

  it('denied outside the scope and for every permission the role does not carry', async () => {
    // Outside the department.
    expectError(await person.client.get(routes.member(inD2.membershipId)), 403);
    expectError(await person.client.get(routes.department(deptD2)), 403);
    // Permissions the role lacks.
    expectError(await person.client.post(routes.roles, { name: 'nope', permissions: [] }), 403);
    expectError(
      await person.client.patch(routes.member(inD1.membershipId), {
        departmentId: null,
        expectedUpdatedAt: new Date().toISOString(),
      }),
      403,
    );
    expectError(await person.client.post(routes.suspend(inD1.membershipId), {}), 403);
    expectError(
      await person.client.post(routes.grants(inD1.membershipId), {
        roleId: role.id,
        scopeType: 'department',
        scopeId: deptD1,
      }),
      403,
    );
  });

  it('a permission that is only meaningful organization-wide is inert when granted at department scope', async () => {
    const { orgA } = t;
    const orgWide = expectOk(
      await owner.post(routes.roles, {
        name: label('Org wide role admin'),
        permissions: ['role.manage'],
      }),
      201,
    );
    const holder = await memberOf(orgA, deptD1, 'employee');
    // The grant may be recorded (the owner holds role.manage) but it must not carry organization-level authority.
    const res = await owner.post(routes.grants(holder.membershipId), {
      roleId: orgWide.id,
      scopeType: 'department',
      scopeId: deptD1,
    });
    expect([201, 403]).toContain(res.status);
    expectError(await holder.client.post(routes.roles, { name: 'sneaky', permissions: [] }), 403);
  });

  it('revoking the grant removes access on the very next request', async () => {
    const del = await owner.delete(routes.grant(person.membershipId, grant.id));
    expect(del.status, del.text).toBe(204);
    expectError(await person.client.get(routes.members), 403);
    expectError(await person.client.get(routes.department(deptD1)), 403);
    const grants = bodyOf(await owner.get(routes.grants(person.membershipId)));
    expect(grants.map((g: any) => g.id)).not.toContain(grant.id);
    expectError(await owner.delete(routes.grant(person.membershipId, grant.id)), 404); // already revoked
    // The history is kept (revoked, not erased).
    const stored = await w.inOrg(t.orgA.id, (tx) =>
      tx.membershipRoleGrant.findUniqueOrThrow({ where: { id: grant.id } }),
    );
    expect(stored.revokedAt).not.toBeNull();
  });

  it('editing the role changes the access of everyone who holds it; a role in use cannot be deleted', async () => {
    const regrant = expectOk(
      await owner.post(routes.grants(person.membershipId), {
        roleId: role.id,
        scopeType: 'department',
        scopeId: deptD1,
      }),
      201,
    );
    expectOk(await person.client.get(routes.members));

    const current = expectOk(await owner.get(routes.role(role.id)));
    const edited = expectOk(
      await owner.patch(routes.role(role.id), {
        permissions: ['department.manage'],
        expectedUpdatedAt: current.updatedAt,
      }),
    );
    expect(edited.permissions).toEqual(['department.manage']);
    expectError(await person.client.get(routes.members), 403); // member.read is gone for the holder immediately
    expectOk(await person.client.get(routes.department(deptD1)));

    // Optimistic concurrency: a stale edit is refused, not silently merged.
    expectError(
      await owner.patch(routes.role(role.id), {
        name: 'Stale',
        expectedUpdatedAt: current.updatedAt,
      }),
      409,
      'STALE_VERSION',
    );
    expectError(await owner.delete(routes.role(role.id)), 409, 'ROLE_IN_USE');

    expect((await owner.delete(routes.grant(person.membershipId, regrant.id))).status).toBe(204);
    expect((await owner.delete(routes.role(role.id))).status).toBe(204);
    expectError(await owner.get(routes.role(role.id)), 404);
    expectError(await person.client.get(routes.department(deptD1)), 403);
  });

  it('system roles are immutable', async () => {
    const { orgA } = t;
    const employee = expectOk(await owner.get(routes.role(orgA.roles.employee.id)));
    expectError(
      await owner.patch(routes.role(orgA.roles.employee.id), {
        name: 'Renamed',
        expectedUpdatedAt: employee.updatedAt,
      }),
      409,
      'SYSTEM_ROLE_IMMUTABLE',
    );
    expectError(
      await owner.delete(routes.role(orgA.roles.employee.id)),
      409,
      'SYSTEM_ROLE_IMMUTABLE',
    );
  });

  it('every create, grant, revoke, edit and delete is in the audit log with actor, resource and before/after', async () => {
    const { orgA } = t;
    const ops = async (operation: string) =>
      auditRows(w, orgA.id, { operation, outcome: 'success' });
    const created = (await ops('role.create')).find((r) => r.resourceId === role.id);
    expect(created?.actorUserId).toBe(orgA.users.owner.id);
    expect([...(created?.summary as any).after.permissions].sort()).toEqual([
      'department.manage',
      'member.read',
    ]);

    const granted = (await ops('grant.create')).filter((r) => r.resourceId === person.membershipId);
    expect(granted).toHaveLength(2);
    expect(granted[0]?.summary).toMatchObject({
      grantId: grant.id,
      scopeType: 'department',
      scopeId: deptD1,
      role: { id: role.id },
    });

    const revoked = (await ops('grant.revoke')).filter((r) => r.resourceId === person.membershipId);
    expect(revoked).toHaveLength(2);
    expect(revoked[0]?.summary).toMatchObject({ grantId: grant.id });

    const updated = (await ops('role.update')).find((r) => r.resourceId === role.id);
    expect([...(updated?.summary as any).before.permissions].sort()).toEqual([
      'department.manage',
      'member.read',
    ]);
    expect((updated?.summary as any).after.permissions).toEqual(['department.manage']);

    const deleted = (await ops('role.delete')).find((r) => r.resourceId === role.id);
    expect((deleted?.summary as any).before.name).toBe('Department directory reader');
    for (const r of [created, updated, deleted]) {
      expect(r?.organizationId).toBe(orgA.id);
      expect(typeof r?.correlationId).toBe('string');
    }
    // Same changes are published as domain events (transactional outbox) for later consumers.
    const events = await w.inOrg(orgA.id, (tx) =>
      tx.outboxEvent.findMany({
        where: {
          resourceId: person.membershipId,
          eventType: { in: ['member.grant_created', 'member.grant_revoked'] },
        },
      }),
    );
    expect(events.map((e) => e.eventType).sort()).toEqual([
      'member.grant_created',
      'member.grant_created',
      'member.grant_revoked',
      'member.grant_revoked',
    ]);
  });

  it('the audit API shows these changes to people who may read audit logs, and only to them', async () => {
    const { orgA, orgB } = t;
    const res = await owner.get(routes.auditLogs, {
      query: { operation: 'grant.create', limit: 100 },
    });
    const items: any[] = expectOk(res).items;
    expect(
      items.some((i) => i.operation === 'grant.create' && i.resourceId === person.membershipId),
    ).toBe(true);
    expect(items.every((i) => i.organizationId === undefined || i.organizationId === orgA.id)).toBe(
      true,
    );
    expectError(await w.as(orgA.users.employee, orgA.id).get(routes.auditLogs), 403);
    const other = expectOk(
      await w.as(orgB.users.owner, orgB.id).get(routes.auditLogs, { query: { limit: 100 } }),
    ).items;
    expect(other.some((i: any) => i.resourceId === person.membershipId)).toBe(false);
  });
});

describe('delegation only within the grantable scope', () => {
  let d1: string;
  let d2: string;
  let manager: Awaited<ReturnType<typeof memberOf>>;
  let target: Awaited<ReturnType<typeof memberOf>>;
  beforeAll(async () => {
    const { orgA } = t;
    d1 = (await w.factories.department(orgA.id, { name: label('Delegation D1') })).id;
    d2 = (await w.factories.department(orgA.id, { name: label('Delegation D2') })).id;
    manager = await memberOf(orgA, d1, null);
    await w.factories.grantRole(orgA.id, manager.membershipId, 'department_manager', {
      type: 'department',
      id: d1,
    });
    target = await memberOf(orgA, d1, null);
  });

  it('only an owner gives and removes roles, a department manager not even in their department', async () => {
    const owner = w.as(t.orgA.users.owner, t.orgA.id);
    const body = { roleId: t.orgA.roles.employee.id, scopeType: 'department', scopeId: d1 };
    const url = routes.grants(target.membershipId);
    expectError(await manager.client.post(url, body), 403, 'DELEGATION_DENIED');
    const g = expectOk(await owner.post(url, body), 201);
    expect(g.scopeId).toBe(d1);
    const one = routes.grant(target.membershipId, g.id);
    expectError(await manager.client.delete(one), 403, 'DELEGATION_DENIED');
    expect((await owner.delete(one)).status).toBe(204);
  });

  it('...but not in another department, not organization-wide, not above their own role, and not to themselves', async () => {
    const { orgA } = t;
    const attempt = (
      roleId: string,
      scopeType: string,
      scopeId?: string,
      who = target.membershipId,
    ) =>
      manager.client.post(routes.grants(who), {
        roleId,
        scopeType,
        ...(scopeId ? { scopeId } : {}),
      });
    expectError(await attempt(orgA.roles.employee.id, 'department', d2), 403, 'DELEGATION_DENIED');
    expectError(await attempt(orgA.roles.employee.id, 'organization'), 403, 'DELEGATION_DENIED');
    expectError(await attempt(orgA.roles.owner.id, 'department', d1), 403, 'DELEGATION_DENIED');
    expectError(
      await attempt(orgA.roles.marketing_manager.id, 'department', d1),
      403,
      'DELEGATION_DENIED',
    );
    // Self-escalation: the same rule applies to the person doing the granting.
    expectError(
      await attempt(orgA.roles.executive.id, 'department', d1, manager.membershipId),
      403,
      'DELEGATION_DENIED',
    );
    expectError(
      await attempt(orgA.roles.owner.id, 'department', d1, manager.membershipId),
      403,
      'DELEGATION_DENIED',
    );
    const mine = bodyOf(
      await w.as(orgA.users.owner, orgA.id).get(routes.grants(manager.membershipId)),
    );
    expect(mine.map((g: any) => g.roleKey)).toEqual(['department_manager']);
    // Refusals are evidence: recorded with outcome "denied".
    const denied = await auditRows(w, orgA.id, { operation: 'grant.create', outcome: 'denied' });
    expect(denied.length).toBeGreaterThanOrEqual(5);
    expect(denied.every((r) => r.actorUserId === manager.user.id)).toBe(true);
  });

  it('a department manager cannot administer roles or revoke grants outside their department', async () => {
    const { orgA } = t;
    expectError(
      await manager.client.post(routes.roles, { name: 'x', permissions: ['project.read'] }),
      403,
    );
    const outsider = await memberOf(orgA, d2, null);
    const outsiderGrant = await w.factories.grantRole(orgA.id, outsider.membershipId, 'employee', {
      type: 'department',
      id: d2,
    });
    expectError(await manager.client.get(routes.member(outsider.membershipId)), 403);
    expectError(
      await manager.client.delete(routes.grant(outsider.membershipId, outsiderGrant.id)),
      403,
    );
  });

  it('someone who may define roles cannot give a role more than they hold, nor widen their own role', async () => {
    const { orgA } = t;
    const owner = w.as(orgA.users.owner, orgA.id);
    const admin = await memberOf(orgA, d1, null);
    const adminRole = expectOk(
      await owner.post(routes.roles, {
        name: label('Role administrator'),
        permissions: ['role.manage', 'role.grant', 'project.read'],
      }),
      201,
    );
    expectOk(
      await owner.post(routes.grants(admin.membershipId), {
        roleId: adminRole.id,
        scopeType: 'organization',
      }),
      201,
    );

    const ok = await admin.client.post(routes.roles, {
      name: label('Narrow'),
      permissions: ['project.read'],
    });
    expectOk(ok, 201);
    const tooMuch = await admin.client.post(routes.roles, {
      name: label('Wide'),
      permissions: ['project.read', 'audit.export'],
    });
    expectError(tooMuch, 403, 'DELEGATION_DENIED');
    expect(bodyOf(tooMuch).error.details.missingPermissions).toEqual(['audit.export']);

    const current = expectOk(await admin.client.get(routes.role(adminRole.id)));
    expectError(
      await admin.client.patch(routes.role(adminRole.id), {
        permissions: [...current.permissions, 'audit.export'],
        expectedUpdatedAt: current.updatedAt,
      }),
      403,
      'DELEGATION_DENIED',
    );
    const after = expectOk(await owner.get(routes.role(adminRole.id)));
    expect(after.permissions).toEqual(current.permissions);
  });
});

describe('last-owner protection and owner transfer', () => {
  let o: TwoOrgsFixture['orgB'];
  let owner: ActingClient;
  const activeOwners = async (): Promise<number> =>
    w.inOrg(o.id, async (tx) =>
      tx.membership.count({
        where: {
          organizationId: o.id,
          status: 'active',
          grants: { some: { revokedAt: null, role: { key: 'owner', isSystem: true } } },
        },
      }),
    );
  const ownerGrantId = async (membershipId: string): Promise<string> => {
    const grants = bodyOf(await owner.get(routes.grants(membershipId)));
    return grants.find((g: any) => g.roleKey === 'owner').id;
  };

  beforeAll(async () => {
    o = (await w.freshTenants()).orgB;
    owner = w.as(o.users.owner, o.id);
  });

  it('the organization starts with exactly one active owner', async () => {
    expect(await activeOwners()).toBe(1);
  });

  it('the sole owner cannot suspend, remove or demote themselves', async () => {
    expectError(
      await owner.post(routes.suspend(o.memberships.owner.id), {}),
      409,
      'CANNOT_TARGET_SELF',
    );
    expectError(
      await owner.delete(routes.member(o.memberships.owner.id), { body: {} }),
      409,
      'CANNOT_TARGET_SELF',
    );
    expectError(
      await owner.delete(
        routes.grant(o.memberships.owner.id, await ownerGrantId(o.memberships.owner.id)),
      ),
      409,
      'LAST_OWNER',
    );
    expect(await activeOwners()).toBe(1);
  });

  it('someone who may suspend members still cannot touch an owner', async () => {
    const hr = await memberOf(o, o.department.id, null);
    const hrRole = expectOk(
      await owner.post(routes.roles, {
        name: label('Member admin'),
        permissions: ['member.read', 'member.manage', 'member.suspend'],
      }),
      201,
    );
    expectOk(
      await owner.post(routes.grants(hr.membershipId), {
        roleId: hrRole.id,
        scopeType: 'organization',
      }),
      201,
    );
    expectOk(await hr.client.get(routes.members));
    expectError(
      await hr.client.post(routes.suspend(o.memberships.owner.id), {}),
      403,
      'OWNER_PROTECTED',
    );
    expectError(
      await hr.client.delete(routes.member(o.memberships.owner.id), { body: {} }),
      403,
      'OWNER_PROTECTED',
    );
    expect(await activeOwners()).toBe(1);
  });

  it('ownership moves only to an active member of the same organization, with an explicit confirmation', async () => {
    const successor = o.memberships.executive;
    expectError(
      await owner.post(routes.transferOwnership(o.id), {
        successorMembershipId: successor.id,
        confirm: 'yes',
      }),
      422,
    );
    expectError(
      await owner.post(routes.transferOwnership(o.id), {
        successorMembershipId: t.orgA.memberships.executive.id,
        confirm: 'TRANSFER',
      }),
      404,
    );
    // A suspended successor is not an active successor.
    expectOk(await owner.post(routes.suspend(successor.id), {}));
    const refused = await owner.post(routes.transferOwnership(o.id), {
      successorMembershipId: successor.id,
      confirm: 'TRANSFER',
    });
    expect([403, 409, 422]).toContain(refused.status);
    expect(refused.ok).toBe(false);
    expect(await activeOwners()).toBe(1);
    expectOk(await owner.post(routes.reactivate(successor.id), {}));
  });

  it('transfer: the successor becomes owner, the previous owner keeps only the chosen non-owner role, the organization is never ownerless', async () => {
    const successor = o.memberships.executive;
    const res = await owner.post(routes.transferOwnership(o.id), {
      successorMembershipId: successor.id,
      confirm: 'TRANSFER',
      demoteToRoleId: o.roles.department_manager.id,
    });
    expect(expectOk(res).ownerMembershipId).toBe(successor.id);
    expect(await activeOwners()).toBe(1);

    const newOwner = w.as(o.users.executive, o.id);
    const mine = bodyOf(await newOwner.get(routes.me)).activeOrganization;
    expect(mine.roles.map((r: any) => r.key)).toContain('owner');
    const previous = bodyOf(await owner.get(routes.me)).activeOrganization;
    expect(previous.roles.map((r: any) => r.key)).toEqual(['department_manager']);
    expectOk(await newOwner.get(routes.permissions));
    expectError(
      await owner.patch(routes.organization(o.id), {
        name: 'Old owner edit',
        expectedUpdatedAt: new Date().toISOString(),
      }),
      403,
    );
    const before = expectOk(await newOwner.get(routes.organization(o.id)));
    expectOk(
      await newOwner.patch(routes.organization(o.id), {
        name: before.name,
        defaultLocale: 'ar',
        expectedUpdatedAt: before.updatedAt,
      }),
    );

    const audit = await auditRows(w, o.id, {
      operation: 'organization.transfer_ownership',
      outcome: 'success',
    });
    expect(audit).toHaveLength(1);
    // The earlier refused attempt (suspended successor) is evidence too.
    expect(
      await auditRows(w, o.id, { operation: 'organization.transfer_ownership', outcome: 'denied' }),
    ).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(o.users.owner.id);
    expect(audit[0]?.summary).toMatchObject({
      fromMembershipId: o.memberships.owner.id,
      toMembershipId: successor.id,
    });
  });

  it('with two owners one may leave; two owners removing each other at once leave exactly one', async () => {
    const a = w.as(o.users.executive, o.id); // owner after the transfer
    const second = o.memberships.project_manager;
    expectOk(
      await a.post(routes.grants(second.id), {
        roleId: o.roles.owner.id,
        scopeType: 'organization',
      }),
      201,
    );
    expect(await activeOwners()).toBe(2);
    const b = w.as(o.users.project_manager, o.id);
    const ownerGrantOf = async (membershipId: string): Promise<string> =>
      bodyOf(await a.get(routes.grants(membershipId))).find((g: any) => g.roleKey === 'owner').id;
    const aGrant = await ownerGrantOf(o.memberships.executive.id);
    const bGrant = await ownerGrantOf(second.id);

    const [ra, rb] = await Promise.all([
      a.delete(routes.grant(second.id, bGrant)),
      b.delete(routes.grant(o.memberships.executive.id, aGrant)),
    ]);
    const statuses = [ra.status, rb.status].sort();
    expect(statuses[0], `${ra.status} ${ra.text} / ${rb.status} ${rb.text}`).toBe(204);
    expect([403, 409]).toContain(statuses[1]);
    expect(await activeOwners()).toBe(1);
  });
});

describe('separation of duties in access administration (the p.17 "self-approval" rule that exists in Phase 1)', () => {
  // The configured self-approval rule for APPROVAL REQUESTS is a workflow rule of the approval engine (task 2.9; see
  // docs/rbac-matrix.md). What Phase 1 owns is the access-administration equivalent: nobody may approve their own access.
  it('a member cannot grant themselves authority they do not hold, nor remove their own suspension', async () => {
    const { orgA } = t;
    const lead = await memberOf(orgA, orgA.department.id, 'team_lead');
    expectError(
      await lead.client.post(routes.grants(lead.membershipId), {
        roleId: orgA.roles.owner.id,
        scopeType: 'organization',
      }),
      403,
    );
    expectError(await lead.client.post(routes.reactivate(lead.membershipId), {}), 403);
    const grants = bodyOf(
      await w.as(orgA.users.owner, orgA.id).get(routes.grants(lead.membershipId)),
    );
    expect(grants.map((g: any) => g.roleKey)).toEqual(['team_lead']);
  });

  it('an invitation cannot be accepted by the person who sent it on behalf of another address', async () => {
    const { orgA } = t;
    const custom = await w.factories.role(orgA.id, { permissions: ['project.read'] });
    const issued = expectOk(
      await w.as(orgA.users.owner, orgA.id).post(routes.invitations(orgA.id), {
        email: `someone-${Date.now()}@invitees.test`,
        roleId: custom.id,
      }),
      201,
    );
    const token = decodeURIComponent(issued.inviteLink.split('/').pop());
    expectError(
      await w.as(orgA.users.owner, null).post(routes.inviteAccept(token)),
      403,
      'INVITATION_EMAIL_MISMATCH',
    );
  });
});
