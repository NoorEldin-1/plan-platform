import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  makePool,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let migrator: pg.Pool;
let setupPool: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  migrator = makePool(urls.migrator, 2);
  setupPool = makePool(urls.app, 2);
  const perm = await createPermission(migrator);
  A = await createOrgFixture(setupPool, 'a', perm);
  B = await createOrgFixture(setupPool, 'b', perm);
});

afterAll(async () => {
  await Promise.all([migrator.end(), setupPool.end()]);
});

const visibleOrgs = async (c: pg.PoolClient): Promise<string[]> =>
  (
    await c.query('SELECT organization_id FROM workspaces UNION SELECT organization_id FROM roles')
  ).rows.map((r) => r.organization_id as string);

describe('connection reuse cannot leak tenant context', () => {
  it('SET LOCAL (set_config is_local) does not survive COMMIT', async () => {
    const pool = makePool(urls.app, 1);
    try {
      const c = await pool.connect();
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', $1, true)", [A.orgId]);
      expect(await visibleOrgs(c)).toEqual([A.orgId]);
      await c.query('COMMIT');
      // same physical connection, context is gone: empty string, zero rows, no error
      const after = await c.query("SELECT current_setting('app.org_id', true) AS v");
      expect(after.rows[0].v === '' || after.rows[0].v === null).toBe(true);
      expect(await visibleOrgs(c)).toEqual([]);
      c.release();
    } finally {
      await pool.end();
    }
  });

  it('SET LOCAL does not survive ROLLBACK either', async () => {
    const pool = makePool(urls.app, 1);
    try {
      const c = await pool.connect();
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', $1, true)", [A.orgId]);
      await c.query("SELECT set_config('app.user_id', $1, true)", [A.userId]);
      await c.query('ROLLBACK');
      expect(await visibleOrgs(c)).toEqual([]);
      const u = await c.query("SELECT current_setting('app.user_id', true) AS v");
      expect(u.rows[0].v === '' || u.rows[0].v === null).toBe(true);
      c.release();
    } finally {
      await pool.end();
    }
  });

  it('a transaction that failed halfway does not leak into the next user of the connection', async () => {
    const pool = makePool(urls.app, 1);
    try {
      await expect(
        inTx(pool, { orgId: A.orgId }, async (c) => {
          await c.query('SELECT 1/0');
        }),
      ).rejects.toMatchObject({ code: '22012' });
      const c = await pool.connect();
      expect(await visibleOrgs(c)).toEqual([]);
      c.release();
    } finally {
      await pool.end();
    }
  });

  it('sequential tenants on ONE physical connection (pool max=1) each see only their own data', async () => {
    const pool = makePool(urls.app, 1);
    try {
      const pids = new Set<number>();
      for (let i = 0; i < 30; i++) {
        const f = i % 2 === 0 ? A : B;
        await inTx(pool, { orgId: f.orgId, userId: f.userId }, async (c) => {
          pids.add((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number);
          expect(new Set(await visibleOrgs(c))).toEqual(new Set([f.orgId]));
        });
        // between transactions: nothing visible at all
        const c = await pool.connect();
        expect(await visibleOrgs(c)).toEqual([]);
        c.release();
      }
      expect(pids.size).toBe(1); // proves the connection really was reused
    } finally {
      await pool.end();
    }
  });

  it('a tenant-less request after a tenant request on the same connection sees nothing and cannot write', async () => {
    const pool = makePool(urls.app, 1);
    try {
      await inTx(pool, { orgId: A.orgId }, async (c) => {
        expect(
          (await c.query('SELECT count(*)::int AS n FROM workspaces')).rows[0].n,
        ).toBeGreaterThan(0);
      });
      const c = await pool.connect();
      expect((await c.query('SELECT count(*)::int AS n FROM workspaces')).rows[0].n).toBe(0);
      await expect(
        c.query(`INSERT INTO workspaces (organization_id, name) VALUES ($1, 'leak')`, [A.orgId]),
      ).rejects.toMatchObject({ code: '42501' });
      c.release();
    } finally {
      await pool.end();
    }
  });

  it('300 concurrent transactions over a 4-connection pool never cross tenants', async () => {
    const pool = makePool(urls.app, 4);
    try {
      const results = await Promise.all(
        Array.from({ length: 300 }, async (_, i) => {
          const me = i % 3 === 0 ? A : B;
          return inTx(pool, { orgId: me.orgId, userId: me.userId }, async (c) => {
            // yield so transactions from both tenants interleave on the pool
            await c.query('SELECT pg_sleep($1)', [Math.random() * 0.01]);
            const seen = new Set(await visibleOrgs(c));
            const names = (await c.query('SELECT organization_id FROM memberships')).rows.map(
              (r) => r.organization_id,
            );
            return { me: me.orgId, seen: [...seen], members: new Set(names) };
          });
        }),
      );
      for (const r of results) {
        expect(r.seen).toEqual([r.me]);
        expect([...r.members]).toEqual([r.me]);
      }
    } finally {
      await pool.end();
    }
  });

  it('concurrent writers in two tenants only ever write their own organization', async () => {
    const pool = makePool(urls.app, 4);
    try {
      const names = new Map<string, string[]>([
        [A.orgId, []],
        [B.orgId, []],
      ]);
      await Promise.all(
        Array.from({ length: 60 }, (_, i) => {
          const me = i % 2 === 0 ? A : B;
          const name = `race-${randomUUID()}`;
          names.get(me.orgId)?.push(name);
          return inTx(pool, { orgId: me.orgId }, async (c) => {
            // organization_id deliberately comes from the session, not the caller's literal
            await c.query(
              `INSERT INTO workspaces (organization_id, name) VALUES (NULLIF(current_setting('app.org_id', true), '')::uuid, $1)`,
              [name],
            );
          });
        }),
      );
      for (const [org, list] of names) {
        const rows = await inTx(
          pool,
          { orgId: org },
          async (c) =>
            (await c.query(`SELECT name, organization_id FROM workspaces WHERE name LIKE 'race-%'`))
              .rows as {
              name: string;
              organization_id: string;
            }[],
        );
        expect(rows.map((r) => r.name).sort()).toEqual([...list].sort());
        expect(rows.every((r) => r.organization_id === org)).toBe(true);
      }
    } finally {
      await pool.end();
    }
  });

  it('a pooled connection recycled after a context-bearing failure of the pool client stays clean (ROLLBACK path)', async () => {
    const pool = makePool(urls.app, 1);
    try {
      const c = await pool.connect();
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', $1, true)", [B.orgId]);
      // simulate an app that forgets to COMMIT/ROLLBACK and just releases with an error flag
      c.release(true); // destroys the connection
      const c2 = await pool.connect();
      expect(await visibleOrgs(c2)).toEqual([]);
      c2.release();
    } finally {
      await pool.end();
    }
  });
});
