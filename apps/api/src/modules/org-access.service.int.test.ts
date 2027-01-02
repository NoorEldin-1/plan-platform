import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../testing/org-access-harness.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { DepartmentsService } from './departments/departments.service.js';
import { GrantsService } from './members/grants.service.js';
import { MemberLifecycleHooks } from './members/member-lifecycle.hooks.js';
import { MembersService } from './members/members.service.js';
import { OrganizationsService } from './organizations/organizations.service.js';
import { RolesService } from './roles/roles.service.js';
import { TeamsService } from './teams/teams.service.js';

let h: OrgAccessHarness;
let orgs: OrganizationsService;
let depts: DepartmentsService;
let teams: TeamsService;
let members: MembersService;
let grants: GrantsService;
let roles: RolesService;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const realtime = h.app.get(RealtimeService);
  orgs = new OrganizationsService(h.db, realtime);
  depts = new DepartmentsService(h.db);
  teams = new TeamsService(h.db);
  members = new MembersService(h.db, new MemberLifecycleHooks(), realtime);
  grants = new GrantsService(h.db, realtime);
  roles = new RolesService(h.db, realtime);
});
afterAll(async () => {
  await h?.close();
});

async function expectHttp(
  p: Promise<unknown>,
  status: number,
  code?: string,
): Promise<HttpException> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpException);
    const ex = e as HttpException;
    expect(ex.getStatus()).toBe(status);
    if (code) expect((ex.getResponse() as { code: string }).code).toBe(code);
    return ex;
  }
  throw new Error(`expected HTTP ${status} ${code ?? ''} but the call succeeded`);
}

