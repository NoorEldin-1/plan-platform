/* eslint-disable @typescript-eslint/no-explicit-any */
import { withTenant, type Tx } from '@plan/database';
import {
  crossTenantMatrix,
  type MatrixActor,
  type MatrixCase,
  type MatrixResource,
  type TwoOrgsFixture,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditRows,
  bodyOf,
  bootWorld,
  expectError,
  expectOk,
  ROLE_KEYS,
  type World,
} from './support/harness.js';
import { routes } from './support/routes.js';

/**
 * Spec p.17, scenario "Organization and access" (API part):
 *   "Create two organizations, invite members, and exercise distinct roles. Direct API requests, exports, WebSocket
 *    subscriptions, and worker jobs cannot access the other organization's resources."
 * The invitation half lives in invitations.acceptance.test.ts. WebSocket and queue-consumer isolation are Phase 2
 * (task 2.14); the database layer those jobs run on (plan_app + RLS) is exercised here.
 */
let w: World;
beforeAll(async () => {
  w = await bootWorld();
});
afterAll(async () => {
  await w?.close();
});

type RoleKey = (typeof ROLE_KEYS)[number];

describe('two isolated organizations', () => {
  let fresh: TwoOrgsFixture;
  beforeAll(async () => {
    fresh = await w.freshTenants();
  });

  it('each organization has its own owner, roles and structure', async () => {
    const { orgA, orgB } = fresh;
    expect(orgA.id).not.toBe(orgB.id);
    const a = bodyOf(await w.as(orgA.users.owner, orgA.id).get(routes.organization(orgA.id)));
    const b = bodyOf(await w.as(orgB.users.owner, orgB.id).get(routes.organization(orgB.id)));
    expect(a.id).toBe(orgA.id);
    expect(b.id).toBe(orgB.id);
    expect(a.name).toContain('Org A');
    expect(b.name).toContain('Org B');
    // One user per default role in each organization.
    expect(a.memberCount).toBe(ROLE_KEYS.length);
    expect(b.memberCount).toBe(ROLE_KEYS.length);
  });

  it("the organization switcher lists only the caller's own organizations", async () => {
    const { orgA, orgB } = w.fx;
    const mine = bodyOf(await w.as(orgA.users.owner, null).get(routes.myOrganizations));
    expect(mine.organizations.map((o: any) => o.organizationId)).toEqual([orgA.id]);
    const theirs = bodyOf(await w.as(orgB.users.owner, null).get(routes.myOrganizations));
    expect(theirs.organizations.map((o: any) => o.organizationId)).toEqual([orgB.id]);
  });

  it('naming the other organization in X-Org-Id never yields an active organization', async () => {
    const { orgA, orgB } = w.fx;
    const me = bodyOf(await w.as(orgA.users.owner, orgB.id).get(routes.me));
    expect(me.activeOrganization).toBeNull();
    expect(me.activeOrganizationError).toBe('NOT_A_MEMBER');
  });

  it('an organization-scoped route needs a well-formed X-Org-Id', async () => {
    const { orgA } = w.fx;
    expectError(
      await w.as(orgA.users.owner, null).get(routes.members),
      400,
      'ORGANIZATION_REQUIRED',
    );
    expectError(
      await w.as(orgA.users.owner, 'not-a-uuid').get(routes.members),
      400,
      'ORGANIZATION_INVALID',
    );
    expectError(await w.http.anonymous(orgA.id).get(routes.members), 401, 'UNAUTHENTICATED');
  });
});

