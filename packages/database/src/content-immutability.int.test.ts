import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  makePool,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

// Task 3.2: frozen content versions and asset versions can never change, a published post is final, and the
// publisher role (plan_worker) can move a post's status but nothing else. Fixtures are inserted as the superuser.

const urls = inject('pgUrls');
let su: pg.Pool;
let app: pg.Pool;
let worker: pg.Pool;
let A: OrgFixture;
const ids = {
  brand: randomUUID(),
  post: randomUUID(),
  version: randomUUID(),
  asset: randomUUID(),
  assetVersion: randomUUID(),
  file: randomUUID(),
};

beforeAll(async () => {
  su = makePool(urls.superuser, 2);
  app = makePool(urls.app, 2);
  worker = makePool(urls.worker, 2);
  const migrator = makePool(urls.migrator, 1);
  A = await createOrgFixture(app, 'content-imm', await createPermission(migrator));
  await migrator.end();
  const org = A.orgId;
  const m = A.membershipId;
  await su.query(
    `INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id) VALUES ($1, $2, 'B', 'UTC', $3)`,
    [ids.brand, org, m],
  );
  await su.query(
    `INSERT INTO content_posts (id, organization_id, brand_id, title, caption, owner_membership_id, created_by_membership_id)
     VALUES ($1, $2, $3, 'P', 'caption', $4, $4)`,
    [ids.post, org, ids.brand, m],
  );
  await su.query(
    `INSERT INTO content_versions (id, organization_id, post_id, version_no, revision, snapshot, content_hash, frozen_by_membership_id)
     VALUES ($1, $2, $3, 1, 1, '{}', $4, $5)`,
    [ids.version, org, ids.post, 'a'.repeat(64), m],
  );
  await su.query(
    `INSERT INTO media_assets (id, organization_id, brand_id, name, kind, created_by_membership_id) VALUES ($1, $2, $3, 'A', 'image', $4)`,
    [ids.asset, org, ids.brand, m],
  );
  await su.query(
    `INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
     VALUES ($1, $2, $3, 'media_asset', $4, 'a.png', 'image/png', 'image/png', 1, $5, $6, 'clean', now(), now(), now())`,
    [ids.file, org, m, ids.asset, 'b'.repeat(64), `k/${ids.file}`],
  );
  await su.query(
    `INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id) VALUES ($1, $2, $3, 1, $4, $5)`,
    [ids.assetVersion, org, ids.asset, ids.file, m],
  );
});
afterAll(async () => {
  await Promise.all([su.end(), app.end(), worker.end()]);
});

