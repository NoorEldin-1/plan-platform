import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let app: pg.Pool;
let worker: pg.Pool;
let migrator: pg.Pool;
let su: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  app = makePool(urls.app, 8);
  worker = makePool(urls.worker, 8);
  migrator = makePool(urls.migrator);
  su = makePool(urls.superuser);
  const permissionId = await createPermission(migrator);
  A = await createOrgFixture(app, 'claim-a', permissionId);
  B = await createOrgFixture(app, 'claim-b', permissionId);
});
afterAll(async () => {
  await Promise.all([app.end(), worker.end(), migrator.end(), su.end()]);
});

// Other test files leave due events behind in the shared database: park them so only ours are claimable.
beforeEach(async () => {
  await su.query(
    `UPDATE outbox_events SET dispatched_at = now() WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL`,
  );
});

const addEvent = async (org: OrgFixture, type = 'test.event', extra = ''): Promise<string> => {
  const id = randomUUID();
  await inTx(app, { orgId: org.orgId, userId: org.userId }, (c) =>
    c.query(
      `INSERT INTO outbox_events (id, organization_id, event_type, payload ${extra ? ', ' + extra.split('=')[0] : ''})
       VALUES ($1, $2, $3, '{}' ${extra ? ', ' + extra.split('=')[1] : ''})`,
      [id, org.orgId, type],
    ),
  );
  return id;
};

interface Claimed {
  id: string;
  organization_id: string;
  attempts: number;
  available_at: Date;
  dispatched_at: Date | null;
  dead_lettered_at: Date | null;
}

// The claim runs as plan_worker: it is the only role allowed to call plan_outbox_claim.
const claim = async (limit = 10, lease = 60, max = 5): Promise<Claimed[]> => {
  const res = await worker.query<Claimed>('SELECT * FROM plan_outbox_claim($1, $2, $3)', [
    limit,
    lease,
    max,
  ]);
  return res.rows;
};

const row = async (id: string) =>
  (
    await su.query(
      `SELECT attempts, available_at, dispatched_at, dead_lettered_at, last_error FROM outbox_events WHERE id = $1`,
      [id],
    )
  ).rows[0];