const audit = (orgId: string, operation: string) =>
  withSystem(
    (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );
const outbox = (orgId: string, eventType: string) =>
  withSystem((tx) => tx.outboxEvent.findMany({ where: { eventType } }), {
    db: h.systemDb,
    context: { orgId },
  });
const deniedAudits = (orgId: string, actorUserId?: string) =>
  withSystem(
    (tx) =>
      tx.auditLog.findMany({
        where: { outcome: 'denied', ...(actorUserId ? { actorUserId } : {}) },
      }),
    { db: h.systemDb, context: { orgId } },
  );

describe('organization', () => {
  it('reads its own organization and hides every other id (404)', async () => {
    const a = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
    expect((await orgs.get(a, h.fx.orgA.id)).id).toBe(h.fx.orgA.id);
    await expectHttp(orgs.get(a, h.fx.orgB.id), 404, 'NOT_FOUND');
  });

  it('updates with optimistic concurrency, audit and outbox in the same change', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const current = await orgs.get(a, t.org.id);
    const updated = await orgs.update(a, t.org.id, {
      name: 'Renamed',
      timeZone: 'Africa/Cairo',
      expectedUpdatedAt: current.updatedAt,
    });
    expect(updated).toMatchObject({ name: 'Renamed', timeZone: 'Africa/Cairo' });
    const [row] = await audit(t.org.id, 'organization.update');
    expect(row).toMatchObject({
      actorUserId: t.owner.user.id,
      resourceType: 'organization',
      outcome: 'success',
    });
    expect((row!.summary as { after: { name: string } }).after.name).toBe('Renamed');
    expect(await outbox(t.org.id, 'organization.updated')).toHaveLength(1);
    await expectHttp(
      orgs.update(a, t.org.id, { name: 'Late', expectedUpdatedAt: current.updatedAt }),
      409,
      'STALE_VERSION',
    );
    await expectHttp(
      orgs.update(a, h.fx.orgB.id, { name: 'x', expectedUpdatedAt: current.updatedAt }),
      404,
    );
  });

  it('transfers ownership to an active successor and keeps exactly one owner', async () => {
    const t = await h.freshOrg();
    const succ = await t.addMember('executive');
    const a = await h.actor(t.org.id, t.owner.user);
    await orgs.transferOwnership(a, t.org.id, {
      successorMembershipId: succ.membership.id,
      confirm: 'TRANSFER',
      demoteToRoleId: t.roles.executive.id,
    });
    const asNew = await h.actor(t.org.id, succ.user);
    const previous = await members.get(asNew, t.owner.membership.id);
    expect(previous.roles.map((r) => r.key)).toEqual(['executive']);
    const next = await members.get(asNew, succ.membership.id);
    expect(next.roles.map((r) => r.key).sort()).toEqual(['executive', 'owner']);
    expect(await audit(t.org.id, 'organization.transfer_ownership')).toHaveLength(1);
    expect(await outbox(t.org.id, 'organization.ownership_transferred')).toHaveLength(1);
    // the previous owner can no longer transfer
    await expectHttp(
      orgs.transferOwnership(await h.actor(t.org.id, t.owner.user), t.org.id, {
        successorMembershipId: succ.membership.id,
        confirm: 'TRANSFER',
      }),
      403,
    );
  });

  it('refuses a suspended, self or foreign successor', async () => {
    const t = await h.freshOrg();
    const suspended = await t.addMember('employee', { status: 'suspended' });
    const a = await h.actor(t.org.id, t.owner.user);
    await expectHttp(
      orgs.transferOwnership(a, t.org.id, {
        successorMembershipId: suspended.membership.id,
        confirm: 'TRANSFER',
      }),
      409,
      'SUCCESSOR_INVALID',
    );
    await expectHttp(
      orgs.transferOwnership(a, t.org.id, {
        successorMembershipId: t.owner.membership.id,
        confirm: 'TRANSFER',
      }),
      409,
      'SUCCESSOR_INVALID',
    );
    await expectHttp(
      orgs.transferOwnership(a, t.org.id, {
        successorMembershipId: h.fx.orgB.memberships.employee.id,
        confirm: 'TRANSFER',
      }),
      404,
    );
    expect(await deniedAudits(t.org.id)).toHaveLength(2);
    expect(
      (await members.list(a, { limit: 10 })).items.filter((m) =>
        m.roles.some((r) => r.key === 'owner'),
      ),
    ).toHaveLength(1);
  });

  it('rejects an owner-capable role as the previous owner fallback', async () => {
    const t = await h.freshOrg();
    const succ = await t.addMember('employee');
    const a = await h.actor(t.org.id, t.owner.user);
    await expectHttp(
      orgs.transferOwnership(a, t.org.id, {
        successorMembershipId: succ.membership.id,
        confirm: 'TRANSFER',
        demoteToRoleId: t.roles.owner.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
  });
});

describe('departments and teams', () => {
  it('creates, updates (with concurrency), lists and deletes, auditing each change', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(a, { name: 'Engineering' });
    const sub = await depts.create(a, { name: 'Platform', parentId: d.id });
    expect(sub.parentId).toBe(d.id);
    const renamed = await depts.update(a, d.id, { name: 'Eng', expectedUpdatedAt: d.updatedAt });
    expect(renamed.name).toBe('Eng');
    await expectHttp(
      depts.update(a, d.id, { name: 'Stale', expectedUpdatedAt: d.updatedAt }),
      409,
      'STALE_VERSION',
    );
    expect((await depts.list(a, { limit: 25 })).items.map((x) => x.name).sort()).toEqual([
      'Eng',
      'Platform',
    ]);
    await expectHttp(depts.remove(a, d.id), 409, 'NOT_EMPTY');
    await depts.remove(a, sub.id);
    await depts.remove(a, d.id);
    await expectHttp(depts.get(a, d.id), 404);
    for (const op of ['department.create', 'department.update', 'department.delete']) {
      expect((await audit(t.org.id, op)).length).toBeGreaterThan(0);
    }
    expect(await outbox(t.org.id, 'department.created')).toHaveLength(2);
  });

  it('prevents cycles, foreign parents and inactive managers', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const p = await depts.create(a, { name: 'P' });
    const c = await depts.create(a, { name: 'C', parentId: p.id });
    await expectHttp(
      depts.update(a, p.id, { parentId: c.id, expectedUpdatedAt: p.updatedAt }),
      422,
      'DEPARTMENT_CYCLE',
    );
    await expectHttp(
      depts.update(a, p.id, { parentId: p.id, expectedUpdatedAt: p.updatedAt }),
      422,
      'DEPARTMENT_CYCLE',
    );
    await expectHttp(
      depts.create(a, { name: 'X', parentId: h.fx.orgB.department.id }),
      422,
      'REFERENCE_INVALID',
    );
    const suspended = await t.addMember('employee', { status: 'suspended' });
    await expectHttp(
      depts.create(a, { name: 'X', managerMembershipId: suspended.membership.id }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('scopes a department manager to their own department', async () => {
    const t = await h.freshOrg();
    const owner = await h.actor(t.org.id, t.owner.user);
    const d1 = await depts.create(owner, { name: 'D1' });
    const d2 = await depts.create(owner, { name: 'D2' });
    const mgr = await t.addMember('department_manager', {
      scope: { type: 'department', id: d1.id },
      departmentId: d1.id,
    });
    const a = await h.actor(t.org.id, mgr.user);
    expect((await depts.list(a, { limit: 25 })).items.map((x) => x.id)).toEqual([d1.id]);
    await expectHttp(depts.get(a, d2.id), 403);
    await depts.update(a, d1.id, { name: 'D1b', expectedUpdatedAt: d1.updatedAt });
    await expectHttp(depts.update(a, d2.id, { name: 'no', expectedUpdatedAt: d2.updatedAt }), 403);
    await expectHttp(depts.create(a, { name: 'top-level' }), 403);
    const child = await depts.create(a, { name: 'child', parentId: d1.id });
    expect(child.parentId).toBe(d1.id);
    await expectHttp(depts.create(a, { name: 'under d2', parentId: d2.id }), 403);
    const team = await teams.create(a, { name: 'T', departmentId: d1.id });
    await expectHttp(teams.create(a, { name: 'T2', departmentId: d2.id }), 403);
    await expectHttp(teams.create(a, { name: 'orgwide' }), 403);
    expect((await teams.list(a, { limit: 25, departmentId: d2.id })).items).toEqual([]);
    expect((await teams.list(a, { limit: 25 })).items.map((x) => x.id)).toEqual([team.id]);
  });

  it('manages teams and hides foreign ids', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(a, { name: 'D' });
    const team = await teams.create(a, { name: 'Alpha', departmentId: d.id });
    const moved = await teams.update(a, team.id, {
      name: 'Beta',
      departmentId: null,
      expectedUpdatedAt: team.updatedAt,
    });
    expect(moved).toMatchObject({ name: 'Beta', departmentId: null });
    await expectHttp(
      teams.update(a, team.id, { name: 'Stale', expectedUpdatedAt: team.updatedAt }),
      409,
      'STALE_VERSION',
    );
    await expectHttp(teams.get(a, h.fx.orgB.team.id), 404);
    await expectHttp(teams.remove(a, h.fx.orgB.team.id), 404);
    await expectHttp(depts.get(a, h.fx.orgB.department.id), 404);
    await expectHttp(depts.remove(a, h.fx.orgB.department.id), 404);
    await expectHttp(
      teams.create(a, { name: 'x', departmentId: h.fx.orgB.department.id }),
      422,
      'REFERENCE_INVALID',
    );
    await teams.remove(a, team.id);
    expect(await audit(t.org.id, 'team.delete')).toHaveLength(1);
  });
});

describe('members', () => {
  it('lists with cursor pagination, filters and department visibility', async () => {
    const t = await h.freshOrg();
    const owner = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(owner, { name: 'Sales' });
    const e1 = await t.addMember('employee', { departmentId: d.id, label: 'Zed Sales' });
    await t.addMember('employee', { departmentId: d.id });
    await t.addMember('employee');
    const p1 = await members.list(owner, { limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await members.list(owner, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.items).toHaveLength(2);
    expect(new Set([...p1.items, ...p2.items].map((m) => m.id)).size).toBe(4);
    expect(p2.nextCursor).toBeNull();
    expect((await members.list(owner, { limit: 25, q: 'zed' })).items.map((m) => m.id)).toEqual([
      e1.membership.id,
    ]);
    expect((await members.list(owner, { limit: 25, departmentId: d.id })).items).toHaveLength(2);

    const mgr = await t.addMember('department_manager', {
      scope: { type: 'department', id: d.id },
      departmentId: d.id,
    });
    const asMgr = await h.actor(t.org.id, mgr.user);
    const seen = await members.list(asMgr, { limit: 25 });
    expect(seen.items.every((m) => m.departmentId === d.id)).toBe(true);
    expect(seen.items).toHaveLength(3);
    await expectHttp(members.get(asMgr, t.owner.membership.id), 403);
    await expectHttp(members.list(owner, { limit: 5, cursor: 'garbage' }), 400, 'INVALID_ID');
  });

  it('suspends, reactivates and removes with audit + outbox; access ends immediately', async () => {
    const t = await h.freshOrg();
    const m = await t.addMember('employee');
    const a = await h.actor(t.org.id, t.owner.user);
    expect((await members.suspend(a, m.membership.id, { reason: 'leave' })).status).toBe(
      'suspended',
    );
    await expectHttp(members.suspend(a, m.membership.id, {}), 409, 'INVALID_STATE');
    await expect(h.memberships.loadActiveOrganization(m.user.id, t.org.id)).rejects.toMatchObject({
      status: 403,
    });
    expect((await members.reactivate(a, m.membership.id, {})).status).toBe('active');
    await expectHttp(members.reactivate(a, m.membership.id, {}), 409, 'INVALID_STATE');
    await members.remove(a, m.membership.id, {});
    await expectHttp(members.get(a, m.membership.id), 404);
    await expect(h.memberships.loadActiveOrganization(m.user.id, t.org.id)).rejects.toMatchObject({
      status: 403,
    });
    for (const [op, ev] of [
      ['member.suspend', 'member.suspended'],
      ['member.reactivate', 'member.reactivated'],
      ['member.remove', 'member.removed'],
    ] as const) {
      expect(await audit(t.org.id, op)).toHaveLength(1);
      expect(await outbox(t.org.id, ev)).toHaveLength(1);
    }
    const [removed] = await audit(t.org.id, 'member.remove');
    expect(removed!.summary).toMatchObject({ email: m.user.email, roles: [{ key: 'employee' }] });
  });

  it('removes a member who granted roles and managed a department (references are cleared)', async () => {
    const t = await h.freshOrg();
    const granter = await t.addMember('project_manager');
    const target = await t.addMember('employee');
    const owner = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(owner, { name: 'D' });
    await withSystem(
      async (tx) => {
        await tx.membershipRoleGrant.updateMany({
          where: { membershipId: target.membership.id },
          data: { grantedByMembershipId: granter.membership.id },
        });
        await tx.department.update({
          where: { id: d.id },
          data: { managerMembershipId: granter.membership.id },
        });
      },
      { db: h.systemDb, context: { orgId: t.org.id } },
    );
    await members.remove(owner, granter.membership.id, {});
    expect((await grants.list(owner, target.membership.id))[0]!.grantedByMembershipId).toBeNull();
    expect((await depts.get(owner, d.id)).managerMembershipId).toBeNull();
  });

  it('removes a member who has project work: open work is released, finished work keeps the name', async () => {
    const t = await h.freshOrg();
    const m = await t.addMember('employee');
    const ownerApi = h.api.as(t.owner.user, t.org.id);
    const project = await ownerApi.post<{ id: string }>('projects', {
      title: 'Handover',
      code: 'HND1',
      ownerMembershipId: t.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
      members: [{ membershipId: m.membership.id, role: 'contributor' }],
    });
    expect(project.status, project.text).toBe(201);
    const task = async (title: string): Promise<string> => {
      const res = await ownerApi.post<{ id: string }>(`projects/${project.body.id}/tasks`, {
        title,
        assigneeMembershipIds: [m.membership.id],
      });
      expect(res.status, res.text).toBe(201);
      return res.body.id;
    };
    const open = await task('Open');
    const finished = await task('Finished');
    const inOrg = <T>(fn: Parameters<typeof withSystem<T>>[0]): Promise<T> =>
      withSystem(fn, { db: h.systemDb, context: { orgId: t.org.id } });
    await inOrg((tx) => tx.task.update({ where: { id: finished }, data: { status: 'completed' } }));

    const a = await h.actor(t.org.id, t.owner.user);
    await members.remove(a, m.membership.id, {});

    await expectHttp(members.get(a, m.membership.id), 404, 'NOT_FOUND');
    await expectHttp(members.remove(a, m.membership.id, {}), 404, 'NOT_FOUND');
    await expectHttp(members.reactivate(a, m.membership.id, {}), 404, 'NOT_FOUND');
    expect((await h.api.as(m.user, t.org.id).get('projects')).status).toBe(403);
    const left = await inOrg(async (tx) => ({
      row: await tx.membership.findUniqueOrThrow({ where: { id: m.membership.id } }),
      grants: await tx.membershipRoleGrant.count({ where: { membershipId: m.membership.id } }),
      projects: await tx.projectMember.count({ where: { membershipId: m.membership.id } }),
      tasks: await tx.taskAssignee.findMany({ where: { membershipId: m.membership.id } }),
    }));
    expect(left.row.status).toBe('suspended');
    expect(left.row.removedAt).not.toBeNull();
    expect(left.grants).toBe(0);
    expect(left.projects).toBe(0);
    expect(left.tasks.map((x) => x.taskId)).toEqual([finished]);
    expect((await ownerApi.get(`tasks/${open}`)).status).toBe(200);
  });

  it.each([
    ['an organization owner takes the projects over', false],
    ['anybody else hands them to the organization owner', true],
  ])('removes a person who owns projects: %s', async (_name, byModerator) => {
    const t = await h.freshOrg();
    const m = await t.addMember('project_manager');
    const res = await h.api.as(t.owner.user, t.org.id).post<{ id: string }>('projects', {
      title: 'Owned',
      code: 'OWN1',
      ownerMembershipId: m.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
    });
    expect(res.status, res.text).toBe(201);
    // The second owner joined later: they get the projects only by removing the person themselves.
    const second = await t.addMember('owner');
    const role = await h.factories.role(t.org.id, {
      permissions: ['member.suspend', 'member.read'],
    });
    const mod = await t.addMember(role.id);
    const a = await h.actor(t.org.id, byModerator ? mod.user : second.user);
    const heir = byModerator ? t.owner : second;
    await members.remove(a, m.membership.id, {});

    const left = await withSystem(
      async (tx) => ({
        project: await tx.project.findUniqueOrThrow({ where: { id: res.body.id } }),
        team: await tx.projectMember.findMany({ where: { projectId: res.body.id } }),
      }),
      { db: h.systemDb, context: { orgId: t.org.id } },
    );
    expect(left.project.ownerMembershipId).toBe(heir.membership.id);
    expect(left.project.version).toBe(2);
    expect(left.team.find((x) => x.membershipId === heir.membership.id)?.role).toBe('manager');
    expect(left.team.some((x) => x.membershipId === m.membership.id)).toBe(false);
    expect(left.team.some((x) => x.membershipId === mod.membership.id)).toBe(false);
  });

  it('forbids self-targeting and non-owners touching owners', async () => {
    const t = await h.freshOrg();
    const admin = await t.addMember('executive');
    const role = await h.factories.role(t.org.id, {
      permissions: ['member.suspend', 'member.read'],
    });
    const mod = await t.addMember(role.id);
    const a = await h.actor(t.org.id, t.owner.user);
    await expectHttp(members.suspend(a, t.owner.membership.id, {}), 409, 'CANNOT_TARGET_SELF');
    await expectHttp(members.remove(a, t.owner.membership.id, {}), 409, 'CANNOT_TARGET_SELF');
    const m = await h.actor(t.org.id, mod.user);
    await expectHttp(members.suspend(m, t.owner.membership.id, {}), 403, 'OWNER_PROTECTED');
    await expectHttp(members.remove(m, t.owner.membership.id, {}), 403, 'OWNER_PROTECTED');
    await expectHttp(
      members.suspend(await h.actor(t.org.id, admin.user), mod.membership.id, {}),
      403,
      'FORBIDDEN',
    );
    const emp = await t.addMember('employee');
    expect((await members.suspend(m, emp.membership.id, {})).status).toBe('suspended');
  });

  it('last-owner protection on grant revocation (rolled back)', async () => {
    const t = await h.freshOrg();
    const second = await t.addMember('owner');
    const a = await h.actor(t.org.id, t.owner.user);
    expect((await members.suspend(a, second.membership.id, {})).status).toBe('suspended');
    const [ownGrant] = await grants.list(a, t.owner.membership.id);
    await expectHttp(grants.revoke(a, t.owner.membership.id, ownGrant!.id), 409, 'LAST_OWNER');
    expect(await grants.list(a, t.owner.membership.id)).toHaveLength(1);
  });

  it('two owners cannot remove each other concurrently', async () => {
    const t = await h.freshOrg();
    const second = await t.addMember('owner');
    const a1 = await h.actor(t.org.id, t.owner.user);
    const a2 = await h.actor(t.org.id, second.user);
    const [g1] = await grants.list(a1, t.owner.membership.id);
    const [g2] = await grants.list(a1, second.membership.id);
    const results = await Promise.allSettled([
      grants.revoke(a1, second.membership.id, g2!.id),
      grants.revoke(a2, t.owner.membership.id, g1!.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((failed.reason as HttpException).getStatus()).toBe(409);
    const remaining = await withSystem(
      (tx) => tx.membershipRoleGrant.count({ where: { revokedAt: null } }),
      {
        db: h.systemDb,
        context: { orgId: t.org.id },
      },
    );
    expect(remaining).toBe(1);
  });

  it('updates placement with concurrency control', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(a, { name: 'D' });
    const m = await members.get(a, (await t.addMember('employee')).membership.id);
    const moved = await members.update(a, m.id, {
      departmentId: d.id,
      expectedUpdatedAt: m.updatedAt,
    });
    expect(moved.departmentId).toBe(d.id);
    await expectHttp(
      members.update(a, m.id, { departmentId: null, expectedUpdatedAt: m.updatedAt }),
      409,
      'STALE_VERSION',
    );
    await expectHttp(
      members.update(a, m.id, {
        departmentId: h.fx.orgB.department.id,
        expectedUpdatedAt: moved.updatedAt,
      }),
      422,
      'REFERENCE_INVALID',
    );
  });

  it('hides members of other organizations', async () => {
    const a = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
    const b = h.fx.orgB.memberships.employee.id;
    await expectHttp(members.get(a, b), 404);
    await expectHttp(members.suspend(a, b, {}), 404);
    await expectHttp(members.remove(a, b, {}), 404);
    await expectHttp(
      members.update(a, b, { departmentId: null, expectedUpdatedAt: new Date().toISOString() }),
      404,
    );
    await expectHttp(grants.list(a, b), 404);
    const list = await members.list(a, { limit: 100 });
    const foreign = new Set(Object.values(h.fx.orgB.memberships).map((x) => x.id));
    expect(list.items.some((m) => foreign.has(m.id))).toBe(false);
  });
});

describe('grants and delegation', () => {
  it('grants and revokes within scope, auditing both', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const d = await depts.create(a, { name: 'D' });
    const emp = await t.addMember('employee');
    const g = await grants.create(a, emp.membership.id, {
      roleId: t.roles.team_lead.id,
      scopeType: 'department',
      scopeId: d.id,
    });
    expect(g).toMatchObject({
      roleKey: 'team_lead',
      scopeType: 'department',
      scopeId: d.id,
      grantedByMembershipId: t.owner.membership.id,
    });
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.team_lead.id,
        scopeType: 'department',
        scopeId: d.id,
      }),
      409,
      'GRANT_EXISTS',
    );
    await grants.revoke(a, emp.membership.id, g.id);
    await expectHttp(grants.revoke(a, emp.membership.id, g.id), 404);
    expect(await grants.list(a, emp.membership.id)).toHaveLength(1);
    expect(await audit(t.org.id, 'grant.create')).toHaveLength(1);
    expect(await audit(t.org.id, 'grant.revoke')).toHaveLength(1);
    expect(await outbox(t.org.id, 'member.grant_created')).toHaveLength(1);
    expect(await outbox(t.org.id, 'member.grant_revoked')).toHaveLength(1);
  });

  it('only organization owners give or remove roles; every refusal is audited', async () => {
    const t = await h.freshOrg();
    const owner = await h.actor(t.org.id, t.owner.user);
    const d1 = await depts.create(owner, { name: 'D1' });
    const d2 = await depts.create(owner, { name: 'D2' });
    const mgr = await t.addMember('department_manager', {
      scope: { type: 'department', id: d1.id },
      departmentId: d1.id,
    });
    const emp = await t.addMember('employee');
    const a = await h.actor(t.org.id, mgr.user);

    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.employee.id,
        scopeType: 'department',
        scopeId: d1.id,
      }),
      403,
      'DELEGATION_DENIED',
    );
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.employee.id,
        scopeType: 'department',
        scopeId: d2.id,
      }),
      403,
      'DELEGATION_DENIED',
    );
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.employee.id,
        scopeType: 'organization',
      }),
      403,
      'DELEGATION_DENIED',
    );
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.owner.id,
        scopeType: 'department',
        scopeId: d1.id,
      }),
      403,
      'DELEGATION_DENIED',
    );
    const beyond = await h.factories.role(t.org.id, {
      permissions: ['report.export', 'project.read'],
    });
    const ex = await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: beyond.id,
        scopeType: 'department',
        scopeId: d1.id,
      }),
      403,
      'DELEGATION_DENIED',
    );
    expect(
      (ex.getResponse() as { details: { missingPermissions: string[] } }).details
        .missingPermissions,
    ).toContain('report.export');
    const ownerGrant = (await grants.list(owner, t.owner.membership.id))[0]!;
    await expectHttp(
      grants.revoke(a, t.owner.membership.id, ownerGrant.id),
      403,
      'DELEGATION_DENIED',
    );

    const denied = await deniedAudits(t.org.id, mgr.user.id);
    expect(denied.map((r) => r.operation).sort()).toEqual([
      'grant.create',
      'grant.create',
      'grant.create',
      'grant.create',
      'grant.create',
      'grant.revoke',
    ]);
  });

  it('refuses foreign roles and foreign scope ids', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const emp = await t.addMember('employee');
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: h.fx.orgB.roles.employee.id,
        scopeType: 'organization',
      }),
      404,
    );
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.employee.id,
        scopeType: 'department',
        scopeId: h.fx.orgB.department.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectHttp(
      grants.create(a, emp.membership.id, {
        roleId: t.roles.employee.id,
        scopeType: 'workspace',
        scopeId: h.fx.orgB.workspace.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectHttp(
      grants.revoke(a, emp.membership.id, '00000000-0000-4000-8000-000000000000'),
      404,
    );
  });
});

