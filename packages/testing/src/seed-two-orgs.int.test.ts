import { withTenant } from '@plan/database';
import { DEFAULT_ROLES, DEFAULT_ROLE_KEYS } from '@plan/permissions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoCrossTenantRead } from './assertions.js';
import { startTestDatabase, type TestDatabase } from './database.js';
import { seedTwoOrgs, type TwoOrgsFixture } from './seed-two-orgs.js';

describe('seedTwoOrgs', () => {
  let t: TestDatabase;
  let fx: TwoOrgsFixture;
  beforeAll(async () => {
    t = await startTestDatabase();
    fx = await seedTwoOrgs(t, { issuer: 'http://idp.test' });
  });
  afterAll(async () => {
    await t.stop();
  });

  it('gives each org a member user per default role', () => {
    expect(fx.orgA.id).not.toBe(fx.orgB.id);
    for (const o of [fx.orgA, fx.orgB]) {
      expect(Object.keys(o.users).sort()).toEqual([...DEFAULT_ROLE_KEYS].sort());
      expect(Object.keys(o.memberships).sort()).toEqual([...DEFAULT_ROLE_KEYS].sort());
      expect(o.users.owner.issuer).toBe('http://idp.test');
    }
    const ids = new Set(
      [...Object.values(fx.orgA.users), ...Object.values(fx.orgB.users)].map((u) => u.id),
    );
    expect(ids.size).toBe(DEFAULT_ROLE_KEYS.length * 2);
  });

  it('can be called repeatedly on one database', async () => {
    const again = await seedTwoOrgs(t);
    expect(again.orgA.id).not.toBe(fx.orgA.id);
  });

  it('grants each user exactly their role at organization scope', async () => {
    const grants = await withTenant(
      fx.orgA.id,
      fx.orgA.users.owner.id,
      (tx) => tx.membershipRoleGrant.findMany({ include: { role: true, membership: true } }),
      { db: t.appDb },
    );
    expect(grants).toHaveLength(DEFAULT_ROLE_KEYS.length);
    for (const key of DEFAULT_ROLE_KEYS) {
      const g = grants.find((x) => x.membership.userId === fx.orgA.users[key].id);
      expect(g?.role.key).toBe(key);
      expect(g?.scopeType).toBe('organization');
    }
  });

  it('stores each role with the permissions from DEFAULT_ROLES', async () => {
    const roles = await withTenant(
      fx.orgB.id,
      fx.orgB.users.client.id,
      (tx) => tx.role.findMany({ include: { permissions: { include: { permission: true } } } }),
      { db: t.appDb },
    );
    for (const r of roles) {
      const expected = [...DEFAULT_ROLES[r.key as keyof typeof DEFAULT_ROLES].permissions].sort();
      expect(r.permissions.map((p) => p.permission.key).sort()).toEqual(expected);
    }
  });

  it('isolates tenants: each org sees only its own rows', async () => {
    const view = (o: typeof fx.orgA) =>
      withTenant(
        o.id,
        o.users.owner.id,
        async (tx) => ({
          orgs: (await tx.organization.findMany()).map((x) => x.id),
          members: await tx.membership.findMany(),
          workspaces: (await tx.workspace.findMany()).map((x) => x.id),
          roles: await tx.role.findMany(),
        }),
        { db: t.appDb },
      );
    for (const [mine, theirs] of [
      [fx.orgA, fx.orgB],
      [fx.orgB, fx.orgA],
    ] as const) {
      const v = await view(mine);
      expect(v.orgs).toEqual([mine.id]);
      expect(v.workspaces).toEqual([mine.workspace.id]);
      expect(v.members).toHaveLength(DEFAULT_ROLE_KEYS.length);
      expect(v.members.every((m) => m.organizationId === mine.id)).toBe(true);
      expect(v.roles.every((r) => r.organizationId === mine.id)).toBe(true);

      await expectNoCrossTenantRead(() =>
        withTenant(
          mine.id,
          mine.users.owner.id,
          (tx) => tx.workspace.findUnique({ where: { id: theirs.workspace.id } }),
          {
            db: t.appDb,
          },
        ),
      );
    }
  });

  it('refuses writes into another tenant', async () => {
    await expect(
      withTenant(
        fx.orgA.id,
        fx.orgA.users.owner.id,
        (tx) => tx.workspace.create({ data: { organizationId: fx.orgB.id, name: 'smuggled' } }),
        { db: t.appDb },
      ),
    ).rejects.toThrow();
    const updated = await withTenant(
      fx.orgA.id,
      fx.orgA.users.owner.id,
      (tx) =>
        tx.workspace.updateMany({
          where: { id: fx.orgB.workspace.id },
          data: { name: 'hijacked' },
        }),
      { db: t.appDb },
    );
    expect(updated.count).toBe(0);
  });
});