describe('plan_outbox_claim', () => {
  it('claims due events of every tenant, bumps attempts and leases them', async () => {
    const a = await addEvent(A);
    const b = await addEvent(B);
    const got = await claim();
    expect(got.map((r) => r.id).sort()).toEqual([a, b].sort());
    expect(new Set(got.map((r) => r.organization_id))).toEqual(new Set([A.orgId, B.orgId]));
    expect(got.every((r) => r.attempts === 1)).toBe(true);
    expect(got.every((r) => r.available_at.getTime() > Date.now() + 30_000)).toBe(true);
    expect(await claim()).toEqual([]); // leased: not claimable again until the lease ends
  });

  it('re-delivers an event whose lease expired, counting the attempt', async () => {
    const id = await addEvent(A);
    expect((await claim(10, 1)).map((r) => r.id)).toEqual([id]);
    await su.query(
      `UPDATE outbox_events SET available_at = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    const again = await claim();
    expect(again.map((r) => r.id)).toEqual([id]);
    expect(again[0]?.attempts).toBe(2);
  });

  it('never returns events that are dispatched, dead-lettered or not yet due', async () => {
    const done = await addEvent(A);
    const dead = await addEvent(A);
    const later = await addEvent(A);
    await su.query(`UPDATE outbox_events SET dispatched_at = now() WHERE id = $1`, [done]);
    await su.query(`UPDATE outbox_events SET dead_lettered_at = now() WHERE id = $1`, [dead]);
    await su.query(
      `UPDATE outbox_events SET available_at = now() + interval '1 hour' WHERE id = $1`,
      [later],
    );
    expect(await claim()).toEqual([]);
  });

  it('honours the batch limit and claims oldest-due first', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const id = await addEvent(A);
      await su.query(
        `UPDATE outbox_events SET available_at = now() - make_interval(secs => $2) WHERE id = $1`,
        [id, 100 - i],
      );
      ids.push(id);
    }
    const first = await claim(2);
    expect(first.map((r) => r.id)).toEqual([ids[0], ids[1]]);
    const second = await claim(10);
    expect(second.map((r) => r.id)).toEqual([ids[2], ids[3], ids[4]]);
  });

  it('dead-letters an event that used up its attempts instead of returning it', async () => {
    const id = await addEvent(A);
    await su.query(`UPDATE outbox_events SET attempts = 3 WHERE id = $1`, [id]);
    expect(await claim(10, 60, 3)).toEqual([]);
    const r = await row(id);
    expect(r.dead_lettered_at).toBeInstanceOf(Date);
    expect(r.dispatched_at).toBeNull();
    expect(r.last_error).toMatch(/lease expired/);
    expect(await claim(10, 60, 3)).toEqual([]);
  });

  it('concurrent claimers never receive the same event (FOR UPDATE SKIP LOCKED)', async () => {
    for (let i = 0; i < 40; i += 1) await addEvent(i % 2 ? A : B);
    const results = await Promise.all(Array.from({ length: 6 }, () => claim(7)));
    const ids = results.flat().map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(40);
    // SKIP LOCKED may leave some rows for the next poll; sweeping up must find each remaining row exactly once.
    for (let sweep = 0; sweep < 10; sweep += 1) ids.push(...(await claim(50)).map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(40);
  });

  it('rejects out-of-range arguments', async () => {
    for (const args of [
      [0, 60, 5],
      [501, 60, 5],
      [10, 0, 5],
      [10, 90000, 5],
      [10, 60, 0],
      [10, 60, 101],
    ]) {
      await expect(
        worker.query('SELECT * FROM plan_outbox_claim($1, $2, $3)', args),
      ).rejects.toMatchObject({ code: '22023' });
    }
  });
});

describe('the cross-tenant path is narrow', () => {
  it('is executable by plan_worker only (not PUBLIC, not plan_app)', async () => {
    const { rows } = await su.query(
      `SELECT has_function_privilege('plan_worker', 'plan_outbox_claim(integer,integer,integer)', 'EXECUTE') AS worker,
              has_function_privilege('plan_app', 'plan_outbox_claim(integer,integer,integer)', 'EXECUTE') AS app,
              (SELECT bool_or(a.grantee = 0) FROM pg_proc p, aclexplode(p.proacl) a
                WHERE p.proname = 'plan_outbox_claim') AS public_grant`,
    );
    expect(rows[0]).toEqual({ worker: true, app: false, public_grant: false });
    // The ACL names exactly the owner and plan_worker: nobody else was granted it.
    const acl = await su.query(
      `SELECT array_agg(DISTINCT r.rolname::text ORDER BY r.rolname::text) AS grantees
         FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
        WHERE p.proname = 'plan_outbox_claim'`,
    );
    expect(acl.rows[0].grantees).toEqual(['plan_migrator', 'plan_worker']);
  });

  it('plan_app calling plan_outbox_claim is refused: permission denied', async () => {
    await addEvent(A);
    const res = await probe(app, {}, 'SELECT * FROM plan_outbox_claim(10, 60, 5)');
    expect(isError(res) && res.error.code).toBe('42501');
    expect(isError(res) && res.error.message).toMatch(
      /permission denied for function plan_outbox_claim/,
    );
    // Even naming a tenant context or selecting a column list does not help.
    const withCtx = await probe(
      app,
      { orgId: A.orgId, userId: A.userId },
      'SELECT id FROM plan_outbox_claim(1, 1, 1)',
    );
    expect(isError(withCtx) && withCtx.error.code).toBe('42501');
  });

  it('plan_migrator-owned functions created from now on are executable by nobody else by default', async () => {
    await migrator.query(
      'CREATE FUNCTION plan_test_default_acl() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    );
    try {
      const { rows } = await su.query(
        `SELECT has_function_privilege('plan_app', 'plan_test_default_acl()', 'EXECUTE') AS app,
                has_function_privilege('plan_worker', 'plan_test_default_acl()', 'EXECUTE') AS worker,
                has_function_privilege('public', 'plan_test_default_acl()', 'EXECUTE') AS public_`,
      );
      expect(rows[0]).toEqual({ app: false, worker: false, public_: false });
    } finally {
      await migrator.query('DROP FUNCTION plan_test_default_acl()');
    }
  });

  it("does not widen plan_app: without the function it still sees no outbox rows without a tenant, nor another tenant's", async () => {
    await addEvent(A);
    await addEvent(B);
    const noCtx = await probe(app, {}, 'SELECT count(*)::int AS n FROM outbox_events');
    expect(!isError(noCtx) && noCtx.rows[0]).toEqual({ n: 0 });
    const onlyA = await probe(
      app,
      { orgId: A.orgId },
      'SELECT DISTINCT organization_id FROM outbox_events',
    );
    expect(!isError(onlyA) && onlyA.rows).toEqual([{ organization_id: A.orgId }]);
  });

  it('claiming does not leave the dispatch flag raised for the rest of the transaction or for plan_migrator', async () => {
    await addEvent(A);
    const c = await migrator.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT * FROM plan_outbox_claim(10, 60, 5)');
      const flag = await c.query(`SELECT current_setting('app.outbox_dispatch', true) AS f`);
      expect(flag.rows[0].f).toBe('off');
      const visible = await c.query('SELECT count(*)::int AS n FROM outbox_events');
      expect(visible.rows[0].n).toBe(0);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });

  it('plan_migrator still sees no outbox rows without the flag or a tenant context', async () => {
    await addEvent(A);
    const res = await probe(migrator, {}, 'SELECT count(*)::int AS n FROM outbox_events');
    expect(!isError(res) && res.rows[0]).toEqual({ n: 0 });
  });
});

describe('outbox_events outcome constraint', () => {
  it('rejects a row that is both dispatched and dead-lettered', async () => {
    const id = await addEvent(A);
    await expect(
      su.query(
        `UPDATE outbox_events SET dispatched_at = now(), dead_lettered_at = now() WHERE id = $1`,
        [id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('lets the runtime role mark an event dispatched or dead-lettered inside its own tenant only', async () => {
    const id = await addEvent(A);
    const other = await probe(
      app,
      { orgId: B.orgId },
      `UPDATE outbox_events SET dispatched_at = now() WHERE id = $1`,
      [id],
    );
    expect(!isError(other) && other.rowCount).toBe(0);
    const own = await probe(
      app,
      { orgId: A.orgId },
      `UPDATE outbox_events SET dead_lettered_at = now() WHERE id = $1`,
      [id],
    );
    expect(!isError(own) && own.rowCount).toBe(1);
  });
});
