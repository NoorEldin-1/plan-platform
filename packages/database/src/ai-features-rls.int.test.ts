import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  applyCtx,
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  sha256,
  type Ctx,
  type OrgFixture,
  type Queryable,
} from './testing/harness.js';
import './testing/provided.js';

// Task 4.4: DB-level cross-tenant isolation of the three AI feature tables (ai_proposals, embeddings, ai_index_queue).
// These tests talk to PostgreSQL directly as the runtime roles, so they prove the row level security policies
// themselves (an application-level filter would pass them even if the policy were missing).

const urls = inject('pgUrls');
let app: pg.Pool;
let worker: pg.Pool;
let migrator: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;

beforeAll(async () => {
  app = makePool(urls.app);
  worker = makePool(urls.worker);
  migrator = makePool(urls.migrator);
  const permissionId = await createPermission(migrator);
  A = await createOrgFixture(app, 'a', permissionId);
  B = await createOrgFixture(app, 'b', permissionId);
});

afterAll(async () => {
  await app.end();
  await worker.end();
  await migrator.end();
});

const VECTOR = `[${Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;
const hash = (): string => sha256(randomUUID());
const ctxOf = (f: OrgFixture): Ctx => ({ orgId: f.orgId, userId: f.userId });

const insertProposal = (c: Queryable, f: OrgFixture, org: string) =>
  c.query(
    `INSERT INTO ai_proposals (organization_id, actor_user_id, capability, action, target_type, target_id, payload,
                               payload_hash, resource_versions, expires_at)
     VALUES ($1, $2, 'planning', 'tasks.create', 'project', $3, '{"tasks":[]}'::jsonb, $4, '[]'::jsonb,
             now() + interval '30 minutes')
     RETURNING id`,
    [org, f.userId, randomUUID(), hash()],
  );

const insertEmbedding = (c: Queryable, org: string) =>
  c.query(
    `INSERT INTO embeddings (organization_id, source_type, source_id, chunk_index, title, content, content_hash,
                             embedding, model)
     VALUES ($1, 'task', $2, 0, 'T', 'text', $3, $4::vector, 'mock')
     RETURNING id`,
    [org, randomUUID(), hash(), VECTOR],
  );

const insertQueue = (c: Queryable, org: string) =>
  c.query(
    `INSERT INTO ai_index_queue (organization_id, source_type, source_id) VALUES ($1, 'task', $2)
     RETURNING source_id AS id`,
    [org, randomUUID()],
  );

async function attempt(pool: pg.Pool, ctx: Ctx, fn: (c: Queryable) => Promise<unknown>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await applyCtx(c, ctx);
    await fn(c);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: e as pg.DatabaseError };
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    c.release();
  }
}

interface Spec {
  table: string;
  idCol: string;
  /** the runtime role that inserts into the table */
  pool: () => pg.Pool;
  insert: (c: Queryable, f: OrgFixture, org: string) => Promise<{ rows: { id: string }[] }>;
}

const SPECS: Spec[] = [
  {
    table: 'ai_proposals',
    idCol: 'id',
    pool: () => app,
    insert: (c, f, org) => insertProposal(c, f, org) as never,
  },
  {
    table: 'embeddings',
    idCol: 'id',
    pool: () => app,
    insert: (c, _f, org) => insertEmbedding(c, org) as never,
  },
  {
    table: 'ai_index_queue',
    idCol: 'source_id',
    pool: () => worker,
    insert: (c, _f, org) => insertQueue(c, org) as never,
  },
];

describe.each(SPECS)('RLS isolation: $table', (spec) => {
  let idB = '';

  beforeAll(async () => {
    await inTx(spec.pool(), ctxOf(A), (c) => spec.insert(c, A, A.orgId));
    idB = (await inTx(spec.pool(), ctxOf(B), (c) => spec.insert(c, B, B.orgId))).rows[0]!.id;
  });

  it('a tenant sees only its own rows', async () => {
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const) {
      const rows = await inTx(
        app,
        ctxOf(me),
        async (c) =>
          (await c.query(`SELECT organization_id AS org FROM ${spec.table}`)).rows as {
            org: string;
          }[],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.org === me.orgId)).toBe(true);
      expect(rows.some((r) => r.org === other.orgId)).toBe(false);
    }
  });

  it('a tenant cannot read the other tenant row by its key, its owner can', async () => {
    const res = await probe(app, ctxOf(A), `SELECT 1 FROM ${spec.table} WHERE ${spec.idCol} = $1`, [
      idB,
    ]);
    expect(!isError(res) && res.rowCount).toBe(0);
    const own = await probe(app, ctxOf(B), `SELECT 1 FROM ${spec.table} WHERE ${spec.idCol} = $1`, [
      idB,
    ]);
    expect(!isError(own) && own.rowCount).toBe(1);
  });

  it('no context, an empty context or a user-only context: zero rows; garbage fails closed', async () => {
    for (const ctx of [{}, { userId: A.userId }]) {
      const res = await probe(app, ctx, `SELECT count(*)::int AS n FROM ${spec.table}`);
      expect(!isError(res) && res.rows[0]).toEqual({ n: 0 });
    }
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', '', true)");
      expect((await c.query(`SELECT count(*)::int AS n FROM ${spec.table}`)).rows[0]).toEqual({
        n: 0,
      });
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', 'not-a-uuid', true)");
      await expect(c.query(`SELECT count(*) FROM ${spec.table}`)).rejects.toMatchObject({
        code: '22P02',
      });
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  });

  it('inserting into its own organization works; without context or claiming another organization is denied', async () => {
    const own = await attempt(spec.pool(), ctxOf(A), (c) => spec.insert(c, A, A.orgId));
    expect(own.ok, own.ok ? '' : String(own.error)).toBe(true);
    for (const [ctx, org] of [
      [{}, A.orgId],
      [ctxOf(A), B.orgId],
    ] as const) {
      const res = await attempt(spec.pool(), ctx, (c) => spec.insert(c, A, org));
      expect(res.ok).toBe(false);
      expect(!res.ok && res.error.code).toBe('42501');
      expect(!res.ok && res.error.message).toMatch(/row-level security/);
    }
  });

  it('cannot delete the other tenant row (0 rows), and it is still there', async () => {
    // plan_worker has no DELETE on the queue, plan_app has none on proposals: those are a privilege error, which is
    // just as closed. Either way the foreign row survives.
    const res = await probe(app, ctxOf(A), `DELETE FROM ${spec.table} WHERE ${spec.idCol} = $1`, [
      idB,
    ]);
    if (isError(res)) expect(res.error.code).toBe('42501');
    else expect(res.rowCount).toBe(0);
    const still = await probe(
      app,
      ctxOf(B),
      `SELECT 1 FROM ${spec.table} WHERE ${spec.idCol} = $1`,
      [idB],
    );
    expect(!isError(still) && still.rowCount).toBe(1);
  });
});

describe('RLS isolation: ai_proposals updates', () => {
  it('another tenant cannot decide a proposal (0 rows); its owner can; the organization cannot be moved', async () => {
    const id = (await inTx(app, ctxOf(B), (c) => insertProposal(c, B, B.orgId))).rows[0]!.id;
    const foreign = await probe(
      app,
      ctxOf(A),
      `UPDATE ai_proposals SET status = 'rejected', decided_at = now() WHERE id = $1`,
      [id],
    );
    expect(!isError(foreign) && foreign.rowCount).toBe(0);
    const own = await probe(
      app,
      ctxOf(B),
      `UPDATE ai_proposals SET status = 'rejected', decided_at = now() WHERE id = $1`,
      [id],
    );
    expect(!isError(own) && own.rowCount).toBe(1);
    const move = await probe(
      app,
      ctxOf(B),
      `UPDATE ai_proposals SET organization_id = $2 WHERE id = $1`,
      [id, A.orgId],
    );
    expect(isError(move) && move.error.code).toBe('42501');
  });
});

describe('RLS isolation: ai_index_queue as the worker', () => {
  it('the worker marks sources only inside its tenant context', async () => {
    const own = await attempt(worker, ctxOf(A), (c) => insertQueue(c, A.orgId));
    expect(own.ok, own.ok ? '' : String(own.error)).toBe(true);
    const foreign = await attempt(worker, ctxOf(A), (c) => insertQueue(c, B.orgId));
    expect(!foreign.ok && foreign.error.code).toBe('42501');
    const none = await attempt(worker, {}, (c) => insertQueue(c, A.orgId));
    expect(!none.ok && none.error.code).toBe('42501');
    const rows = await probe(worker, {}, 'SELECT count(*)::int AS n FROM ai_index_queue');
    expect(!isError(rows) && rows.rows[0]).toEqual({ n: 0 });
  });
});