async function asRole(pool: pg.Pool, sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.org_id', $1, true)`, [A.orgId]);
    return await c.query(sql, params);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

describe('immutable rows', () => {
  const cases: [string, string][] = [
    ['UPDATE content_versions SET content_hash = $1 WHERE id = $2', 'version'],
    ['DELETE FROM content_versions WHERE id = $1', 'version'],
    ['UPDATE media_asset_versions SET version_no = 9 WHERE id = $1', 'assetVersion'],
    ['DELETE FROM media_asset_versions WHERE id = $1', 'assetVersion'],
  ];
  it.each(cases)('plan_app cannot: %s', async (sql, key) => {
    const params = sql.includes('$2')
      ? ['c'.repeat(64), ids[key as keyof typeof ids]]
      : [ids[key as keyof typeof ids]];
    await expect(asRole(app, sql, params)).rejects.toMatchObject({ code: '42501' });
  });
  it.each(cases)('not even the superuser (the trigger): %s', async (sql, key) => {
    const params = sql.includes('$2')
      ? ['c'.repeat(64), ids[key as keyof typeof ids]]
      : [ids[key as keyof typeof ids]];
    await expect(asRole(su, sql, params)).rejects.toMatchObject({
      code: '23514',
      message: expect.stringContaining('immutable'),
    });
  });
});

describe('post guard', () => {
  it('the revision never decreases', async () => {
    await su.query(`UPDATE content_posts SET revision = 3 WHERE id = $1`, [ids.post]);
    await expect(
      asRole(su, `UPDATE content_posts SET revision = 2 WHERE id = $1`, [ids.post]),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('a cancelled post cannot change its content or status', async () => {
    const id = randomUUID();
    await su.query(
      `INSERT INTO content_posts (id, organization_id, brand_id, title, status, owner_membership_id, created_by_membership_id)
       VALUES ($1, $2, $3, 'C', 'cancelled', $4, $4)`,
      [id, A.orgId, ids.brand, A.membershipId],
    );
    await expect(
      asRole(su, `UPDATE content_posts SET caption = 'x' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asRole(su, `UPDATE content_posts SET status = 'draft' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

/** A post in the given status (fixture, inserted as the superuser; a version is frozen and approved when needed). */
async function postIn(status: string): Promise<string> {
  const id = randomUUID();
  const v = randomUUID();
  const org = A.orgId;
  const m = A.membershipId;
  await su.query(
    `INSERT INTO content_posts (id, organization_id, brand_id, title, owner_membership_id, created_by_membership_id)
     VALUES ($1, $2, $3, 'F', $4, $4)`,
    [id, org, ids.brand, m],
  );
  if (status !== 'draft' && status !== 'in_production') {
    await su.query(
      `INSERT INTO content_versions (id, organization_id, post_id, version_no, revision, snapshot, content_hash, frozen_by_membership_id)
       VALUES ($1, $2, $3, 1, 1, '{}', $4, $5)`,
      [v, org, id, 'd'.repeat(64), m],
    );
    const approved = ['approved', 'scheduled', 'publishing', 'published', 'failed'].includes(
      status,
    );
    await su.query(
      `UPDATE content_posts SET current_version_id = $2, approved_version_id = $3 WHERE id = $1`,
      [id, v, approved ? v : null],
    );
  }
  await su.query(`UPDATE content_posts SET status = $2 WHERE id = $1`, [id, status]);
  return id;
}

describe('plan_worker (the publisher)', () => {
  it('reads the frozen version and may make the publishing moves directly (column grant + guard)', async () => {
    const r = await asRole(worker, `SELECT snapshot FROM content_versions WHERE id = $1`, [
      ids.version,
    ]);
    expect(r.rowCount).toBe(1);
    const sched = await postIn('scheduled');
    const u = await asRole(worker, `UPDATE content_posts SET status = 'publishing' WHERE id = $1`, [
      sched,
    ]);
    expect(u.rowCount).toBe(1);
  });

  it('the guard refuses every other status move by the worker (draft to approved, review to published, ...)', async () => {
    const moves: [string, string][] = [
      ['draft', 'approved'],
      ['draft', 'scheduled'],
      ['in_review', 'published'],
      ['in_review', 'approved'],
      ['approved', 'published'],
      ['publishing', 'scheduled'],
      ['failed', 'approved'],
    ];
    for (const [from, to] of moves) {
      const id = await postIn(from);
      await expect(
        asRole(worker, `UPDATE content_posts SET status = '${to}' WHERE id = $1`, [id]),
        `${from} -> ${to}`,
      ).rejects.toMatchObject({
        code: '23514',
        message: expect.stringContaining('publisher cannot'),
      });
    }
  });

  it('cannot change the content, the revision or the approved version, nor create or delete anything', async () => {
    for (const sql of [
      `UPDATE content_posts SET caption = 'x' WHERE id = $1`,
      `UPDATE content_posts SET revision = 9 WHERE id = $1`,
      `UPDATE content_posts SET approved_version_id = NULL WHERE id = $1`,
      `DELETE FROM content_posts WHERE id = $1`,
      `UPDATE content_variants SET copy = 'x' WHERE post_id = $1`,
      `DELETE FROM content_versions WHERE post_id = $1`,
    ]) {
      await expect(asRole(worker, sql, [ids.post]), sql).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      asRole(
        worker,
        `INSERT INTO content_ideas (organization_id, brand_id, title, owner_membership_id, created_by_membership_id) VALUES ($1, $2, 't', $3, $3)`,
        [A.orgId, ids.brand, A.membershipId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(asRole(worker, `SELECT * FROM audit_logs`)).rejects.toMatchObject({
      code: '42501',
    });
  });
});

describe('plan_content_system_transition', () => {
  async function call(
    org: string,
    post: string,
    to: string,
    rev: number | null,
    ctx: string | null = A.orgId,
    commit = false,
  ): Promise<void> {
    const c = await worker.connect();
    try {
      await c.query('BEGIN');
      if (ctx) await c.query(`SELECT set_config('app.org_id', $1, true)`, [ctx]);
      await c.query(`SELECT plan_content_system_transition($1, $2, $3, $4, 'corr')`, [
        org,
        post,
        to,
        rev,
      ]);
      await c.query(commit ? 'COMMIT' : 'ROLLBACK');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  it('derives from-status and revision from the row, moves the post, and writes audit + event as system', async () => {
    const id = await postIn('scheduled');
    await call(A.orgId, id, 'publishing', 1, A.orgId, true);
    const post = await su.query(`SELECT status FROM content_posts WHERE id = $1`, [id]);
    expect(post.rows[0].status).toBe('publishing');
    const row = await su.query(
      `SELECT actor_user_id, summary FROM audit_logs WHERE resource_id = $1 AND operation = 'content.post.status'`,
      [id],
    );
    expect(row.rows).toEqual([
      {
        actor_user_id: null,
        summary: { from: 'scheduled', to: 'publishing', revision: 1, actor: 'system' },
      },
    ]);
    const ev = await su.query(
      `SELECT payload FROM outbox_events WHERE resource_id = $1 AND event_type = 'content.post.status_changed'`,
      [id],
    );
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].payload).toMatchObject({
      from: 'scheduled',
      to: 'publishing',
      revision: 1,
      system: true,
    });
  });

  it('cannot emit an event for a transition that did not or may not happen', async () => {
    const draft = await postIn('draft');
    const review = await postIn('in_review');
    const sched = await postIn('scheduled');
    await expect(call(A.orgId, draft, 'approved', null)).rejects.toMatchObject({ code: '23514' });
    await expect(call(A.orgId, review, 'published', null)).rejects.toMatchObject({ code: '23514' });
    await expect(call(A.orgId, sched, 'published', null)).rejects.toMatchObject({ code: '23514' });
    await expect(call(A.orgId, sched, 'publishing', 2)).rejects.toMatchObject({ code: '40001' });
    for (const id of [draft, review, sched]) {
      const n = await su.query(`SELECT 1 FROM outbox_events WHERE resource_id = $1`, [id]);
      expect(n.rowCount).toBe(0);
    }
  });

  it('refuses a post outside the caller tenant context, a missing context and an unknown post', async () => {
    const sched = await postIn('scheduled');
    const other = randomUUID();
    await expect(call(A.orgId, sched, 'publishing', 1, other)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(call(A.orgId, sched, 'publishing', 1, null)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(call(other, sched, 'publishing', 1, other)).rejects.toMatchObject({
      code: 'P0002',
    });
    await expect(call(A.orgId, randomUUID(), 'publishing', 1)).rejects.toMatchObject({
      code: 'P0002',
    });
  });

  it('is not callable by plan_app', async () => {
    await expect(
      app.query(`SELECT plan_content_system_transition($1, $2, 'publishing', 1, NULL)`, [
        A.orgId,
        ids.post,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