describe('distinct roles', () => {
  type Probe = {
    name: string;
    allowed: readonly RoleKey[];
    call: (c: ReturnType<World['as']>, orgId: string, fx: World['fx']['orgA']) => Promise<any>;
    /** Reads also assert the allowed roles succeed; writes only assert the denied ones (no side effects). */
    kind: 'read' | 'write';
  };
  const READ_MEMBERS = ['owner', 'executive', 'department_manager'] as const;

  const probes: Probe[] = [
    {
      name: 'GET /members (member.read)',
      allowed: READ_MEMBERS,
      kind: 'read',
      call: (c) => c.get(routes.members),
    },
    {
      name: 'GET /departments (department.manage or member.read)',
      allowed: READ_MEMBERS,
      kind: 'read',
      call: (c) => c.get(routes.departments),
    },
    {
      name: 'GET /teams (team.manage or member.read)',
      allowed: READ_MEMBERS,
      kind: 'read',
      call: (c) => c.get(routes.teams),
    },
    {
      name: 'GET /roles (role.manage, role.grant, member.invite or member.read)',
      allowed: ['owner', 'executive', 'department_manager', 'project_manager'],
      kind: 'read',
      call: (c) => c.get(routes.roles),
    },
    {
      name: 'GET /permissions (role.manage or role.grant)',
      allowed: ['owner', 'department_manager', 'project_manager'],
      kind: 'read',
      call: (c) => c.get(routes.permissions),
    },
    {
      // A client account is portal-only (task 3.11): the global lockout refuses it here with PORTAL_ONLY.
      name: 'GET /organizations/:id (any active internal member)',
      allowed: ROLE_KEYS.filter((key) => key !== 'client'),
      kind: 'read',
      call: (c, orgId) => c.get(routes.organization(orgId)),
    },
    {
      name: 'POST /roles (role.manage)',
      allowed: ['owner'],
      kind: 'write',
      call: (c) =>
        c.post(routes.roles, { name: 'Should not exist', permissions: ['project.read'] }),
    },
    {
      name: 'PATCH /organizations/:id (org.manage)',
      allowed: ['owner'],
      kind: 'write',
      call: (c, orgId) =>
        c.patch(routes.organization(orgId), {
          name: 'Hijacked',
          expectedUpdatedAt: new Date().toISOString(),
        }),
    },
    {
      name: 'POST /organizations/:id/transfer-ownership (org.transfer_ownership)',
      allowed: ['owner'],
      kind: 'write',
      call: (c, orgId, fx) =>
        c.post(routes.transferOwnership(orgId), {
          successorMembershipId: fx.memberships.employee.id,
          confirm: 'TRANSFER',
        }),
    },
    {
      name: 'POST /members/:id/suspend (member.suspend)',
      allowed: ['owner'],
      kind: 'write',
      call: (c, _orgId, fx) => c.post(routes.suspend(fx.memberships.employee.id), {}),
    },
    {
      name: 'POST /memberships/:id/grants (role.grant)',
      allowed: ['owner', 'department_manager', 'project_manager'],
      kind: 'write',
      call: (c, _orgId, fx) =>
        c.post(routes.grants(fx.memberships.publisher.id), {
          roleId: fx.roles.owner.id,
          scopeType: 'organization',
        }),
    },
  ];

  for (const probe of probes) {
    describe(probe.name, () => {
      for (const key of ROLE_KEYS) {
        const allowed = probe.allowed.includes(key);
        if (allowed && probe.kind === 'write') continue;
        it(`${key} -> ${allowed ? 'allowed' : 'denied (403)'}`, async () => {
          const { orgA } = w.fx;
          const res = await probe.call(w.as(orgA.users[key], orgA.id), orgA.id, orgA);
          if (allowed) expect(res.status, res.text).toBe(200);
          else expectError(res, 403);
        });
      }
    });
  }

  it('denied writes changed nothing', async () => {
    const { orgA } = w.fx;
    const roles = await w.inOrg(orgA.id, (tx) =>
      tx.role.findMany({ where: { name: 'Should not exist' } }),
    );
    expect(roles).toHaveLength(0);
    const employee = await w.inOrg(orgA.id, (tx) =>
      tx.membership.findUniqueOrThrow({ where: { id: orgA.memberships.employee.id } }),
    );
    expect(employee.status).toBe('active');
  });

  it('an owner creates structure (department) and it is audited', async () => {
    const { orgA } = w.fx;
    const res = await w.as(orgA.users.owner, orgA.id).post(routes.departments, { name: 'Finance' });
    const dept = expectOk(res, 201);
    expect(dept.name).toBe('Finance');
    const rows = await auditRows(w, orgA.id, {
      operation: 'department.create',
      resourceId: dept.id,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorUserId).toBe(orgA.users.owner.id);
    expect(rows[0]?.outcome).toBe('success');
  });

  it('the same person holds different authority in different organizations (organization switch)', async () => {
    const { orgA, orgB } = w.fx;
    const person = await w.factories.user({
      issuer: w.idp.issuer,
      email: `switcher-${Date.now()}@example.test`,
    });
    const mA = await w.factories.membership(orgA.id, person.id);
    const mB = await w.factories.membership(orgB.id, person.id);
    await w.factories.grantRole(orgA.id, mA.id, orgA.roles.employee.id);
    await w.factories.grantRole(orgB.id, mB.id, orgB.roles.executive.id);

    const inA = bodyOf(await w.as(person, orgA.id).get(routes.me)).activeOrganization;
    const inB = bodyOf(await w.as(person, orgB.id).get(routes.me)).activeOrganization;
    expect(inA.roles.map((r: any) => r.key)).toEqual(['employee']);
    expect(inB.roles.map((r: any) => r.key)).toEqual(['executive']);
    expect(inA.permissions).not.toContain('member.read');
    expect(inB.permissions).toContain('member.read');

    expectError(await w.as(person, orgA.id).get(routes.members), 403);
    expectOk(await w.as(person, orgB.id).get(routes.members));
  });
});

describe('direct API requests cannot reach the other organization', () => {
  let fresh: TwoOrgsFixture;
  beforeAll(async () => {
    fresh = await w.freshTenants();
  });
  const org = () => fresh;

  /**
   * An actor who lacks the permission is refused (403) before the resource is even looked up, which reveals nothing;
   * an actor who holds the permission must get "not found" for another tenant's id. `strict` marks the latter.
   */
  async function check(c: MatrixCase, strict: boolean): Promise<void> {
    const res = await c.run(w.http);
    const want =
      c.expected === 'not_found' && !strict ? [403, 404] : [c.expected === 'forbidden' ? 403 : 404];
    expect(want, `${c.title}: HTTP ${res.status} ${res.text.slice(0, 300)}`).toContain(res.status);
    expect(res.text).not.toMatch(/"(email|name|displayName)"/);
  }
  const resourcesOf = (side: 'orgA' | 'orgB'): MatrixResource[] => {
    const o = org()[side];
    return [
      { name: 'organization', orgId: o.id, path: routes.organization(o.id) },
      { name: 'member', orgId: o.id, path: routes.member(o.memberships.employee.id) },
      { name: 'member grants', orgId: o.id, path: routes.grants(o.memberships.employee.id) },
      { name: 'role', orgId: o.id, path: routes.role(o.roles.employee.id) },
      { name: 'department', orgId: o.id, path: routes.department(o.department.id) },
      { name: 'team', orgId: o.id, path: routes.team(o.team.id) },
    ];
  };
  const writesOf = (side: 'orgA' | 'orgB'): MatrixResource[] => {
    const o = org()[side];
    const stale = new Date().toISOString();
    return [
      {
        name: 'rename organization',
        orgId: o.id,
        path: routes.organization(o.id),
        method: 'PATCH',
        body: { name: 'Hijacked', expectedUpdatedAt: stale },
      },
      {
        name: 'move member',
        orgId: o.id,
        path: routes.member(o.memberships.employee.id),
        method: 'PATCH',
        body: { departmentId: null, expectedUpdatedAt: stale },
      },
      {
        name: 'suspend member',
        orgId: o.id,
        path: routes.suspend(o.memberships.employee.id),
        method: 'POST',
        body: {},
      },
      {
        name: 'remove member',
        orgId: o.id,
        path: routes.member(o.memberships.employee.id),
        method: 'DELETE',
        body: {},
      },
      {
        name: 'grant owner role',
        orgId: o.id,
        path: routes.grants(o.memberships.employee.id),
        method: 'POST',
        body: { roleId: o.roles.owner.id, scopeType: 'organization' },
      },
      {
        name: 'edit role',
        orgId: o.id,
        path: routes.role(o.roles.employee.id),
        method: 'PATCH',
        body: { name: 'Hijacked', expectedUpdatedAt: stale },
      },
      {
        name: 'delete role',
        orgId: o.id,
        path: routes.role(o.roles.employee.id),
        method: 'DELETE',
      },
      {
        name: 'rename department',
        orgId: o.id,
        path: routes.department(o.department.id),
        method: 'PATCH',
        body: { name: 'Hijacked', expectedUpdatedAt: stale },
      },
      {
        name: 'delete department',
        orgId: o.id,
        path: routes.department(o.department.id),
        method: 'DELETE',
      },
      { name: 'delete team', orgId: o.id, path: routes.team(o.team.id), method: 'DELETE' },
    ];
  };
  const STRICT_READERS: string[] = [];
  const STRICT_WRITERS: string[] = [];
  const actors = (): MatrixActor[] => {
    const { orgA, orgB } = org();
    STRICT_READERS.length = 0;
    STRICT_WRITERS.length = 0;
    STRICT_READERS.push(
      orgA.users.owner.id,
      orgB.users.owner.id,
      orgA.users.department_manager.id,
      orgB.users.department_manager.id,
    );
    STRICT_WRITERS.push(orgA.users.owner.id, orgB.users.owner.id);
    return [
      { name: 'org A owner', user: orgA.users.owner, orgId: orgA.id },
      { name: 'org A department manager', user: orgA.users.department_manager, orgId: orgA.id },
      { name: 'org A employee', user: orgA.users.employee, orgId: orgA.id },
      { name: 'org B owner', user: orgB.users.owner, orgId: orgB.id },
      { name: 'org B department manager', user: orgB.users.department_manager, orgId: orgB.id },
      { name: 'org B employee', user: orgB.users.employee, orgId: orgB.id },
    ];
  };

  // Test cases are generated when each test runs, because the fixtures only exist after beforeAll.
  it('every read of a foreign resource is concealed (404) or refused (403), in both directions', async () => {
    const cases = [
      ...crossTenantMatrix(resourcesOf('orgA'), actors()),
      ...crossTenantMatrix(resourcesOf('orgB'), actors()),
    ];
    // 2 sides x 6 resources x 3 foreign actors x 2 header variants
    expect(cases).toHaveLength(2 * 6 * 3 * 2);
    for (const c of cases) await check(c, STRICT_READERS.includes(c.actor.user.id));
  });

  it('every write against a foreign resource is concealed (404) or refused (403), in both directions', async () => {
    const cases = [
      ...crossTenantMatrix(writesOf('orgA'), actors()),
      ...crossTenantMatrix(writesOf('orgB'), actors()),
    ];
    expect(cases).toHaveLength(2 * 10 * 3 * 2);
    for (const c of cases) await check(c, STRICT_WRITERS.includes(c.actor.user.id));
  });

  it('foreign writes changed nothing in either organization', async () => {
    for (const o of [fresh.orgA, fresh.orgB]) {
      const org = await w.inOrg(o.id, (tx) =>
        tx.organization.findUniqueOrThrow({ where: { id: o.id } }),
      );
      expect(org.name).not.toBe('Hijacked');
      const members = await w.inOrg(o.id, (tx) =>
        tx.membership.findMany({ where: { organizationId: o.id } }),
      );
      expect(members).toHaveLength(ROLE_KEYS.length);
      expect(members.every((m) => m.status === 'active')).toBe(true);
      const roles = await w.inOrg(o.id, (tx) =>
        tx.role.findMany({ where: { organizationId: o.id } }),
      );
      expect(roles.map((r) => r.name)).not.toContain('Hijacked');
      const dept = await w.inOrg(o.id, (tx) =>
        tx.department.findUnique({ where: { id: o.department.id } }),
      );
      expect(dept?.name).not.toBe('Hijacked');
      const employeeGrants = await w.inOrg(o.id, (tx) =>
        tx.membershipRoleGrant.findMany({
          where: { membershipId: o.memberships.employee.id, revokedAt: null },
          include: { role: true },
        }),
      );
      expect(employeeGrants.map((g) => g.role.key)).toEqual(['employee']);
    }
  });

  it('list endpoints return only the caller organization (no foreign ids, names or e-mails)', async () => {
    const { orgA, orgB } = fresh;
    for (const [mine, theirs] of [
      [orgA, orgB],
      [orgB, orgA],
    ] as const) {
      const c = w.as(mine.users.owner, mine.id);
      const members = bodyOf(await c.get(routes.members, { query: { limit: 100 } }));
      const emails = members.items.map((m: any) => m.email);
      expect(emails).toHaveLength(ROLE_KEYS.length);
      for (const key of ROLE_KEYS) {
        expect(emails).toContain(mine.users[key].email);
        expect(emails).not.toContain(theirs.users[key].email);
      }
      const roles = bodyOf(await c.get(routes.roles));
      const roleIds = roles.items.map((r: any) => r.id);
      for (const key of ROLE_KEYS) {
        expect(roleIds).toContain(mine.roles[key].id);
        expect(roleIds).not.toContain(theirs.roles[key].id);
      }
      const depts = bodyOf(await c.get(routes.departments));
      expect(depts.items.map((d: any) => d.id)).not.toContain(theirs.department.id);
      const teams = bodyOf(await c.get(routes.teams));
      expect(teams.items.map((t: any) => t.id)).not.toContain(theirs.team.id);
    }
  });

  it('a foreign reference inside an own-organization write is rejected (department parent / manager)', async () => {
    const { orgA, orgB } = fresh;
    const c = w.as(orgB.users.owner, orgB.id);
    expectError(
      await c.post(routes.departments, { name: 'Cross link', parentId: orgA.department.id }),
      422,
      'REFERENCE_INVALID',
    );
    expectError(
      await c.post(routes.departments, {
        name: 'Cross manager',
        managerMembershipId: orgA.memberships.owner.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
    expectError(
      await c.post(routes.grants(orgB.memberships.employee.id), {
        roleId: orgA.roles.owner.id,
        scopeType: 'organization',
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('worker jobs and exports run on the same tenant boundary (database layer)', () => {
  // Queue consumers, WebSocket subscriptions and export jobs arrive in Phase 2 (task 2.14). What exists in Phase 1 is
  // the layer they all stand on: the runtime role plan_app under RLS. A worker acting for org B must read nothing of
  // org A and must not be able to write into it.
  it('a worker in org B context reads no org A outbox, audit, invitation, grant, member, role or idempotency rows', async () => {
    const { orgA, orgB } = w.fx;
    await w
      .as(orgA.users.owner, orgA.id)
      .post(routes.departments, { name: `Outbox seed ${Date.now()}` });
    await w.inOrg(orgA.id, (tx) =>
      tx.idempotencyKey.create({
        data: {
          organizationId: orgA.id,
          key: `acceptance-${Date.now()}`,
          requestHash: 'h',
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      }),
    );
    await w.factories.invitation(orgA.id, { email: `pending-${Date.now()}@example.test` });

    // Sanity: the rows exist and org A's own context sees them.
    const own = await withTenant(
      orgA.id,
      orgA.users.owner.id,
      async (tx) => ({
        outbox: await tx.outboxEvent.count(),
        audit: await tx.auditLog.count(),
        invitations: await tx.invitation.count(),
        idem: await tx.idempotencyKey.count(),
      }),
      { db: w.appDb },
    );
    expect(own.outbox).toBeGreaterThan(0);
    expect(own.audit).toBeGreaterThan(0);
    expect(own.invitations).toBeGreaterThan(0);
    expect(own.idem).toBeGreaterThan(0);

    // Org B's context, asking for org A explicitly and without a filter, still gets nothing of A.
    const seen = await withTenant(
      orgB.id,
      orgB.users.owner.id,
      async (tx) => {
        const byOrg = { organizationId: orgA.id };
        return {
          outbox: await tx.outboxEvent.findMany({ where: byOrg }),
          audit: await tx.auditLog.findMany({ where: byOrg }),
          invitations: await tx.invitation.findMany({ where: byOrg }),
          idem: await tx.idempotencyKey.findMany({ where: byOrg }),
          memberships: await tx.membership.findMany({ where: byOrg }),
          grants: await tx.membershipRoleGrant.findMany({ where: byOrg }),
          roles: await tx.role.findMany({ where: byOrg }),
          unfilteredOrgIds: new Set((await tx.outboxEvent.findMany()).map((e) => e.organizationId)),
        };
      },
      { db: w.appDb },
    );
    expect(seen.outbox).toHaveLength(0);
    expect(seen.audit).toHaveLength(0);
    expect(seen.invitations).toHaveLength(0);
    expect(seen.idem).toHaveLength(0);
    expect(seen.memberships).toHaveLength(0);
    expect(seen.grants).toHaveLength(0);
    expect(seen.roles).toHaveLength(0);
    expect(seen.unfilteredOrgIds.has(orgA.id)).toBe(false);
  });

  it('a worker in org B context cannot enqueue events or write audit rows into org A', async () => {
    const { orgA, orgB } = w.fx;
    await expect(
      withTenant(
        orgB.id,
        orgB.users.owner.id,
        (tx) =>
          tx.outboxEvent.create({ data: { organizationId: orgA.id, eventType: 'forged.event' } }),
        { db: w.appDb },
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(
        orgB.id,
        orgB.users.owner.id,
        (tx) =>
          tx.auditLog.create({
            data: { organizationId: orgA.id, operation: 'forged', resourceType: 'organization' },
          }),
        { db: w.appDb },
      ),
    ).rejects.toThrow();
    const forged = await w.inOrg(orgA.id, async (tx) => ({
      events: await tx.outboxEvent.count({ where: { eventType: 'forged.event' } }),
      audit: await tx.auditLog.count({ where: { operation: 'forged' } }),
    }));
    expect(forged).toEqual({ events: 0, audit: 0 });
  });

  // The background worker has its own database identity (plan_worker). It holds the one cross-tenant read path
  // (plan_outbox_claim) and nothing else beyond the DML its handlers need, all of it under the same tenant RLS.
  it('the real worker role in org B context reads no org A outbox or ledger rows and cannot write into org A', async () => {
    const { orgA, orgB } = w.fx;
    await w
      .as(orgA.users.owner, orgA.id)
      .post(routes.departments, { name: `Worker seed ${Date.now()}` });
    const seen = await withTenant(
      orgB.id,
      orgB.users.owner.id,
      async (tx) => ({
        outbox: await tx.outboxEvent.findMany({ where: { organizationId: orgA.id } }),
        unfilteredOrgIds: new Set((await tx.outboxEvent.findMany()).map((e) => e.organizationId)),
        idem: await tx.idempotencyKey.findMany({ where: { organizationId: orgA.id } }),
      }),
      { db: w.workerDb },
    );
    expect(seen.outbox).toHaveLength(0);
    expect(seen.idem).toHaveLength(0);
    expect(seen.unfilteredOrgIds.has(orgA.id)).toBe(false);

    // Marking an org A event dispatched from org B's context touches nothing (RLS), even by id.
    const aEvent = await w.inOrg(orgA.id, (tx) => tx.outboxEvent.findFirstOrThrow());
    const touched = await withTenant(
      orgB.id,
      orgB.users.owner.id,
      (tx) =>
        tx.outboxEvent.updateMany({
          where: { id: aEvent.id },
          data: { lastError: 'forged by org B worker' },
        }),
      { db: w.workerDb },
    );
    expect(touched.count).toBe(0);
    await expect(
      withTenant(
        orgB.id,
        orgB.users.owner.id,
        (tx) =>
          tx.idempotencyKey.create({
            data: {
              organizationId: orgA.id,
              key: `forged-${Date.now()}`,
              requestHash: 'h',
              expiresAt: new Date(Date.now() + 3_600_000),
            },
          }),
        { db: w.workerDb },
      ),
    ).rejects.toThrow();
  });

  it('the worker role has no access at all to audit, invitations, members, roles, grants or structure', async () => {
    const { orgA } = w.fx;
    const denied = (fn: (tx: Tx) => Promise<unknown>) =>
      expect(withTenant(orgA.id, orgA.users.owner.id, fn, { db: w.workerDb })).rejects.toThrow(
        /permission denied/,
      );
    await denied((tx) => tx.auditLog.findMany());
    await denied((tx) => tx.invitation.findMany());
    await denied((tx) => tx.membership.findMany());
    await denied((tx) => tx.role.findMany());
    await denied((tx) => tx.membershipRoleGrant.findMany());
    await denied((tx) => tx.department.findMany());
    await denied((tx) => tx.user.findMany());
    // It may not create outbox events either (only the transactional writes of the API do).
    await denied((tx) =>
      tx.outboxEvent.create({ data: { organizationId: orgA.id, eventType: 'forged.event' } }),
    );
  });

  it('only the worker role can claim outbox events across tenants; the API role is refused', async () => {
    const { orgA, orgB } = w.fx;
    await expect(w.appDb.$queryRaw`SELECT id FROM plan_outbox_claim(10, 60, 5)`).rejects.toThrow(
      /permission denied/,
    );
    await w
      .as(orgA.users.owner, orgA.id)
      .post(routes.departments, { name: `Claim A ${Date.now()}` });
    await w
      .as(orgB.users.owner, orgB.id)
      .post(routes.departments, { name: `Claim B ${Date.now()}` });
    // The queue is shared by every suite in this run: claim batch after batch until both organizations were seen
    // or nothing is left to claim.
    const orgs = new Set<string>();
    for (let batch = 0; batch < 100; batch++) {
      const claimed = await w.workerDb.$queryRaw<
        { organization_id: string }[]
      >`SELECT organization_id FROM plan_outbox_claim(100, 60, 100)`;
      if (claimed.length === 0) break;
      for (const r of claimed) orgs.add(r.organization_id);
      if (orgs.has(orgA.id) && orgs.has(orgB.id)) break;
    }
    expect(orgs.has(orgA.id) && orgs.has(orgB.id)).toBe(true);
  });

  it('the audit trail is append-only even for the runtime role of the owning organization', async () => {
    const { orgA } = w.fx;
    await expect(
      withTenant(
        orgA.id,
        orgA.users.owner.id,
        (tx) =>
          tx.auditLog.updateMany({
            where: { organizationId: orgA.id },
            data: { operation: 'tampered' },
          }),
        { db: w.appDb },
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(
        orgA.id,
        orgA.users.owner.id,
        (tx) => tx.auditLog.deleteMany({ where: { organizationId: orgA.id } }),
        {
          db: w.appDb,
        },
      ),
    ).rejects.toThrow();
    expect(await auditRows(w, orgA.id, { operation: 'tampered' })).toHaveLength(0);
    expect((await auditRows(w, orgA.id)).length).toBeGreaterThan(0);
  });
});

describe('membership suspension and removal revoke access for that organization only', () => {
  it('suspend -> next request refused; reactivate -> works again; other organization unaffected', async () => {
    const { orgA, orgB } = w.fx;
    const person = await w.factories.user({
      issuer: w.idp.issuer,
      email: `multi-${Date.now()}@example.test`,
    });
    const mA = await w.factories.membership(orgA.id, person.id, {
      departmentId: orgA.department.id,
    });
    const mB = await w.factories.membership(orgB.id, person.id, {
      departmentId: orgB.department.id,
    });
    await w.factories.grantRole(orgA.id, mA.id, orgA.roles.employee.id);
    await w.factories.grantRole(orgB.id, mB.id, orgB.roles.employee.id);

    const inA = w.as(person, orgA.id);
    const inB = w.as(person, orgB.id);
    expectOk(await inA.get(routes.organization(orgA.id)));
    expectOk(await inB.get(routes.organization(orgB.id)));

    const owner = w.as(orgA.users.owner, orgA.id);
    expectOk(await owner.post(routes.suspend(mA.id), { reason: 'acceptance' }));
    expectError(await inA.get(routes.organization(orgA.id)), 403, 'MEMBERSHIP_SUSPENDED');
    expectOk(await inB.get(routes.organization(orgB.id)));
    const summary = bodyOf(await w.as(person, null).get(routes.myOrganizations)).organizations;
    expect(summary).toHaveLength(2);
    expect(summary.find((s: any) => s.organizationId === orgA.id).status).toBe('suspended');

    expectOk(await owner.post(routes.reactivate(mA.id), {}));
    expectOk(await inA.get(routes.organization(orgA.id)));

    const del = await owner.delete(routes.member(mA.id), { body: {} });
    expect(del.status, del.text).toBe(204);
    expectError(await inA.get(routes.organization(orgA.id)), 403, 'NOT_A_MEMBER');
    expectOk(await inB.get(routes.organization(orgB.id)));
    const after = bodyOf(await w.as(person, null).get(routes.myOrganizations)).organizations;
    expect(after.map((s: any) => s.organizationId)).toEqual([orgB.id]);

    const ops = (await auditRows(w, orgA.id, { resourceId: mA.id })).map((r) => r.operation);
    expect(ops).toEqual(['member.suspend', 'member.reactivate', 'member.remove']);
  });

  it('a user without any membership has an identity but no access anywhere', async () => {
    const { orgA } = w.fx;
    const stranger = w.newcomer(`stranger-${Date.now()}@example.test`);
    const me = bodyOf(await stranger.client(null).get(routes.me));
    expect(me.memberships).toEqual([]);
    expectError(
      await stranger.client(orgA.id).get(routes.organization(orgA.id)),
      403,
      'NOT_A_MEMBER',
    );
    expectError(await stranger.client(orgA.id).get(routes.members), 403, 'NOT_A_MEMBER');
  });
});
