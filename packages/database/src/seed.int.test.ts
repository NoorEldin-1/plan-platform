import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb, createSystemDb } from './client.js';
import type { PrismaClient } from './generated/client/client.js';
import { DEMO_INVITE_TOKEN, seed, sha256Hex } from './seed.js';
import { SEED, roleId } from './seed-data.js';
import { withInviteToken, withTenant, withUser } from './tenant.js';
import { makePool } from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let app: PrismaClient;
let sys: PrismaClient;
let su: pg.Pool;

beforeAll(async () => {
  app = createDb({ connectionString: urls.app, max: 3 });
  sys = createSystemDb({ connectionString: urls.migrator });
  su = makePool(urls.superuser, 1);
  await seed(sys);
});

afterAll(async () => {
  await Promise.all([app.$disconnect(), sys.$disconnect(), su.end()]);
});

const [orgA, orgB] = SEED.orgs;
const userOf = (email: string) => SEED.users.find((u) => u.email === email)!;

describe('seed', () => {
  it('is idempotent (running again changes nothing)', async () => {
    const count = async () =>
      Number(
        (
          await su.query(
            `SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM memberships) + (SELECT count(*) FROM role_permissions) + (SELECT count(*) FROM membership_role_grants) AS n`,
          )
        ).rows[0].n,
      );
    const before = await count();
    await seed(sys);
    expect(await count()).toBe(before);
  });

  it('creates both organizations with the default system roles and permissions', async () => {
    for (const org of [orgA!, orgB!]) {
      const roles = await withTenant(
        org.id,
        userOf('ownera@orga.test').id,
        (tx) => tx.role.findMany({ include: { permissions: true } }),
        { db: app },
      );
      expect(roles.map((r) => r.key).sort()).toEqual(SEED.defaultRoles.map((r) => r.key).sort());
      expect(roles.every((r) => r.isSystem && r.organizationId === org.id)).toBe(true);
      const owner = roles.find((r) => r.key === 'owner')!;
      expect(owner.permissions).toHaveLength(SEED.permissions.length);
    }
  });

  it('Org A holds ownerA + the member logins, Org B holds ownerB and the AI viewer login, with the right roles', async () => {
    const a = await withTenant(
      orgA!.id,
      userOf('ownera@orga.test').id,
      (tx) => tx.membership.findMany({ include: { user: true, grants: true } }),
      { db: app },
    );
    expect(a.map((m) => m.user.email).sort()).toEqual(
      SEED.users
        .filter((u) => u.org === 'a')
        .map((u) => u.email)
        .sort(),
    );
    const member = a.find((m) => m.user.email === 'membera@orga.test')!;
    expect(member.grants.map((g) => g.roleId)).toEqual([roleId(orgA!.id, 'employee')]);
    const b = await withTenant(
      orgB!.id,
      userOf('ownerb@orgb.test').id,
      (tx) => tx.membership.findMany({ include: { user: true } }),
      { db: app },
    );
    expect(b.map((m) => m.user.email).sort()).toEqual(['aiviewerb@orgb.test', 'ownerb@orgb.test']);
  });

  it('seeded data is isolated: each org sees none of the other', async () => {
    const aWs = await withTenant(
      orgA!.id,
      userOf('ownera@orga.test').id,
      (tx) => tx.workspace.findMany(),
      { db: app },
    );
    const bWs = await withTenant(
      orgB!.id,
      userOf('ownerb@orgb.test').id,
      (tx) => tx.workspace.findMany(),
      { db: app },
    );
    expect(aWs).toHaveLength(1);
    expect(bWs).toHaveLength(1);
    expect(aWs[0]!.organizationId).toBe(orgA!.id);
    expect(bWs[0]!.organizationId).toBe(orgB!.id);
    const aAudit = await withTenant(
      orgA!.id,
      userOf('ownera@orga.test').id,
      (tx) => tx.auditLog.findMany(),
      { db: app },
    );
    expect(aAudit.every((l) => l.organizationId === orgA!.id)).toBe(true);
  });

  it('the identity-only context lists each demo user their organizations', async () => {
    const orgsFor = async (email: string) =>
      (await withUser(userOf(email).id, (tx) => tx.organization.findMany(), { db: app })).map(
        (o) => o.slug,
      );
    expect(await orgsFor('ownera@orga.test')).toEqual(['org-a']);
    expect(await orgsFor('membera@orga.test')).toEqual(['org-a']);
    expect(await orgsFor('ownerb@orgb.test')).toEqual(['org-b']);
  });

  it('seeds a pending demo invitation resolvable by token hash', async () => {
    const [inv] = await withInviteToken(
      sha256Hex(DEMO_INVITE_TOKEN),
      (tx) => tx.invitation.findMany(),
      { db: app },
    );
    expect(inv).toMatchObject({
      organizationId: orgA!.id,
      email: 'newhire@orga.test',
      acceptedAt: null,
      revokedAt: null,
    });
    expect(inv!.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});
