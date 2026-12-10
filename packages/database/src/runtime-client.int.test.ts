import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb, createSystemDb } from './client.js';
import { tenantExtension } from './extension.js';
import type { PrismaClient } from './generated/client/client.js';
import { withInviteToken, withSystem, withTenant, withUser } from './tenant.js';
import {
  createOrgFixture,
  createPermission,
  makePool,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let db: PrismaClient;
let sysDb: PrismaClient;
let pool: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  db = createDb({ connectionString: urls.app, max: 3 });
  sysDb = createSystemDb({ connectionString: urls.migrator });
  pool = makePool(urls.app, 2);
  const migrator = makePool(urls.migrator, 1);
  const perm = await createPermission(migrator);
  await migrator.end();
  A = await createOrgFixture(pool, 'a', perm);
  B = await createOrgFixture(pool, 'b', perm);
});

afterAll(async () => {
  await Promise.all([db.$disconnect(), sysDb.$disconnect(), pool.end()]);
});

describe('withTenant (interactive transaction)', () => {
  it('scopes every model query to the organization', async () => {
    const r = await withTenant(
      A.orgId,
      A.userId,
      async (tx) => ({
        workspaces: await tx.workspace.findMany(),
        memberships: await tx.membership.findMany(),
        roles: await tx.role.findMany(),
        audit: await tx.auditLog.findMany(),
        org: await tx.organization.findMany(),
        peek: await tx.workspace.findUnique({ where: { id: B.workspaceId } }),
      }),
      { db },
    );
    expect(r.workspaces.every((w) => w.organizationId === A.orgId)).toBe(true);
    expect(r.memberships.every((m) => m.organizationId === A.orgId)).toBe(true);
    expect(r.roles.every((x) => x.organizationId === A.orgId)).toBe(true);
    expect(r.audit.every((x) => x.organizationId === A.orgId)).toBe(true);
    expect(r.org.map((o) => o.id)).toEqual([A.orgId]);
    expect(r.peek).toBeNull();
  });

  it('exposes the context to SQL as transaction-local settings', async () => {
    const rows = await withTenant(
      A.orgId,
      A.userId,
      (tx) =>
        tx.$queryRaw<
          { org: string; usr: string }[]
        >`SELECT current_setting('app.org_id') AS org, current_setting('app.user_id') AS usr`,
      { db },
    );
    expect(rows).toEqual([{ org: A.orgId, usr: A.userId }]);
  });

  it('writes land in the right tenant and cannot target another one', async () => {
    const name = `ws-${randomUUID()}`;
    await withTenant(
      A.orgId,
      A.userId,
      (tx) => tx.workspace.create({ data: { organizationId: A.orgId, name } }),
      { db },
    );
    expect(
      await withTenant(B.orgId, B.userId, (tx) => tx.workspace.findMany({ where: { name } }), {
        db,
      }),
    ).toHaveLength(0);
    await expect(
      withTenant(
        A.orgId,
        A.userId,
        (tx) => tx.workspace.create({ data: { organizationId: B.orgId, name: `x-${name}` } }),
        { db },
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('is atomic: an error rolls everything back', async () => {
    const name = `rollback-${randomUUID()}`;
    await expect(
      withTenant(
        A.orgId,
        A.userId,
        async (tx) => {
          await tx.workspace.create({ data: { organizationId: A.orgId, name } });
          throw new Error('boom');
        },
        { db },
      ),
    ).rejects.toThrow('boom');
    expect(
      await withTenant(A.orgId, A.userId, (tx) => tx.workspace.findMany({ where: { name } }), {
        db,
      }),
    ).toHaveLength(0);
  });

  it('the base client (no helper) carries no tenant context and sees nothing', async () => {
    expect(await db.workspace.findMany()).toEqual([]);
    expect(await db.membership.count()).toBe(0);
    await expect(
      db.workspace.create({ data: { organizationId: A.orgId, name: 'direct' } }),
    ).rejects.toThrow(/row-level security/i);
  });

  it('context does not persist after the transaction (SET LOCAL semantics)', async () => {
    await withTenant(A.orgId, A.userId, (tx) => tx.workspace.findMany(), { db });
    const settings = await db.$queryRaw<
      { v: string | null }[]
    >`SELECT current_setting('app.org_id', true) AS v`;
    expect(settings[0]?.v === '' || settings[0]?.v === null).toBe(true);
    expect(await db.workspace.count()).toBe(0);
  });

  it('rejects invalid ids before opening a transaction', async () => {
    await expect(withTenant('x', A.userId, async () => 1, { db })).rejects.toThrow(/orgId/);
    await expect(
      withTenant(A.orgId, "x'); DROP TABLE users;--", async () => 1, { db }),
    ).rejects.toThrow(/userId/);
  });

  it('pool of 3 with 120 interleaved A/B transactions: no leakage', async () => {
    const results = await Promise.all(
      Array.from({ length: 120 }, async (_, i) => {
        const me = i % 2 === 0 ? A : B;
        return withTenant(
          me.orgId,
          me.userId,
          async (tx) => {
            await tx.$queryRaw`SELECT pg_sleep(${Math.random() * 0.01}::float8)::text AS s`;
            const ws = await tx.workspace.findMany({ select: { organizationId: true } });
            return { me: me.orgId, orgs: new Set(ws.map((w) => w.organizationId)) };
          },
          { db },
        );
      }),
    );
    for (const r of results) expect([...r.orgs]).toEqual([r.me]);
  });
});

describe('withUser / withInviteToken', () => {
  it('withUser sees only the user own memberships and active organizations', async () => {
    const r = await withUser(
      A.userId,
      async (tx) => ({
        m: await tx.membership.findMany(),
        o: await tx.organization.findMany(),
        w: await tx.workspace.count(),
      }),
      { db },
    );
    expect(r.m.every((m) => m.userId === A.userId)).toBe(true);
    expect(r.o.map((o) => o.id)).toContain(A.orgId);
    expect(r.w).toBe(0);
  });

  it('withInviteToken resolves the invitation (and only it) from a token hash', async () => {
    const inv = await withInviteToken(A.inviteHash, (tx) => tx.invitation.findMany(), { db });
    expect(inv.map((i) => i.id)).toEqual([A.invitationId]);
    // then continue in the right tenant
    const accepted = await withTenant(
      inv[0]!.organizationId,
      A.otherUserId,
      (tx) =>
        tx.invitation.update({ where: { id: A.invitationId }, data: { acceptedAt: new Date() } }),
      { db },
    );
    expect(accepted.acceptedAt).not.toBeNull();
    await expect(withInviteToken('bad', async () => 1, { db })).rejects.toThrow(/inviteTokenHash/);
  });
});

describe('Prisma client extension (tenantExtension)', () => {
  it('scopes standalone queries without an explicit transaction', async () => {
    const scoped = db.$extends(tenantExtension(A.orgId, A.userId));
    const ws = await scoped.workspace.findMany();
    expect(ws.length).toBeGreaterThan(0);
    expect(ws.every((w) => w.organizationId === A.orgId)).toBe(true);
    expect(await scoped.workspace.findUnique({ where: { id: B.workspaceId } })).toBeNull();
    const raw = await scoped.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM roles WHERE organization_id = ${B.orgId}::uuid`;
    expect(raw[0]?.n).toBe(0);
  });

  it('writes are checked by RLS too', async () => {
    const scoped = db.$extends(tenantExtension(A.orgId, A.userId));
    await expect(
      scoped.workspace.create({ data: { organizationId: B.orgId, name: `ext-${randomUUID()}` } }),
    ).rejects.toThrow(/row-level security/i);
    const ok = await scoped.workspace.create({
      data: { organizationId: A.orgId, name: `ext-${randomUUID()}` },
    });
    expect(ok.organizationId).toBe(A.orgId);
  });

  it('does not leak between two differently-scoped extended clients sharing one pool', async () => {
    const a = db.$extends(tenantExtension(A.orgId, A.userId));
    const b = db.$extends(tenantExtension(B.orgId, B.userId));
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        (i % 2 === 0 ? a : b).workspace.findMany({ select: { organizationId: true } }),
      ),
    );
    results.forEach((ws, i) => {
      const expected = i % 2 === 0 ? A.orgId : B.orgId;
      expect(new Set(ws.map((w) => w.organizationId))).toEqual(new Set([expected]));
    });
    expect(await db.workspace.count()).toBe(0);
  });

  it('rejects invalid ids when the extension is built', () => {
    expect(() => tenantExtension('nope', A.userId)).toThrow(/orgId/);
  });
});

describe('withSystem (plan_migrator)', () => {
  it('runs as plan_migrator and still honours FORCE RLS', async () => {
    const who = await withSystem((tx) => tx.$queryRaw<{ u: string }[]>`SELECT current_user AS u`, {
      db: sysDb,
    });
    expect(who).toEqual([{ u: 'plan_migrator' }]);
    expect(await withSystem((tx) => tx.workspace.count(), { db: sysDb })).toBe(0);
    const scoped = await withSystem((tx) => tx.workspace.findMany(), {
      db: sysDb,
      context: { orgId: A.orgId },
    });
    expect(scoped.every((w) => w.organizationId === A.orgId)).toBe(true);
  });

  it('refuses to run on the runtime role', async () => {
    await expect(withSystem(async () => 1, { db })).rejects.toThrow(
      /requires the plan_migrator role/,
    );
  });
});
