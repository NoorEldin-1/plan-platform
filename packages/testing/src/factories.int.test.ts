import { withInviteToken, withTenant, withUser } from '@plan/database';
import { DEFAULT_ROLE_KEYS } from '@plan/permissions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './database.js';
import { sha256Hex } from './factories.js';
import { expectNoCrossTenantRead } from './assertions.js';

describe('factories under RLS', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await startTestDatabase();
  });
  afterAll(async () => {
    await t.stop();
  });

  it('connects as the expected roles', async () => {
    const [app] = await withTenant(
      '00000000-0000-4000-8000-000000000000',
      '00000000-0000-4000-8000-000000000001',
      (tx) => tx.$queryRaw<{ u: string }[]>`SELECT current_user AS u`,
      { db: t.appDb },
    );
    expect(app?.u).toBe('plan_app');
  });

  it('creates an org with every default role and its permissions', async () => {
    const f = t.factories;
    const org = await f.org();
    const u = await f.user();
    await f.membership(org.id, u.id);
    const roles = await withTenant(
      org.id,
      u.id,
      (tx) =>
        tx.role.findMany({ where: { organizationId: org.id }, include: { permissions: true } }),
      { db: t.appDb },
    );
    expect(roles.map((r) => r.key).sort()).toEqual([...DEFAULT_ROLE_KEYS].sort());
    expect(roles.every((r) => r.isSystem)).toBe(true);
    expect(roles.find((r) => r.key === 'owner')?.permissions.length).toBeGreaterThan(0);
    expect(roles.find((r) => r.key === 'client')?.permissions.length).toBeGreaterThan(0);
  });

  it('builds the full structure, grants at any scope and invitations', async () => {
    const f = t.factories;
    const org = await f.org({ defaultRoles: false });
    await f.installDefaultRoles(org.id);
    await f.installDefaultRoles(org.id); // idempotent
    const ws = await f.workspace(org.id);
    const parent = await f.department(org.id);
    const child = await f.department(org.id, { parentId: parent.id });
    const team = await f.team(org.id, { departmentId: child.id });
    const boss = await f.user();
    const bossM = await f.membership(org.id, boss.id, { departmentId: parent.id });
    const dev = await f.user();
    const devM = await f.membership(org.id, dev.id, {
      status: 'suspended',
      reportsToMembershipId: bossM.id,
    });
    expect(devM.status).toBe('suspended');

    const orgGrant = await f.grantRole(org.id, bossM.id, 'owner');
    const wsGrant = await f.grantRole(org.id, devM.id, 'employee', {
      type: 'workspace',
      id: ws.id,
    });
    const deptGrant = await f.grantRole(
      org.id,
      devM.id,
      'team_lead',
      { type: 'department', id: child.id },
      { grantedByMembershipId: bossM.id },
    );
    await expect(f.grantRole(org.id, devM.id, 'employee', { type: 'project' })).rejects.toThrow(
      /needs an id/,
    );
    expect(orgGrant.scopeId).toBeNull();
    expect([wsGrant.scopeType, deptGrant.scopeType]).toEqual(['workspace', 'department']);

    const custom = await f.role(org.id, { permissions: ['project.read'] });
    expect(custom.isSystem).toBe(false);

    const { invitation, token } = await f.invitation(org.id, { roleKey: 'client' });
    expect(invitation.tokenHash).toBe(sha256Hex(token));

    const seen = await withTenant(
      org.id,
      boss.id,
      async (tx) => ({
        ws: await tx.workspace.count(),
        depts: await tx.department.count(),
        teams: await tx.team.count({ where: { id: team.id } }),
        members: await tx.membership.count(),
        grants: await tx.membershipRoleGrant.count(),
        invites: await tx.invitation.count(),
      }),
      { db: t.appDb },
    );
    expect(seen).toEqual({ ws: 1, depts: 2, teams: 1, members: 2, grants: 3, invites: 1 });

    // Invitation is reachable pre-membership by token hash only.
    const byToken = await withInviteToken(sha256Hex(token), (tx) => tx.invitation.findMany(), {
      db: t.appDb,
    });
    expect(byToken.map((i) => i.id)).toEqual([invitation.id]);
  });

  it('user rows are linkable by issuer + subject and visible via their own memberships', async () => {
    const f = t.factories;
    const org = await f.org();
    const u = await f.user({ issuer: 'http://idp.test', sub: 'abc' });
    expect(u).toMatchObject({ sub: 'abc', issuer: 'http://idp.test' });
    await f.membership(org.id, u.id);
    const mine = await withUser(u.id, (tx) => tx.membership.findMany(), { db: t.appDb });
    expect(mine.map((m) => m.organizationId)).toEqual([org.id]);
  });

  it('rejects an unknown role key', async () => {
    const org = await t.factories.org();
    await expect(t.factories.roleByKey(org.id, 'nope')).rejects.toThrow(/not found/);
  });

  it('rows stay invisible without tenant context', async () => {
    const org = await t.factories.org();
    await t.factories.workspace(org.id);
    await expectNoCrossTenantRead(() => t.appDb.workspace.findMany());
  });
});