describe('roles', () => {
  it('creates, edits and deletes custom roles with audit; system roles are immutable', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const r = await roles.create(a, {
      name: 'Reviewer',
      permissions: ['project.read', 'task.review'],
    });
    expect(r).toMatchObject({
      name: 'Reviewer',
      isSystem: false,
      permissions: ['project.read', 'task.review'],
      memberCount: 0,
    });
    const u = await roles.update(a, r.id, {
      name: 'Reviewer 2',
      permissions: ['project.read'],
      expectedUpdatedAt: r.updatedAt,
    });
    expect(u).toMatchObject({ name: 'Reviewer 2', permissions: ['project.read'] });
    await expectHttp(
      roles.update(a, r.id, { name: 'Stale', expectedUpdatedAt: r.updatedAt }),
      409,
      'STALE_VERSION',
    );
    const system = t.roles.employee.id;
    await expectHttp(
      roles.update(a, system, { name: 'Hacked', expectedUpdatedAt: new Date().toISOString() }),
      409,
      'SYSTEM_ROLE_IMMUTABLE',
    );
    await expectHttp(roles.remove(a, system), 409, 'SYSTEM_ROLE_IMMUTABLE');
    await roles.remove(a, r.id);
    await expectHttp(roles.get(a, r.id), 404);
    for (const op of ['role.create', 'role.update', 'role.delete'])
      expect(await audit(t.org.id, op)).toHaveLength(1);
    expect(await outbox(t.org.id, 'role.created')).toHaveLength(1);
    expect((await roles.list(a)).filter((x) => x.isSystem)).toHaveLength(10);
  });

  it('rejects unknown permissions and roles beyond the editor permissions', async () => {
    const t = await h.freshOrg();
    const editorRole = await h.factories.role(t.org.id, {
      permissions: ['role.manage', 'project.read', 'task.read'],
    });
    const editor = await t.addMember(editorRole.id);
    const e = await h.actor(t.org.id, editor.user);
    await expectHttp(
      roles.create(e, { name: 'X', permissions: ['not.a_permission'] }),
      422,
      'UNKNOWN_PERMISSION',
    );
    const ex = await expectHttp(
      roles.create(e, { name: 'Greedy', permissions: ['project.read', 'report.export'] }),
      403,
      'DELEGATION_DENIED',
    );
    expect(
      (ex.getResponse() as { details: { missingPermissions: string[] } }).details
        .missingPermissions,
    ).toEqual(['report.export']);
    const ok = await roles.create(e, { name: 'Fine', permissions: ['task.read'] });
    expect(ok.permissions).toEqual(['task.read']);
    const powerful = await h.factories.role(t.org.id, {
      permissions: ['report.export', 'project.read'],
    });
    await expectHttp(
      roles.update(e, powerful.id, {
        permissions: ['project.read'],
        expectedUpdatedAt: powerful.updatedAt.toISOString(),
      }),
      403,
      'DELEGATION_DENIED',
    );
    await expectHttp(roles.remove(e, powerful.id), 403, 'DELEGATION_DENIED');
    expect(await deniedAudits(t.org.id)).toHaveLength(3);
  });

  it('refuses to delete a role that is in use, then deletes it once released', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const r = await roles.create(a, { name: 'Temp', permissions: ['task.read'] });
    const m = await t.addMember('employee');
    const g = await grants.create(a, m.membership.id, { roleId: r.id, scopeType: 'organization' });
    await expectHttp(roles.remove(a, r.id), 409, 'ROLE_IN_USE');
    expect((await roles.get(a, r.id)).memberCount).toBe(1);
    await grants.revoke(a, m.membership.id, g.id);
    await roles.remove(a, r.id);
  });

  it('cannot strip ownership from the only owner through a role edit', async () => {
    const t = await h.freshOrg();
    const a = await h.actor(t.org.id, t.owner.user);
    const boss = await roles.create(a, {
      name: 'Boss',
      permissions: ['org.transfer_ownership', 'role.manage', 'project.read'],
    });
    const x = await t.addMember(boss.id);
    // The real owner steps down: the custom role holder is now the only active owner.
    const [ownerGrant] = await grants.list(a, t.owner.membership.id);
    await grants.revoke(a, t.owner.membership.id, ownerGrant!.id);
    const asX = await h.actor(t.org.id, x.user);
    await expectHttp(
      roles.update(asX, boss.id, {
        permissions: ['role.manage', 'project.read'],
        expectedUpdatedAt: boss.updatedAt,
      }),
      409,
      'LAST_OWNER',
    );
    expect((await roles.get(asX, boss.id)).permissions).toContain('org.transfer_ownership');
  });

  it('exposes the permission catalog', () => {
    const catalog = roles.catalog();
    expect(catalog.length).toBeGreaterThan(50);
    expect(catalog.find((p) => p.key === 'role.manage')).toMatchObject({ audience: 'internal' });
  });

  it('never shows roles of another organization', async () => {
    const a = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
    await expectHttp(roles.get(a, h.fx.orgB.roles.employee.id), 404);
    await expectHttp(
      roles.update(a, h.fx.orgB.roles.employee.id, {
        name: 'x',
        expectedUpdatedAt: new Date().toISOString(),
      }),
      404,
    );
    await expectHttp(roles.remove(a, h.fx.orgB.roles.employee.id), 404);
    const foreign = new Set(Object.values(h.fx.orgB.roles).map((x) => x.id));
    expect((await roles.list(a)).some((r) => foreign.has(r.id))).toBe(false);
  });
});
